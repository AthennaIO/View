/**
 * @athenna/view
 *
 * (c) João Lenon <lenon@athenna.io>
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { EOL } from 'node:os'
import { Tokenizer } from 'edge-lexer'
import { parse, type Expression, type Node, type Pattern } from 'acorn'
import type { Token, TagToken } from 'edge-lexer/types'
import {
  SafeTemplateException,
  type SafeTemplateReason
} from '#src/exceptions/SafeTemplateException'

/**
 * The tags of `renderSafe`. Any other is refused.
 */
const TAGS = {
  if: { block: true, seekable: true },
  unless: { block: true, seekable: true },
  each: { block: true, seekable: true },
  elseif: { block: false, seekable: true },
  else: { block: false, seekable: false }
}

const UNARY = ['!', '-', '+']
const LOGICAL = ['&&', '||', '??']
const BINARY = [
  '===',
  '!==',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  '+',
  '-',
  '*',
  '/',
  '%'
]

/**
 * The methods of each kind of value. They only read: none of them takes a
 * function, writes, or creates something of a size the template chooses, as
 * `repeat()` and `padStart()` do.
 */
const TEXT_METHODS = [
  'toUpperCase',
  'toLowerCase',
  'trim',
  'includes',
  'startsWith',
  'endsWith',
  'indexOf',
  'slice',
  'split'
]
const LIST_METHODS = ['join', 'includes', 'indexOf', 'slice']
const DATE_METHODS = ['format']

/**
 * The only methods that take a function, and only as `item => expression`,
 * which is walked here as any other expression.
 */
const LIST_TESTS = ['some', 'every']

const METHODS = new Set([
  ...TEXT_METHODS,
  ...LIST_METHODS,
  ...DATE_METHODS,
  ...LIST_TESTS
])

const FORBIDDEN_NAMES = new Set([
  'constructor',
  'prototype',
  '__proto__',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__'
])

/**
 * The characters of a template, and the ones it writes.
 */
const MAX_TEMPLATE = 100_000
const MAX_OUTPUT = 100_000

/**
 * What a render may do: each expression is one step, and each character or
 * item that an operation goes through is one more.
 */
const MAX_STEPS = 1_000_000

/**
 * A date library keeps each format it sees, so a format is a short text.
 */
const MAX_FORMAT = 100

type PlainObject = { [name: string]: unknown }

type Scope = { values: PlainObject; parent?: Scope }

type Run = { steps: number; length: number }

type DateLike = { format: (format?: string) => unknown; valueOf: () => number }

type MemberNode = Extract<Expression, { type: 'MemberExpression' }>
type CallNode = Extract<Expression, { type: 'CallExpression' }>

type TemplateNode =
  | { type: 'text'; text: string }
  | { type: 'print'; line: number; expression: Expression; escaped: boolean }
  | {
      type: 'if'
      line: number
      branches: Array<{ test: Expression | null; nodes: TemplateNode[] }>
    }
  | {
      type: 'each'
      line: number
      item: string
      index: string | null
      list: Expression
      nodes: TemplateNode[]
      otherwise: TemplateNode[]
    }

/**
 * Renders templates written by the users of an application.
 *
 * Edge compiles a template into JavaScript, so it never sees one of these: its
 * lexer splits the text, and the expressions are walked here, node by node.
 * Nothing is compiled nor executed, so what is not in the lists above does not
 * exist. Never add to them something that takes a function, that writes or
 * that gives a function back.
 */
export class SafeTemplate {
  private readonly nodes: TemplateNode[]

  /**
   * Read the template, throwing if it has something that is not accepted.
   * The `tags` are the ones registered in Edge, to be refused by their name
   * instead of being written as text.
   */
  public constructor(content: string, tags: string[] = []) {
    this.nodes = compile(content, tags)
  }

  /**
   * Write the template with the data.
   */
  public render(data: Record<string, any> = {}): string {
    const run: Run = { steps: 0, length: 0 }
    const scope: Scope = { values: plainOf(data ?? {}, new Map()) as any }

    try {
      // Edge drops the line break of a tag in the first and in the last line.
      return renderNodes(this.nodes, scope, run)
        .replace(/^\r?\n/, '')
        .replace(/\r?\n$/, '')
    } catch (error) {
      if (error instanceof SafeTemplateException) {
        throw error
      }

      throw fail('value', error.message, 1)
    }
  }
}

function fail(
  reason: SafeTemplateReason,
  message: string,
  line: number,
  subject?: string
) {
  return new SafeTemplateException(reason, message, line, subject)
}

function forbidden(subject: string, line: number) {
  return fail(
    'forbidden',
    `"${subject}" cannot be used in this template`,
    line,
    subject
  )
}

/* ------------------------------ Reading it ------------------------------ */

function compile(content: string, tags: string[]) {
  if (content.length > MAX_TEMPLATE) {
    throw fail(
      'limit',
      `The template has more than ${MAX_TEMPLATE} characters`,
      1
    )
  }

  content.split(/\r\n|\n/).forEach((text, index) => {
    const [, name, end] =
      text.match(/^\s*@!?([a-zA-Z._]+)(\(|\s*\(|\s*$)/) ?? []

    if (!name || Object.hasOwn(TAGS, name) || name.startsWith('end')) {
      return
    }

    // `@name(` is always a tag. Anything else may be just a text, as in
    // `@athenna (framework)`, unless Edge has a tag with the name.
    if (end === '(' || tags.includes(name)) {
      throw forbidden(`@${name}`, index + 1)
    }
  })

  const tokenizer = new Tokenizer(content, TAGS, { filename: 'template' })

  try {
    tokenizer.parse()

    return nodesOf(tokenizer.tokens)
  } catch (error) {
    if (error instanceof SafeTemplateException) {
      throw error
    }

    throw fail('syntax', error.message, error.line ?? 1)
  }
}

function nodesOf(tokens: Token[]): TemplateNode[] {
  return tokens.flatMap((token): TemplateNode[] => {
    switch (token.type) {
      case 'raw':
        return [{ type: 'text', text: token.value }]

      case 'newline':
        return [{ type: 'text', text: EOL }]

      case 'comment':
        return []

      case 'mustache':
      case 's__mustache': {
        const { line } = token.loc.start

        return [
          {
            type: 'print',
            line,
            escaped: token.type === 'mustache',
            expression: expressionOf(token.properties.jsArg, line)
          }
        ]
      }

      case 'e__mustache':
        return [{ type: 'text', text: `{{${token.properties.jsArg}}}` }]

      case 'es__mustache':
        return [{ type: 'text', text: `{{{${token.properties.jsArg}}}}` }]

      case 'tag':
        return [tagNodeOf(token as TagToken)]

      case 'e__tag': {
        const { name, jsArg } = token.properties

        return [
          { type: 'text', text: `@${name}(${jsArg})` },
          ...nodesOf(token.children),
          { type: 'text', text: `@end${name}` }
        ]
      }

      default:
        throw fail('syntax', 'The template cannot be read', 1)
    }
  })
}

function isTag(token: Token, ...names: string[]): token is TagToken {
  return token.type === 'tag' && names.includes(token.properties.name)
}

function tagNodeOf(token: TagToken): TemplateNode {
  const { name, jsArg } = token.properties
  const { line } = token.loc.start

  if (name === 'each') {
    const at = token.children.findIndex(child => isTag(child, 'else'))
    const body = at < 0 ? token.children : token.children.slice(0, at)
    const otherwise = at < 0 ? [] : token.children.slice(at + 1)

    return {
      type: 'each',
      line,
      ...loopOf(jsArg, line),
      nodes: nodesOf(body),
      otherwise: nodesOf(otherwise)
    }
  }

  if (name !== 'if' && name !== 'unless') {
    throw fail(
      'syntax',
      `The @${name} tag is outside of an @if`,
      line,
      `@${name}`
    )
  }

  const test = expressionOf(jsArg, line)
  const branches: Array<{ test: Expression | null; tokens: Token[] }> = [
    { test: name === 'if' ? test : negated(test), tokens: [] }
  ]

  for (const child of token.children) {
    if (!isTag(child, 'elseif', 'else')) {
      branches[branches.length - 1].tokens.push(child)

      continue
    }

    const at = child.loc.start.line

    if (branches[branches.length - 1].test === null) {
      throw fail('syntax', 'There is a tag after the @else', at, '@else')
    }

    branches.push({
      test:
        child.properties.name === 'else'
          ? null
          : expressionOf(child.properties.jsArg, at),
      tokens: []
    })
  }

  return {
    type: 'if',
    line,
    branches: branches.map(branch => ({
      test: branch.test,
      nodes: nodesOf(branch.tokens)
    }))
  }
}

function negated(argument: Expression): Expression {
  return {
    type: 'UnaryExpression',
    operator: '!',
    prefix: true,
    argument,
    start: argument.start,
    end: argument.end
  }
}

/**
 * The whole text is one expression, with nothing before nor after it.
 */
function parsed(source: string, line: number): Expression {
  const text = source.trim()

  try {
    const { body } = parse(source, { ecmaVersion: 2022 })

    if (body.length === 1 && body[0].type === 'ExpressionStatement') {
      return body[0].expression
    }
  } catch {
    // Not an expression either.
  }

  throw fail('syntax', `"${text}" is not an expression`, line, text)
}

function expressionOf(source: string, line: number) {
  const expression = parsed(source, line)

  assertAllowed(expression, line)

  return expression
}

/**
 * `item in list` and `(item, index) in list`.
 */
function loopOf(source: string, line: number) {
  const loop = parsed(source, line)
  const names =
    loop.type === 'BinaryExpression' && loop.left.type === 'SequenceExpression'
      ? loop.left.expressions
      : [(loop as any).left as Expression]

  if (
    loop.type !== 'BinaryExpression' ||
    loop.operator !== 'in' ||
    names.length > 2
  ) {
    throw fail('syntax', 'Use "@each(item in list)"', line, '@each')
  }

  const [item, index] = names.map(name => nameOf(name, line))

  assertAllowed(loop.right, line)

  return { item, index: index ?? null, list: loop.right }
}

function nameOf(node: Node | Pattern, line: number) {
  if (node.type !== 'Identifier') {
    throw fail('syntax', 'The item of a list needs a simple name', line)
  }

  const { name } = node as { name: string } & Node

  assertName(name, line)

  return name
}

function assertName(name: string, line: number) {
  if (FORBIDDEN_NAMES.has(name)) {
    throw forbidden(name, line)
  }
}

/**
 * Every expression that a template may have. What is not here is refused.
 */
function assertAllowed(node: Node, line: number): void {
  const expression = node as Expression
  const check = (child: Node) => assertAllowed(child, line)

  switch (expression.type) {
    case 'Identifier':
      return assertName(expression.name, line)

    case 'Literal':
      if (expression.regex || expression.bigint) {
        break
      }

      return

    case 'TemplateLiteral':
      return expression.expressions.forEach(check)

    case 'ArrayExpression':
      if (expression.elements.some(item => item === null)) {
        break
      }

      return expression.elements.forEach(check)

    case 'ConditionalExpression':
      check(expression.test)
      check(expression.consequent)

      return check(expression.alternate)

    case 'LogicalExpression':
      if (!LOGICAL.includes(expression.operator)) {
        break
      }

      check(expression.left)

      return check(expression.right)

    case 'BinaryExpression':
      if (!BINARY.includes(expression.operator)) {
        break
      }

      check(expression.left)

      return check(expression.right)

    case 'UnaryExpression':
      if (!UNARY.includes(expression.operator)) {
        break
      }

      return check(expression.argument)

    case 'ChainExpression':
      return check(expression.expression)

    case 'MemberExpression':
      memberOf(expression, line)

      return check(expression.object)

    case 'CallExpression':
      return assertCall(expression, line)
  }

  const kind = expression.type

  throw fail('forbidden', `The template has a forbidden ${kind}`, line, kind)
}

/**
 * The name of `a.name` or the position of `a[0]`. Always written in the
 * template, never worked out, as in `a[b]` or `a['x' + 'y']`.
 */
function memberOf({ property, computed }: MemberNode, line: number) {
  if (!computed && property.type === 'Identifier') {
    assertName(property.name, line)

    return property.name
  }

  if (
    computed &&
    property.type === 'Literal' &&
    Number.isInteger(property.value)
  ) {
    return property.value as number
  }

  throw fail('forbidden', 'Only a number may go inside of "[ ]"', line, '[]')
}

function assertCall(node: CallNode, line: number) {
  const { callee } = node

  // `String(value)`: the text of a value, written here and not by JavaScript.
  if (callee.type === 'Identifier' && callee.name === 'String') {
    if (node.optional || node.arguments.length !== 1) {
      throw forbidden('String()', line)
    }

    return assertAllowed(node.arguments[0], line)
  }

  if (callee.type !== 'MemberExpression' || callee.computed) {
    throw forbidden(
      callee.type === 'Identifier' ? `${callee.name}()` : '()',
      line
    )
  }

  const method = memberOf(callee, line) as string

  if (!METHODS.has(method)) {
    throw forbidden(`${method}()`, line)
  }

  assertAllowed(callee.object, line)

  if (LIST_TESTS.includes(method)) {
    testOf(node, method, line)

    return
  }

  node.arguments.forEach(argument => assertAllowed(argument, line))
}

/**
 * The `item => expression` of `some()` and `every()`.
 */
function testOf(node: CallNode, method: string, line: number) {
  const [test] = node.arguments

  if (
    node.arguments.length !== 1 ||
    test.type !== 'ArrowFunctionExpression' ||
    test.async ||
    test.params.length !== 1 ||
    test.body.type === 'BlockStatement'
  ) {
    throw forbidden(`${method}()`, line)
  }

  const item = nameOf(test.params[0], line)

  assertAllowed(test.body, line)

  return { item, body: test.body as Expression }
}

/* ------------------------------- The data ------------------------------- */

/**
 * A `Date` or the object of a date library, as moment and dayjs.
 */
function isDate(value: any): value is Date | DateLike {
  return (
    value instanceof Date ||
    (typeof value?.format === 'function' &&
      typeof value.isValid === 'function' &&
      typeof value.valueOf() === 'number')
  )
}

/**
 * The data with nothing behind it: objects without prototype, no functions,
 * and what has a `toJSON()`, as a model, by its JSON. Only the dates stay as
 * they are, and all that is used of them is `format()` and `valueOf()`.
 */
function plainOf(value: unknown, seen: Map<object, unknown>): unknown {
  if (typeof value === 'function' || typeof value === 'symbol') {
    return undefined
  }

  if (value === null || typeof value !== 'object' || isDate(value)) {
    return value
  }

  if (seen.has(value)) {
    return seen.get(value)
  }

  if (Array.isArray(value)) {
    const list: unknown[] = []

    seen.set(value, list)
    value.forEach(item => list.push(plainOf(item, seen)))

    return list
  }

  const plain: PlainObject = Object.create(null)

  seen.set(value, plain)

  const { toJSON } = value as { toJSON?: unknown }
  const json = typeof toJSON === 'function' ? toJSON.call(value) : value

  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    const other = plainOf(json, seen)

    seen.set(value, other)

    return other
  }

  for (const [name, item] of Object.entries(json)) {
    if (!FORBIDDEN_NAMES.has(name)) {
      plain[name] = plainOf(item, seen)
    }
  }

  return plain
}

function isPlain(value: unknown): value is PlainObject {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === null
  )
}

/* ------------------------------ Writing it ------------------------------ */

function renderNodes(nodes: TemplateNode[], scope: Scope, run: Run): string {
  return nodes.map(node => renderNode(node, scope, run)).join('')
}

function renderNode(node: TemplateNode, scope: Scope, run: Run): string {
  if (node.type === 'text') {
    return written(node.text, 1, run)
  }

  const { line } = node

  if (node.type === 'print') {
    const text = textOf(valueOf(node.expression, scope, line, run), line, run)

    // Measured before being escaped too: escaping makes it longer.
    return written(
      node.escaped && text.length <= MAX_OUTPUT ? escapeHtml(text) : text,
      line,
      run
    )
  }

  if (node.type === 'if') {
    const branch = node.branches.find(
      ({ test }) => test === null || valueOf(test, scope, line, run)
    )

    return branch ? renderNodes(branch.nodes, scope, run) : ''
  }

  const list = valueOf(node.list, scope, line, run)
  let text: string | null = null

  for (const [key, item] of entriesOf(list, line, run)) {
    const values: PlainObject = Object.create(null)

    values[node.item] = item

    if (node.index) {
      values[node.index] = key
    }

    text =
      (text ?? '') + renderNodes(node.nodes, { values, parent: scope }, run)
  }

  return text ?? renderNodes(node.otherwise, scope, run)
}

/**
 * The items of an `@each`, one step each. A list or a text is read in its
 * place: a copy would stay alive while the loops inside of this one run. The
 * keys of an object need a copy, so they are all counted before the first.
 */
function* entriesOf(
  list: unknown,
  line: number,
  run: Run
): Generator<[string | number, unknown]> {
  if (Array.isArray(list) || typeof list === 'string') {
    let index = 0

    for (const item of list) {
      spend(1, line, run)

      yield [index++, item]
    }

    return
  }

  if (isPlain(list)) {
    const keys = Object.keys(list)

    spend(keys.length, line, run)

    for (const key of keys) {
      yield [key, list[key]]
    }
  }
}

function written(text: string, line: number, run: Run) {
  run.length += text.length

  if (run.length > MAX_OUTPUT) {
    throw fail(
      'limit',
      `The template writes more than ${MAX_OUTPUT} characters`,
      line
    )
  }

  return text
}

/**
 * Count the work BEFORE doing it, so nothing big is ever created.
 */
function spend(steps: number, line: number, run: Run) {
  run.steps += steps

  if (run.steps > MAX_STEPS) {
    throw fail('limit', 'The template does too much', line)
  }
}

/**
 * `a?.b.c` without `a`: the rest of the chain is not read.
 */
const SKIPPED = Symbol('skipped')

function valueOf(
  node: Expression,
  scope: Scope,
  line: number,
  run: Run
): unknown {
  const read = (child: Node) => valueOf(child as Expression, scope, line, run)

  spend(1, line, run)

  switch (node.type) {
    case 'Literal':
      return node.value

    case 'Identifier':
      return variableOf(node.name, scope)

    case 'ArrayExpression':
      return node.elements.map(read)

    case 'TemplateLiteral': {
      let text = ''

      node.quasis.forEach(({ value }, index) => {
        text += value.cooked

        if (index < node.expressions.length) {
          const piece = textOf(read(node.expressions[index]), line, run)

          spend(piece.length, line, run)
          text += piece
        }
      })

      return text
    }

    case 'ConditionalExpression':
      return read(node.test) ? read(node.consequent) : read(node.alternate)

    case 'LogicalExpression': {
      const left = read(node.left)

      if (node.operator === '&&') {
        return left ? read(node.right) : left
      }

      if (node.operator === '||') {
        return left || read(node.right)
      }

      return left ?? read(node.right)
    }

    case 'BinaryExpression':
      return combined(
        node.operator,
        read(node.left),
        read(node.right),
        line,
        run
      )

    case 'UnaryExpression': {
      const value = read(node.argument)

      if (node.operator === '!') {
        return !value
      }

      const number = Number(primitiveOf(value, line, run))

      return node.operator === '-' ? -number : number
    }

    case 'ChainExpression': {
      const value = read(node.expression)

      return value === SKIPPED ? undefined : value
    }

    case 'MemberExpression': {
      const target = read(node.object)

      if (target === SKIPPED || (node.optional && target == null)) {
        return SKIPPED
      }

      return propertyOf(target, memberOf(node, line), line)
    }

    case 'CallExpression':
      return called(node, scope, line, run)
  }

  throw forbidden(node.type, line)
}

function variableOf(name: string, scope: Scope): unknown {
  for (let at: Scope | undefined = scope; at; at = at.parent) {
    if (Object.hasOwn(at.values, name)) {
      return at.values[name]
    }
  }

  return undefined
}

function propertyOf(target: unknown, name: string | number, line: number) {
  if (target === null || target === undefined) {
    throw fail(
      'value',
      `There is no value to read "${name}" from`,
      line,
      String(name)
    )
  }

  if (typeof target === 'string' || Array.isArray(target)) {
    if (name === 'length') {
      return target.length
    }

    return typeof name === 'number' ? target[name] : undefined
  }

  return isPlain(target) && Object.hasOwn(target, name)
    ? target[name]
    : undefined
}

function called(node: CallNode, scope: Scope, line: number, run: Run) {
  const read = (child: Node) => valueOf(child as Expression, scope, line, run)

  if (node.callee.type === 'Identifier') {
    return textOf(read(node.arguments[0]), line, run)
  }

  const callee = node.callee as MemberNode
  const target = read(callee.object)

  if (target === SKIPPED || (callee.optional && target == null)) {
    return SKIPPED
  }

  const method = memberOf(callee, line) as string

  if (Array.isArray(target) && LIST_TESTS.includes(method)) {
    const { item, body } = testOf(node, method, line)
    const passes = (value: unknown) => {
      const values: PlainObject = Object.create(null)

      values[item] = value

      return Boolean(valueOf(body, { values, parent: scope }, line, run))
    }

    return method === 'some' ? target.some(passes) : target.every(passes)
  }

  const args = node.arguments.map(read)

  if (typeof target === 'string' && TEXT_METHODS.includes(method)) {
    return textAnswer(target, method, args, line, run)
  }

  if (Array.isArray(target) && LIST_METHODS.includes(method)) {
    return listAnswer(target, method, args, line, run)
  }

  if (
    isDate(target) &&
    !(target instanceof Date) &&
    DATE_METHODS.includes(method)
  ) {
    const format = args.length ? textOf(args[0], line, run) : undefined

    if (format && format.length > MAX_FORMAT) {
      throw fail(
        'limit',
        `The format of a date has more than ${MAX_FORMAT} characters`,
        line,
        'format()'
      )
    }

    return String(target.format(format))
  }

  throw fail(
    'value',
    `"${method}()" does not exist in this value`,
    line,
    `${method}()`
  )
}

/**
 * Looking for a long text inside of another goes through both.
 */
function searchCost(target: string | unknown[], wanted: unknown) {
  const length = typeof wanted === 'string' ? wanted.length : 0

  return target.length * (1 + Math.floor(length / 32))
}

function textAnswer(
  target: string,
  method: string,
  args: unknown[],
  line: number,
  run: Run
) {
  if (method === 'slice') {
    spend(target.length, line, run)

    return target.slice(...rangeOf(args, line, run))
  }

  const wanted = args.length ? textOf(args[0], line, run) : undefined

  spend(searchCost(target, wanted), line, run)

  switch (method) {
    case 'toUpperCase':
      return target.toUpperCase()

    case 'toLowerCase':
      return target.toLowerCase()

    case 'trim':
      return target.trim()

    case 'includes':
      return target.includes(String(wanted))

    case 'startsWith':
      return target.startsWith(String(wanted))

    case 'endsWith':
      return target.endsWith(String(wanted))

    case 'indexOf':
      return target.indexOf(String(wanted))
  }

  return wanted === undefined ? [target] : target.split(wanted)
}

function listAnswer(
  target: unknown[],
  method: string,
  args: unknown[],
  line: number,
  run: Run
) {
  if (method === 'join') {
    return joined(
      target,
      args.length ? textOf(args[0], line, run) : ',',
      line,
      run
    )
  }

  spend(searchCost(target, args[0]), line, run)

  switch (method) {
    case 'includes':
      return target.includes(args[0])

    case 'indexOf':
      return target.indexOf(args[0])
  }

  return target.slice(...rangeOf(args, line, run))
}

function rangeOf(args: unknown[], line: number, run: Run): [number?, number?] {
  return args
    .slice(0, 2)
    .map(arg =>
      arg === undefined ? undefined : Number(primitiveOf(arg, line, run))
    ) as [number?, number?]
}

function joined(list: unknown[], separator: string, line: number, run: Run) {
  let text = ''

  list.forEach((item, index) => {
    const piece = item == null ? '' : textOf(item, line, run)

    spend(1 + separator.length + piece.length, line, run)
    text += index ? separator + piece : piece
  })

  return text
}

function combined(
  operator: string,
  left: any,
  right: any,
  line: number,
  run: Run
) {
  // JavaScript's own rules, over values that are all plain.
  const isStrict = operator === '===' || operator === '!=='
  const a = isStrict ? left : (primitiveOf(left, line, run) as any)
  const b = isStrict ? right : (primitiveOf(right, line, run) as any)

  for (const side of [a, b]) {
    if (typeof side === 'string') {
      spend(side.length, line, run)
    }
  }

  switch (operator) {
    case '===':
      return a === b

    case '!==':
      return a !== b

    case '==':
      // eslint-disable-next-line eqeqeq
      return a == b

    case '!=':
      // eslint-disable-next-line eqeqeq
      return a != b

    case '<':
      return a < b

    case '<=':
      return a <= b

    case '>':
      return a > b

    case '>=':
      return a >= b

    // A date joins a text as its text.
    case '+':
      return (
        (left instanceof Date ? String(left) : a) +
        (right instanceof Date ? String(right) : b)
      )

    case '-':
      return a - b

    case '*':
      return a * b

    case '/':
      return a / b
  }

  return a % b
}

/**
 * A date is compared by its instant, a list or an object by its text.
 */
function primitiveOf(value: unknown, line: number, run: Run) {
  if (isDate(value)) {
    return value.valueOf()
  }

  return value !== null && typeof value === 'object'
    ? textOf(value, line, run)
    : value
}

function textOf(value: unknown, line: number, run: Run): string {
  if (Array.isArray(value)) {
    return joined(value, ',', line, run)
  }

  return isPlain(value) ? '[object Object]' : String(value)
}

const ESCAPED = {
  '"': '&quot;',
  '&': '&amp;',
  "'": '&#x27;',
  '<': '&lt;',
  '>': '&gt;',
  '`': '&#x60;'
}

/**
 * As the `{{ }}` of Edge does.
 */
function escapeHtml(text: string) {
  return text.replace(/["&'<>`]/g, char => ESCAPED[char])
}

/* eslint-disable no-template-curly-in-string */

/**
 * @athenna/view
 *
 * (c) João Lenon <lenon@athenna.io>
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { EOL } from 'node:os'
import { Path } from '@athenna/common'
import { Config } from '@athenna/config'
import { View, ViewProvider, SafeTemplateException } from '#src'
import { Test, AfterEach, BeforeEach, type Context } from '@athenna/test'

const DATA = {
  zero: 0,
  price: 49.9,
  name: 'Ana <b>',
  nothing: null,
  user: { name: 'Ana', tags: ['a', 'b'], address: null },
  list: ['x', 'y', null, 'z'],
  users: [
    { name: 'Ana', isAdmin: true, address: { city: 'Foz' } },
    { name: 'Bia', isAdmin: false, address: null }
  ]
}

export default class SafeTemplateTest {
  @BeforeEach()
  public async beforeEach() {
    await Config.loadAll(Path.fixtures('config'))
    new ViewProvider().register()
  }

  @AfterEach()
  public async afterEach() {
    Config.clear()
    ioc.reconstruct()
  }

  private refuse(assert: Context['assert'], content: string, subject?: string) {
    const problem = View.validateSafe(content)

    assert.instanceOf(problem, SafeTemplateException, `accepted: ${content}`)
    assert.equal(problem.reason, 'forbidden', `${content}: ${problem.message}`)
    assert.throws(() => View.renderSafeSync(content, DATA), SafeTemplateException)

    if (subject) {
      assert.equal(problem.subject, subject, content)
    }
  }

  @Test()
  public async shouldBeAbleToRenderATemplateWithItsData({ assert }: Context) {
    const content = 'Hello {{ user.name }}\n@each(user in users)\n- {{ user.name }}\n@end'

    const expected = ['Hello Ana', '- Ana', '- Bia'].join(EOL)

    assert.equal(await View.renderSafe(content, DATA), expected)
    assert.equal(View.renderSafeSync(content, DATA), expected)
    assert.equal(await View.renderSafe('Hello'), 'Hello')
  }

  @Test()
  public async shouldWriteTheSameThatRenderRawDoesForWhatIsInTheList({ assert }: Context) {
    const templates = [
      'Hi {{ name }} {{{ name }}} {{-- a comment --}}!',
      '@{{ name }} @{{{ name }}}',
      'mail@athenna.io\n@athenna (framework)\n@athenna',
      '@if(zero)\na\n@elseif(user.name === "Ana")\nb\n@else\nc\n@end\nend',
      '@unless(zero)\na\n@else\nb\n@end\nend',
      '@each(item in list)\n{{ item }}\n@else\nempty\n@end',
      '@each(item in [])\n{{ item }}\n@else\nempty\n@end',
      '@each((item, index) in users)\n{{ index + 1 }}. {{ item.name }}\n@if(item.address)\n{{ item.address.city }}\n@end\n@end',
      '@each((value, key) in user)\n{{ key }}\n@end',
      '@each(item in users)\n@each(tag in user.tags)\n{{ item.name }}{{ tag }}\n@end\n@end',
      '{{ user.name }} {{ user?.address?.city }} {{ nothing?.a.b.c }} {{ list[0] }} {{ list[9] }} {{ list.length }}',
      '{{ !zero }} {{ -price }} {{ +"2" + 1 }} {{ 7 % 4 * 2 - 1 / 2 }} {{ 1 + 2 + "3" }}',
      '{{ 1 < 2 }} {{ 2 <= 1 }} {{ 1 > 2 }} {{ 2 >= 1 }} {{ 1 == "1" }} {{ 1 === "1" }} {{ 1 != "1" }} {{ 1 !== "1" }}',
      '{{ zero || "or" }} {{ zero && "and" }} {{ zero ?? "default" }} {{ nothing ?? "default" }} {{ zero ? "a" : "b" }}',
      '{{ `${user.name} has ${list.length + 1}` }} {{ true }} {{ null }} {{ [1, 2] }} {{ ["a", "b"].includes(user.name) }}',
      '{{ user.name.toUpperCase() }} {{ user.name.toLowerCase() }} {{ " a ".trim() }} {{ user.name.slice(0, 2) }} {{ user.name.slice(-1) }}',
      '{{ user.name.includes("n") }} {{ user.name.startsWith("A") }} {{ user.name.endsWith("x") }} {{ user.name.indexOf("n") }}',
      '{{ "a b c".split(" ")[1] }} {{ "abc".split("") }} {{ "abc".split() }}',
      '{{ list.join(" e ") }} {{ list.join() }} {{ list.includes("x") }} {{ list.indexOf("y") }} {{ list.slice(1, 2) }} {{ list }}',
      '{{ users.some(item => item.isAdmin) }} {{ users.every(item => item.isAdmin) }} {{ users.some(a => a.name !== users[0].name) }}',
      '{{ String(price) }} {{ String(nothing || "").trim() }}',
      '{{ user }} {{ missing }} {{ user.missing }}',
      '',
      '\n\n',
      'a\r\nb\n'
    ]

    for (const template of templates) {
      const data = { ...DATA, String }

      assert.equal(View.renderSafeSync(template, DATA), View.renderRawSync(template, data), template)
    }
  }

  @Test()
  public async shouldRefuseAnyOtherTag({ assert }: Context) {
    for (const name of [
      'eval',
      'let',
      'assign',
      'include',
      'includeIf',
      'component',
      'slot',
      'inject',
      'pushTo',
      'pushOnceTo',
      'newError',
      'anything'
    ]) {
      this.refuse(assert, `Hi\n  @${name}(user.name)`, `@${name}`)
      assert.equal(View.validateSafe(`Hi\n  @${name}(user.name)`).line, 2)
    }

    this.refuse(assert, '@!component("button")', '@component')
    this.refuse(assert, '@eval (1)', '@eval')
    this.refuse(assert, '@debugger', '@debugger')

    View.addTag('reverse', { block: false, seekable: false, compile: () => {} })
    this.refuse(assert, '@reverse', '@reverse')
  }

  @Test()
  public async shouldRefuseTheNamesThatLeaveTheData({ assert }: Context) {
    for (const name of [
      'constructor',
      'prototype',
      '__proto__',
      '__defineGetter__',
      '__defineSetter__',
      '__lookupGetter__',
      '__lookupSetter__'
    ]) {
      this.refuse(assert, `{{ user.${name} }}`, name)
      this.refuse(assert, `{{ user?.${name} }}`, name)
      this.refuse(assert, `{{ ${name} }}`, name)
      this.refuse(assert, `{{ \`\${user.${name}}\` }}`, name)
      this.refuse(assert, `{{ user.${name}() }}`, name)
      this.refuse(assert, `@if(user.${name})\n@end`, name)
      this.refuse(assert, `@each(${name} in list)\n@end`, name)
      this.refuse(assert, `@each(item in user.${name})\n@end`, name)
      this.refuse(assert, `{{ list.some(${name} => 1) }}`, name)
    }

    this.refuse(assert, '{{ user.\\u0063onstructor }}', 'constructor')
  }

  @Test()
  public async shouldRefuseToWorkOutTheNameOfAnAccess({ assert }: Context) {
    for (const access of [
      "user['con' + 'structor']",
      "user['constructor']",
      "user['name']",
      'user[name]',
      'user[`name`]',
      'list[zero]',
      'list[-1]',
      'list[1.5]',
      'list[0 + 1]',
      "user['name']()"
    ]) {
      this.refuse(assert, `{{ ${access} }}`)
    }
  }

  @Test()
  public async shouldRefuseTheMethodsThatAreNotInTheList({ assert }: Context) {
    for (const method of ['repeat', 'padStart', 'padEnd', 'replace', 'replaceAll', 'concat', 'match', 'at', 'fill']) {
      this.refuse(assert, `{{ user.name.${method}(10) }}`, `${method}()`)
    }

    for (const method of ['map', 'filter', 'reduce', 'push', 'sort', 'save', 'delete', 'call', 'apply', 'bind']) {
      this.refuse(assert, `{{ list.${method}(1) }}`, `${method}()`)
    }

    this.refuse(assert, '{{ env("HOME") }}', 'env()')
    this.refuse(assert, '{{ Number("1") }}', 'Number()')
    this.refuse(assert, '{{ String() }}', 'String()')
    this.refuse(assert, '{{ config.get("app") }}', 'get()')
    this.refuse(assert, '{{ list.some(user) }}', 'some()')
    this.refuse(assert, '{{ list.some((a, b) => a) }}', 'some()')
    this.refuse(assert, '{{ list.some(a => { return a }) }}', 'some()')
    this.refuse(assert, '{{ list.some(async a => a) }}', 'some()')
    this.refuse(assert, '{{ list.some(({ a }) => a, 1) }}', 'some()')
  }

  @Test()
  public async shouldRefuseTheExpressionsThatAreNotInTheList({ assert }: Context) {
    for (const expression of [
      'this',
      'this.name',
      'name = 1',
      'zero++',
      'new Date()',
      '(() => 1)()',
      '() => 1',
      '(function () {})()',
      'import("fs")',
      'import.meta',
      'typeof name',
      'void 0',
      'delete user.name',
      '/a+/',
      '10n',
      '`${name}`.constructor',
      'String`a`',
      '[...list]',
      '[, 1]',
      '({ a: 1 })',
      '({}).a',
      '(1, 2)',
      '2 ** 9',
      '1 << 9',
      '~1',
      '"a" in user',
      'user instanceof user',
      'list.join(...list)',
      'class {}'
    ]) {
      const problem = View.validateSafe(`{{ ${expression} }}`)

      assert.instanceOf(problem, SafeTemplateException, expression)
      assert.throws(() => View.renderSafeSync(`{{ ${expression} }}`, DATA), SafeTemplateException)
    }
  }

  @Test()
  public async shouldSayWhatIsWrongWithATemplateThatCannotBeRead({ assert }: Context) {
    for (const [content, line] of [
      ['Hi\n@if(name)\nno end', 2],
      ['Hi {{ name', 1],
      ['\n{{ name name }}', 2],
      ['{{ name; user }}', 1],
      ['{{ }}', 1],
      ['@if()\n@end', 1],
      ['@else', 1],
      ['@elseif(name)', 1],
      ['@if(a)\n@else\n@else\n@end', 3],
      ['@each(users)\n@end', 1],
      ['@each((a, b, c) in users)\n@end', 1],
      ['@each(a.b in users)\n@end', 1]
    ] as const) {
      const problem = View.validateSafe(content)

      assert.equal(problem?.reason, 'syntax', content)
      assert.equal(problem.line, line, content)
      assert.equal(problem.status, 422)
      assert.equal(problem.code, 'E_SAFE_TEMPLATE')
    }

    assert.isNull(View.validateSafe('Hello {{ user.missing.name }}'))
  }

  @Test()
  public async shouldSeeOnlyTheDataAndNeverAGlobal({ assert }: Context) {
    View.addProperty('secret', 'secret')

    assert.equal(View.renderRawSync('{{ secret }}'), 'secret')
    assert.equal(
      View.renderSafeSync(
        '{{ secret }} {{ env }} {{ config }} {{ process }} {{ globalThis }} {{ state }} {{ $context }}'
      ),
      'undefined undefined undefined undefined undefined undefined undefined'
    )
    assert.throws(() => View.renderSafeSync('{{ process.env }}'), SafeTemplateException)
  }

  @Test()
  public async shouldLeaveOutOfTheDataWhatIsNotAValue({ assert }: Context) {
    let calls = 0

    class Model {
      public name = 'Ana'
      public password = '1234'

      public get secret() {
        return this.password
      }

      public includes() {
        calls++
      }

      public toJSON() {
        return { name: this.name, tags: ['a'] }
      }
    }

    const data: any = {
      model: new Model(),
      models: [new Model()],
      run: () => calls++,
      nested: { slice: () => calls++ },
      own: JSON.parse('{"constructor":"a","__proto__":"b","ok":"c"}')
    }

    data.self = data

    assert.equal(
      View.renderSafeSync('{{ model.name }} {{ model.password }} {{ model.secret }} {{ model.tags[0] }}', data),
      'Ana undefined undefined a'
    )
    assert.equal(View.renderSafeSync('{{ models[0].name }} {{ self.self.model.name }}', data), 'Ana Ana')
    assert.equal(View.renderSafeSync('{{ run }} {{ nested.slice }} {{ own.ok }}', data), 'undefined undefined c')
    assert.equal(View.renderSafeSync('@each((value, key) in own)\n{{ key }}\n@end', data), 'ok')

    for (const content of ['{{ model.includes("a") }}', '{{ nested.slice(1) }}']) {
      assert.throws(() => View.renderSafeSync(content, data), SafeTemplateException)
    }

    assert.equal(calls, 0)
    assert.equal(data.model.password, '1234')
  }

  @Test()
  public async shouldFormatTheDatesOfADateLibrary({ assert }: Context) {
    const formats = []
    const instant = new Date('2026-12-26T12:00:00.000Z')
    const date = {
      isValid: () => true,
      valueOf: () => instant.getTime(),
      format: (format?: string) => {
        formats.push(format)

        return `<${format}>`
      }
    }

    assert.equal(
      View.renderSafeSync('{{{ date.format("DD/MM") }}}{{{ date.format() }}}', { date }),
      '<DD/MM><undefined>'
    )
    assert.equal(View.renderSafeSync('{{ date == other }} {{ date > 1 }}', { date, other: date }), 'true true')
    assert.equal(View.renderSafeSync('{{ date.isValid }} {{ date.format }}', { date }), 'undefined undefined')
    assert.deepEqual(formats, ['DD/MM', undefined])
    assert.throws(() => View.renderSafeSync('{{ date.isValid() }}', { date }), SafeTemplateException)
    assert.throws(() => View.renderSafeSync('{{ date.format("DD") }}', { date: instant }), SafeTemplateException)

    const long = 'D'.repeat(101)

    assert.throws(() => View.renderSafeSync('{{ date.format(long) }}', { date, long }), SafeTemplateException)
    assert.lengthOf(formats, 2)
  }

  @Test()
  public async shouldSayTheLineOfAValueThatIsMissing({ assert }: Context) {
    try {
      View.renderSafeSync('Hi\n{{ user.address.city }}', DATA)
      assert.fail('it was rendered')
    } catch (error) {
      assert.instanceOf(error, SafeTemplateException)
      assert.equal(error.reason, 'value')
      assert.equal(error.subject, 'city')
      assert.equal(error.line, 2)
    }
  }

  @Test()
  public async shouldStopATemplateMadeToGrow({ assert }: Context) {
    const text = 'a'.repeat(5000)
    const nested = (levels: number, body: string) =>
      '@each(a in list)\n'.repeat(levels) + body + '\n' + '@end\n'.repeat(levels)
    const doubled = (levels: number, value: string) =>
      Array.from({ length: levels }).reduce<string>(body => `[${value}].some(b => ${body})`, 'b')

    const templates = [
      'a'.repeat(100_001),
      nested(20, 'hello'),
      nested(20, ''),
      nested(20, '{{ "" }}'),
      `{{ "${text}".split("").join("${text}") }}`,
      `{{ "${text}".split("").join("${text}").split("").join("${text}").length }}`,
      `{{ ${doubled(60, 'b + b')} }}`.replace('[b + b]', '["aaaa"]'),
      `{{ ${doubled(60, '`${b}${b}`')} }}`.replace('[`${b}${b}`]', '["aaaa"]'),
      `{{ ${doubled(60, '[b, b]')} }}`.replace('[[b, b]]', '["aaaa"]').replace(/b\)/, 'String(b))'),
      nested(9, `{{ "${text}b".includes("b${text}") ? "" : "" }}`),
      nested(9, '{{ huge.includes("b") ? "" : "" }}'),
      '{{ huge }}'
    ]

    for (const template of templates) {
      const startedAt = performance.now()

      try {
        View.renderSafeSync(template, { list: Array(10).fill(1), huge: 'a'.repeat(200_000) })
        assert.fail(`it was rendered: ${template.slice(0, 80)}`)
      } catch (error) {
        assert.instanceOf(error, SafeTemplateException, `${template.slice(0, 80)}: ${error.message}`)
        assert.equal(error.reason, 'limit', `${template.slice(0, 80)}: ${error.message}`)
      }

      assert.isBelow(performance.now() - startedAt, 2000, template.slice(0, 80))
    }
  }

  @Test()
  public async shouldNotTakeLongToReadATemplateMadeToBeHard({ assert }: Context) {
    for (const template of [
      '{{ ' + '('.repeat(90_000),
      '{{ ' + '('.repeat(40_000) + '1' + ')'.repeat(40_000) + ' }}',
      '{{ ' + '!'.repeat(90_000) + '1 }}',
      '{{ ' + '['.repeat(40_000) + ']'.repeat(40_000) + ' }}',
      '{{ a }}'.repeat(14_000),
      '{{'.repeat(50_000),
      '@if(a)\n'.repeat(14_000),
      '@if(a)\n'.repeat(8_000) + '@end\n'.repeat(8_000),
      ' '.repeat(99_999) + '@',
      '@'.repeat(100_000)
    ]) {
      const startedAt = performance.now()

      try {
        View.renderSafeSync(template, { a: 1 })
      } catch (error) {
        assert.instanceOf(error, SafeTemplateException, template.slice(0, 40))
      }

      assert.isBelow(performance.now() - startedAt, 3000, template.slice(0, 40))
    }
  }

  @Test()
  public async shouldNotCopyTheListsThatItGoesThrough({ assert }: Context) {
    const levels = 40
    const items = Array.from({ length: 50_000 }, () => 'x')
    const content = '@each(item in value)\n'.repeat(levels) + '@if(probe.format())\n@end\n' + '@end\n'.repeat(levels)

    for (const value of [items, items.join(''), Object.fromEntries(items.map((item, i) => [`key${i}`, item]))]) {
      let before = 0
      let after = 0

      // The text of a date is asked in the deepest level, with every loop open.
      const probe = {
        isValid: () => true,
        valueOf: () => 0,
        format: () => {
          after ||= process.memoryUsage().heapUsed

          return ''
        }
      }

      before = process.memoryUsage().heapUsed

      assert.throws(() => View.renderSafeSync(content, { value, probe }), SafeTemplateException)

      if (!Array.isArray(value) && typeof value !== 'string') {
        assert.equal(after, 0, 'the keys of an object are counted before the first one')

        continue
      }

      assert.isAbove(after, 0)
      assert.isBelow(after - before, 40_000_000)
    }
  }

  @Test()
  public async shouldGoThroughListsTextsAndObjectsAsRenderRawDoes({ assert }: Context) {
    const content = '@each((item, index) in value)\n{{ index }}={{ item }}\n@else\nempty\n@end'

    for (const value of [['a', null, 'c'], [], 'a\u{1F600}b', '', { b: 1, a: 2 }, {}, null, 7]) {
      assert.equal(
        View.renderSafeSync(content, { value }),
        View.renderRawSync(content, { value }),
        JSON.stringify(value)
      )
    }
  }
}

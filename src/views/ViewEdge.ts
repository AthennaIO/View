/**
 * @athenna/view
 *
 * (c) João Lenon <lenon@athenna.io>
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { Edge } from 'edge.js'
import { join, isAbsolute } from 'node:path'

/**
 * Edge with the names of the views kept inside their disks. Every render,
 * `@include`, `@includeIf` and `@component` asks the compiler for a name, so
 * the name becomes a path here, before Edge reads it: the loader of Edge also
 * accepts absolute paths and `..`.
 */
export class ViewEdge extends Edge {
  /**
   * Edge creates its compilers here, in the constructor and every time that
   * it is configured again.
   */
  public configure(options: Parameters<Edge['configure']>[0]) {
    super.configure(options)

    for (const compiler of [this.compiler, this.asyncCompiler]) {
      const compile = compiler.compile.bind(compiler)

      compiler.compile = (name, localVariables) => {
        return compile(this.pathOf(name), localVariables)
      }
    }
  }

  /**
   * Get what the loader reads for the name of a view: the own name when it is
   * a template in memory, else the path of its file, `disk::path` or only
   * `path` for the disk "default", with ".edge" at the end. It throws when the
   * disk does not exist or when the path starts at the root or has a `.` or
   * `..` part.
   */
  public pathOf(name: string): string {
    if (Object.hasOwn(this.loader.templates, name)) {
      return name
    }

    const [disk, path] = this.split(String(name))
    const mounted = this.loader.mounted

    if (
      typeof name !== 'string' ||
      !Object.hasOwn(mounted, disk) ||
      isAbsolute(path) ||
      /^[\\/]/.test(path) ||
      path.split(/[\\/]/).some(part => part === '.' || part === '..')
    ) {
      throw new Error(`Cannot resolve "${name}". Make sure the file exists`)
    }

    return join(mounted[disk], path.endsWith('.edge') ? path : `${path}.edge`)
  }

  /**
   * Split the name of a view in the name of its disk and its path.
   */
  private split(name: string): [string, string] {
    const index = name.indexOf('::')

    if (index === -1) {
      return ['default', name]
    }

    return [name.slice(0, index), name.slice(index + 2)]
  }
}

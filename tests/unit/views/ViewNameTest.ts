/**
 * @athenna/view
 *
 * (c) João Lenon <lenon@athenna.io>
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { File, Path } from '@athenna/common'
import { Config } from '@athenna/config'
import { View, ViewProvider } from '#src'
import { Test, AfterEach, BeforeEach, type Context } from '@athenna/test'
import { NotFoundComponentException } from '#src/exceptions/NotFoundComponentException'

/**
 * Names of files that exist, but that are not the name of a view: the disks
 * are "tests/fixtures/views" and, for "admin", "tests/fixtures/views/admin".
 */
const names = () => [
  '../outside',
  '../outside.edge',
  '..\\outside',
  'admin/../../outside',
  'admin::../../outside',
  'admin::../components/button',
  './admin/listUsers',
  'admin/./listUsers',
  'admin/../admin/listUsers',
  Path.fixtures('outside.edge'),
  Path.fixtures('views/admin/listUsers.edge'),
  `admin::${Path.fixtures('outside.edge')}`,
  '/admin/listUsers',
  'admin::/listUsers',
  '.edge./config/view.ts',
  'admin::.edge./../config/view.ts'
]

export default class ViewNameTest {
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

  @Test()
  public async shouldNotFindAViewByANameThatLeavesItsDisk({ assert }: Context) {
    assert.isTrue(new File(Path.fixtures('outside.edge')).fileExists)

    for (const name of names()) {
      await assert.rejects(() => View.render(name), NotFoundComponentException)
      assert.throws(() => View.renderSync(name), NotFoundComponentException)
      assert.isFalse(View.hasViewDisk(name), name)
      assert.isFalse(View.hasTemplate(name), name)
      assert.isFalse(View.hasComponent(name), name)
    }
  }

  @Test()
  public async shouldNotIncludeAViewByANameThatLeavesItsDisk({ assert }: Context) {
    const contents = ['@include(name)', '@includeIf(true, name)', '@component(name)\n@end']

    for (const name of names()) {
      for (const content of contents) {
        assert.throws(() => View.renderRawSync(content, { name }), /^Cannot resolve ".*"\. Make sure the file exists/)
        await assert.rejects(
          () => View.renderRaw(content, { name }),
          /^Cannot resolve ".*"\. Make sure the file exists/
        )
      }
    }
  }

  @Test()
  public async shouldNotFindAViewByANameThatIsNotAText({ assert }: Context) {
    for (const name of [undefined, null, 1, ['../outside'], {}] as any[]) {
      await assert.rejects(() => View.render(name), NotFoundComponentException)
      assert.isFalse(View.hasViewDisk(name))
    }
  }

  @Test()
  public async shouldKeepTheGuardWhenEdgeIsConfiguredAgain({ assert }: Context) {
    View.edge.configure({ cache: true })

    assert.throws(() => View.renderRawSync('@include(name)', { name: '../outside' }), /Cannot resolve "\.\.\/outside"/)
    assert.isTrue(View.renderRawSync("@include('admin/listUsers')", { users: [] }).includes('Hello World!'))
  }

  @Test()
  public async shouldFindAViewByItsNameInsideOfTheDisk({ assert }: Context) {
    for (const name of ['admin/listUsers', 'admin/listUsers.edge', 'admin::listUsers', 'admin::listUsers.edge']) {
      assert.isTrue(View.hasViewDisk(name), name)
      assert.isTrue((await View.render(name, { users: [] })).includes('Hello World!'), name)
      assert.isTrue(View.renderSync(name, { users: [] }).includes('Hello World!'), name)
      assert.isTrue(View.renderRawSync('@include(name)', { name, users: [] }).includes('Hello World!'), name)
    }
  }

  @Test()
  public async shouldFindATemplateInMemoryByAnyName({ assert }: Context) {
    View.createTemplate('../memory', 'In memory {{ value }}')

    assert.equal(await View.render('../memory', { value: 1 }), 'In memory 1')
    assert.equal(View.renderRawSync("@include('../memory')", { value: 2 }), 'In memory 2')
  }

  @Test()
  public async shouldStillRenderAnyFileByItsPath({ assert }: Context) {
    const path = Path.fixtures('outside.edge')

    assert.isTrue((await View.renderRawByPath(path, { value: 1 })).startsWith('Outside 1'))
    assert.isTrue(View.renderRawByPathSync(path, { value: 2 }).startsWith('Outside 2'))
  }
}

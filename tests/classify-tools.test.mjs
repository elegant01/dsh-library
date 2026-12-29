import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = await mkdtemp(join(tmpdir(), 'dsh-library-classify-'))
process.env.DSH_LIBRARY_ROOT = root
const { createLibraryClassifyService, resolvePlacement } = await import('../.test-build/classify.js')
const { registerLibraryTools } = await import('../.test-build/tools.js')
after(async () => { await rm(root, { recursive: true, force: true }) })

test('第三方分类器优先、卸载后注销并回退 inbox', async () => {
  const service = createLibraryClassifyService()
  let cleanup
  const owner = { effect: fn => { cleanup = fn() } }
  service.register(owner, { name: 'weekly', priority: 10, classify: async () => 'reports/weekly' })
  assert.equal(await resolvePlacement({ sourcePath: '/tmp/a', name: 'a.md' }), 'reports/weekly')
  cleanup()
  assert.equal(await resolvePlacement({ sourcePath: '/tmp/a', name: 'a.md' }), 'inbox')
})

test('异常和非法目录不会阻断后续分类器', async () => {
  const service = createLibraryClassifyService()
  const owner = { effect: () => {} }
  service.register(owner, { name: 'broken', priority: 1, classify: async () => { throw new Error('broken') } })
  service.register(owner, { name: 'invalid', priority: 2, classify: async () => '../outside' })
  service.register(owner, { name: 'valid', priority: 3, classify: async () => 'safe' })
  assert.equal(await resolvePlacement({ sourcePath: '/tmp/a', name: 'a.md' }), 'safe')
})

test('分类器超时后继续后续规则', async () => {
  const service = createLibraryClassifyService()
  service.register({ effect: () => {} }, { name: 'timeout', priority: 0, classify: () => new Promise(() => {}) })
  assert.equal(await resolvePlacement({ sourcePath: '/tmp/a', name: 'a.md' }), 'safe')
})

test('两个只读工具共用查询服务并随插件注销', async () => {
  const registered = []
  let cleanup
  const query = {
    search: async input => ({ items: [{ path: input.dir + '/a.md' }] }),
    getSummary: async (path, options) => ({ path, head: String(options.headLines) }),
  }
  registerLibraryTools({
    tools: { register: definition => { registered.push(definition); return () => {} } },
    effect: fn => { cleanup = fn() },
  }, query)
  assert.deepEqual(registered.map(item => item.name), ['library_search', 'library_get_summary'])
  assert.deepEqual(await registered[0].execute({ dir: 'reports' }), { items: [{ path: 'reports/a.md' }] })
  assert.equal((await registered[1].execute({ path: 'a.md', headLines: 20 })).head, '20')
  await assert.rejects(() => registered[1].execute({ path: 'a.md', headLines: 'bad', extra: true }), /参数校验失败/)
  await assert.rejects(() => registered[0].execute({ mtimeRange: ['2026-01-01'] }), /参数校验失败/)
  assert.equal(typeof cleanup, 'function')
  cleanup()
})

test('工具注册失败时回收已注册项且不影响其他能力', () => {
  let disposed = 0
  const query = { search: async () => ({}), getSummary: async () => ({}) }
  registerLibraryTools({
    tools: {
      register: definition => {
        if (definition.name === 'library_get_summary') throw new Error('unsupported')
        return () => { disposed++ }
      },
    },
  }, query)
  assert.equal(disposed, 1)
})

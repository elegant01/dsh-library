import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = await mkdtemp(join(tmpdir(), 'dsh-library-config-'))
process.env.DSH_LIBRARY_ROOT = root
const config = await import('../.test-build/config.js')
const { META_DIR } = await import('../.test-build/store.js')

beforeEach(async () => {
  await rm(root, { recursive: true, force: true })
  await mkdir(root, { recursive: true })
})
after(async () => { await rm(root, { recursive: true, force: true }) })

test('内容规则按列表顺序匹配，未命中回退 inbox', async () => {
  await config.saveConfig({ rules: [
    { namePattern: '*.md', contentContains: '周报', dir: 'reports/weekly' },
    { namePattern: '*.md', dir: 'markdown' },
  ] })
  assert.equal(await config.resolvePlacementDir({ name: 'a.md', contentSample: '本周周报' }), 'reports/weekly')
  assert.equal(await config.resolvePlacementDir({ name: 'a.md', contentSample: '普通文档' }), 'markdown')
  assert.equal(await config.resolvePlacementDir({ name: 'a.bin' }), 'inbox')
})

test('新版规则中的多个条件为且关系', async () => {
  await config.saveConfig({ rules: [{ session: 'abc', ws: 'project', dir: 'both' }] })
  assert.equal(await config.resolvePlacementDir({ sessionId: 'abc-1', wsName: 'other' }), 'inbox')
  assert.equal(await config.resolvePlacementDir({ sessionId: 'abc-1', wsName: 'project' }), 'both')
})

test('旧版会话和工作区双条件保持原来的或关系与优先级', async () => {
  await mkdir(META_DIR, { recursive: true })
  await writeFile(join(META_DIR, 'config.json'), JSON.stringify({
    placement: { rules: [
      { ws: 'legacy', session: 'abc', dir: 'legacy-dual' },
      { ws: 'other', dir: 'workspace' },
    ] },
  }))
  assert.equal(await config.resolvePlacementDir({ sessionId: 'abc-1', wsName: 'none' }), 'legacy-dual')
  assert.equal(await config.resolvePlacementDir({ sessionId: 'none', wsName: 'legacy' }), 'legacy-dual')
  await writeFile(join(META_DIR, 'config.json'), JSON.stringify({
    placement: { rules: [
      { ws: 'legacy', dir: 'workspace-first' },
      { session: 'abc', dir: 'session-second' },
    ] },
  }))
  assert.equal(await config.resolvePlacementDir({ sessionId: 'abc-1', wsName: 'legacy' }), 'session-second')
})

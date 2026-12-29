import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = await mkdtemp(join(tmpdir(), 'dsh-library-query-'))
process.env.DSH_LIBRARY_ROOT = root
const { createLibraryQueryService } = await import('../.test-build/query.js')
const service = createLibraryQueryService()

before(async () => {
  await mkdir(join(root, 'reports'), { recursive: true })
  await mkdir(join(root, '.dsh-library'), { recursive: true })
  await writeFile(join(root, 'reports', '周报.md'), '# 本周\n\n正文\n## 下周\n')
  await writeFile(join(root, 'reports', '数据.json'), '{"ok":true}')
  await writeFile(join(root, 'root.txt'), '根目录')
  await writeFile(join(root, '.dsh-library', 'secret.json'), '{}')
})
after(async () => { await rm(root, { recursive: true, force: true }) })

test('按目录和文件名查询并稳定分页', async () => {
  const first = await service.search({ dir: 'reports', namePattern: '*.md', limit: 1 })
  assert.deepEqual(first.items.map(item => item.path), ['reports/周报.md'])
  const all = await service.search({ limit: 1 })
  assert.equal(all.items.length, 1)
  assert.ok(all.nextCursor)
  const second = await service.search({ limit: 1, cursor: all.nextCursor })
  assert.notEqual(second.items[0].path, all.items[0].path)
  assert.ok(!all.items.some(item => item.path.includes('.dsh-library')))
})

test('Markdown 摘要只返回头部与大纲', async () => {
  const summary = await service.getSummary('reports/周报.md', { headLines: 2 })
  assert.match(summary.head, /# 本周/)
  assert.deepEqual(summary.outline.map(item => item.text), ['本周', '下周'])
  assert.ok(!summary.head.includes('下周'))
})

test('路径越界和元数据目录被拒绝', async () => {
  await assert.rejects(() => service.getSummary('../outside'), /非法/)
  await assert.rejects(() => service.getSummary('/etc/passwd'), /非法/)
  await assert.rejects(() => service.getSummary('reports/../.dsh-library/secret.json'), /非法/)
  await assert.rejects(() => service.search({ dir: '.dsh-library' }), /元数据/)
})

test('符号链接不能把查询带到库外', async t => {
  const outside = await mkdtemp(join(tmpdir(), 'dsh-library-outside-'))
  await writeFile(join(outside, 'secret.md'), '库外秘密')
  try {
    try {
      await symlink(outside, join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      if (error.code === 'EPERM') { t.skip('当前 Windows 不允许创建测试链接'); return }
      throw error
    }
    await assert.rejects(() => service.search({ dir: 'link' }), /越出|范围/)
    await assert.rejects(() => service.getSummary('link/secret.md'), /越出|范围/)
  } finally {
    await rm(outside, { recursive: true, force: true })
    await rm(join(root, 'link'), { recursive: true, force: true })
  }
})

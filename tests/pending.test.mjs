import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = await mkdtemp(join(tmpdir(), 'dsh-library-pending-'))
process.env.DSH_LIBRARY_ROOT = root
const pending = await import('../.test-build/pending.js')
const { PENDING_DIR } = await import('../.test-build/store.js')

beforeEach(async () => {
  await rm(root, { recursive: true, force: true })
  await mkdir(root, { recursive: true })
})
after(async () => { await rm(root, { recursive: true, force: true }) })

async function createChange(sessionId = 'session-a') {
  const targetPath = join(root, 'a.md')
  const baseContent = '第一行\n旧内容\n'
  await writeFile(targetPath, baseContent)
  return pending.enqueue({
    sessionId,
    tool: 'edit',
    targetPath,
    summary: '替换内容',
    baseHash: (await import('node:crypto')).createHash('sha256').update(baseContent).digest('hex'),
    baseContent,
    candidateContent: '第一行\n新内容\n',
  })
}

test('接受时写入完整候选并持久化状态', async () => {
  const change = await createChange()
  const result = await pending.resolvePending(change.id, 'accept')
  assert.equal(result.kind, 'ok')
  assert.equal(await readFile(join(root, 'a.md'), 'utf8'), '第一行\n新内容\n')
  assert.deepEqual(await pending.listPending(), [])
})

test('接受中崩溃后按候选 hash 自动完成归档', async () => {
  const change = await createChange()
  await writeFile(join(root, 'a.md'), change.candidateContent)
  const file = join(PENDING_DIR, `${change.createdAt.replace(/[:.]/g, '-')}-${change.id.slice(0, 8)}.json`)
  await writeFile(file, JSON.stringify({
    ...change,
    status: 'accepting',
    acceptingAt: new Date(Date.now() - 60000).toISOString(),
    resolvedAt: new Date().toISOString(),
  }))
  assert.deepEqual(await pending.listPending(), [])
  const files = await readdir(PENDING_DIR)
  assert.ok(files.some(name => name.endsWith('.json.resolved')))
})

test('原文变化后拒绝旧候选覆盖', async () => {
  const change = await createChange()
  await writeFile(join(root, 'a.md'), '用户刚写的新内容\n')
  const result = await pending.resolvePending(change.id, 'accept')
  assert.equal(result.kind, 'conflict')
  assert.equal(await readFile(join(root, 'a.md'), 'utf8'), '用户刚写的新内容\n')
  assert.equal((await pending.listPending())[0].status, 'conflicted')
})

test('拒绝反馈按会话隔离且送达后不再重复', async () => {
  const a = await createChange('session-a')
  await pending.resolvePending(a.id, 'reject', '不要删除原结论')
  const other = await createChange('session-b')
  await pending.resolvePending(other.id, 'reject', '另一会话的理由')
  const first = await pending.rejectionFeedback('session-a')
  assert.equal(first.length, 1)
  assert.equal(first[0].reason, '不要删除原结论')
  await pending.markFeedbackDelivered('session-a', [a.id])
  assert.deepEqual(await pending.rejectionFeedback('session-a'), [])
  assert.equal((await pending.rejectionFeedback('session-b')).length, 1)
})

test('旧队列记录保留为冲突留档，不猜测基准后接受', async () => {
  const targetPath = join(root, 'legacy.md')
  await writeFile(targetPath, '用户当前内容')
  await mkdir(PENDING_DIR, { recursive: true })
  const createdAt = new Date().toISOString()
  const id = '12345678-0000-0000-0000-000000000000'
  const name = `${createdAt.replace(/[:.]/g, '-')}-${id.slice(0, 8)}.json`
  await writeFile(join(PENDING_DIR, name), JSON.stringify({
    id, createdAt, tool: 'edit', targetPath, summary: '旧记录', content: '替换片段',
  }))
  const items = await pending.listPending()
  assert.equal(items[0].status, 'conflicted')
  assert.equal(items[0].baseContent, '')
  assert.equal((await pending.resolvePending(id, 'accept')).kind, 'conflict')
  assert.equal(await readFile(targetPath, 'utf8'), '用户当前内容')
})

test('库外或元数据目标不能通过 pending 写入', async () => {
  const outside = root + '-outside.md'
  await writeFile(outside, '库外原文')
  try {
    const createdAt = new Date().toISOString()
    const id = '87654321-0000-0000-0000-000000000000'
    const baseContent = '库外原文'
    await mkdir(PENDING_DIR, { recursive: true })
    const name = `${createdAt.replace(/[:.]/g, '-')}-${id.slice(0, 8)}.json`
    await writeFile(join(PENDING_DIR, name), JSON.stringify({
      schemaVersion: 1, id, createdAt, sessionId: 's', tool: 'write', targetPath: outside,
      summary: '恶意记录', baseContent, baseHash: (await import('node:crypto')).createHash('sha256').update(baseContent).digest('hex'),
      candidateContent: '被覆盖', status: 'pending',
    }))
    assert.equal((await pending.listPending())[0].status, 'conflicted')
    assert.equal((await pending.resolvePending(id, 'accept')).kind, 'conflict')
    assert.equal(await readFile(outside, 'utf8'), '库外原文')
  } finally {
    await rm(outside, { force: true })
  }
})

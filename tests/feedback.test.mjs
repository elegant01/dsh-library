import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

const root = await mkdtemp(join(tmpdir(), 'dsh-library-feedback-'))
process.env.DSH_LIBRARY_ROOT = root
const { enqueue, resolvePending, rejectionFeedback } = await import('../.test-build/pending.js')
const { appendRejectionFeedback, completeRejectionFeedback } = await import('../.test-build/feedback.js')

beforeEach(async () => {
  await rm(root, { recursive: true, force: true })
  await mkdir(root, { recursive: true })
})
after(async () => { await rm(root, { recursive: true, force: true }) })

async function rejectOne() {
  const targetPath = join(root, 'note.md')
  const baseContent = '旧文'
  await writeFile(targetPath, baseContent)
  const change = await enqueue({
    sessionId: 'session-a', tool: 'write', targetPath, summary: '候选', baseContent,
    baseHash: createHash('sha256').update(baseContent).digest('hex'), candidateContent: '候选全文',
  })
  await resolvePending(change.id, 'reject', '保留原文')
  return targetPath
}

test('拒绝理由进入成功工具结果，最终结果到达后才标记送达', async () => {
  const targetPath = await rejectOne()
  const exec = { name: 'read', arguments: { path: targetPath }, agent: { id: 'session-a' } }
  const accepted = await appendRejectionFeedback(exec,
    { isError: false, content: [{ type: 'text', text: '原结果' }] }, { kind: 'accept' })
  assert.equal(accepted.kind, 'accept')
  assert.equal(accepted.content.length, 2)
  assert.match(accepted.content[1].text, /保留原文/)
  assert.equal((await rejectionFeedback('session-a')).length, 1)
  await completeRejectionFeedback(exec, { isError: false, content: accepted.content })
  assert.deepEqual(await rejectionFeedback('session-a'), [])
})

test('PTC 查询工具通过 canonical value 收到拒绝反馈', async () => {
  const targetPath = await rejectOne()
  const exec = { name: 'library_search', arguments: { dir: '' }, agent: { id: 'session-a' } }
  const accepted = await appendRejectionFeedback(exec,
    { isError: false, value: { items: [] }, content: [] }, { kind: 'accept' })
  assert.equal(accepted.value.rejectionFeedback[0].reason, '保留原文')
  await completeRejectionFeedback(exec, { isError: false, value: accepted.value })
  assert.deepEqual(await rejectionFeedback('session-a'), [])
  assert.ok(targetPath)
})

test('其他会话和 value 替换结果不附带反馈', async () => {
  const targetPath = await rejectOne()
  const other = { name: 'read', arguments: { path: targetPath }, agent: { id: 'session-b' } }
  const untouched = { kind: 'accept' }
  assert.equal(await appendRejectionFeedback(other, { isError: false }, untouched), untouched)
  const exec = { name: 'read', arguments: { path: targetPath }, agent: { id: 'session-a' } }
  const replacement = { kind: 'accept', value: { ok: true } }
  assert.equal(await appendRejectionFeedback(exec, { isError: false }, replacement), replacement)
})

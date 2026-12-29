import { createHash, randomUUID } from 'node:crypto'
import { join, relative, dirname, basename } from 'node:path'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { LIBRARY_ROOT, PENDING_DIR } from './store.js'
import { readUtf8File } from './candidate.js'
import { realLibraryPath } from './paths.js'

export type PendingStatus = 'pending' | 'accepting' | 'accepted' | 'rejected' | 'conflicted'

export interface PendingChange {
  schemaVersion: 1
  id: string
  sessionId: string
  createdAt: string
  tool: string
  targetPath: string
  summary: string
  baseHash: string
  baseContent: string
  candidateContent: string
  status: PendingStatus
  rejectReason?: string
  resolvedAt?: string
  feedbackDeliveredAt?: string
  acceptingAt?: string
}

interface StoredPending extends Partial<PendingChange> {
  content?: string
}

export type PendingInput = Pick<
  PendingChange,
  'sessionId' | 'tool' | 'targetPath' | 'summary' | 'baseHash' | 'baseContent' | 'candidateContent'
>

export type ResolveResult =
  | { kind: 'ok'; change: PendingChange }
  | { kind: 'not-found' }
  | { kind: 'conflict'; change: PendingChange }
  | { kind: 'busy'; change: PendingChange }

function hashOf(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function pendingFile(change: Pick<PendingChange, 'createdAt' | 'id'>): string {
  const timestamp = change.createdAt.replace(/[^0-9A-Za-z_-]/g, '-')
  const id = change.id.replace(/[^0-9A-Za-z-]/g, '').slice(0, 8)
  return join(PENDING_DIR, `${timestamp}-${id}.json`)
}

function normalize(stored: StoredPending): PendingChange {
  const candidate = stored.candidateContent ?? stored.content ?? ''
  return {
    schemaVersion: 1,
    id: String(stored.id ?? ''),
    sessionId: stored.sessionId && stored.sessionId !== '未知会话' ? stored.sessionId : '',
    createdAt: String(stored.createdAt ?? ''),
    tool: String(stored.tool ?? ''),
    targetPath: String(stored.targetPath ?? ''),
    summary: String(stored.summary ?? ''),
    baseHash: String(stored.baseHash ?? ''),
    baseContent: String(stored.baseContent ?? ''),
    candidateContent: candidate,
    status: stored.status ?? 'pending',
    ...(stored.rejectReason ? { rejectReason: stored.rejectReason } : {}),
    ...(stored.resolvedAt ? { resolvedAt: stored.resolvedAt } : {}),
    ...(stored.feedbackDeliveredAt ? { feedbackDeliveredAt: stored.feedbackDeliveredAt } : {}),
    ...(stored.acceptingAt ? { acceptingAt: stored.acceptingAt } : {}),
  }
}

async function saveRecord(file: string, change: PendingChange): Promise<void> {
  await writeFile(file, JSON.stringify(change, null, 2), 'utf8')
}

async function migrateLegacy(change: PendingChange, stored: StoredPending, file: string): Promise<PendingChange> {
  if (stored.schemaVersion === 1 && stored.status === 'conflicted' && !stored.baseHash) return change
  if (stored.schemaVersion === 1 && typeof stored.candidateContent === 'string' && stored.baseHash) {
    try {
      await realLibraryPath(change.targetPath)
      return change
    } catch {
      // 落入下面的冲突留档，禁止写出库根。
    }
  }
  const conflicted = { ...change, status: 'conflicted' as const }
  await saveRecord(file, conflicted)
  return conflicted
}

const ACCEPTING_RECOVERY_MS = 30_000

async function recoverAccepting(change: PendingChange, file: string): Promise<PendingChange | null> {
  if (change.status !== 'accepting') return change
  const started = Date.parse(change.acceptingAt ?? '')
  if (Number.isFinite(started) && Date.now() - started < ACCEPTING_RECOVERY_MS) return change
  let matches = false
  try {
    const targetReal = await realLibraryPath(change.targetPath)
    const current = await readUtf8File(targetReal)
    matches = hashOf(current) === hashOf(change.candidateContent)
  } catch {
    matches = false
  }
  if (matches) {
    const accepted: PendingChange = { ...change, status: 'accepted', resolvedAt: change.resolvedAt ?? new Date().toISOString() }
    delete accepted.acceptingAt
    await saveRecord(file, accepted)
    await rename(file, file + '.resolved')
    return null
  }
  const conflicted: PendingChange = { ...change, status: 'conflicted' }
  delete conflicted.acceptingAt
  await saveRecord(file, conflicted)
  return conflicted
}

async function replaceCandidate(change: PendingChange, targetReal: string): Promise<boolean> {
  let current = await readUtf8File(targetReal)
  if (hashOf(current) !== change.baseHash) return false
  const temp = join(dirname(targetReal), `.${basename(targetReal)}.dsh-library-${randomUUID()}.tmp`)
  try {
    await writeFile(temp, change.candidateContent, { encoding: 'utf8', flag: 'wx' })
    current = await readUtf8File(targetReal)
    if (hashOf(current) !== change.baseHash) return false
    await rename(temp, targetReal)
    return true
  } finally {
    await unlink(temp).catch(() => {})
  }
}

export async function enqueue(input: PendingInput): Promise<PendingChange> {
  await realLibraryPath(input.targetPath)
  await mkdir(PENDING_DIR, { recursive: true })
  const change: PendingChange = {
    schemaVersion: 1,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    status: 'pending',
    ...input,
  }
  await saveRecord(pendingFile(change), change)
  return change
}

export async function listPending(): Promise<PendingChange[]> {
  await mkdir(PENDING_DIR, { recursive: true })
  const files = (await readdir(PENDING_DIR)).filter(file => file.endsWith('.json')).sort()
  const changes: PendingChange[] = []
  for (const name of files) {
    const file = join(PENDING_DIR, name)
    try {
      const stored = JSON.parse(await readFile(file, 'utf8')) as StoredPending
      const recovered = await recoverAccepting(normalize(stored), file)
      if (!recovered) continue
      const change = await migrateLegacy(recovered, stored, file)
      if (change.id && (change.status === 'pending' || change.status === 'accepting' || change.status === 'conflicted')) changes.push(change)
    } catch {
      // 单条损坏不影响其他待确认记录。
    }
  }
  return changes
}

async function findPending(id: string): Promise<{ change: PendingChange; file: string } | null> {
  const all = await listPending()
  const found = all.find(change => change.id === id || change.id.startsWith(id))
  return found ? { change: found, file: pendingFile(found) } : null
}

export async function resolvePending(
  id: string,
  action: 'accept' | 'reject',
  reason = '',
): Promise<ResolveResult> {
  const found = await findPending(id)
  if (!found) return { kind: 'not-found' }
  const { change, file } = found
  const resolvedAt = new Date().toISOString()
  if (change.status === 'accepting') return { kind: 'busy', change }
  if (action === 'reject') {
    const rejected: PendingChange = {
      ...change,
      status: 'rejected',
      rejectReason: reason.trim() || '用户拒绝，未填写理由',
      resolvedAt,
    }
    await saveRecord(file, rejected)
    await rename(file, file + '.rejected')
    return { kind: 'ok', change: rejected }
  }
  if (change.status === 'conflicted') return { kind: 'conflict', change }
  let targetReal: string
  try {
    targetReal = await realLibraryPath(change.targetPath)
  } catch {
    const conflicted = { ...change, status: 'conflicted' as const }
    await saveRecord(file, conflicted)
    return { kind: 'conflict', change: conflicted }
  }
  if (!change.baseHash) {
    const conflicted = { ...change, status: 'conflicted' as const }
    await saveRecord(file, conflicted)
    return { kind: 'conflict', change: conflicted }
  }
  const accepting: PendingChange = { ...change, status: 'accepting', acceptingAt: resolvedAt, resolvedAt }
  await saveRecord(file, accepting)
  let replaced = false
  try {
    replaced = await replaceCandidate(accepting, targetReal)
  } catch {
    replaced = false
  }
  if (!replaced) {
    const conflicted: PendingChange = { ...accepting, status: 'conflicted' }
    delete conflicted.acceptingAt
    await saveRecord(file, conflicted)
    return { kind: 'conflict', change: conflicted }
  }
  const accepted: PendingChange = { ...accepting, status: 'accepted' }
  delete accepted.acceptingAt
  await saveRecord(file, accepted)
  await rename(file, file + '.resolved')
  return { kind: 'ok', change: accepted }
}

export interface RejectionFeedback {
  id: string
  path: string
  reason: string
  resolvedAt: string
}

export async function rejectionFeedback(sessionId: string): Promise<RejectionFeedback[]> {
  if (!sessionId || sessionId === '未知会话') return []
  await mkdir(PENDING_DIR, { recursive: true })
  const files = (await readdir(PENDING_DIR)).filter(file => file.endsWith('.json.rejected')).sort()
  const feedback: RejectionFeedback[] = []
  for (const name of files) {
    try {
      const change = normalize(JSON.parse(await readFile(join(PENDING_DIR, name), 'utf8')) as StoredPending)
      if (change.sessionId !== sessionId || change.feedbackDeliveredAt || !change.resolvedAt) continue
      feedback.push({
        id: change.id,
        path: relative(LIBRARY_ROOT, change.targetPath).replaceAll('\\', '/'),
        reason: change.rejectReason || '用户拒绝，未填写理由',
        resolvedAt: change.resolvedAt,
      })
    } catch {
      // 跳过无法读取的留档。
    }
  }
  return feedback
}

export async function markFeedbackDelivered(sessionId: string, ids: string[]): Promise<void> {
  if (!ids.length) return
  const wanted = new Set(ids)
  const files = (await readdir(PENDING_DIR)).filter(file => file.endsWith('.json.rejected'))
  for (const name of files) {
    const file = join(PENDING_DIR, name)
    try {
      const change = normalize(JSON.parse(await readFile(file, 'utf8')) as StoredPending)
      if (change.sessionId !== sessionId || !wanted.has(change.id)) continue
      await saveRecord(file, { ...change, feedbackDeliveredAt: new Date().toISOString() })
    } catch {
      // 下轮仍可重试未标记的记录。
    }
  }
}

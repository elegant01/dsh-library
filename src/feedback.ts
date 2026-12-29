import { markFeedbackDelivered, rejectionFeedback } from './pending.js'
import { isInsideLibrary } from './store.js'
import { sessionIdOf } from './artifacts.js'

interface Execution {
  name: string
  arguments: unknown
  agent?: unknown
}

interface Delivery {
  sessionId: string
  ids: string[]
  text: string
  canonical: boolean
}

const deliveries = new WeakMap<object, Delivery>()

function failed(result: unknown): boolean {
  return !!result && typeof result === 'object' &&
    (('isError' in result && result.isError === true) || 'error' in result)
}

function toolPath(args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const record = args as Record<string, unknown>
  for (const key of ['path', 'file_path', 'filePath', 'target', 'targetPath', 'filename']) {
    if (typeof record[key] === 'string') return record[key]
  }
  return ''
}

export async function appendRejectionFeedback(
  exec: Execution,
  result: unknown,
  accepted: unknown,
): Promise<unknown> {
  if (!accepted || typeof accepted !== 'object' || (accepted as { kind?: string }).kind !== 'accept') return accepted
  if (Object.hasOwn(accepted, 'value') || failed(result)) return accepted
  const libraryTool = exec.name === 'library_search' || exec.name === 'library_get_summary'
  const target = toolPath(exec.arguments)
  if (!libraryTool && (!target || !isInsideLibrary(target))) return accepted
  const sessionId = sessionIdOf(exec.agent)
  const feedback = await rejectionFeedback(sessionId)
  if (!feedback.length) return accepted
  const text = '资料库待确认反馈：用户此前拒绝了以下修改。后续提交前请考虑拒绝理由，避免重复同类修改。\n' + feedback.map(item =>
    `- ${item.path}（${item.id.slice(0, 8)}）：${item.reason}`).join('\n')
  const original = accepted as { content?: unknown }
  if (libraryTool) {
    const value = (result as { value?: unknown }).value
    if (!value || typeof value !== 'object' || Array.isArray(value)) return accepted
    deliveries.set(exec, { sessionId, ids: feedback.map(item => item.id), text, canonical: true })
    const { content: _content, ...decision } = original
    return { ...decision, kind: 'accept', value: { ...value, rejectionFeedback: feedback } }
  }
  const source = result as { content?: unknown }
  const content = Array.isArray(original.content) ? original.content : Array.isArray(source.content) ? source.content : []
  deliveries.set(exec, { sessionId, ids: feedback.map(item => item.id), text, canonical: false })
  return { ...original, kind: 'accept', content: [...content, { type: 'text', text }] }
}

export async function completeRejectionFeedback(
  exec: object,
  result: {
    isError?: boolean
    content?: Array<{ type?: string; text?: string }>
    value?: { rejectionFeedback?: Array<{ id?: string }> }
  },
): Promise<void> {
  const delivery = deliveries.get(exec)
  if (!delivery || result.isError) return
  const delivered = delivery.canonical
    ? delivery.ids.every(id => result.value?.rejectionFeedback?.some(item => item.id === id))
    : result.content?.some(block => block.type === 'text' && block.text === delivery.text)
  if (!delivered) return
  deliveries.delete(exec)
  await markFeedbackDelivered(delivery.sessionId, delivery.ids)
}

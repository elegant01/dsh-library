import { cleanDir, resolveRulePlacement } from './config.js'

export interface PluginEffectContext {
  effect(fn: () => void | (() => void)): unknown
}

export interface FileContext {
  sourcePath: string
  name: string
  sessionId?: string
  workspace?: string
  mimeType?: string
  contentSample?: string
}

export interface LibraryClassifier {
  name: string
  priority: number
  classify(file: FileContext): Promise<string | null>
}

interface Entry {
  classifier: LibraryClassifier
  sequence: number
}

const CLASSIFIER_TIMEOUT_MS = 2000
const entries: Entry[] = []
let sequence = 0

function register(owner: PluginEffectContext, classifier: LibraryClassifier): () => void {
  if (!classifier || typeof classifier.name !== 'string' || !classifier.name.trim()) throw new Error('分类器名称不能为空')
  if (!Number.isFinite(classifier.priority) || typeof classifier.classify !== 'function') throw new Error('分类器定义无效')
  const entry: Entry = { classifier, sequence: ++sequence }
  entries.push(entry)
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    const index = entries.indexOf(entry)
    if (index >= 0) entries.splice(index, 1)
  }
  owner.effect(() => dispose)
  return dispose
}

async function invoke(classifier: LibraryClassifier, file: FileContext): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      classifier.classify(file),
      new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), CLASSIFIER_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export function createLibraryClassifyService() {
  return { register }
}

export async function resolvePlacement(file: FileContext): Promise<string> {
  const builtIn: Entry = {
    sequence: 0,
    classifier: {
      name: 'dsh-library.rules',
      priority: 100,
      classify: async context => resolveRulePlacement({
        sessionId: context.sessionId,
        wsName: context.workspace,
        name: context.name,
        mimeType: context.mimeType,
        contentSample: context.contentSample,
      }),
    },
  }
  const ordered = [builtIn, ...entries].sort((a, b) =>
    a.classifier.priority - b.classifier.priority || a.sequence - b.sequence)
  for (const entry of ordered) {
    try {
      const target = await invoke(entry.classifier, file)
      if (target === null) continue
      const dir = cleanDir(target)
      if (dir) return dir
    } catch {
      // 单个分类器失败，继续后续规则。
    }
  }
  return 'inbox'
}

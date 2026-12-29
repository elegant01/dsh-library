import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { META_DIR } from './store.js'

export interface PlacementRule {
  ws?: string
  session?: string
  namePattern?: string
  mimeType?: string
  contentContains?: string
  dir: string
}

export interface DeskConfig {
  placement: { version: 2; rules: PlacementRule[] }
  pinRetentionDays: number
}

export interface PlacementContext {
  sessionId?: string
  wsName?: string
  name?: string
  mimeType?: string
  contentSample?: string
}

export const DEFAULT_PIN_RETENTION_DAYS = 7
const MAX_RULES = 50
const CONFIG_FILE = join(META_DIR, 'config.json')

function cleanText(input: unknown, max = 120): string {
  if (typeof input !== 'string') return ''
  return input.trim().replace(/[\u0000-\u001f]/g, '').slice(0, max)
}

export function cleanDir(input: unknown): string {
  if (typeof input !== 'string') return ''
  const norm = input.replaceAll('\\', '/').trim().replace(/^\/+|\/+$/g, '')
  if (!norm) return ''
  const segs = norm.split('/')
  if (segs.some(seg => seg === '' || seg === '.' || seg === '..')) return ''
  const first = process.platform === 'win32' ? segs[0].replace(/[. ]+$/g, '').toLowerCase() : segs[0]
  if (first === '.dsh-library') return ''
  return segs.join('/')
}

function cleanDays(input: unknown): number {
  const value = typeof input === 'number' ? input : Number(input)
  if (!Number.isFinite(value)) return DEFAULT_PIN_RETENTION_DAYS
  return Math.min(365, Math.max(1, Math.round(value)))
}

function sanitizeRules(input: unknown): PlacementRule[] {
  const list = Array.isArray(input) ? input : []
  const rules: PlacementRule[] = []
  for (const item of list.slice(0, MAX_RULES)) {
    const raw = (item ?? {}) as Record<string, unknown>
    const ws = cleanText(raw.ws)
    const session = cleanText(raw.session)
    const namePattern = cleanText(raw.namePattern)
    const mimeType = cleanText(raw.mimeType)
    const contentContains = cleanText(raw.contentContains)
    const dir = cleanDir(raw.dir)
    if (!dir || (!ws && !session && !namePattern && !mimeType && !contentContains)) continue
    rules.push({
      ...(ws ? { ws } : {}),
      ...(session ? { session } : {}),
      ...(namePattern ? { namePattern } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(contentContains ? { contentContains } : {}),
      dir,
    })
  }
  return rules
}

export function sanitizeConfig(input: unknown): DeskConfig {
  const raw = (input ?? {}) as { rules?: unknown; placement?: { rules?: unknown }; pinRetentionDays?: unknown }
  return {
    placement: { version: 2, rules: sanitizeRules(Array.isArray(raw.rules) ? raw.rules : raw.placement?.rules) },
    pinRetentionDays: cleanDays(raw.pinRetentionDays),
  }
}

export async function loadConfig(): Promise<DeskConfig> {
  try {
    const stored = JSON.parse(await readFile(CONFIG_FILE, 'utf8')) as {
      placement?: { version?: number; rules?: unknown }
      pinRetentionDays?: unknown
    }
    const config = sanitizeConfig(stored)
    if (stored.placement?.version !== 2) {
      const legacy = config.placement.rules
      config.placement.rules = [
        ...legacy.filter(rule => rule.session).map(rule => ({ session: rule.session!, dir: rule.dir })),
        ...legacy.filter(rule => rule.ws).map(rule => ({ ws: rule.ws!, dir: rule.dir })),
      ]
    }
    return config
  } catch {
    return sanitizeConfig({})
  }
}

export async function saveConfig(input: unknown): Promise<DeskConfig> {
  const config = sanitizeConfig(input)
  await mkdir(META_DIR, { recursive: true })
  await writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8')
  return config
}

function globMatch(pattern: string, name: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')
  return new RegExp('^' + source + '$', 'i').test(name)
}

function mimeMatch(pattern: string, actual: string): boolean {
  if (pattern.endsWith('/*')) return actual.startsWith(pattern.slice(0, -1))
  return pattern.toLowerCase() === actual.toLowerCase()
}

export function ruleMatches(rule: PlacementRule, context: PlacementContext): boolean {
  const sessionId = context.sessionId && context.sessionId !== '未知会话' ? context.sessionId : ''
  if (rule.session && (!sessionId || !sessionId.startsWith(rule.session))) return false
  if (rule.ws && rule.ws.toLowerCase() !== (context.wsName || '').toLowerCase()) return false
  if (rule.namePattern && (!context.name || !globMatch(rule.namePattern, context.name))) return false
  if (rule.mimeType && (!context.mimeType || !mimeMatch(rule.mimeType, context.mimeType))) return false
  if (rule.contentContains && !context.contentSample?.includes(rule.contentContains)) return false
  return true
}

export async function resolveRulePlacement(context: PlacementContext): Promise<string | null> {
  const config = await loadConfig()
  return config.placement.rules.find(rule => ruleMatches(rule, context))?.dir ?? null
}

export async function resolvePlacementDir(context: PlacementContext): Promise<string> {
  return await resolveRulePlacement(context) ?? 'inbox'
}

import { open, readdir, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { LIBRARY_ROOT } from './store.js'
import { libraryRelativePath, realLibraryPath } from './paths.js'

export interface LibraryFileMeta {
  path: string
  name: string
  extension: string
  size: number
  mtime: string
}

export interface LibraryQuery {
  namePattern?: string
  dir?: string
  mtimeRange?: [string, string]
  cursor?: string
  limit?: number
}

const MAX_LIMIT = 200
const MAX_SUMMARY_BYTES = 64 * 1024
const MAX_OUTLINE_BYTES = 1024 * 1024

function globRegex(pattern: string): RegExp {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')
  return new RegExp('^' + source + '$', 'i')
}

async function walk(root: string, rel: string, out: LibraryFileMeta[]): Promise<void> {
  const entries = await readdir(resolve(root, '.' + sep + rel), { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === '.dsh-library' || entry.isSymbolicLink()) continue
    const childRel = rel ? rel + '/' + entry.name : entry.name
    if (entry.isDirectory()) await walk(root, childRel, out)
    else if (entry.isFile()) {
      const info = await stat(resolve(root, '.' + sep + childRel))
      out.push({
        path: childRel,
        name: entry.name,
        extension: extname(entry.name).toLowerCase(),
        size: info.size,
        mtime: info.mtime.toISOString(),
      })
    }
  }
}

function summaryText(buffer: Buffer, path: string, headLines: number, complete: boolean) {
  let text = ''
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return { path, head: '', size: buffer.length, truncated: complete }
  }
  const lines = text.split(/\r?\n/)
  const headText = lines.slice(0, headLines).join('\n')
  const headBuffer = Buffer.from(headText, 'utf8')
  const head = new TextDecoder().decode(headBuffer.subarray(0, MAX_SUMMARY_BYTES))
  const outline = extname(path).toLowerCase() === '.md'
    ? lines.flatMap((line, index) => {
        const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
        return match ? [{ level: match[1].length, text: match[2], line: index + 1 }] : []
      })
    : undefined
  return {
    path,
    head,
    ...(outline ? { outline } : {}),
    size: buffer.length,
    truncated: !complete || lines.length > headLines || headBuffer.length > MAX_SUMMARY_BYTES,
  }
}

export function createLibraryQueryService() {
  return {
    async search(query: LibraryQuery = {}) {
      const start = libraryRelativePath(query.dir ?? '', true)
      const startReal = await realLibraryPath(start.abs, true)
      const startStat = await stat(startReal)
      if (!startStat.isDirectory()) throw new Error('查询目录不存在或不是目录')
      const matcher = query.namePattern ? globRegex(query.namePattern) : null
      const range = query.mtimeRange
      const from = range ? Date.parse(range[0]) : Number.NaN
      const to = range ? Date.parse(range[1]) : Number.NaN
      if (range && (!Number.isFinite(from) || !Number.isFinite(to) || from > to)) throw new Error('修改时间范围无效')
      const all: LibraryFileMeta[] = []
      await walk(LIBRARY_ROOT, start.rel, all)
      const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(query.limit ?? 50)))
      const items = all
        .filter(item => !matcher || matcher.test(item.name))
        .filter(item => !range || (Date.parse(item.mtime) >= from && Date.parse(item.mtime) <= to))
        .sort((a, b) => a.path.localeCompare(b.path))
      const offset = query.cursor ? items.findIndex(item => item.path === query.cursor) + 1 : 0
      const page = items.slice(Math.max(0, offset), Math.max(0, offset) + limit)
      const nextCursor = offset + limit < items.length && page.length ? page[page.length - 1].path : undefined
      return { items: page, ...(nextCursor ? { nextCursor } : {}) }
    },

    async getSummary(path: string, options: { headLines?: number } = {}) {
      const target = libraryRelativePath(path)
      const targetReal = await realLibraryPath(target.abs)
      const info = await stat(targetReal)
      if (!info.isFile()) throw new Error('目标不是文件')
      const headLines = Math.min(200, Math.max(1, Math.floor(options.headLines ?? 40)))
      const handle = await open(targetReal, 'r')
      try {
        const length = Math.min(info.size, MAX_OUTLINE_BYTES)
        const buffer = Buffer.alloc(length)
        await handle.read(buffer, 0, length, 0)
        const result = summaryText(buffer, target.rel, headLines, info.size <= MAX_OUTLINE_BYTES)
        return { ...result, size: info.size }
      } finally {
        await handle.close()
      }
    },
  }
}

export type LibraryQueryService = ReturnType<typeof createLibraryQueryService>

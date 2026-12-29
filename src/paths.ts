import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { LIBRARY_ROOT } from './store.js'

function inside(root: string, target: string, allowRoot: boolean): boolean {
  const rel = relative(resolve(root), resolve(target))
  if (!rel) return allowRoot
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

function normalizedSegment(value: string): string {
  return process.platform === 'win32' ? value.replace(/[. ]+$/g, '').toLowerCase() : value
}

function metadataPath(root: string, target: string): boolean {
  const first = relative(resolve(root), resolve(target)).split(sep)[0]
  return normalizedSegment(first) === normalizedSegment('.dsh-library')
}

export function libraryRelativePath(input: string, allowRoot = false): { abs: string; rel: string } {
  if (typeof input !== 'string' || input.includes('\0') || /^([A-Za-z]:[\\/]|\\\\|\/)/.test(input)) {
    throw new Error('非法库内路径')
  }
  const rel = input.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/g, '')
  if (!rel && !allowRoot) throw new Error('非法库内路径')
  if (rel.split('/').some(segment => segment === '.' || segment === '..' || (process.platform === 'win32' && /[. ]$/.test(segment)))) {
    throw new Error('非法库内路径')
  }
  const abs = resolve(LIBRARY_ROOT, '.' + sep + rel)
  if (!inside(LIBRARY_ROOT, abs, allowRoot) || metadataPath(LIBRARY_ROOT, abs)) throw new Error('不能访问插件元数据')
  return { abs, rel }
}

export async function resolveRealPath(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    let ancestor = resolve(path)
    const missing: string[] = []
    for (;;) {
      try {
        const real = await realpath(ancestor)
        return join(real, ...missing)
      } catch {
        const parent = dirname(ancestor)
        if (parent === ancestor) throw new Error('目标路径不存在')
        missing.unshift(ancestor.slice(parent.length + 1))
        ancestor = parent
      }
    }
  }
}

export async function libraryRealLocation(path: string): Promise<{ real: string; inside: boolean; metadata: boolean }> {
  const rootReal = await realpath(LIBRARY_ROOT)
  const real = await resolveRealPath(path)
  return {
    real,
    inside: inside(rootReal, real, false),
    metadata: metadataPath(rootReal, real),
  }
}

export async function realLibraryPath(path: string, allowRoot = false): Promise<string> {
  const rootReal = await realpath(LIBRARY_ROOT)
  const real = await resolveRealPath(path)
  if (!inside(rootReal, real, allowRoot) || metadataPath(rootReal, real)) throw new Error('真实路径越出资料库范围')
  if (!allowRoot && resolve(real) === resolve(rootReal)) throw new Error('目标必须是库内文件')
  return real
}

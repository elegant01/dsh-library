/**
 * 最小 xlsx 读取器：只依赖 node:zlib 解 zip，不引第三方包。
 * 输出供资料库抽屉按宿主预览的样子渲染：值 + 对齐 + 列宽/行高 + 合并单元格。
 */
import { inflateRawSync } from 'node:zlib'

export type CellAlign = 'l' | 'c' | 'r'

export interface SheetCell {
  v: string
  a?: CellAlign
}

export interface SheetMerge {
  r: number
  c: number
  rs: number
  cs: number
}

export interface SheetTable {
  name: string
  rows: Array<Array<SheetCell | string>>
  rowCount: number
  colCount: number
  cols?: number[]
  heights?: number[]
  merges?: SheetMerge[]
}

export interface SheetBook {
  sheets: SheetTable[]
  truncated: boolean
}

const MAX_ROWS = 500
const MAX_COLS = 80
const MAX_CELLS = 40000

/** 读取 zip 中央目录，返回 文件名 → 解压后字节。 */
function readZip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1
  const stop = Math.max(0, buf.length - 66000)
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx：缺少 zip 目录')
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, Buffer>()
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break
    const method = buf.readUInt16LE(off + 10)
    const csize = buf.readUInt32LE(off + 20)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen)
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const start = localOff + 30 + lNameLen + lExtraLen
    const raw = buf.subarray(start, start + csize)
    if (method === 0) out.set(name, raw)
    else if (method === 8) out.set(name, inflateRawSync(raw))
    // 其它压缩方式在 xlsx 里不该出现，跳过该项
    off += 46 + nameLen + extraLen + commentLen
  }
  return out
}

function safeCodePoint(code: number): string {
  try { return String.fromCodePoint(code) } catch { return '' }
}

function decodeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp('\\b' + name + '="([^"]*)"').exec(tag)
  return m ? decodeXml(m[1]) : undefined
}

/** 把一段 XML 里所有同名标签的纯文本拼起来（富文本 run 会被合并）。 */
function textOf(xml: string, tag: string): string {
  let out = ''
  const re = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>', 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) out += decodeXml(m[1].replace(/<[^>]+>/g, ''))
  return out
}

interface CellStyle {
  date: boolean
  align?: CellAlign
}

/** 样式表：单元格样式下标 → 日期标记与显式水平对齐。 */
function cellStyles(zip: Map<string, Buffer>): CellStyle[] {
  const raw = zip.get('xl/styles.xml')
  if (!raw) return []
  const xml = raw.toString('utf8')
  const custom = new Map<number, string>()
  const fmtRe = /<numFmt\b[^>]*>/g
  let m: RegExpExecArray | null
  while ((m = fmtRe.exec(xml))) {
    const id = Number(attr(m[0], 'numFmtId'))
    const code = attr(m[0], 'formatCode')
    if (Number.isFinite(id) && code) custom.set(id, code)
  }
  const builtinDate = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])
  const isDateCode = (code: string): boolean => {
    const bare = code.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, '')
    return /[ymdhs]/i.test(bare)
  }
  const out: CellStyle[] = []
  const section = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)
  if (!section) return out
  const xfRe = /<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g
  while ((m = xfRe.exec(section[1]))) {
    const id = Number(attr('<xf ' + m[1] + '>', 'numFmtId') || '0')
    const code = custom.get(id)
    let align: CellAlign | undefined
    const inner = m[2] || ''
    const am = /<alignment\b[^>]*>/.exec(inner)
    if (am) {
      const h = attr(am[0], 'horizontal')
      if (h === 'center' || h === 'centerContinuous' || h === 'distributed') align = 'c'
      else if (h === 'right') align = 'r'
      else if (h === 'left' || h === 'justify') align = 'l'
    }
    out.push({ date: builtinDate.has(id) || (code !== undefined && isDateCode(code)), align })
  }
  return out
}

/** Excel 序列日期（1899-12-30 起）→ 可读文本；带小数时补时分。 */
function serialToText(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400000)
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return String(serial)
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  const frac = serial - Math.floor(serial)
  if (frac <= 0) return day
  return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

function colIndex(ref: string | undefined, fallback: number): number {
  if (!ref) return fallback
  const letters = /^[A-Za-z]+/.exec(ref)
  if (!letters) return fallback
  let n = 0
  for (const ch of letters[0].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function refOf(text: string): { r: number; c: number } | undefined {
  const m = /^([A-Za-z]+)(\d+)$/.exec(text.trim())
  if (!m) return undefined
  return { r: Number(m[2]) - 1, c: colIndex(m[1], 0) }
}

/** 列宽（Excel 字符宽）→ 像素，公式与宿主预览保持一致。 */
function columnPixels(width: number): number {
  return Math.floor(width < 1 ? width * 12 : width * 7 + 5)
}

function parseSheet(xml: string, shared: string[], styles: CellStyle[]): Omit<SheetTable, 'name'> & { truncated: boolean } {
  const grid = new Map<number, Map<number, SheetCell>>()
  let maxRow = 0
  let maxCol = 0
  let truncated = false
  const merges: SheetMerge[] = []
  const cols: number[] = []
  const heights: number[] = []

  const mergeRe = /<mergeCell\b[^>]*ref="([^"]+)"[^>]*\/?>/g
  let mm: RegExpExecArray | null
  while ((mm = mergeRe.exec(xml))) {
    const [from, to] = mm[1].split(':')
    const a = from ? refOf(from) : undefined
    const b = to ? refOf(to) : a
    if (!a || !b) continue
    merges.push({ r: a.r, c: a.c, rs: b.r - a.r + 1, cs: b.c - a.c + 1 })
    maxRow = Math.max(maxRow, b.r + 1)
    maxCol = Math.max(maxCol, b.c + 1)
  }

  const colRe = /<col\b[^>]*>/g
  let cm: RegExpExecArray | null
  while ((cm = colRe.exec(xml))) {
    const min = Number(attr(cm[0], 'min') || '0')
    const max = Number(attr(cm[0], 'max') || String(min))
    const width = Number(attr(cm[0], 'width') || '0')
    if (!Number.isFinite(width) || width <= 0) continue
    for (let c = min - 1; c < Math.min(max, MAX_COLS); c++) cols[c] = columnPixels(width)
  }

  let fallbackRow = 0
  const rowRe = /<row\b([^>]*)>/g
  let rm: RegExpExecArray | null
  while ((rm = rowRe.exec(xml))) {
    const rowRef = attr('<row ' + rm[1] + '>', 'r')
    const r = rowRef ? Number(rowRef) - 1 : fallbackRow
    fallbackRow = r + 1
    const ht = Number(attr('<row ' + rm[1] + '>', 'ht') || '0')
    if (ht > 0 && r < MAX_ROWS) heights[r] = Math.round(ht * 96 / 72)
    if (rm[0].endsWith('/>')) continue
    const rowEnd = xml.indexOf('</row>', rm.index)
    if (rowEnd < 0) break
    if (r >= MAX_ROWS) {
      truncated = true
      rowRe.lastIndex = rowEnd
      continue
    }
    const body = xml.slice(rm.index + rm[0].length, rowEnd)
    let fallbackCol = 0
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let ce: RegExpExecArray | null
    while ((ce = cellRe.exec(body))) {
      const cellAttr = ce[1]
      const content = ce[2] || ''
      const refMatch = /\br="([A-Za-z]+\d+)"/.exec(cellAttr)
      const c = colIndex(refMatch ? refMatch[1] : undefined, fallbackCol)
      fallbackCol = c + 1
      if (c >= MAX_COLS) { truncated = true; continue }
      const t = /\bt="([^"]*)"/.exec(cellAttr)?.[1]
      const s = Number(/\bs="(\d+)"/.exec(cellAttr)?.[1] || '0')
      const style = styles[s]
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(content)
      const rawV = vMatch ? decodeXml(vMatch[1]) : ''
      let cell: SheetCell | undefined
      if (t === 's') cell = { v: shared[Number(rawV)] ?? '' }
      else if (t === 'inlineStr') cell = { v: textOf(content, 't') }
      else if (t === 'str') cell = { v: rawV }
      else if (t === 'b') cell = rawV === '' ? undefined : { v: rawV === '1' ? 'TRUE' : 'FALSE', a: style?.align || 'c' }
      else if (t === 'e') cell = rawV === '' ? undefined : { v: rawV }
      else if (rawV !== '') {
        const num = Number(rawV)
        const isDate = style?.date === true && Number.isFinite(num)
        cell = { v: isDate ? serialToText(num) : rawV, a: style?.align || (Number.isFinite(num) ? 'r' : undefined) }
      }
      if (!cell) continue
      if (style?.align) cell.a = style.align
      if (cell.v === '') continue
      let row = grid.get(r)
      if (!row) { row = new Map(); grid.set(r, row) }
      row.set(c, cell)
      if (r + 1 > maxRow) maxRow = r + 1
      if (c + 1 > maxCol) maxCol = c + 1
    }
    rowRe.lastIndex = rowEnd
  }

  if (maxRow > MAX_ROWS) { maxRow = MAX_ROWS; truncated = true }
  if (maxCol > MAX_COLS) { maxCol = MAX_COLS; truncated = true }
  if (maxRow * maxCol > MAX_CELLS) {
    maxRow = Math.max(1, Math.floor(MAX_CELLS / Math.max(1, maxCol)))
    truncated = true
  }

  const rows: Array<Array<SheetCell | string>> = []
  for (let r = 0; r < maxRow; r++) {
    const src = grid.get(r)
    const out: Array<SheetCell | string> = []
    for (let c = 0; c < maxCol; c++) out.push(src?.get(c) ?? '')
    rows.push(out)
  }
  return {
    rows,
    rowCount: maxRow,
    colCount: maxCol,
    cols: cols.length ? cols : undefined,
    heights: heights.length ? heights : undefined,
    merges: merges.length ? merges : undefined,
    truncated,
  }
}

export function parseXlsx(buf: Buffer): SheetBook {
  const zip = readZip(buf)
  const wb = zip.get('xl/workbook.xml')
  if (!wb) throw new Error('不是有效的 xlsx：缺少 workbook')
  const wbXml = wb.toString('utf8')
  const relsXml = zip.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || ''
  const relTarget = new Map<string, string>()
  const relRe = /<Relationship\b[^>]*>/g
  let m: RegExpExecArray | null
  while ((m = relRe.exec(relsXml))) {
    const id = attr(m[0], 'Id')
    const target = attr(m[0], 'Target')
    if (id && target) relTarget.set(id, target)
  }
  const shared: string[] = []
  const sst = zip.get('xl/sharedStrings.xml')
  if (sst) {
    const xml = sst.toString('utf8').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g
    while ((m = siRe.exec(xml))) shared.push(textOf(m[1], 't'))
  }
  const styles = cellStyles(zip)
  const sheetTags: Array<{ name: string; rid?: string; hidden: boolean }> = []
  const sheetRe = /<sheet\b[^>]*>/g
  while ((m = sheetRe.exec(wbXml))) {
    const tag = m[0]
    const ridMatch = /\br:id="([^"]*)"/.exec(tag)
    sheetTags.push({
      name: attr(tag, 'name') || `Sheet${sheetTags.length + 1}`,
      rid: ridMatch ? ridMatch[1] : undefined,
      hidden: attr(tag, 'state') === 'hidden',
    })
  }
  const sheets: SheetTable[] = []
  let truncated = false
  for (const sheet of sheetTags) {
    if (sheet.hidden) continue
    const target = sheet.rid ? relTarget.get(sheet.rid) : undefined
    if (!target) continue
    const key = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '')
    const xml = zip.get(key)?.toString('utf8')
    if (!xml) continue
    const parsed = parseSheet(xml, shared, styles)
    if (parsed.truncated) truncated = true
    sheets.push({ name: sheet.name, ...parsed })
  }
  if (sheets.length === 0) {
    sheets.push({ name: 'Sheet1', rows: [], rowCount: 0, colCount: 0 })
  }
  return { sheets, truncated }
}

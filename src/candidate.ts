import { readFile } from 'node:fs/promises'

export async function readUtf8File(path: string): Promise<string> {
  const buffer = await readFile(path)
  if (buffer.includes(0)) throw new Error('二进制文件不能进入文本待确认流程')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    throw new Error('文件不是有效 UTF-8 文本，不能进入待确认流程')
  }
}

function replacement(base: string, edit: Record<string, unknown>): string {
  const oldText = typeof edit.old_string === 'string'
    ? edit.old_string
    : typeof edit.oldString === 'string'
      ? edit.oldString
      : typeof edit.old_str === 'string' ? edit.old_str : undefined
  const newText = typeof edit.new_string === 'string'
    ? edit.new_string
    : typeof edit.newString === 'string'
      ? edit.newString
      : typeof edit.new_str === 'string' ? edit.new_str : undefined
  if (oldText === undefined || newText === undefined || oldText === '') {
    throw new Error('编辑参数缺少有效的原文与替换内容')
  }
  const parts = base.split(oldText)
  const count = parts.length - 1
  if (count === 0) throw new Error('编辑要替换的原文不存在，未生成待确认修改')
  if (edit.replace_all === true || edit.replaceAll === true) return parts.join(newText)
  if (count !== 1) throw new Error('编辑要替换的原文不唯一，未生成待确认修改')
  return parts[0] + newText + parts[1]
}

export function buildCandidate(
  tool: string,
  args: Record<string, unknown>,
  baseContent: string,
): { content: string; summary: string } {
  let content: string
  if (tool === 'multi_edit') {
    if (!Array.isArray(args.edits) || args.edits.length === 0) throw new Error('多处编辑参数为空')
    content = args.edits.reduce((current, edit) => {
      if (!edit || typeof edit !== 'object') throw new Error('多处编辑参数格式无效')
      return replacement(current, edit as Record<string, unknown>)
    }, baseContent)
  } else if (tool === 'write' || tool === 'create_file') {
    if (typeof args.content !== 'string') throw new Error('写入参数缺少完整 content，未生成待确认修改')
    content = args.content
  } else if (tool === 'edit' || tool === 'str_replace_based_edit_tool') {
    content = replacement(baseContent, args)
  } else {
    throw new Error(`暂不支持可靠重建 ${tool} 的候选全文`)
  }
  if (content === baseContent) throw new Error('候选内容与原文件一致，无需创建待确认修改')
  const preview = content.length > 200 ? content.slice(0, 200) + '…' : content
  return { content, summary: preview }
}

import type { LibraryQueryService } from './query.js'

interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render(args: unknown, value: unknown): Array<{ type: 'text'; text: string }>
  }
  isConcurrencySafe?: () => boolean
  execute(args: any): Promise<unknown>
}

interface ToolsContext {
  tools: {
    register(tool: ToolDefinition): () => void
  }
  effect?: (fn: () => void | (() => void)) => unknown
}

const SEARCH_PARAMETERS = {
  type: 'object',
  properties: {
    namePattern: { type: 'string' },
    dir: { type: 'string' },
    mtimeRange: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
    cursor: { type: 'string' },
    limit: { type: 'integer' },
  },
  required: [],
  additionalProperties: false,
}

const SUMMARY_PARAMETERS = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    headLines: { type: 'integer' },
  },
  required: ['path'],
  additionalProperties: false,
}

function validate(schema: any, value: unknown, path: string, violations: string[]): void {
  const type = schema.type
  if (type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      violations.push(path + ' 必须是对象')
      return
    }
    const record = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(record, key)) violations.push(path + '.' + key + ' 为必填项')
    }
    const properties = schema.properties ?? {}
    for (const [key, item] of Object.entries(record)) {
      if (!Object.hasOwn(properties, key)) {
        if (schema.additionalProperties === false) violations.push(path + '.' + key + ' 不是允许的参数')
        continue
      }
      validate(properties[key], item, path + '.' + key, violations)
    }
    return
  }
  if (type === 'array') {
    if (!Array.isArray(value)) {
      violations.push(path + ' 必须是数组')
      return
    }
    if (schema.minItems !== undefined && value.length < schema.minItems) violations.push(path + ' 元素不足')
    if (schema.maxItems !== undefined && value.length > schema.maxItems) violations.push(path + ' 元素过多')
    value.forEach((item, index) => validate(schema.items, item, path + '[' + index + ']', violations))
    return
  }
  if (type === 'string' && typeof value !== 'string') violations.push(path + ' 必须是字符串')
  if (type === 'integer' && (typeof value !== 'number' || !Number.isInteger(value))) violations.push(path + ' 必须是整数')
}

function checked(parameters: Record<string, unknown>, args: unknown, run: () => Promise<unknown>): Promise<unknown> {
  const violations: string[] = []
  validate(parameters, args, '$', violations)
  if (violations.length) return Promise.reject(new Error('参数校验失败：' + violations.join('；')))
  return run()
}

function render(_args: unknown, value: unknown) {
  return [{ type: 'text' as const, text: JSON.stringify(value) ?? 'null' }]
}

export function registerLibraryTools(ctx: ToolsContext, query: LibraryQueryService): void {
  const definitions: ToolDefinition[] = [
    {
      name: 'library_search',
      description: '按库内相对目录、文件名 glob 和修改时间查询 dsh-library 文件元数据，支持分页。',
      parameters: SEARCH_PARAMETERS,
      output: { schema: {}, render },
      isConcurrencySafe: () => true,
      execute: args => checked(SEARCH_PARAMETERS, args, () => query.search({
        namePattern: args.namePattern,
        dir: args.dir,
        mtimeRange: args.mtimeRange,
        cursor: args.cursor,
        limit: args.limit,
      })),
    },
    {
      name: 'library_get_summary',
      description: '读取 dsh-library 库内文件的受限摘要、Markdown 大纲和大小，不返回完整文件。',
      parameters: SUMMARY_PARAMETERS,
      output: { schema: {}, render },
      isConcurrencySafe: () => true,
      execute: args => checked(SUMMARY_PARAMETERS, args, () => query.getSummary(args.path, { headLines: args.headLines })),
    },
  ]
  const disposers: Array<() => void> = []
  try {
    for (const definition of definitions) disposers.push(ctx.tools.register(definition))
  } catch {
    for (const dispose of disposers.reverse()) dispose()
    return
  }
  ctx.effect?.(() => () => {
    for (const dispose of disposers.reverse()) dispose()
  })
}

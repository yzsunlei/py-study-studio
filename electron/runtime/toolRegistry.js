/**
 * 工具注册表：12 个工具的定义（名称、描述、参数 schema）与执行入口。
 * 文件类统一走路径守卫，命令类统一走执行层策略与审批，结果统一可脱敏后回填。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { tool } from '@langchain/core/tools'
import { AppError, ErrorCodes } from '../errors.js'
import { loadIgnoreRules } from '../project/ignoreRules.js'

export const TOOL_CATEGORIES = {
  read_file: 'read',
  list_dir: 'read',
  search_code: 'read',
  symbol_lookup: 'read',
  write_file: 'write',
  apply_patch: 'write',
  run_command: 'exec',
  start_process: 'exec',
  stop_process: 'exec',
  note_write: 'note',
  artifact_emit: 'artifact',
  knowledge_propose: 'knowledge',
}

const MAX_READ_BYTES = 1024 * 1024
const MAX_DIR_ENTRIES = 500
const MAX_OUTPUT_LINES = 40
const RUN_COMMAND_WAIT_MS = 120_000

const toolInputSchema = {
  read_file: z.object({
    path: z.string().min(1).describe('项目根相对路径，例如 src/main.py'),
    startLine: z.number().int().min(1).optional().describe('起始行，从 1 开始'),
    endLine: z.number().int().min(1).optional().describe('结束行，包含该行'),
  }),
  list_dir: z.object({
    path: z.string().optional().describe('项目根相对目录，默认 .'),
    depth: z.number().int().min(1).max(2).optional().describe('展开层数，默认 1'),
  }),
  search_code: z.object({
    query: z.string().min(1).describe('标识符或代码片段'),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  symbol_lookup: z.object({
    name: z.string().min(1).describe('符号名，例如 get_user_by_id'),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  write_file: z.object({
    path: z.string().min(1).describe('项目根相对路径'),
    content: z.string().describe('写入的完整内容'),
    reason: z.string().optional().describe('改动原因，供审批展示'),
  }),
  apply_patch: z.object({
    path: z.string().min(1).describe('项目根相对路径'),
    edits: z
      .array(
        z.object({
          oldText: z.string().min(1).describe('必须唯一匹配的原文'),
          newText: z.string().describe('替换后的文本'),
        }),
      )
      .min(1),
    reason: z.string().optional(),
  }),
  run_command: z.object({
    command: z.string().min(1).describe('要执行的完整命令'),
    cwd: z.string().optional().describe('项目根相对工作目录，默认 .'),
  }),
  start_process: z.object({
    command: z.string().min(1).describe('长驻命令，例如 npm run dev'),
    cwd: z.string().optional(),
  }),
  stop_process: z.object({
    processId: z.string().min(1).describe('本次运行创建的进程编号'),
  }),
  note_write: z.object({
    title: z.string().min(1),
    content: z.string().min(1),
    folder: z.string().optional(),
  }),
  artifact_emit: z.object({
    type: z.enum(['lab', 'scaffold', 'exercise', 'review']),
    title: z.string().min(1),
    summary: z.string().optional(),
    body: z.any().optional(),
    sources: z
      .array(
        z.object({
          path: z.string().min(1).describe('项目根相对路径'),
          startLine: z.number().int().min(1).optional(),
          endLine: z.number().int().min(1).optional(),
        }),
      )
      .min(1)
      .describe('来源文件与行号，至少一条'),
    verify: z
      .object({
        command: z.string().min(1).describe('可执行验证命令'),
        cwdRel: z.string().optional(),
        timeoutMs: z.number().int().min(1000).max(600000).optional(),
        expectContains: z.string().optional(),
      })
      .optional()
      .describe('lab 与 exercise 必填'),
  }),
  knowledge_propose: z.object({
    pageId: z.string().optional().describe('目标知识页编号；与 title 二选一'),
    title: z.string().optional().describe('目标知识页标题；按标题定位已有页面'),
    content: z.string().min(1).describe('提案后的完整正文（不是 diff）'),
    sources: z
      .array(
        z.union([
          z.object({
            kind: z.literal('file'),
            path: z.string().min(1),
            startLine: z.number().int().min(1).optional(),
            endLine: z.number().int().min(1).optional(),
          }),
          z.object({ kind: z.literal('note'), noteId: z.string().min(1) }),
          z.object({ kind: z.literal('artifact'), artifactId: z.string().min(1) }),
        ]),
      )
      .min(1)
      .describe('提案来源：项目文件位置 / 笔记 / 产物，至少一条'),
  }),
}

const toolDescriptions = {
  read_file: '读取项目内文件内容，可指定行范围；自动遵守忽略规则并拒绝项目外路径。',
  list_dir: '列出项目内目录，不返回被忽略目录（node_modules、dist 等）的内容。',
  search_code: '在项目索引中检索标识符或代码片段，返回带 path:line 的命中。',
  symbol_lookup: '在项目索引中定位函数/类/变量等符号的定义位置。',
  write_file: '写入项目内文件；必须先经人工批准，未批准不会落盘。',
  apply_patch: '对项目内文件做结构化替换（原文必须唯一匹配）；同样需要人工批准。',
  run_command: '执行一次性命令（构建、测试、查询），经过策略判决与必要审批。',
  start_process: '启动长驻进程（开发服务器等），经过策略判决与审批，并登记到进程表。',
  stop_process: '停止本次运行创建的进程，不能停止其他来源的进程。',
  note_write: '把结论写成工作区 Markdown 笔记；只能新增或覆盖笔记，不能改动知识页。',
  artifact_emit: '提交学习产物（lab / scaffold / exercise / review）；必须带来源，lab 与 exercise 必须带可执行验证命令。',
  knowledge_propose: '提交知识页改动提案，必须带来源；不会直接改写页面，需要用户在知识页批准。',
}

function normalizeRel(value) {
  return String(value ?? '')
    .split(/[\\/]+/)
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
}

function tailText(lines) {
  return (lines ?? [])
    .map((line) => (typeof line === 'string' ? line : line?.text ?? ''))
    .filter((text) => text !== '')
    .slice(-MAX_OUTPUT_LINES)
    .join('\n')
}

/**
 * 生成精简 diff：只展示变更区块，供审批卡片阅读
 * @param {string} relPath
 * @param {string} oldText
 * @param {string} newText
 */
export function createDiff(relPath, oldText, newText) {
  const before = String(oldText ?? '').split(/\r?\n/)
  const after = String(newText ?? '').split(/\r?\n/)

  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const removed = before.slice(prefix, before.length - suffix)
  const added = after.slice(prefix, after.length - suffix)
  const body = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ]
  if (body.length > 200) body.splice(200, body.length - 200, '…（diff 已截断）')
  return body.join('\n')
}

/**
 * @param {{
 *   guard: any,
 *   exec?: any,
 *   project?: any,
 *   getProjectRoot?: (projectId?: string|null) => string|null,
 *   search?: { search?: Function, lookupSymbol?: Function }|null,
 *   artifacts?: { submit?: Function }|null,
 *   notes?: { save?: Function }|null,
 *   knowledge?: { propose?: Function }|null,
 *   requestApproval?: ((request: Record<string, any>) => Promise<Record<string, any>>)|null,
 *   logger?: { info: Function, warn: Function, error: Function }|null,
 *   fs?: typeof fsDefault,
 *   loadIgnore?: typeof loadIgnoreRules,
 *   now?: () => number,
 * }} options
 */
export function createToolRegistry(options = {}) {
  const {
    guard,
    exec = null,
    project = null,
    search = null,
    artifacts = null,
    notes = null,
    knowledge = null,
    requestApproval = null,
    logger = null,
    fs = fsDefault,
    loadIgnore = loadIgnoreRules,
  } = options

  if (!guard || typeof guard.resolve !== 'function') {
    throw new AppError(ErrorCodes.INTERNAL_ERROR, '工具注册表缺少路径守卫')
  }

  const getProjectRoot =
    options.getProjectRoot ??
    ((projectId) => project?.getProjectRoot?.(projectId ?? null) ?? null)

  const ignoreCache = new Map()

  function rulesFor(projectId) {
    const root = getProjectRoot(projectId)
    if (!root) return null
    if (!ignoreCache.has(root)) {
      ignoreCache.set(root, loadIgnore(root, { fs }))
    }
    return ignoreCache.get(root)
  }

  function assertAllowed(relPath, projectId, { isDir = false } = {}) {
    const rules = rulesFor(projectId)
    if (!rules) return
    if (relPath === '' || relPath === '.') return
    if (rules.isIgnored(relPath, { isDir })) {
      throw new AppError(ErrorCodes.PATH_IGNORED, `该路径属于忽略范围，工具不可访问：${relPath}`)
    }
  }

  function resolvePath(inputPath, op, context) {
    const resolved = guard.resolve(inputPath, {
      op,
      projectId: context.projectId ?? null,
      runId: context.runId ?? null,
    })
    return resolved
  }

  /**
   * 写入与结构化修改共用：先生成 diff，再走与执行层同一审批通道
   */
  async function approveWrite(context, payload) {
    if (typeof requestApproval !== 'function') {
      throw new AppError(ErrorCodes.EXEC_PRIVILEGE_DENIED, '写入审批通道不可用，已拒绝落盘')
    }
    const approvalId = randomUUID()
    const risks = ['写入项目文件']
    context.emit?.('approval_request', {
      approvalId,
      kind: 'write',
      path: payload.path,
      diff: payload.diff,
      risks,
    })
    const decision = await requestApproval({
      id: approvalId,
      runId: context.runId ?? null,
      kind: 'write',
      risks,
      payload: { path: payload.path, diff: payload.diff, reason: payload.reason ?? null },
    })
    context.emit?.('approval_resolved', { approvalId, decision: decision?.decision ?? 'deny' })
    if (decision?.decision !== 'approve') {
      throw new AppError(
        ErrorCodes.EXEC_APPROVAL_REJECTED,
        decision?.reason === 'timeout' ? '审批超时，写入已拒绝' : '写入未获批准',
      )
    }
    return approvalId
  }

  function readTextFile(filePath) {
    let stat
    try {
      stat = fs.statSync(filePath)
    } catch {
      // 路径守卫允许「尚不存在」的路径（写文件要用），读到时必须自己兜底成可读的错误码
      throw new AppError(ErrorCodes.PATH_INVALID, '文件不存在或不可读取')
    }
    if (!stat.isFile()) throw new AppError(ErrorCodes.PATH_INVALID, '目标不是文件')
    if (stat.size > MAX_READ_BYTES) {
      throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '文件超过 1MB，请用行范围读取或先索引')
    }
    try {
      return fs.readFileSync(filePath, 'utf8')
    } catch {
      throw new AppError(ErrorCodes.PATH_INVALID, '文件读取失败')
    }
  }

  function listEntries(absoluteDir, relDir, depth, context) {
    let dirents
    try {
      dirents = fs.readdirSync(absoluteDir, { withFileTypes: true })
    } catch {
      throw new AppError(ErrorCodes.PATH_INVALID, '目录不可读取')
    }

    const entries = []
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) continue
      const relPath = normalizeRel(`${relDir}/${dirent.name}`)
      if (rulesFor(context.projectId)?.isIgnored(relPath, { isDir: dirent.isDirectory() })) continue

      if (dirent.isDirectory()) {
        const node = { name: dirent.name, path: relPath, type: 'dir' }
        if (depth > 1) {
          node.children = listEntries(
            path.join(absoluteDir, dirent.name),
            relPath,
            depth - 1,
            context,
          )
        }
        entries.push(node)
      } else if (dirent.isFile()) {
        let size = null
        try {
          size = fs.statSync(path.join(absoluteDir, dirent.name)).size
        } catch {
          size = null
        }
        entries.push({ name: dirent.name, path: relPath, type: 'file', size })
      }
    }

    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    return entries
  }

  function waitForExit(processId, timeoutMs, signal) {
    return new Promise((resolve) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
        resolve(value)
      }
      const timer = setTimeout(() => finish({ timedOut: true }), timeoutMs)
      const onAbort = () => finish({ aborted: true })
      signal?.addEventListener?.('abort', onAbort, { once: true })
      Promise.resolve(exec.waitForExit(processId)).then((record) => finish({ record }), (error) =>
        finish({ error }),
      )
    })
  }

  async function startProcess(context, input, { wait }) {
    if (!exec || typeof exec.run !== 'function') {
      throw new AppError(ErrorCodes.TOOL_NOT_AVAILABLE, '执行服务未就绪')
    }
    const command = String(input.command ?? '').trim()
    if (!command) throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '命令不能为空')

    const started = await exec.run({
      command,
      cwd: input.cwd ?? '.',
      projectId: context.projectId ?? null,
      runId: context.runId ?? null,
    })

    if (started?.status === 'rejected') {
      throw new AppError(
        started.code ?? ErrorCodes.EXEC_APPROVAL_REJECTED,
        started.reasons?.[0] ?? '命令被拒绝执行',
      )
    }

    const processId = started?.processId ?? null
    if (processId) context.processIds?.add(processId)
    context.emit?.('process', {
      processId,
      status: started?.status ?? 'running',
      pid: started?.pid ?? null,
      port: started?.port ?? null,
    })

    if (!wait || !processId) {
      return {
        processId,
        status: started?.status ?? 'running',
        pid: started?.pid ?? null,
        port: started?.port ?? null,
      }
    }

    const outcome = await waitForExit(processId, RUN_COMMAND_WAIT_MS, context.signal)
    if (outcome.aborted) {
      throw new AppError(ErrorCodes.RUN_CANCELLED, '运行已取消')
    }
    if (outcome.error) {
      throw new AppError(ErrorCodes.EXEC_NOT_FOUND, outcome.error?.message ?? '等待进程结束失败')
    }
    if (outcome.timedOut) {
      return {
        processId,
        status: 'running',
        note: '命令仍在运行，可用 stop_process 停止',
        output: tailText(exec.logs?.({ processId, offset: -MAX_OUTPUT_LINES, limit: MAX_OUTPUT_LINES })?.lines),
      }
    }

    const record = outcome.record ?? {}
    context.emit?.('process', {
      processId,
      status: record.status ?? 'done',
      pid: record.pid ?? null,
      port: record.port ?? null,
    })

    return {
      processId,
      status: record.status ?? 'done',
      exitCode: record.exitCode ?? null,
      output: tailText(exec.logs?.({ processId, offset: -MAX_OUTPUT_LINES, limit: MAX_OUTPUT_LINES })?.lines),
    }
  }

  const handlers = {
    async read_file(input, context) {
      const resolved = resolvePath(input.path, 'read', context)
      assertAllowed(resolved.relPath, context.projectId)
      const text = readTextFile(resolved.realPath)
      const lines = text.split(/\r?\n/)
      const totalLines = lines.length

      const startLine = input.startLine ? Math.max(1, Math.min(input.startLine, totalLines)) : 1
      const endLine = input.endLine
        ? Math.max(startLine, Math.min(input.endLine, totalLines))
        : totalLines
      const content = lines.slice(startLine - 1, endLine).join('\n')

      return {
        path: resolved.relPath,
        startLine,
        endLine,
        totalLines,
        content: content.length > MAX_READ_BYTES ? content.slice(0, MAX_READ_BYTES) : content,
        truncated: endLine < totalLines || content.length > MAX_READ_BYTES,
      }
    },

    async list_dir(input, context) {
      const resolved = resolvePath(input.path ?? '.', 'read', context)
      assertAllowed(resolved.relPath, context.projectId, { isDir: true })
      const depth = input.depth ?? 1
      const entries = listEntries(resolved.realPath, resolved.relPath, depth, context)
      const truncated = entries.length > MAX_DIR_ENTRIES
      return {
        path: resolved.relPath || '.',
        entries: truncated ? entries.slice(0, MAX_DIR_ENTRIES) : entries,
        truncated,
      }
    },

    async search_code(input, context) {
      if (!search || typeof search.search !== 'function') {
        throw new AppError(ErrorCodes.INDEX_NOT_READY, '代码索引尚未就绪，暂时无法检索')
      }
      const hits = await search.search({
        projectId: context.projectId ?? null,
        query: input.query,
        limit: input.limit ?? 10,
      })
      return { query: input.query, hits: Array.isArray(hits) ? hits : [] }
    },

    async symbol_lookup(input, context) {
      if (!search || typeof search.lookupSymbol !== 'function') {
        throw new AppError(ErrorCodes.INDEX_NOT_READY, '代码索引尚未就绪，暂时无法定位符号')
      }
      const hits = await search.lookupSymbol({
        projectId: context.projectId ?? null,
        name: input.name,
        limit: input.limit ?? 10,
      })
      return { name: input.name, hits: Array.isArray(hits) ? hits : [] }
    },

    async write_file(input, context) {
      const resolved = resolvePath(input.path, 'write', context)
      assertAllowed(resolved.relPath, context.projectId)

      let oldText = ''
      try {
        oldText = fs.readFileSync(resolved.realPath, 'utf8')
      } catch {
        oldText = ''
      }

      const nextText = String(input.content ?? '')
      const diff = createDiff(resolved.relPath, oldText, nextText)
      const approvalId = await approveWrite(context, {
        path: resolved.relPath,
        diff,
        reason: input.reason,
      })

      fs.mkdirSync(path.dirname(resolved.realPath), { recursive: true })
      fs.writeFileSync(resolved.realPath, nextText, 'utf8')

      return {
        path: resolved.relPath,
        bytes: Buffer.byteLength(nextText, 'utf8'),
        approvalId,
        diff,
        changed: oldText !== nextText,
      }
    },

    async apply_patch(input, context) {
      const resolved = resolvePath(input.path, 'write', context)
      assertAllowed(resolved.relPath, context.projectId)

      let current
      try {
        current = fs.readFileSync(resolved.realPath, 'utf8')
      } catch {
        throw new AppError(ErrorCodes.PATH_INVALID, '要修改的文件不存在')
      }

      let nextText = current
      for (const edit of input.edits ?? []) {
        const oldText = String(edit.oldText ?? '')
        if (oldText === '') throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '原文不能为空')
        const first = nextText.indexOf(oldText)
        if (first < 0) {
          throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '原文未找到，未做任何修改')
        }
        if (nextText.indexOf(oldText, first + oldText.length) >= 0) {
          throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, '原文出现多次，请提供更精确的片段')
        }
        nextText = `${nextText.slice(0, first)}${edit.newText ?? ''}${nextText.slice(first + oldText.length)}`
      }

      const diff = createDiff(resolved.relPath, current, nextText)
      const approvalId = await approveWrite(context, {
        path: resolved.relPath,
        diff,
        reason: input.reason,
      })
      fs.writeFileSync(resolved.realPath, nextText, 'utf8')

      return { path: resolved.relPath, approvalId, diff, edits: input.edits.length }
    },

    async run_command(input, context) {
      return startProcess(context, input, { wait: true })
    },

    async start_process(input, context) {
      return startProcess(context, input, { wait: false })
    },

    async stop_process(input, context) {
      const processId = String(input.processId ?? '').trim()
      if (!context.processIds?.has(processId)) {
        throw new AppError(ErrorCodes.EXEC_NOT_FOUND, '只能停止本次运行创建的进程')
      }
      exec.stop(processId)
      context.processIds.delete(processId)
      context.emit?.('process', { processId, status: 'stopped' })
      return { processId, status: 'stopped' }
    },

    async note_write(input, context) {
      if (!notes || typeof notes.save !== 'function') {
        throw new AppError(ErrorCodes.TOOL_NOT_AVAILABLE, '笔记模块未就绪，暂不可写笔记')
      }
      return notes.save({
        title: input.title,
        content: input.content,
        folder: input.folder,
        sourceKind: 'agent',
        sourceRef: context.runId ?? context.sessionId ?? null,
      })
    },

    async artifact_emit(input, context) {
      if (!artifacts || typeof artifacts.submit !== 'function') {
        throw new AppError(ErrorCodes.TOOL_NOT_AVAILABLE, '产物模块未就绪，暂不可提交产物')
      }
      return artifacts.submit(input, {
        runId: context.runId ?? null,
        sessionId: context.sessionId ?? null,
        projectId: context.projectId ?? null,
      })
    },

    async knowledge_propose(input, context) {
      if (!knowledge || typeof knowledge.propose !== 'function') {
        throw new AppError(ErrorCodes.TOOL_NOT_AVAILABLE, '知识页模块未就绪，暂不可提交提案')
      }
      return knowledge.propose(input, {
        runId: context.runId ?? null,
        sessionId: context.sessionId ?? null,
        projectId: context.projectId ?? null,
      })
    },
  }

  const definitions = Object.keys(toolInputSchema).map((id) => ({
    id,
    name: id,
    description: toolDescriptions[id] ?? id,
    schema: toolInputSchema[id],
    category: TOOL_CATEGORIES[id] ?? 'read',
  }))

  const byId = new Map(definitions.map((definition) => [definition.id, definition]))

  /**
   * 执行单个工具：参数先经 schema 校验，异常统一转为 AppError
   * @param {string} id
   * @param {Record<string, any>} args
   * @param {{ runId?: string|null, projectId?: string|null, processIds?: Set<string>, signal?: AbortSignal, emit?: Function }} context
   */
  async function execute(id, args, context = {}) {
    const definition = byId.get(id)
    if (!definition) {
      throw new AppError(ErrorCodes.TOOL_NOT_AVAILABLE, `未注册的工具：${String(id)}`)
    }

    const parsed = definition.schema.safeParse(args ?? {})
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '参数'}：${issue.message}`)
        .join('；')
      throw new AppError(ErrorCodes.TOOL_INVALID_ARGUMENT, `工具参数不合法：${detail}`)
    }

    logger?.info('工具调用', { toolId: id, runId: context.runId ?? null })
    return handlers[id](parsed.data, context)
  }

  /**
   * 生成可 bindTools 的工具对象（只用于声明参数，实际执行仍走 execute）
   * @param {string[]} ids
   */
  function toLangChainTools(ids) {
    return (ids ?? [])
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((definition) =>
        tool(async () => '', {
          name: definition.name,
          description: definition.description,
          schema: definition.schema,
        }),
      )
  }

  return {
    definitions,
    get: (id) => byId.get(id) ?? null,
    execute,
    toLangChainTools,
  }
}

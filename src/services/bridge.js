/**
 * 渲染层与主进程的唯一桥：统一解包 { ok, data } 信封，异常转为带 code 的 Error。
 * 非 Electron 环境（纯浏览器预览）自动降级为空实现，保证页面可渲染。
 */

const desktop = typeof window !== 'undefined' ? window.pystudy : null

export class BridgeError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
  }
}

async function call(fn, ...args) {
  if (typeof fn !== 'function') {
    throw new BridgeError('NOT_DESKTOP', '该功能仅在桌面端可用')
  }
  const result = await fn(...args)
  if (!result || result.ok !== true) {
    const code = result?.error?.code ?? 'INTERNAL_ERROR'
    const message = result?.error?.message ?? '调用失败'
    throw new BridgeError(code, message)
  }
  return result.data
}

export const bridge = {
  isDesktop: Boolean(desktop),
  app: {
    info: () => call(desktop?.app?.info),
    reportError: (payload) => call(desktop?.app?.reportError, payload),
  },
  workspace: {
    status: () => call(desktop?.workspace?.status),
    choose: () => call(desktop?.workspace?.choose),
    open: (targetPath) => call(desktop?.workspace?.open, { path: targetPath }),
    forget: () => call(desktop?.workspace?.forget),
  },
  model: {
    list: () => call(desktop?.model?.list),
    save: (payload) => call(desktop?.model?.save, payload),
    remove: (id) => call(desktop?.model?.remove, { id }),
    setDefault: (id, scenario) => call(desktop?.model?.setDefault, { id, scenario }),
    test: (payload) => call(desktop?.model?.test, payload),
  },
  exec: {
    run: (payload) => call(desktop?.exec?.run, payload),
    list: (payload) => call(desktop?.exec?.list, payload),
    stop: (processId) => call(desktop?.exec?.stop, { processId }),
    output: (processId) => call(desktop?.exec?.output, { processId }),
    logs: (payload) => call(desktop?.exec?.logs, payload),
    pending: () => call(desktop?.exec?.pending),
    approve: (approvalId, decision) => call(desktop?.exec?.approve, { approvalId, decision }),
    orphans: () => call(desktop?.exec?.orphans),
    cleanup: (mode) => call(desktop?.exec?.cleanup, { mode }),
    portCheck: (port) => call(desktop?.exec?.portCheck, { port }),
    killPid: (pid) => call(desktop?.exec?.killPid, { pid }),
  },
  project: {
    status: () => call(desktop?.project?.status),
    choose: () => call(desktop?.project?.choose),
    importPath: (targetPath) => call(desktop?.project?.importPath, { path: targetPath }),
    open: (projectId) => call(desktop?.project?.open, { projectId }),
    rename: (projectId, name) => call(desktop?.project?.rename, { projectId, name }),
    remove: (projectId, stopProcesses = false) =>
      call(desktop?.project?.remove, { projectId, stopProcesses }),
    refreshStack: (projectId) => call(desktop?.project?.refreshStack, { projectId }),
    chooseCloneParent: () => call(desktop?.project?.chooseCloneParent),
    clone: (payload) => call(desktop?.project?.clone, payload),
  },
  index: {
    status: (projectId) => call(desktop?.index?.status, { projectId }),
    search: (payload) => call(desktop?.index?.search, payload),
    symbol: (payload) => call(desktop?.index?.symbol, payload),
    reindex: (projectId) => call(desktop?.index?.reindex, { projectId }),
  },
  artifact: {
    list: (payload) => call(desktop?.artifact?.list, payload),
    get: (artifactId) => call(desktop?.artifact?.get, { artifactId }),
    verify: (artifactId) => call(desktop?.artifact?.verify, { artifactId }),
    feedback: (artifactId) => call(desktop?.artifact?.feedback, { artifactId }),
    markdown: (artifactId) => call(desktop?.artifact?.markdown, { artifactId }),
  },
  note: {
    list: (payload) => call(desktop?.note?.list, payload),
    get: (noteId) => call(desktop?.note?.get, { noteId }),
    save: (payload) => call(desktop?.note?.save, payload),
    remove: (noteId) => call(desktop?.note?.remove, { noteId }),
    createFolder: (path) => call(desktop?.note?.createFolder, { path }),
    renameFolder: (from, to) => call(desktop?.note?.renameFolder, { from, to }),
    move: (noteId, folder) => call(desktop?.note?.move, { noteId, folder }),
    generateFromSession: (payload) => call(desktop?.note?.generateFromSession, payload),
    generateFromArtifact: (artifactId) => call(desktop?.note?.generateFromArtifact, { artifactId }),
    exportOne: (noteId) => call(desktop?.note?.exportOne, { noteId }),
    exportAll: () => call(desktop?.note?.exportAll, {}),
  },
  knowledge: {
    list: (query) => call(desktop?.knowledge?.list, { query }),
    get: (pageId) => call(desktop?.knowledge?.get, { pageId }),
    create: (payload) => call(desktop?.knowledge?.create, payload),
    update: (payload) => call(desktop?.knowledge?.update, payload),
    sources: (pageId) => call(desktop?.knowledge?.sources, { pageId }),
    proposals: (payload) => call(desktop?.knowledge?.proposals, payload),
    apply: (proposalId, projectId) => call(desktop?.knowledge?.apply, { proposalId, projectId }),
    reject: (proposalId, reason) => call(desktop?.knowledge?.reject, { proposalId, reason }),
  },
  workbench: {
    sessions: (projectId) => call(desktop?.session?.list, { projectId }),
    createSession: (payload) => call(desktop?.session?.create, payload),
    session: (sessionId, limit) => call(desktop?.session?.get, { sessionId, limit }),
    renameSession: (sessionId, title) => call(desktop?.session?.rename, { sessionId, title }),
    tools: (payload) => call(desktop?.run?.tools, payload),
    start: (payload) => call(desktop?.run?.start, payload),
    cancel: (runId) => call(desktop?.run?.cancel, { runId }),
    readFile: (targetPath, projectId) => call(desktop?.fs?.read, { path: targetPath, projectId }),
  },
  events: {
    onRunChunk: (cb) => desktop?.events?.onRunChunk?.(cb) ?? (() => {}),
    onIndexProgress: (cb) => desktop?.events?.onIndexProgress?.(cb) ?? (() => {}),
    onAppError: (cb) => desktop?.events?.onAppError?.(cb) ?? (() => {}),
    onExecOutput: (cb) => desktop?.events?.onExecOutput?.(cb) ?? (() => {}),
    onExecState: (cb) => desktop?.events?.onExecState?.(cb) ?? (() => {}),
    onApprovalRequest: (cb) => desktop?.events?.onApprovalRequest?.(cb) ?? (() => {}),
  },
}

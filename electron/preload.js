const { contextBridge, ipcRenderer } = require('electron')

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args)

/**
 * 事件订阅：返回取消函数，渲染端组件卸载时必须调用，避免监听泄漏。
 * @param {string} channel
 */
const subscribe = (channel) => (callback) => {
  if (typeof callback !== 'function') return () => {}
  const listener = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

contextBridge.exposeInMainWorld('pystudy', {
  app: {
    info: invoke('app:info'),
    reportError: invoke('app:reportError'),
  },
  workspace: {
    status: invoke('workspace:status'),
    choose: invoke('workspace:choose'),
    open: invoke('workspace:open'),
    forget: invoke('workspace:forget'),
  },
  model: {
    list: invoke('model:list'),
    save: invoke('model:save'),
    remove: invoke('model:remove'),
    setDefault: invoke('model:setDefault'),
    test: invoke('model:test'),
  },
  exec: {
    run: invoke('exec:run'),
    list: invoke('exec:list'),
    stop: invoke('exec:stop'),
    output: invoke('exec:output'),
    logs: invoke('exec:logs'),
    pending: invoke('exec:pending'),
    approve: invoke('exec:approve'),
    orphans: invoke('exec:orphans'),
    cleanup: invoke('exec:cleanup'),
    portCheck: invoke('exec:portCheck'),
    killPid: invoke('exec:killPid'),
    ptyWrite: invoke('exec:ptyWrite'),
    ptyResize: invoke('exec:ptyResize'),
  },
  project: {
    status: invoke('project:status'),
    choose: invoke('project:choose'),
    importPath: invoke('project:import'),
    open: invoke('project:open'),
    rename: invoke('project:rename'),
    remove: invoke('project:remove'),
    refreshStack: invoke('project:refreshStack'),
    chooseCloneParent: invoke('project:chooseCloneParent'),
    clone: invoke('project:clone'),
  },
  index: {
    status: invoke('index:status'),
    search: invoke('index:search'),
    symbol: invoke('index:symbol'),
    reindex: invoke('project:reindex'),
  },
  artifact: {
    list: invoke('artifact:list'),
    get: invoke('artifact:get'),
    verify: invoke('artifact:verify'),
    feedback: invoke('artifact:feedback'),
    markdown: invoke('artifact:markdown'),
  },
  note: {
    list: invoke('note:list'),
    get: invoke('note:get'),
    save: invoke('note:save'),
    remove: invoke('note:delete'),
    createFolder: invoke('note:createFolder'),
    renameFolder: invoke('note:renameFolder'),
    move: invoke('note:move'),
    generateFromSession: invoke('note:generateFromSession'),
    generateFromArtifact: invoke('note:generateFromArtifact'),
    exportOne: invoke('note:exportOne'),
    exportAll: invoke('note:exportAll'),
  },
  knowledge: {
    list: invoke('kb:list'),
    get: invoke('kb:get'),
    create: invoke('kb:create'),
    update: invoke('kb:update'),
    sources: invoke('kb:sources'),
    proposals: invoke('kb:proposals'),
    apply: invoke('kb:apply'),
    reject: invoke('kb:reject'),
  },
  session: {
    create: invoke('session:create'),    list: invoke('session:list'),
    get: invoke('session:get'),
    rename: invoke('session:rename'),
  },
  run: {
    start: invoke('run:start'),
    cancel: invoke('run:cancel'),
    tools: invoke('run:tools'),
  },
  fs: {
    read: invoke('fs:read'),
  },
  events: {
    onRunChunk: subscribe('run:chunk'),
    onIndexProgress: subscribe('index:progress'),
    onAppError: subscribe('app:error'),
    onExecOutput: subscribe('exec:output'),
    onExecState: subscribe('exec:state'),
    onApprovalRequest: subscribe('approval:request'),
  },
})

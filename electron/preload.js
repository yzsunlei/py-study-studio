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
    backup: invoke('app:backup'),
    restore: invoke('app:restore'),
    checkUpdate: invoke('app:checkUpdate'),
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
  plan: {
    goals: invoke('plan:goals'),
    goalSave: invoke('plan:goalSave'),
    goalDelete: invoke('plan:goalDelete'),
    tasks: invoke('plan:tasks'),
    taskSave: invoke('plan:taskSave'),
    taskDelete: invoke('plan:taskDelete'),
    board: invoke('plan:board'),
    generate: invoke('plan:generate'),
    confirm: invoke('plan:confirm'),
  },
  material: {
    list: invoke('material:list'),
    import: invoke('material:import'),
    chunks: invoke('material:chunks'),
    remove: invoke('material:remove'),
    status: invoke('material:status'),
    embed: invoke('material:embed'),
  },
  search: {
    hybrid: invoke('search:hybrid'),
  },
  code: {
    tree: invoke('code:tree'),
    read: invoke('code:read'),
    symbols: invoke('code:symbols'),
    callers: invoke('code:callers'),
  },
  practice: {
    list: invoke('practice:list'),
    get: invoke('practice:get'),
    save: invoke('practice:save'),
    remove: invoke('practice:remove'),
    generate: invoke('practice:generate'),
    answer: invoke('practice:answer'),
    attempts: invoke('practice:attempts'),
    stats: invoke('practice:stats'),
  },
  memory: {
    list: invoke('memory:list'),
    save: invoke('memory:save'),
    remove: invoke('memory:remove'),
    clear: invoke('memory:clear'),
  },
  profile: {
    get: invoke('profile:get'),
    set: invoke('profile:set'),
    remove: invoke('profile:remove'),
  },
  usage: {
    summary: invoke('usage:summary'),
    record: invoke('usage:record'),
    setBudget: invoke('usage:setBudget'),
    check: invoke('usage:check'),
  },
  review: {
    daily: invoke('review:daily'),
    weekly: invoke('review:weekly'),
    list: invoke('review:list'),
    get: invoke('review:get'),
    timeline: invoke('review:timeline'),
    export: invoke('review:export'),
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

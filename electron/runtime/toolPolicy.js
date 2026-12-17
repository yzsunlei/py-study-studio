/**
 * 工具面收敛：按「基础集合 → 上下文增量 → 权限增量 → 场景增量」的固定顺序计算可见工具，
 * 每一步都记录原因，供会话信息展示。纯函数，不依赖运行时与 Electron。
 */

export const TOOL_IDS = [
  'read_file',
  'list_dir',
  'search_code',
  'symbol_lookup',
  'write_file',
  'apply_patch',
  'run_command',
  'start_process',
  'stop_process',
  'note_write',
  'artifact_emit',
  'knowledge_propose',
]

/** 场景额外工具：chat 为基线，review 只读，lab 出产物，retro 沉淀 */
export const SCENARIO_EXTRA_TOOLS = {
  chat: [],
  review: [],
  lab: ['artifact_emit'],
  retro: ['note_write', 'knowledge_propose'],
}

const READ_TOOLS = ['read_file', 'list_dir']
const RETRIEVAL_TOOLS = ['search_code', 'symbol_lookup']
const WRITE_TOOLS = ['write_file', 'apply_patch']
const EXEC_TOOLS = ['run_command', 'start_process', 'stop_process']

const TOOL_LABELS = {
  read_file: '读文件',
  list_dir: '列目录',
  search_code: '代码检索',
  symbol_lookup: '符号定位',
  write_file: '写文件',
  apply_patch: '结构化修改',
  run_command: '执行命令',
  start_process: '启动长驻进程',
  stop_process: '停止进程',
  note_write: '写笔记',
  artifact_emit: '提交产物',
  knowledge_propose: '知识页提案',
}

function labelOf(id) {
  return TOOL_LABELS[id] ?? id
}

/**
 * @param {{
 *   scenario?: string,
 *   permissions?: { allowWrite?: boolean, allowExec?: boolean, allowNotes?: boolean, allowArtifacts?: boolean },
 *   context?: { hasProject?: boolean, hasIndex?: boolean, hasArtifacts?: boolean, hasNotes?: boolean, hasKnowledge?: boolean },
 *   hasIndex?: boolean,
 * }} [input]
 * @returns {{
 *   scenario: string,
 *   visible: { id: string, name: string, reason: string }[],
 *   hidden: { id: string, name: string, reason: string }[],
 *   ids: string[],
 * }}
 */
export function selectTools(input = {}) {
  const scenario = typeof input.scenario === 'string' ? input.scenario : 'chat'
  const permissions = input.permissions ?? {}
  const context = input.context ?? {}
  const hasProject = context.hasProject === true
  const hasIndex = context.hasIndex === true || input.hasIndex === true
  const readOnly = scenario === 'review'

  /** @type {{ id: string, reason: string }[]} */
  const picked = []
  const reasons = new Map()

  function add(ids, reason) {
    for (const id of ids) {
      if (reasons.has(id)) continue
      reasons.set(id, reason)
      picked.push({ id, reason })
    }
  }

  function hide(ids, reason) {
    for (const id of ids) {
      if (reasons.has(id)) continue
      reasons.set(id, reason)
    }
  }

  // 1. 基础集合：读类工具永远可用（真正的越界由路径守卫兜底）
  add(READ_TOOLS, '基础工具：读取项目内容')

  // 2. 上下文增量：检索类必须同时具备项目与索引，避免暴露必然失败的工具
  if (!hasProject) hide(RETRIEVAL_TOOLS, '当前没有项目，检索类工具不可用')
  else if (!hasIndex) hide(RETRIEVAL_TOOLS, '项目索引未就绪，检索类工具不可用')
  else add(RETRIEVAL_TOOLS, '上下文：项目索引已就绪')

  // 3. 权限增量：写与执行必须显式开启
  if (readOnly) {
    hide(WRITE_TOOLS, '只读场景：不提供任何写工具')
    hide(EXEC_TOOLS, '只读场景：不提供任何执行工具')
  } else {
    if (permissions.allowWrite === true) add(WRITE_TOOLS, '权限：已允许写入项目文件')
    else hide(WRITE_TOOLS, '未开启写入权限')

    if (permissions.allowExec === true) add(EXEC_TOOLS, '权限：已允许执行命令')
    else hide(EXEC_TOOLS, '未开启执行命令权限')
  }

  // 4. 场景增量：只追加本场景专有能力
  const extras = SCENARIO_EXTRA_TOOLS[scenario] ?? []
  for (const id of extras) {
    if (id === 'artifact_emit') {
      if (context.hasArtifacts === true) add([id], '场景：lab 产出学习产物')
      else hide([id], '产物模块尚未接入，暂不暴露')
    } else if (id === 'note_write' || id === 'knowledge_propose') {
      if (context.hasNotes === true || context.hasKnowledge === true) add([id], '场景：沉淀笔记与知识页')
      else hide([id], '笔记与知识模块尚未接入，暂不暴露')
    } else {
      add([id], `场景：${scenario}`)
    }
  }

  const visible = picked.map((item) => ({
    id: item.id,
    name: labelOf(item.id),
    reason: item.reason,
  }))
  const visibleIds = new Set(visible.map((item) => item.id))
  const hidden = TOOL_IDS.filter((id) => !visibleIds.has(id)).map((id) => ({
    id,
    name: labelOf(id),
    reason: reasons.get(id) ?? '当前场景未启用',
  }))

  return { scenario, visible, hidden, ids: visible.map((item) => item.id) }
}

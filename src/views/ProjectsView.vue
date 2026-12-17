<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useProjectStore } from '@/stores/project'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'
import { bridge } from '@/services/bridge'

const project = useProjectStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const INDEX_LABELS = {
  idle: '未索引',
  pending: '待索引',
  indexing: '索引中',
  ready: '已就绪',
  failed: '索引失败',
}

const PHASE_LABELS = {
  walk: '遍历文件',
  parse: '解析入库',
  ready: '已完成',
  failed: '已失败',
}

const renaming = ref(null)
const pendingRemove = ref(null)
const cloneForm = reactive({ url: '', name: '' })
const searchQuery = ref('')
const searchResults = ref([])
const searchFuzzy = ref(false)
const searching = ref(false)
const searched = ref(false)

let unsubscribeIndex = null

const indexInfo = computed(() =>
  project.currentProjectId ? project.indexByProject[project.currentProjectId] ?? null : null,
)
const currentProgress = computed(() =>
  project.currentProjectId ? project.indexProgress[project.currentProjectId] ?? null : null,
)
const indexBusy = computed(
  () =>
    indexInfo.value?.status === 'indexing' ||
    indexInfo.value?.running === true ||
    currentProgress.value?.phase === 'walk' ||
    currentProgress.value?.phase === 'parse',
)
const progressPercent = computed(() => {
  const progress = currentProgress.value
  if (!progress || !progress.total) return 0
  return Math.min(100, Math.round((progress.done / progress.total) * 100))
})
const canSearch = computed(
  () => indexInfo.value?.status === 'ready' && searchQuery.value.trim() !== '' && !searching.value,
)

onMounted(() => {
  unsubscribeIndex = bridge.events.onIndexProgress((payload) => project.applyIndexProgress(payload))
})

// 工作区恢复完成后再拉项目列表与索引状态
watch(
  () => [workspace.ready, workspace.workspacePath],
  async ([ready]) => {
    if (!ready) return
    await project.refresh()
    if (project.currentProjectId) project.loadIndex(project.currentProjectId)
  },
  { immediate: true },
)

onUnmounted(() => {
  unsubscribeIndex?.()
  unsubscribeIndex = null
})

function indexLabel(status) {
  return INDEX_LABELS[status] ?? status
}

function phaseLabel(phase) {
  return PHASE_LABELS[phase] ?? phase
}

function formatTime(value) {
  if (!value) return '从未打开'
  return new Date(value).toLocaleString()
}

async function handleReindex() {
  try {
    await project.reindex()
    toast.success('重建索引已排队')
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleRefreshIndex() {
  try {
    await project.loadIndex()
  } catch (error) {
    toast.error(error.message)
  }
}

async function runSearch() {
  if (!canSearch.value) return
  searching.value = true
  searched.value = false
  try {
    const hits = await project.searchCode({ query: searchQuery.value.trim(), limit: 10 })
    searchResults.value = Array.isArray(hits) ? hits : []
    searchFuzzy.value = searchResults.value.some((hit) => hit.fuzzy)
    searched.value = true
  } catch (error) {
    toast.error(error.message)
  } finally {
    searching.value = false
  }
}

async function handleChooseWorkspace() {
  try {
    const ok = await workspace.choose()
    if (!ok) return
    toast.success('工作区已就绪')
    await project.refresh()
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleForgetWorkspace() {
  try {
    await workspace.forget()
    await project.refresh()
    toast.success('已取消绑定，磁盘文件不会被删除')
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleImport() {
  try {
    const imported = await project.choose()
    if (!imported) return
    toast.success(`已导入项目「${imported.name}」`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleOpen(record) {
  try {
    await project.open(record.id)
    toast.success(`已切换到「${record.name}」`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleRefreshStack(record) {
  try {
    await project.refreshStack(record.id)
    await project.loadIndex(record.id)
    toast.success('技术栈已重新识别，索引已排队重建')
  } catch (error) {
    toast.error(error.message)
  }
}

function startRename(record) {
  renaming.value = { id: record.id, name: record.name }
}

async function submitRename() {
  const target = renaming.value
  if (!target) return
  try {
    await project.rename(target.id, target.name)
    renaming.value = null
    toast.success('项目已重命名')
  } catch (error) {
    toast.error(error.message)
  }
}

function askRemove(record) {
  pendingRemove.value = { project: record, stopProcesses: record.runningCount > 0 }
}

async function confirmRemove() {
  const target = pendingRemove.value
  if (!target) return
  try {
    const result = await project.remove(target.project.id, target.stopProcesses)
    pendingRemove.value = null
    toast.success(
      result?.stopped > 0
        ? `已移除登记并停止 ${result.stopped} 个进程，磁盘代码未改动`
        : '已移除登记，磁盘代码未改动',
    )
  } catch (error) {
    toast.error(error.message)
  }
}

async function pickCloneParent() {
  try {
    await project.chooseCloneParent()
  } catch (error) {
    toast.error(error.message)
  }
}

async function startClone() {
  if (!project.cloneParent) {
    toast.error('请先选择克隆目标目录')
    return
  }
  if (!cloneForm.url.trim()) {
    toast.error('请输入仓库地址')
    return
  }
  try {
    const imported = await project.clone({ url: cloneForm.url.trim(), name: cloneForm.name.trim() })
    if (imported) {
      toast.success(`已克隆并登记「${imported.name}」`)
      cloneForm.url = ''
      cloneForm.name = ''
    }
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <header class="panel-head">
      <h2>项目</h2>
      <span class="module-tag">模块 05</span>
    </header>
    <div class="empty">
      <p>项目登记依赖工作区数据库。先选择一个工作区目录，再导入具体项目。</p>
      <button class="btn primary" :disabled="workspace.loading" @click="handleChooseWorkspace">
        选择工作区目录
      </button>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>项目列表</h2>
        <span class="module-tag">模块 05</span>
        <span v-if="project.current" class="badge active">当前：{{ project.current.name }}</span>
      </header>

      <div v-if="project.dbError" class="inline-warning">
        数据库不可用，暂时无法登记项目：{{ project.dbError.message }}
        <span class="error-code">{{ project.dbError.code }}</span>
      </div>

      <div v-if="project.error" class="inline-error">
        {{ project.error.message }}
        <span class="error-code">{{ project.error.code }}</span>
      </div>

      <div class="row project-toolbar">
        <button class="btn primary" :disabled="project.loading || !project.dbReady" @click="handleImport">
          导入本地项目
        </button>
        <button class="btn" :disabled="project.loading" @click="project.refresh">刷新列表</button>
        <span class="hint">导入只登记目录，不会移动或修改磁盘上的代码。</span>
      </div>

      <p v-if="project.projects.length === 0" class="empty-hint">
        还没有登记任何项目。选择一个包含代码的目录即可开始。
      </p>

      <ul v-else class="project-list">
        <li v-for="record in project.projects" :key="record.id" class="project-card">
          <div class="project-main">
            <div class="project-title">
              <strong>{{ record.name }}</strong>
              <span v-if="record.id === project.currentProjectId" class="badge active">当前项目</span>
              <span class="badge">{{ indexLabel(record.indexStatus) }}</span>
              <span v-if="!record.accessible" class="badge warn">目录不可访问</span>
              <span v-if="record.runningCount > 0" class="badge warn">
                {{ record.runningCount }} 个进程运行中
              </span>
            </div>
            <div class="project-meta mono">{{ record.rootPath }}</div>
            <div class="project-meta">
              <template v-if="record.stack?.languages?.length">
                语言：{{ record.stack.languages.map((item) => `${item.name} ${item.percent}%`).join(' · ') }}
              </template>
              <template v-else>语言：未识别</template>
              <template v-if="record.stack?.packageManager"> · 包管理器：{{ record.stack.packageManager }}</template>
              <template v-if="record.stack?.recognized === false"> · 未识别特征文件</template>
            </div>
            <div class="project-meta">最近打开：{{ formatTime(record.lastOpenedAt) }}</div>
          </div>

          <div class="project-actions">
            <button
              class="btn"
              :disabled="record.id === project.currentProjectId || !record.accessible"
              @click="handleOpen(record)"
            >
              打开
            </button>
            <button class="btn" :disabled="!record.accessible" @click="handleRefreshStack(record)">
              重识别
            </button>
            <button class="btn" @click="startRename(record)">重命名</button>
            <button class="btn danger" @click="askRemove(record)">移除</button>
          </div>

          <div v-if="renaming?.id === record.id" class="inline-form">
            <input v-model="renaming.name" type="text" class="mono" maxlength="80" />
            <button class="btn primary" @click="submitRename">保存</button>
            <button class="btn" @click="renaming = null">取消</button>
          </div>

          <div v-if="pendingRemove?.project.id === record.id" class="confirm-box">
            <p class="confirm-text">移除登记不会删除磁盘上的代码，只会删除该项目的数据库记录。</p>
            <p v-if="record.runningCount > 0" class="confirm-text warn-text">
              该项目还有 {{ record.runningCount }} 个未结束的进程，确认后将一并停止。
            </p>
            <label v-if="record.runningCount > 0" class="confirm-check">
              <input v-model="pendingRemove.stopProcesses" type="checkbox" />
              <span>一并停止这些进程</span>
            </label>
            <div class="row">
              <button class="btn danger" @click="confirmRemove">确认移除</button>
              <button class="btn" @click="pendingRemove = null">取消</button>
            </div>
          </div>
        </li>
      </ul>
    </section>

    <section v-if="project.current" class="panel">
      <header class="panel-head">
        <h2>当前项目</h2>
        <span class="badge">{{ indexLabel(project.current.indexStatus) }}</span>
      </header>

      <dl class="kv">
        <div>
          <dt>名称</dt>
          <dd>{{ project.current.name }}</dd>
        </div>
        <div>
          <dt>项目根</dt>
          <dd class="mono">{{ project.current.rootPath }}</dd>
        </div>
        <div>
          <dt>最近打开</dt>
          <dd>{{ formatTime(project.current.lastOpenedAt) }}</dd>
        </div>
        <div>
          <dt>文件扫描</dt>
          <dd>
            {{ project.current.stack?.filesScanned ?? 0 }} 个（已跳过忽略目录与大文件）
            <span v-if="project.current.stack?.truncated" class="badge warn">已达上限</span>
          </dd>
        </div>
      </dl>

      <div v-if="project.current.stack" class="stack">
        <div class="stack-row">
          <span class="stack-label">语言 Top3</span>
          <div v-if="project.current.stack.languages.length" class="stack-tags">
            <span v-for="item in project.current.stack.languages" :key="item.name" class="badge">
              {{ item.name }} {{ item.percent }}%（{{ item.files }}）
            </span>
          </div>
          <span v-else class="hint">未识别到代码文件</span>
        </div>

        <div class="stack-row">
          <span class="stack-label">包管理器</span>
          <span>{{ project.current.stack.packageManager ?? '未识别' }}</span>
        </div>

        <div class="stack-row">
          <span class="stack-label">框架</span>
          <div v-if="project.current.stack.frameworks.length" class="stack-tags">
            <span v-for="name in project.current.stack.frameworks" :key="name" class="badge">
              {{ name }}
            </span>
          </div>
          <span v-else class="hint">未识别</span>
        </div>

        <div v-if="project.current.stack.scripts.length" class="stack-row">
          <span class="stack-label">常用脚本</span>
          <div class="stack-tags">
            <span v-for="name in project.current.stack.scripts" :key="name" class="badge mono">
              {{ name }}
            </span>
          </div>
        </div>

        <div v-if="project.current.stack.entries.length" class="stack-row">
          <span class="stack-label">候选入口</span>
          <div class="stack-tags">
            <span v-for="name in project.current.stack.entries" :key="name" class="badge mono">
              {{ name }}
            </span>
          </div>
        </div>
      </div>

      <p class="hint">
        索引状态由 06 模块驱动；忽略规则取自内置集合与项目根
        <code>.pystudyignore</code>，改动后点击「重识别」重新读取。
      </p>
    </section>

    <section v-if="project.current" class="panel">
      <header class="panel-head">
        <h2>代码索引</h2>
        <span class="module-tag">模块 06</span>
        <span class="badge">{{ indexLabel(indexInfo?.status ?? project.current.indexStatus) }}</span>
        <span v-if="indexInfo?.degraded" class="badge warn">降级索引</span>
      </header>

      <div v-if="currentProgress && currentProgress.phase !== 'ready'" class="index-progress">
        <div class="index-progress-head">
          <span>{{ phaseLabel(currentProgress.phase) }}</span>
          <span class="mono">{{ currentProgress.done }} / {{ currentProgress.total || '—' }}</span>
        </div>
        <div class="index-bar">
          <div class="index-bar-fill" :style="{ width: `${progressPercent}%` }"></div>
        </div>
      </div>

      <div v-if="indexInfo?.error" class="inline-error">
        {{ indexInfo.error.message }}
        <span class="error-code">{{ indexInfo.error.code }}</span>
      </div>

      <dl class="kv">
        <div>
          <dt>已索引文件</dt>
          <dd>{{ indexInfo?.files ?? 0 }}</dd>
        </div>
        <div>
          <dt>符号</dt>
          <dd>{{ indexInfo?.symbols ?? 0 }}</dd>
        </div>
        <div>
          <dt>依赖边</dt>
          <dd>{{ indexInfo?.edges ?? 0 }}</dd>
        </div>
        <div>
          <dt>符号引擎</dt>
          <dd>
            {{ indexInfo?.engine === 'tree-sitter' ? 'tree-sitter（AST）' : '正则抽取' }}
            <span v-if="indexInfo?.engine !== 'tree-sitter'" class="badge warn">grammar 未接入</span>
          </dd>
        </div>
        <div>
          <dt>全文检索</dt>
          <dd>
            {{ indexInfo?.fts ? 'SQLite FTS5' : 'LIKE 降级' }}
            <span v-if="indexInfo && !indexInfo.fts" class="badge warn">FTS5 不可用</span>
          </dd>
        </div>
        <div>
          <dt>上次索引</dt>
          <dd>{{ indexInfo?.lastIndexedAt ? new Date(indexInfo.lastIndexedAt).toLocaleString() : '尚未建立' }}</dd>
        </div>
      </dl>

      <p v-if="indexInfo?.degraded" class="hint">
        当前为降级索引：符号抽取使用正则、检索在 FTS5 不可用时退化为 LIKE。命中率低于 AST + FTS5，
        但结果仍带真实 path:line，不会伪造位置。
      </p>

      <div class="row">
        <button class="btn primary" :disabled="indexBusy || !project.current.accessible" @click="handleReindex">
          {{ indexBusy ? '索引进行中…' : '重建索引' }}
        </button>
        <button class="btn" @click="handleRefreshIndex">刷新状态</button>
        <span class="hint">重建会重新读取文件，只改动变化的文件内容。</span>
      </div>

      <div class="row index-search-row">
        <input
          v-model="searchQuery"
          type="text"
          class="mono"
          placeholder="如 useEffect、get_user_by_id、req.body，支持 path:src lang:py symbol:"
          @keyup.enter="runSearch"
        />
        <button class="btn" :disabled="!canSearch" @click="runSearch">
          {{ searching ? '检索中…' : '试检索' }}
        </button>
      </div>

      <div v-if="searchFuzzy" class="inline-warning">
        精确匹配无结果，已降级为宽松匹配（OR），请按需补充上下文。
      </div>

      <ul v-if="searchResults.length > 0" class="search-results">
        <li v-for="hit in searchResults" :key="`${hit.path}:${hit.line}:${hit.symbol ?? ''}`" class="search-hit">
          <div class="search-hit-head">
            <span class="mono">{{ hit.path }}:{{ hit.line }}</span>
            <span v-if="hit.symbol" class="badge">{{ hit.kind ?? 'symbol' }} {{ hit.symbol }}</span>
            <span v-if="hit.fuzzy" class="badge warn">宽松匹配</span>
            <span class="hint">行 {{ hit.startLine }}–{{ hit.endLine }}</span>
          </div>
          <pre class="search-hit-snippet">{{ hit.snippet }}</pre>
        </li>
      </ul>
      <p v-else-if="searched && !searching" class="empty-hint">未在项目中找到匹配内容。</p>
      <p v-else class="hint">检索只在索引范围内进行；被忽略目录与大文件不会被返回。</p>
    </section>

    <section class="panel">
      <header class="panel-head">
        <h2>克隆仓库</h2>
        <span v-if="project.cloning" class="badge active">克隆中…</span>
      </header>

      <div class="form-grid">
        <label class="field field-wide">
          <span>仓库地址</span>
          <input
            v-model="cloneForm.url"
            type="text"
            class="mono"
            placeholder="https://github.com/user/repo.git 或 git@github.com:user/repo.git"
          />
        </label>
        <label class="field">
          <span>目标父目录</span>
          <input v-model="project.cloneParent" type="text" class="mono" placeholder="点击右侧选择目录" readonly />
        </label>
        <div class="field">
          <span>&nbsp;</span>
          <button class="btn" @click="pickCloneParent">选择目录</button>
        </div>
        <label class="field">
          <span>目录名（可选）</span>
          <input v-model="cloneForm.name" type="text" class="mono" placeholder="留空则取仓库名" />
        </label>
      </div>

      <div class="row">
        <button class="btn primary" :disabled="project.cloning" @click="startClone">
          {{ project.cloning ? '等待审批/克隆中…' : '克隆并登记' }}
        </button>
      </div>
      <p class="hint">
        克隆命令走执行层策略与审批，进度与输出在「工作台」的进程面板查看；失败不会登记项目。
      </p>
    </section>

    <section class="panel">
      <header class="panel-head">
        <h2>工作区</h2>
      </header>
      <dl class="kv">
        <div>
          <dt>当前工作区</dt>
          <dd class="mono">{{ workspace.workspacePath }}</dd>
        </div>
        <div>
          <dt>数据区</dt>
          <dd class="mono">{{ workspace.dirs?.data ?? '—' }}</dd>
        </div>
      </dl>
      <div class="row">
        <button class="btn" :disabled="workspace.loading" @click="handleChooseWorkspace">
          切换工作区
        </button>
        <button class="btn danger" :disabled="workspace.loading" @click="handleForgetWorkspace">
          取消绑定
        </button>
      </div>
      <p class="hint">取消绑定只解除记录，不会删除工作区里的 <code>.pystudy/</code> 与其他文件。</p>
    </section>
  </template>
</template>

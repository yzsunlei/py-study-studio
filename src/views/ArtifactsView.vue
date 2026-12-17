<script setup>
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useArtifactStore } from '@/stores/artifact'
import { bridge } from '@/services/bridge'
import { useProjectStore } from '@/stores/project'
import { useWorkspaceStore } from '@/stores/workspace'
import { useWorkbenchStore } from '@/stores/workbench'
import { useToastStore } from '@/stores/toast'

const artifact = useArtifactStore()
const project = useProjectStore()
const workspace = useWorkspaceStore()
const workbench = useWorkbenchStore()
const toast = useToastStore()
const router = useRouter()

const TYPE_LABELS = { lab: '实验', scaffold: '骨架', exercise: '练习', review: '评审' }
const TYPE_HINTS = {
  lab: '最小练习：目标、步骤与可执行验证',
  scaffold: '项目骨架：文件结构与启动方式',
  exercise: '带隐藏测试的练习：题干、起始代码与评分点',
  review: '代码评审：改动摘要与带位置的问题清单',
}
const STATUS_LABELS = { unverified: '未验证', passed: '验证通过', failed: '验证失败' }

const fixOpen = ref(false)

const detail = computed(() => artifact.detail)
const progress = computed(() => artifact.detail?.verification ?? null)

// 工作区恢复完成后再加载产物；onMounted 时数据库通常尚未就绪
watch(
  () => [workspace.ready, workspace.workspacePath],
  async ([ready]) => {
    if (!ready) return
    await project.refresh()
    await load()
  },
  { immediate: true },
)

watch(
  () => project.currentProjectId,
  () => {
    artifact.selectedId = null
    artifact.detail = null
    load()
  },
)

async function load() {
  if (!workspace.ready) return
  await artifact.refresh(project.currentProjectId)
  const first = artifact.items[0]
  if (!artifact.selectedId && first) await handleSelect(first)
}

function typeLabel(type) {
  return TYPE_LABELS[type] ?? type
}

function statusLabel(status) {
  return STATUS_LABELS[status] ?? status
}

function formatTime(value) {
  if (!value) return '未知'
  return new Date(value).toLocaleString()
}

function stepText(step) {
  if (typeof step === 'string') return step
  const title = step?.title ?? ''
  const detailText = step?.detail ?? ''
  if (title && detailText) return `${title}：${detailText}`
  return title || detailText
}

function issuePosition(issue) {
  const location = issue?.location ?? issue ?? {}
  const start = location.startLine ?? location.line ?? null
  const end = location.endLine ?? null
  if (end && start && end !== start) return `${location.path}:${start}-${end}`
  return start ? `${location.path}:${start}` : String(location.path ?? '')
}

const bodySections = computed(() => {
  const record = detail.value
  if (!record) return []
  const body = record.body ?? {}
  const sections = []

  function push(label, section) {
    if (!section) return
    if (section.items && section.items.length === 0) return
    if (section.issues && section.issues.length === 0) return
    if (section.text !== undefined && !section.text) return
    sections.push({ label, ...section })
  }

  if (record.type === 'lab') {
    if (body.goal) push('目标', { text: body.goal })
    if (Array.isArray(body.prerequisites) && body.prerequisites.length > 0) {
      push('前置知识', { items: body.prerequisites.map(String) })
    }
    push('步骤', { items: (body.steps ?? []).map((step, index) => `${index + 1}. ${stepText(step)}`) })
    if (Array.isArray(body.pitfalls) && body.pitfalls.length > 0) {
      push('常见错误', { items: body.pitfalls.map(String) })
    }
  } else if (record.type === 'scaffold') {
    push('文件结构', {
      items: (body.files ?? []).map((file) =>
        typeof file === 'string' ? file : `${file.path}${file.purpose ? ` — ${file.purpose}` : ''}`,
      ),
    })
    if (body.startCommand) push('启动命令', { code: body.startCommand })
  } else if (record.type === 'exercise') {
    push('题干', { text: body.prompt })
    if (body.startingCode) push('起始代码', { code: body.startingCode })
    if (body.hiddenTests) push('隐藏测试', { text: body.hiddenTests })
    if (Array.isArray(body.scoring) && body.scoring.length > 0) {
      push('评分点', { items: body.scoring.map(String) })
    }
  } else if (record.type === 'review') {
    if (body.summary) push('改动摘要', { text: body.summary })
    if (body.risk) push('风险等级', { text: body.risk })
    push('问题清单', {
      issues: (body.issues ?? []).map((issue) => {
        const location = issue?.location ?? issue ?? {}
        return {
          position: issuePosition(issue),
          path: location.path ?? '',
          line: location.startLine ?? location.line ?? 1,
          reason: issue.reason,
          suggestion: issue.suggestion,
        }
      }),
    })
  }

  return sections
})

async function handleSelect(item) {
  const record = await artifact.select(item.id)
  if (record?.status === 'failed') await artifact.loadFeedback(record.id)
  fixOpen.value = false
}

async function handleVerify() {
  const record = detail.value
  if (!record) return
  try {
    const result = await artifact.verify(record.id)
    if (result.status === 'passed') {
      toast.success(`验证通过（第 ${result.verifyCount} 次验证，退出码 0）`)
    } else {
      toast.error(`验证失败：${result.verification?.reason ?? result.lastError ?? '退出码非 0'}`)
      await artifact.loadFeedback(result.id)
    }
    await artifact.refresh(project.currentProjectId)
  } catch (error) {
    toast.error(error.message)
  }
}

async function jumpTo(path, line) {
  if (!path) return
  try {
    await workbench.openCitation(path, line || 1, detail.value.projectId)
    router.push('/workbench')
  } catch (error) {
    toast.error(error.message)
  }
}

async function jumpSource(source) {
  await jumpTo(source.path, source.startLine ?? 1)
}

async function copyMarkdown() {
  const record = detail.value
  if (!record) return
  const result = artifact.markdown ?? (await artifact.loadMarkdown(record.id))
  if (!result) return
  try {
    await navigator.clipboard.writeText(result.markdown)
    toast.success('Markdown 已复制')
  } catch {
    toast.error('复制失败，可在下方预览中手动选择')
  }
}

function saveAsNote() {
  const record = detail.value
  if (!record) return
  bridge.note
    .generateFromArtifact(record.id)
    .then((result) => {
      toast.success(`已保存为笔记《${result?.note?.title ?? record.title}》，可在「笔记」中查看`)
    })
    .catch((error) => toast.error(error.message))
}

async function startFix() {
  const record = detail.value
  if (!record) return
  const feedback = artifact.feedback ?? (await artifact.loadFeedback(record.id))
  if (!feedback) return
  workbench.sessionId = record.sessionId || null
  workbench.setPendingPrompt(feedback.content)
  fixOpen.value = false
  router.push('/workbench')
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <header class="panel-head">
      <h2>学习产物</h2>
      <span class="module-tag">模块 08</span>
    </header>
    <div class="empty">
      <p>产物需要写入工作区数据库，并依赖项目根校验来源。先选择工作区与项目。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>产物中心</h2>
        <span class="module-tag">模块 08</span>
        <span class="badge">{{ artifact.items.length }} 条</span>
        <span v-if="project.current" class="badge active">当前项目：{{ project.current.name }}</span>
      </header>

      <div class="row artifact-toolbar">
        <label class="field">
          <span>类型</span>
          <select v-model="artifact.filters.type" @change="load">
            <option value="">全部</option>
            <option v-for="(label, value) in TYPE_LABELS" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label class="field">
          <span>状态</span>
          <select v-model="artifact.filters.status" @change="load">
            <option value="">全部</option>
            <option value="unverified">未验证</option>
            <option value="passed">验证通过</option>
            <option value="failed">验证失败</option>
          </select>
        </label>
        <button class="btn" :disabled="artifact.loading" @click="load">刷新</button>
        <span class="hint">状态只由验证进程的退出码决定，未验证不会显示为完成。</span>
      </div>

      <div v-if="artifact.error" class="inline-error">
        {{ artifact.error.message }}
        <span class="error-code">{{ artifact.error.code }}</span>
      </div>

      <p v-if="artifact.items.length === 0" class="empty-hint">
        还没有产物。在「工作台」选择「实验生成」场景，让 Agent 用 artifact_emit 提交带来源与验证命令的产物。
      </p>

      <div v-else class="artifact-layout">
        <ul class="artifact-list">
          <li
            v-for="item in artifact.items"
            :key="item.id"
            class="artifact-item"
            :class="{ active: item.id === artifact.selectedId }"
            @click="handleSelect(item)"
          >
            <div class="artifact-item-head">
              <strong>{{ item.title }}</strong>
              <span class="artifact-status" :class="item.status">{{ statusLabel(item.status) }}</span>
            </div>
            <div class="artifact-item-meta">
              <span class="badge">{{ typeLabel(item.type) }}</span>
              <span class="hint">{{ formatTime(item.createdAt) }}</span>
              <span v-if="item.verifyCount > 0" class="hint">验证 {{ item.verifyCount }} 次</span>
            </div>
            <p v-if="item.summary" class="artifact-item-summary">{{ item.summary }}</p>
          </li>
        </ul>

        <div v-if="detail" class="artifact-detail">
          <header class="artifact-detail-head">
            <div>
              <h3>{{ detail.title }}</h3>
              <p class="hint">{{ TYPE_HINTS[detail.type] ?? detail.type }} · 生成于 {{ formatTime(detail.createdAt) }}</p>
            </div>
            <span class="artifact-status" :class="detail.status">{{ statusLabel(detail.status) }}</span>
          </header>

          <p v-if="detail.summary" class="artifact-summary">{{ detail.summary }}</p>

          <section v-for="section in bodySections" :key="section.label" class="artifact-section">
            <h4>{{ section.label }}</h4>
            <p v-if="section.text">{{ section.text }}</p>
            <pre v-if="section.code" class="artifact-code">{{ section.code }}</pre>
            <ul v-if="section.items" class="artifact-items">
              <li v-for="(item, index) in section.items" :key="index">{{ item }}</li>
            </ul>
            <ul v-if="section.issues" class="issue-list">
              <li v-for="(issue, index) in section.issues" :key="index">
                <button class="artifact-issue-path mono" @click="jumpTo(issue.path, issue.line)">
                  {{ issue.position }}
                </button>
                <span>{{ issue.reason }}</span>
                <span class="hint">建议：{{ issue.suggestion }}</span>
              </li>
            </ul>
          </section>

          <section class="artifact-section">
            <h4>来源</h4>
            <div class="stack-tags">
              <button
                v-for="source in detail.sources"
                :key="`${source.path}:${source.startLine}`"
                class="btn artifact-source"
                @click="jumpSource(source)"
              >
                {{ source.path }}:{{ source.startLine }}<template v-if="source.endLine && source.endLine !== source.startLine">-{{ source.endLine }}</template>
              </button>
            </div>
          </section>

          <section class="artifact-section">
            <h4>验证</h4>
            <p v-if="detail.verify" class="mono artifact-command">{{ detail.verify.command }}</p>
            <p v-else class="hint">该类型不要求可执行验证（review 允许无 verify）。</p>
            <p v-if="detail.verify" class="hint">
              目录：<code>{{ detail.verify.cwdRel || '.' }}</code> · 超时 {{ Math.round((detail.verify.timeoutMs || 300000) / 1000) }}s
              · 已执行 {{ detail.verifyCount }} 次
            </p>
            <p v-if="detail.lastError" class="inline-error">
              失败原因：{{ detail.lastError }}
            </p>
            <p v-if="progress?.expectMatched !== null && progress?.expectMatched !== undefined" class="hint">
              输出匹配（仅展示，不参与判定）：{{ progress.expectMatched ? '匹配' : '未匹配' }}
            </p>
            <pre v-if="detail.lastOutput" class="artifact-output">{{ detail.lastOutput }}</pre>
          </section>

          <div class="row artifact-actions">
            <button
              class="btn primary"
              :disabled="!artifact.canVerify || artifact.verifying"
              @click="handleVerify"
            >
              {{ artifact.verifying ? '验证中…' : detail.status === 'unverified' ? '验证' : '重新验证' }}
            </button>
            <button v-if="detail.status === 'failed'" class="btn" @click="fixOpen = true">在会话中修复</button>
            <button class="btn" @click="copyMarkdown">复制 Markdown</button>
            <button class="btn" @click="saveAsNote">保存为笔记</button>
            <span class="hint">验证经执行层策略与审批；失败会把真实输出带给会话。</span>
          </div>

          <div v-if="fixOpen" class="confirm-box">
            <p class="confirm-text">将把失败详情预填到原会话的输入框，不会自动发起运行；确认后由你点击发送。</p>
            <pre v-if="artifact.feedback" class="artifact-output">{{ artifact.feedback.content }}</pre>
            <div class="row">
              <button class="btn primary" @click="startFix">前往会话并预填</button>
              <button class="btn" @click="fixOpen = false">取消</button>
            </div>
          </div>

          <pre v-if="artifact.markdown" class="artifact-output">{{ artifact.markdown.markdown }}</pre>
        </div>

        <p v-else class="empty-hint">选择左侧产物查看详情与来源。</p>
      </div>
    </section>
  </template>
</template>

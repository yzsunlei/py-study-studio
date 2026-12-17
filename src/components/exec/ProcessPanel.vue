<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useExecStore } from '@/stores/exec'
import { useProjectStore } from '@/stores/project'
import { useToastStore } from '@/stores/toast'

const exec = useExecStore()
const project = useProjectStore()
const toast = useToastStore()

const form = reactive({ command: '', cwd: '.', port: '', viaPty: false })
const selectedId = ref(null)
const logMode = ref('stream')
const logLines = ref([])
const logTotal = ref(0)
const nowTick = ref(Date.now())
let ticker = null

const STATUS_LABELS = {
  queued: '排队',
  policy_check: '判决中',
  awaiting_approval: '待审批',
  spawning: '启动中',
  running: '运行中',
  done: '已结束',
  stopped: '已停止',
  timed_out: '已超时',
  rejected: '已拒绝',
  orphaned: '遗留',
}

const KIND_LABELS = {
  query: '查询',
  build: '构建/测试',
  install: '安装',
  daemon: '长驻服务',
}

onMounted(() => {
  exec.init()
  ticker = setInterval(() => {
    nowTick.value = Date.now()
  }, 1000)
})

onUnmounted(() => {
  if (ticker) clearInterval(ticker)
})

const selected = computed(() => (selectedId.value ? exec.processById(selectedId.value) : null))

const outputLines = computed(() => {
  if (!selectedId.value) return []
  if (logMode.value === 'file') return logLines.value
  const entry = exec.outputOf(selectedId.value)
  const lines = entry.lines.slice(-400)
  if (entry.buffer) lines.push({ stream: 'stdout', text: entry.buffer })
  return lines
})

function statusLabel(status) {
  return STATUS_LABELS[status] ?? status
}

function kindLabel(kind) {
  return KIND_LABELS[kind] ?? kind
}

function durationText(record) {
  const start = record.startedAt ?? nowTick.value
  const end = record.endedAt ?? nowTick.value
  const seconds = Math.max(0, Math.round((end - start) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m${String(seconds % 60).padStart(2, '0')}s`
}

async function runCommand() {
  const command = form.command.trim()
  if (!command) {
    toast.error('请输入要执行的命令')
    return
  }

  try {
    const result = await exec.run({
      command,
      cwd: form.cwd.trim() || '.',
      projectId: project.currentProjectId,
      port: form.port ? Number(form.port) : null,
      viaPty: form.viaPty,
    })
    if (result?.processId) {
      selectedId.value = result.processId
      logMode.value = 'stream'
    }
    if (result?.status === 'rejected') {
      toast.error(result.reasons?.[0] ?? '命令被拒绝执行')
    }
  } catch (error) {
    toast.error(error.message)
  }
}

async function stopProcess(record) {
  try {
    await exec.stop(record.id)
    toast.success('已请求停止进程')
  } catch (error) {
    toast.error(error.message)
  }
}

async function selectProcess(record) {
  selectedId.value = record.id
  logMode.value = 'stream'
  await exec.loadOutput(record.id)
}

async function showFileLog(record) {
  selectedId.value = record.id
  try {
    const result = await exec.loadLogs(record.id, { offset: -500, limit: 500 })
    logLines.value = Array.isArray(result?.lines) ? result.lines : []
    logTotal.value = result?.total ?? logLines.value.length
    logMode.value = 'file'
  } catch (error) {
    toast.error(error.message)
  }
}

async function killPortOwner() {
  const owner = exec.lastRun?.owner
  if (!owner?.pid) return
  try {
    await exec.killPid(owner.pid)
    toast.success(`已结束占用端口进程 ${owner.pid}`)
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section class="panel">
    <header class="panel-head">
      <h2>命令执行</h2>
      <span class="module-tag">模块 04</span>
      <span v-if="exec.running" class="badge active">执行中…</span>
    </header>

    <div class="exec-form">
      <label class="field field-wide">
        <span>命令</span>
        <input
          v-model="form.command"
          type="text"
          class="mono"
          placeholder="例如 npm install 或 npm run dev"
          @keyup.enter="runCommand"
        />
      </label>
      <label class="field">
        <span>工作目录</span>
        <input v-model="form.cwd" type="text" class="mono" placeholder="." />
      </label>
      <label class="field">
        <span>期望端口（可选）</span>
        <input v-model="form.port" type="number" min="1" placeholder="启动前检查占用" />
      </label>
      <label class="field checkbox">
        <input v-model="form.viaPty" type="checkbox" />
        <span>交互式终端</span>
      </label>
      <div class="field exec-submit">
        <button
          class="btn primary"
          :disabled="exec.running || !project.currentProjectId"
          @click="runCommand"
        >
          {{ exec.running ? '处理中…' : '执行' }}
        </button>
      </div>
    </div>

    <div v-if="!project.currentProjectId" class="inline-warning">
      还没有打开项目，命令无处执行。请先在「项目」页导入并打开一个项目。
    </div>

    <p class="hint">
      命令会先经过策略判决：查询类直接执行，破坏性、安装与联网类需人工批准，提权与越界直接拒绝。
    </p>

    <div v-if="exec.lastRun?.status === 'rejected'" class="inline-error">
      <span>{{ exec.lastRun.reasons?.[0] ?? '命令被拒绝' }}</span>
      <span class="error-code">{{ exec.lastRun.code }}</span>
    </div>

    <div v-if="exec.lastRun?.owner" class="inline-warning">
      端口被 PID {{ exec.lastRun.owner.pid }}（{{ exec.lastRun.owner.command ?? '未知进程' }}）占用。
      <button class="btn danger" @click="killPortOwner">结束占用者</button>
    </div>

    <div v-if="exec.error" class="inline-error">
      {{ exec.error.message }}
      <span class="error-code">{{ exec.error.code }}</span>
    </div>

    <div class="row exec-toolbar">
      <button class="btn" :disabled="exec.loading" @click="exec.load">刷新进程</button>
      <span class="hint">退出应用时会统一停止未结束的进程。</span>
    </div>

    <p v-if="exec.processes.length === 0" class="empty-hint">
      还没有执行记录。输入命令后点击执行。
    </p>

    <ul v-else class="process-list">
      <li v-for="record in exec.processes" :key="record.id" class="process-row">
        <div class="process-main">
          <div class="process-title">
            <span class="badge" :class="`status-${record.status}`">{{ statusLabel(record.status) }}</span>
            <code class="process-cmd">{{ record.cmd }}</code>
          </div>
          <div class="process-meta mono">
            {{ record.cwd }} · {{ kindLabel(record.kind) }}
            <template v-if="record.pid"> · PID {{ record.pid }}</template>
            <template v-if="record.port"> · 端口 {{ record.port }}</template>
            · {{ durationText(record) }}
            <template v-if="record.exitCode !== null"> · 退出码 {{ record.exitCode }}</template>
            <template v-if="record.errorCode"> · {{ record.errorCode }}</template>
          </div>
        </div>
        <div class="process-actions">
          <button class="btn" @click="selectProcess(record)">输出</button>
          <button class="btn" @click="showFileLog(record)">全量日志</button>
          <button
            v-if="!['done', 'stopped', 'timed_out', 'rejected', 'orphaned'].includes(record.status)"
            class="btn danger"
            @click="stopProcess(record)"
          >
            停止
          </button>
        </div>
      </li>
    </ul>
  </section>

  <section v-if="selected" class="panel">
    <header class="panel-head">
      <h2>{{ logMode === 'file' ? '全量日志' : '实时输出' }}</h2>
      <span class="badge">{{ selected.id.slice(0, 8) }}</span>
      <span v-if="logMode === 'file'" class="hint">共 {{ logTotal }} 行</span>
      <span v-else class="hint">内存保留最近 2000 行</span>
    </header>

    <pre v-if="outputLines.length > 0" class="exec-output mono"><template
      v-for="(line, index) in outputLines"
      :key="index"
    ><span :class="{ 'line-stderr': line.stream === 'stderr' }">{{ line.text }}</span>
</template></pre>
    <p v-else class="empty-hint">暂无输出。</p>
  </section>
</template>

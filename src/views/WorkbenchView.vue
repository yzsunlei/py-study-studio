<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useWorkbenchStore } from '@/stores/workbench'
import { useNoteStore } from '@/stores/note'
import { useProjectStore } from '@/stores/project'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'
import ChatMessage from '@/components/chat/ChatMessage.vue'
import ChatComposer from '@/components/chat/ChatComposer.vue'
import FilePeek from '@/components/chat/FilePeek.vue'
import ProcessPanel from '@/components/exec/ProcessPanel.vue'

const workbench = useWorkbenchStore()
const note = useNoteStore()
const project = useProjectStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const logRef = ref(null)
const showTools = ref(false)
const savingNote = ref(false)

const scenarios = [
  { value: 'chat', label: '对话' },
  { value: 'review', label: '代码审查' },
  { value: 'lab', label: '实验生成' },
  { value: 'retro', label: '复盘沉淀' },
]

const sessionTitle = computed(
  () => workbench.currentSession?.title || '新会话',
)

const hasMessages = computed(() => workbench.messages.length > 0)
const projectId = computed(() => project.currentProjectId)

onMounted(async () => {
  workbench.init()
})

// 工作区恢复完成后再加载会话与工具，避免首屏请求打空
watch(
  () => [workspace.ready, workspace.workspacePath],
  async ([ready]) => {
    if (ready) await loadInitial()
  },
  { immediate: true },
)

async function loadInitial() {
  await workbench.loadSessions(projectId.value)
  await workbench.refreshTools(projectId.value)
  if (workbench.sessions.length > 0 && !workbench.sessionId) {
    await workbench.selectSession(workbench.sessions[0].id, projectId.value)
  }
}

watch(projectId, async () => {
  workbench.newSession(projectId.value)
  await loadInitial()
})

watch(
  () => [
    workbench.messages.length,
    workbench.lastAssistant?.content?.length ?? 0,
    workbench.lastAssistant?.thinking?.length ?? 0,
    workbench.lastAssistant?.toolCalls?.length ?? 0,
  ],
  async () => {
    await nextTick()
    const el = logRef.value
    if (el) el.scrollTop = el.scrollHeight
  },
)

async function handleSend(text) {
  try {
    await workbench.send(text, projectId.value)
  } catch (error) {
    toast.error(error.message)
  } finally {
    workbench.clearPendingPrompt()
  }
}

async function handleStop() {
  await workbench.cancel()
}

function handleNewSession() {
  workbench.newSession(projectId.value)
}

async function handleSelect(session) {
  try {
    await workbench.selectSession(session.id, projectId.value)
  } catch (error) {
    toast.error(error.message)
  }
}

function handleScenario(event) {
  workbench.setScenario(event.target.value, projectId.value)
}

function togglePermission(key) {
  workbench.setPermission(key, !workbench.permissions[key], projectId.value)
}

function openCitation(segment) {
  workbench.openCitation(segment.path, segment.startLine, projectId.value)
}

async function saveAsNote() {
  if (!workbench.sessionId) return
  savingNote.value = true
  try {
    const result = await note.generateFromSession({ sessionId: workbench.sessionId, runId: null })
    toast.success(`已保存为笔记《${result?.note?.title ?? '会话笔记'}》，可在「笔记」中查看`)
  } catch (error) {
    toast.error(error.message)
  } finally {
    savingNote.value = false
  }
}

function formatTime(value) {
  if (!value) return ''
  return new Date(value).toLocaleString()
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <header class="panel-head">
      <h2>对话工作台</h2>
      <span class="module-tag">模块 07</span>
    </header>
    <div class="empty">
      <p>会话与运行记录需要写入工作区数据库。先选择一个工作区目录，再开始对话。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel workbench-panel">
      <header class="panel-head">
        <h2>对话工作台</h2>
        <span class="module-tag">模块 07</span>
        <span v-if="workbench.running" class="badge active">运行中</span>
        <span v-if="!projectId" class="badge warn">未绑定项目</span>
        <button class="btn" type="button" @click="showTools = !showTools">
          {{ showTools ? '收起工具清单' : `可见工具 ${workbench.visibleTools.length}` }}
        </button>
      </header>

      <div v-if="workbench.error" class="inline-error">
        {{ workbench.error.message }}
        <span class="error-code">{{ workbench.error.code }}</span>
      </div>

      <div class="workbench-grid">
        <aside class="session-side">
          <div class="session-toolbar">
            <button class="btn primary" type="button" @click="handleNewSession">新建会话</button>
            <button class="btn" type="button" @click="workbench.loadSessions(projectId)">
              刷新
            </button>
          </div>

          <label class="field">
            <span>场景</span>
            <select :value="workbench.scenario" @change="handleScenario">
              <option v-for="item in scenarios" :key="item.value" :value="item.value">
                {{ item.label }}
              </option>
            </select>
          </label>

          <div class="field">
            <span>权限</span>
            <label class="permission-row">
              <input
                type="checkbox"
                :checked="workbench.permissions.allowWrite"
                @change="togglePermission('allowWrite')"
              />
              <span>允许写入项目文件</span>
            </label>
            <label class="permission-row">
              <input
                type="checkbox"
                :checked="workbench.permissions.allowExec"
                @change="togglePermission('allowExec')"
              />
              <span>允许执行命令</span>
            </label>
          </div>

          <p v-if="workbench.sessions.length === 0" class="empty-hint">还没有会话，直接提问即可创建。</p>
          <ul v-else class="session-list">
            <li
              v-for="session in workbench.sessions"
              :key="session.id"
              class="session-item"
              :class="{ active: session.id === workbench.sessionId }"
              @click="handleSelect(session)"
            >
              <span class="session-title">{{ session.title || '未命名会话' }}</span>
              <span class="session-meta">{{ session.scenario }} · {{ formatTime(session.updatedAt) }}</span>
            </li>
          </ul>
        </aside>

        <div class="chat-main">
          <header class="chat-head">
            <div class="chat-head-title">
              <strong>{{ sessionTitle }}</strong>
              <span class="hint">
                {{ project.current ? `基于项目：${project.current.name}` : '未绑定项目，回答不基于代码' }}
              </span>
            </div>
            <span class="hint">
              用量：输入 {{ workbench.usage.inputTokens }} / 输出 {{ workbench.usage.outputTokens }}
            </span>
            <button
              class="btn"
              type="button"
              :disabled="!workbench.sessionId || workbench.running || savingNote"
              @click="saveAsNote"
            >
              {{ savingNote ? '保存中…' : '保存为笔记' }}
            </button>
          </header>

          <div ref="logRef" class="chat-log">
            <p v-if="!hasMessages" class="empty-hint">
              直接提问即可创建会话。工具调用、思考过程与引用位置都会在对话里可见。
            </p>
            <ChatMessage
              v-for="message in workbench.messages"
              :key="message.id"
              :message="message"
              @open-citation="openCitation"
            />
          </div>

          <ChatComposer
            :running="workbench.running"
            :disabled="!project.dbReady && !project.dbError"
            :initial-text="workbench.pendingPrompt"
            @send="handleSend"
            @stop="handleStop"
          />
        </div>
      </div>
    </section>

    <section v-if="showTools" class="panel">
      <header class="panel-head">
        <h2>本次可见工具</h2>
        <span class="badge">{{ workbench.scenario }}</span>
      </header>

      <div v-if="workbench.toolSelection" class="tool-manifest">
        <div class="tool-group">
          <h3>可见（{{ workbench.visibleTools.length }}）</h3>
          <ul class="tool-reason-list">
            <li v-for="tool in workbench.visibleTools" :key="tool.id">
              <code>{{ tool.id }}</code>
              <span class="hint">{{ tool.reason }}</span>
            </li>
          </ul>
        </div>
        <div class="tool-group">
          <h3>隐藏（{{ workbench.hiddenTools.length }}）</h3>
          <ul class="tool-reason-list">
            <li v-for="tool in workbench.hiddenTools" :key="tool.id">
              <code>{{ tool.id }}</code>
              <span class="hint">{{ tool.reason }}</span>
            </li>
          </ul>
        </div>
      </div>
      <p v-else class="hint">工具清单尚未加载。</p>
    </section>

    <FilePeek :peek="workbench.peek" @close="workbench.closePeek()" />

    <ProcessPanel />
  </template>
</template>

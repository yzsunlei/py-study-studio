<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useProjectStore } from '@/stores/project'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'

const knowledge = useKnowledgeStore()
const project = useProjectStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const newTitle = ref('')
const applying = ref(false)
let searchTimer = null

const page = computed(() => knowledge.page)
const projectId = computed(() => project.currentProjectId)

const STATUS_LABELS = {
  pending: '待处理',
  applied: '已应用',
  rejected: '已拒绝',
  conflict: '冲突',
}

// 工作区恢复是异步的：就绪后再拉取页面列表
watch(
  () => [workspace.ready, workspace.workspacePath],
  ([ready]) => {
    if (ready) knowledge.refresh()
  },
  { immediate: true },
)

onUnmounted(() => {
  if (searchTimer) clearTimeout(searchTimer)
})

function onSearch() {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    knowledge.refresh()
  }, 300)
}

function formatTime(value) {
  if (!value) return ''
  return new Date(value).toLocaleString()
}

function sourceLabel(source) {
  if (source.kind === 'file') {
    const suffix = source.endLine ? `-${source.endLine}` : ''
    return `${source.path}:${source.startLine ?? 1}${suffix}`
  }
  return `${source.kind}:${source.noteId ?? source.artifactId ?? source.ref}`
}

async function handleCreate() {
  const title = newTitle.value.trim()
  if (title === '') return
  try {
    await knowledge.create({ title, content: '', sources: [] })
    newTitle.value = ''
    toast.success('知识页已创建')
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleSave() {
  try {
    await knowledge.saveEdit(projectId.value)
    toast.success('知识页已保存，hash 已更新')
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleApply(proposal) {
  applying.value = true
  try {
    const result = await knowledge.apply(proposal.id, projectId.value)
    if (result?.status === 'applied') toast.success('提案已应用')
    else if (result?.status === 'conflict') toast.error(result.proposal?.reason ?? '页面已被修改，提案冲突')
    else if (result?.status === 'rejected') toast.error(result.proposal?.reason ?? '提案被拒绝')
    else toast.success('处理完成')
  } catch (error) {
    toast.error(error.message)
  } finally {
    applying.value = false
  }
}

async function handleReject(proposal) {
  try {
    await knowledge.reject(proposal.id, '用户拒绝了提案')
    toast.success('提案已拒绝，页面未改动')
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <header class="panel-head">
      <h2>知识页</h2>
      <span class="module-tag">模块 09</span>
    </header>
    <div class="empty"><p>知识页写入工作区数据库，先选择工作区。</p></div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>知识页</h2>
        <span class="module-tag">模块 09</span>
        <span class="badge">{{ knowledge.pages.length }} 页</span>
        <span v-if="knowledge.pendingProposals.length" class="badge warn">
          {{ knowledge.pendingProposals.length }} 个提案待处理
        </span>
      </header>

      <div class="row kb-toolbar">
        <input
          v-model="knowledge.query"
          type="text"
          class="note-search"
          placeholder="搜索知识页标题或正文"
          @input="onSearch"
        />
        <input v-model="newTitle" type="text" class="kb-new-title" placeholder="新页面标题" @keyup.enter="handleCreate" />
        <button class="btn primary" @click="handleCreate">新建页面</button>
        <button class="btn" @click="knowledge.refresh">刷新</button>
      </div>

      <div v-if="knowledge.error" class="inline-error">
        {{ knowledge.error.message }}
        <span class="error-code">{{ knowledge.error.code }}</span>
      </div>

      <div class="kb-layout">
        <aside class="kb-side">
          <ul class="note-list">
            <li
              v-for="item in knowledge.pages"
              :key="item.id"
              class="note-item"
              :class="{ active: item.id === knowledge.selectedId }"
              @click="knowledge.select(item.id)"
            >
              <div class="note-item-head">
                <strong>{{ item.title }}</strong>
                <span class="hint">{{ formatTime(item.updatedAt) }}</span>
              </div>
              <div class="row kb-item-meta">
                <span class="badge">hash {{ item.hash }}</span>
                <span class="hint">{{ item.sources.length }} 条来源</span>
              </div>
            </li>
          </ul>
          <p v-if="knowledge.pages.length === 0" class="empty-hint">还没有知识页，新建一页开始整理。</p>
        </aside>

        <div v-if="page" class="kb-detail">
          <input
            v-model="knowledge.edit.title"
            type="text"
            class="note-title"
            @input="knowledge.touchEdit"
          />

          <textarea
            v-model="knowledge.edit.content"
            class="note-content kb-content"
            placeholder="知识页正文（Markdown）。人工编辑直接保存并更新 hash；AI 改动只能走提案。"
            @input="knowledge.touchEdit"
          ></textarea>

          <section class="kb-section">
            <h4>来源</h4>
            <div v-for="(row, index) in knowledge.edit.sources" :key="index" class="kb-source-row">
              <select v-model="row.kind" @change="knowledge.touchEdit">
                <option value="file">项目文件</option>
                <option value="note">笔记</option>
                <option value="artifact">产物</option>
              </select>
              <template v-if="row.kind === 'file'">
                <input v-model="row.path" type="text" class="kb-source-path" placeholder="src/App.tsx" @input="knowledge.touchEdit" />
                <input v-model="row.startLine" type="number" class="kb-source-line" placeholder="起行" @input="knowledge.touchEdit" />
                <input v-model="row.endLine" type="number" class="kb-source-line" placeholder="止行" @input="knowledge.touchEdit" />
              </template>
              <input
                v-else-if="row.kind === 'note'"
                v-model="row.noteId"
                type="text"
                class="kb-source-path"
                placeholder="笔记 id"
                @input="knowledge.touchEdit"
              />
              <input
                v-else
                v-model="row.artifactId"
                type="text"
                class="kb-source-path"
                placeholder="产物 id"
                @input="knowledge.touchEdit"
              />
              <button class="btn" @click="knowledge.removeSourceRow(index)">移除</button>
            </div>
            <div class="row">
              <button class="btn" @click="knowledge.addSourceRow('file')">添加文件来源</button>
              <button class="btn" @click="knowledge.addSourceRow('note')">添加笔记来源</button>
              <button class="btn" @click="knowledge.addSourceRow('artifact')">添加产物来源</button>
            </div>
            <ul class="kb-source-list">
              <li v-for="(source, index) in page.sources" :key="index" class="mono">{{ sourceLabel(source) }}</li>
            </ul>
          </section>

          <div class="row kb-actions">
            <button class="btn primary" :disabled="knowledge.saving" @click="handleSave">
              {{ knowledge.saving ? '保存中…' : '保存（人工编辑）' }}
            </button>
            <span class="hint">保存会更新 hash；之后仍未应用的旧提案会进入 conflict。</span>
          </div>

          <section class="kb-section">
            <h4>改动提案</h4>
            <p v-if="knowledge.proposals.length === 0" class="hint">
              还没有提案。Agent 只能通过 knowledge_propose 提交提案，不会直接改写页面。
            </p>
            <ul class="proposal-list">
              <li v-for="proposal in knowledge.proposals" :key="proposal.id" class="proposal-item">
                <div class="proposal-head">
                  <span class="artifact-status" :class="proposal.status">
                    {{ STATUS_LABELS[proposal.status] ?? proposal.status }}
                  </span>
                  <span class="hint">{{ formatTime(proposal.createdAt) }} · base {{ proposal.baseHash }}</span>
                </div>
                <p v-if="proposal.reason" class="hint">{{ proposal.reason }}</p>
                <div class="row kb-item-meta">
                  <span v-for="(source, index) in proposal.sources" :key="index" class="badge mono">
                    {{ sourceLabel(source) }}
                  </span>
                </div>
                <pre v-if="proposal.diff" class="artifact-output">{{ proposal.diff }}</pre>
                <div v-if="proposal.status === 'pending'" class="row">
                  <button class="btn primary" :disabled="applying" @click="handleApply(proposal)">应用提案</button>
                  <button class="btn" :disabled="applying" @click="handleReject(proposal)">拒绝</button>
                </div>
              </li>
            </ul>
          </section>
        </div>

        <p v-else class="empty-hint">选择左侧知识页，或新建一页。</p>
      </div>
    </section>
  </template>
</template>

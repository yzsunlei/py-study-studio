<script setup>
import { ref, watch } from 'vue'
import { useMaterialStore } from '@/stores/material'
import { useProjectStore } from '@/stores/project'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'

const material = useMaterialStore()
const project = useProjectStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const urlInput = ref('')
const importProgress = ref('')

watch(
  () => [workspace.ready, workspace.workspacePath],
  ([ready]) => {
    if (ready) material.refresh(project.currentProjectId)
  },
  { immediate: true },
)

function formatTime(value) {
  if (!Number.isFinite(value)) return ''
  return new Date(value).toLocaleString()
}

function kindLabel(kind) {
  return { pdf: 'PDF', markdown: 'Markdown', web: '网页', subtitle: '字幕' }[kind] ?? kind
}

function locationOf(result) {
  if (result.kind === 'code') return `${result.path}:${result.startLine}`
  const bits = [result.title || '资料']
  if (Number.isFinite(result.page)) bits.push(`第 ${result.page} 页`)
  if (Number.isFinite(result.startMs)) {
    const totalSeconds = Math.floor(result.startMs / 1000)
    const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0')
    const seconds = String(totalSeconds % 60).padStart(2, '0')
    bits.push(`${minutes}:${seconds}`)
  }
  return bits.join(' · ')
}

async function pickFile() {
  try {
    importProgress.value = '导入中…'
    const result = await material.importResource({
      pick: true,
      projectId: project.currentProjectId,
    })
    importProgress.value = ''
    if (result?.cancelled) return
    toast.success(
      result.duplicated
        ? '该资料已存在，已跳过重复导入'
        : `已导入 ${result.chunks} 个片段${result.embedded ? `，嵌入 ${result.embedded}` : ''}`,
    )
  } catch (error) {
    importProgress.value = ''
    toast.error(error.message)
  }
}

async function importUrl() {
  if (!urlInput.value.trim()) return
  try {
    importProgress.value = '抓取中…'
    const result = await material.importResource({
      url: urlInput.value.trim(),
      projectId: project.currentProjectId,
    })
    importProgress.value = ''
    urlInput.value = ''
    toast.success(result.duplicated ? '该网页已存在' : `已导入 ${result.chunks} 个片段`)
  } catch (error) {
    importProgress.value = ''
    toast.error(error.message)
  }
}

async function embedPending() {
  try {
    const result = await material.embedPending()
    toast.success(`已补齐 ${result.embedded} 个片段${result.remaining ? '，仍有剩余' : ''}`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function remove(item) {
  try {
    await material.remove(item.id, project.currentProjectId)
    toast.success('资料已删除')
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <div class="empty-hint">
      <h2>未选择工作区</h2>
      <p>资料库写入工作区数据库，先选择工作区。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>资料库</h2>
        <span class="module-tag">模块 13</span>
        <span class="badge">{{ material.status.embeddingMode === 'hybrid' ? '混合检索' : '全文模式' }}</span>
        <span class="badge">{{ material.items.length }} 份资料</span>
      </header>

      <div v-if="material.error" class="inline-error">
        {{ material.error.message }}
        <span class="error-code">{{ material.error.code }}</span>
      </div>

      <div class="row import-row">
        <button class="btn primary" @click="pickFile">选择文件导入</button>
        <input v-model="urlInput" type="text" placeholder="粘贴网页 URL（仅 http/https）" />
        <button class="btn" @click="importUrl">导入网页</button>
        <span v-if="importProgress" class="hint">{{ importProgress }}</span>
      </div>
      <p class="hint">
        支持 PDF、Markdown（.md/.txt）、字幕（.srt/.vtt）与网页；扫描件不做 OCR。
        <template v-if="material.status.embeddingMode === 'keyword'">
          当前未配置嵌入端点，检索使用全文 + 符号；配置 PYSTUDY_EMBEDDING_BASE_URL / MODEL 后自动升级。
        </template>
        <template v-else>
          嵌入：{{ material.status.provider }} / {{ material.status.model }}
        </template>
      </p>

      <div class="row search-row">
        <input
          v-model="material.query"
          type="text"
          placeholder="在代码与资料中检索"
          @keyup.enter="material.search(project.currentProjectId)"
        />
        <button class="btn" @click="material.search(project.currentProjectId)">检索</button>
        <button v-if="material.status.embeddingMode === 'hybrid'" class="btn" @click="embedPending">
          补齐嵌入
        </button>
      </div>

      <ul v-if="material.results.length" class="result-list">
        <li v-for="result in material.results" :key="`${result.kind}-${result.path ?? result.materialId}-${result.startLine ?? result.ordinal}`" class="result-item">
          <div class="row">
            <span class="badge">{{ result.kind === 'code' ? '代码' : '资料' }}</span>
            <strong>{{ locationOf(result) }}</strong>
            <span class="hint">融合分 {{ result.fusedScore }}</span>
          </div>
          <p class="result-snippet">
            {{ result.kind === 'code' ? result.snippet : result.content }}
          </p>
        </li>
      </ul>
      <p v-else-if="material.query && !material.loading" class="empty-hint">没有命中结果。</p>

      <ul class="material-list">
        <li v-for="item in material.items" :key="item.id" class="material-item">
          <div class="row">
            <span class="badge">{{ kindLabel(item.kind) }}</span>
            <strong>{{ item.title }}</strong>
            <span class="hint">{{ item.chunkCount }} 段 · {{ formatTime(item.createdAt) }}</span>
            <button class="btn subtle" @click="remove(item)">删除</button>
          </div>
          <span class="hint path">{{ item.sourcePath || item.sourceUrl }}</span>
        </li>
      </ul>
      <p v-if="material.items.length === 0" class="empty-hint">还没有资料，先导入一份。</p>
    </section>
  </template>
</template>

<style scoped>
.import-row input,
.search-row input {
  flex: 1;
  min-width: 200px;
}

.result-list,
.material-list {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.result-item,
.material-item {
  padding: 10px 12px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
}

.result-snippet {
  margin: 6px 0 0;
  max-height: 120px;
  overflow: hidden;
  white-space: pre-wrap;
  font-size: 13px;
  opacity: 0.85;
}

.path {
  display: block;
  margin-top: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.btn.subtle {
  padding: 2px 8px;
  font-size: 12px;
}
</style>

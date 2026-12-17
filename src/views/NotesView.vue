<script setup>
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { useNoteStore } from '@/stores/note'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'

const note = useNoteStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const confirmDelete = ref(false)
const folderForm = reactive({ mode: '', path: '' })
const moveTarget = ref('')

let searchTimer = null

const selected = computed(() => note.draft)
const saveLabel = computed(() => note.saveLabel)
const activeFolder = computed(() => note.folder)

// 工作区恢复是异步的：onMounted 时可能还没就绪，改为监听就绪状态与路径变化
watch(
  () => [workspace.ready, workspace.workspacePath],
  ([ready]) => {
    if (ready) note.refresh()
  },
  { immediate: true },
)

onUnmounted(() => {
  note.clearAutosave()
  if (searchTimer) clearTimeout(searchTimer)
})

function onSearch() {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    searchTimer = null
    note.refresh()
  }, 300)
}

function chooseFolder(path) {
  note.folder = path
  note.refresh()
}

function formatTime(value) {
  if (!value) return ''
  return new Date(value).toLocaleString()
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 命中片段拆成普通/高亮块，交给模板渲染，避免 v-html 注入 */
function highlightParts(text, terms) {
  const source = String(text ?? '')
  const unique = [...new Set((terms ?? []).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (unique.length === 0) return [{ text: source, hit: false }]

  const pattern = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'gi')
  return source
    .split(pattern)
    .filter((part) => part !== '')
    .map((part) => ({
      text: part,
      hit: unique.some((term) => term.toLowerCase() === part.toLowerCase()),
    }))
}

function onEdit() {
  note.touchDraft()
}

async function handleCreate() {
  try {
    await note.create()
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleDelete() {
  if (!selected.value) return
  try {
    await note.remove(selected.value.id)
    confirmDelete.value = false
    toast.success('笔记已删除')
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleExportOne() {
  try {
    const result = await note.exportOne()
    if (result?.cancelled) return
    toast.success(`已导出到 ${result.path}`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleExportAll() {
  try {
    const result = await note.exportAll()
    if (result?.cancelled) return
    toast.success(`已导出 ${result.files.length} 篇到 ${result.directory}`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function submitFolderForm() {
  const path = folderForm.path.trim()
  if (path === '') return
  try {
    if (folderForm.mode === 'rename' && activeFolder.value) {
      await note.renameFolder(activeFolder.value, path)
      note.folder = path
    } else {
      await note.createFolder(path)
      note.folder = path
    }
    folderForm.mode = ''
    folderForm.path = ''
    await note.refresh()
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleMove() {
  if (!selected.value) return
  try {
    await note.moveTo(moveTarget.value.trim())
    moveTarget.value = ''
    toast.success('笔记已移动')
  } catch (error) {
    toast.error(error.message)
  }
}

async function ensureSaved() {
  if (!selected.value || note.saveState === 'saved' || note.saveState === 'idle') return
  await note.saveDraft()
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <header class="panel-head">
      <h2>笔记</h2>
      <span class="module-tag">模块 09</span>
    </header>
    <div class="empty">
      <p>笔记写入工作区数据库，先选择工作区。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>笔记</h2>
        <span class="module-tag">模块 09</span>
        <span class="badge">{{ note.notes.length }} 篇</span>
        <span v-if="saveLabel" class="badge" :class="{ active: note.saveState === 'saved' }">{{ saveLabel }}</span>
      </header>

      <div class="row note-toolbar">
        <input
          v-model="note.query"
          type="text"
          class="note-search"
          placeholder="搜索标题或正文；中文按 bigram 命中"
          @input="onSearch"
        />
        <button class="btn primary" @click="handleCreate">新建笔记</button>
        <button class="btn" @click="handleExportAll">导出全部</button>
        <button class="btn" @click="note.refresh">刷新</button>
        <span v-if="activeFolder" class="hint">当前目录：{{ activeFolder }}</span>
      </div>

      <div v-if="note.error" class="inline-error">
        {{ note.error.message }}
        <span class="error-code">{{ note.error.code }}</span>
      </div>

      <div class="note-layout">
        <aside class="note-side">
          <div class="note-folders">
            <button class="note-folder" :class="{ active: !activeFolder }" @click="chooseFolder(null)">
              全部笔记
            </button>
            <button
              v-for="folder in note.folders"
              :key="folder.path"
              class="note-folder"
              :class="{ active: activeFolder === folder.path }"
              :style="{ paddingLeft: `${10 + folder.depth * 12}px` }"
              @click="chooseFolder(folder.path)"
            >
              {{ folder.name }}
            </button>
          </div>

          <div class="row note-folder-actions">
            <button class="btn" @click="folderForm.mode = 'create'; folderForm.path = ''">新建目录</button>
            <button class="btn" :disabled="!activeFolder" @click="folderForm.mode = 'rename'; folderForm.path = activeFolder">
              重命名
            </button>
          </div>

          <div v-if="folderForm.mode" class="row note-folder-form">
            <input v-model="folderForm.path" type="text" placeholder="目录路径，如 React/Hooks" />
            <button class="btn primary" @click="submitFolderForm">确定</button>
            <button class="btn" @click="folderForm.mode = ''">取消</button>
          </div>

          <ul class="note-list">
            <li
              v-for="item in note.notes"
              :key="item.id"
              class="note-item"
              :class="{ active: item.id === note.selectedId }"
              @click="note.select(item.id)"
            >
              <div class="note-item-head">
                <strong>{{ item.title }}</strong>
                <span class="hint">{{ formatTime(item.updatedAt) }}</span>
              </div>
              <p v-if="item.snippet" class="note-snippet">
                <template v-for="(part, index) in highlightParts(item.snippet, item.matched)" :key="index">
                  <mark v-if="part.hit">{{ part.text }}</mark>
                  <span v-else>{{ part.text }}</span>
                </template>
              </p>
            </li>
          </ul>
          <p v-if="note.notes.length === 0" class="empty-hint">
            {{ note.query ? '没有命中的笔记。' : '还没有笔记，点「新建笔记」开始。' }}
          </p>
        </aside>

        <div v-if="selected" class="note-editor">
          <div class="row note-editor-head">
            <input v-model="selected.title" type="text" class="note-title" @input="onEdit" />
            <span class="badge">{{ selected.sourceKind === 'manual' ? '手写' : selected.sourceKind }}</span>
          </div>

          <div class="row">
            <span class="hint">目录：{{ selected.folder || '（根目录）' }} · 更新于 {{ formatTime(selected.updatedAt) }}</span>
            <input v-model="moveTarget" type="text" class="note-move" placeholder="移动到目录…" />
            <button class="btn" @click="handleMove">移动</button>
          </div>

          <textarea
            v-model="selected.content"
            class="note-content"
            placeholder="用 Markdown 记录结论、步骤与引用位置，例如 `src/App.tsx:12`"
            @input="onEdit"
            @blur="ensureSaved"
          ></textarea>

          <div class="row note-editor-actions">
            <button class="btn" :disabled="!selected" @click="note.saveDraft">立即保存</button>
            <button class="btn" @click="handleExportOne">导出本篇</button>
            <button class="btn" @click="confirmDelete = true">删除</button>
            <span class="hint">停止输入约 2 秒会自动保存。</span>
          </div>

          <div v-if="confirmDelete" class="confirm-box">
            <p class="confirm-text">删除后不可恢复，确认删除《{{ selected.title }}》？</p>
            <div class="row">
              <button class="btn primary" @click="handleDelete">确认删除</button>
              <button class="btn" @click="confirmDelete = false">取消</button>
            </div>
          </div>
        </div>

        <p v-else class="empty-hint">选择左侧笔记开始编辑，或新建一篇。</p>
      </div>
    </section>
  </template>
</template>

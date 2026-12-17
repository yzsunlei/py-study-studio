import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

const AUTOSAVE_DELAY = 2000

let autosaveTimer = null

function clearTimer() {
  if (autosaveTimer) {
    clearTimeout(autosaveTimer)
    autosaveTimer = null
  }
}

/**
 * 笔记状态：列表 / 搜索 / 目录 / 自动保存。
 * 自动保存只在用户编辑后触发，2 秒无输入才写库，界面据此显示「已保存」。
 */
export const useNoteStore = defineStore('note', {
  state: () => ({
    loading: false,
    saving: false,
    error: null,
    folders: [],
    notes: [],
    query: '',
    folder: null,
    selectedId: null,
    draft: null,
    saveState: 'idle',
    lastSavedAt: null,
  }),
  getters: {
    selected: (state) => state.draft,
    saveLabel: (state) => {
      if (state.saveState === 'saving') return '保存中…'
      if (state.saveState === 'saved') return '已保存'
      if (state.saveState === 'error') return '保存失败'
      if (state.saveState === 'dirty') return '未保存'
      return ''
    },
  },
  actions: {
    async refresh() {
      if (!bridge.isDesktop) return
      this.loading = true
      this.error = null
      try {
        const result = await bridge.note.list({ folder: this.folder, query: this.query })
        this.folders = result?.folders ?? []
        this.notes = result?.notes ?? []
        if (this.selectedId && !this.notes.some((note) => note.id === this.selectedId)) {
          this.selectedId = null
          this.draft = null
        }
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      } finally {
        this.loading = false
      }
    },
    async select(noteId) {
      clearTimer()
      try {
        const note = await bridge.note.get(noteId)
        this.selectedId = note.id
        this.draft = { ...note }
        this.saveState = 'idle'
        this.lastSavedAt = note.updatedAt
        return note
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return null
      }
    },
    async create() {
      clearTimer()
      try {
        const note = await bridge.note.save({
          title: '未命名笔记',
          content: '',
          folder: this.folder ?? '',
        })
        await this.refresh()
        await this.select(note.id)
        this.saveState = 'saved'
        this.lastSavedAt = Date.now()
        return note
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return null
      }
    },
    /** 用户编辑：标记待保存，2 秒无输入后落库 */
    touchDraft() {
      if (!this.draft) return
      this.saveState = 'dirty'
      clearTimer()
      autosaveTimer = setTimeout(() => {
        autosaveTimer = null
        void this.saveDraft()
      }, AUTOSAVE_DELAY)
    },
    async saveDraft() {
      if (!this.draft) return null
      clearTimer()
      this.saving = true
      this.saveState = 'saving'
      try {
        const note = await bridge.note.save({
          noteId: this.draft.id,
          title: this.draft.title,
          content: this.draft.content,
          folder: this.draft.folder,
        })
        this.draft = { ...note }
        this.selectedId = note.id
        this.saveState = 'saved'
        this.lastSavedAt = note.updatedAt
        await this.refresh()
        return note
      } catch (error) {
        this.saveState = 'error'
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return null
      } finally {
        this.saving = false
      }
    },
    async remove(noteId) {
      const id = noteId ?? this.selectedId
      if (!id) return null
      const result = await bridge.note.remove(id)
      if (this.selectedId === id) {
        this.selectedId = null
        this.draft = null
      }
      await this.refresh()
      return result
    },
    async createFolder(path) {
      await bridge.note.createFolder(path)
      await this.refresh()
    },
    async renameFolder(from, to) {
      await bridge.note.renameFolder(from, to)
      await this.refresh()
    },
    async moveTo(folder) {
      if (!this.draft) return
      const note = await bridge.note.move(this.draft.id, folder)
      this.draft = { ...note }
      this.saveState = 'saved'
      await this.refresh()
    },
    async exportOne() {
      if (!this.selectedId) return null
      return bridge.note.exportOne(this.selectedId)
    },
    async exportAll() {
      return bridge.note.exportAll()
    },
    async generateFromSession(payload) {
      const result = await bridge.note.generateFromSession(payload)
      await this.refresh()
      if (result?.note?.id) await this.select(result.note.id)
      return result
    },
    async generateFromArtifact(artifactId) {
      const result = await bridge.note.generateFromArtifact(artifactId)
      await this.refresh()
      if (result?.note?.id) await this.select(result.note.id)
      return result
    },
    clearAutosave() {
      clearTimer()
    },
  },
})

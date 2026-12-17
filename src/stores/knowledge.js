import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

function emptyEdit() {
  return { title: '', content: '', sources: [] }
}

function newSourceRow(kind = 'file') {
  return { kind, path: '', startLine: '', endLine: '', noteId: '', artifactId: '' }
}

function toPayloadSources(rows) {
  return (rows ?? [])
    .map((row) => {
      if (row.kind === 'file') {
        if (!String(row.path ?? '').trim()) return null
        const source = { kind: 'file', path: String(row.path).trim() }
        const startLine = Number(row.startLine)
        if (Number.isInteger(startLine) && startLine > 0) source.startLine = startLine
        const endLine = Number(row.endLine)
        if (Number.isInteger(endLine) && endLine > 0) source.endLine = endLine
        return source
      }
      if (row.kind === 'note') {
        const noteId = String(row.noteId ?? '').trim()
        return noteId === '' ? null : { kind: 'note', noteId }
      }
      const artifactId = String(row.artifactId ?? '').trim()
      return artifactId === '' ? null : { kind: 'artifact', artifactId }
    })
    .filter(Boolean)
}

function toEditRows(sources) {
  return (sources ?? []).map((source) => {
    if (source.kind === 'file') {
      return {
        kind: 'file',
        path: source.path ?? '',
        startLine: source.startLine ?? '',
        endLine: source.endLine ?? '',
        noteId: '',
        artifactId: '',
      }
    }
    if (source.kind === 'note') {
      return { kind: 'note', path: '', startLine: '', endLine: '', noteId: source.noteId ?? source.ref ?? '', artifactId: '' }
    }
    return {
      kind: 'artifact',
      path: '',
      startLine: '',
      endLine: '',
      noteId: '',
      artifactId: source.artifactId ?? source.ref ?? '',
    }
  })
}

/**
 * 知识页状态：页面列表、人工编辑与提案审批。
 * Agent 不会直接调用这里；提案由 run 过程中的 knowledge_propose 工具产生。
 */
export const useKnowledgeStore = defineStore('knowledge', {
  state: () => ({
    loading: false,
    saving: false,
    error: null,
    query: '',
    pages: [],
    selectedId: null,
    page: null,
    proposals: [],
    edit: emptyEdit(),
    dirty: false,
  }),
  getters: {
    selected: (state) => state.page,
    pendingProposals: (state) => state.proposals.filter((proposal) => proposal.status === 'pending'),
  },
  actions: {
    async refresh() {
      if (!bridge.isDesktop) return
      this.loading = true
      this.error = null
      try {
        this.pages = (await bridge.knowledge.list(this.query)) ?? []
        if (this.selectedId && !this.pages.some((page) => page.id === this.selectedId)) {
          this.selectedId = null
          this.page = null
          this.edit = emptyEdit()
        }
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      } finally {
        this.loading = false
      }
    },
    async select(pageId) {
      try {
        const page = await bridge.knowledge.get(pageId)
        this.selectedId = page.id
        this.page = page
        this.edit = { title: page.title, content: page.content, sources: toEditRows(page.sources) }
        this.dirty = false
        await this.loadProposals(page.id)
        return page
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
        return null
      }
    },
    async create({ title, content = '', sources = [] }) {
      const page = await bridge.knowledge.create({ title, content, sources })
      await this.refresh()
      await this.select(page.id)
      return page
    },
    async saveEdit(projectId) {
      if (!this.page) return null
      this.saving = true
      try {
        const page = await bridge.knowledge.update({
          pageId: this.page.id,
          title: this.edit.title,
          content: this.edit.content,
          sources: toPayloadSources(this.edit.sources),
          projectId,
        })
        this.page = page
        this.edit = { title: page.title, content: page.content, sources: toEditRows(page.sources) }
        this.dirty = false
        await this.refresh()
        return page
      } finally {
        this.saving = false
      }
    },
    addSourceRow(kind = 'file') {
      this.edit.sources = [...this.edit.sources, newSourceRow(kind)]
      this.dirty = true
    },
    removeSourceRow(index) {
      this.edit.sources = this.edit.sources.filter((_row, itemIndex) => itemIndex !== index)
      this.dirty = true
    },
    touchEdit() {
      this.dirty = true
    },
    async loadProposals(pageId) {
      try {
        this.proposals = (await bridge.knowledge.proposals({ pageId })) ?? []
      } catch (error) {
        this.error = { code: error.code ?? 'INTERNAL_ERROR', message: error.message }
      }
    },
    async apply(proposalId, projectId) {
      const result = await bridge.knowledge.apply(proposalId, projectId)
      await this.select(this.selectedId)
      await this.refresh()
      return result
    },
    async reject(proposalId, reason) {
      const proposal = await bridge.knowledge.reject(proposalId, reason)
      await this.loadProposals(this.selectedId)
      return proposal
    },
    clearSelection() {
      this.selectedId = null
      this.page = null
      this.proposals = []
      this.edit = emptyEdit()
    },
  },
})

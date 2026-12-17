import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

const emptySnapshot = {
  dbReady: false,
  reason: null,
  secretAvailable: true,
  providers: [],
  defaults: { chat: null, artifact: null, general: null },
}

export const useModelStore = defineStore('model', {
  state: () => ({
    loaded: false,
    loading: false,
    saving: false,
    error: null,
    testing: null,
    testResults: {},
    ...emptySnapshot,
  }),
  getters: {
    defaultChatId: (state) => state.defaults.chat ?? state.defaults.general ?? null,
    defaultArtifactId: (state) => state.defaults.artifact ?? state.defaults.general ?? null,
    providerById: (state) => (id) => state.providers.find((item) => item.id === id) ?? null,
  },
  actions: {
    apply(payload) {
      const next = payload && typeof payload === 'object' ? payload : emptySnapshot
      this.dbReady = Boolean(next.dbReady)
      this.reason = next.reason ?? null
      this.secretAvailable = next.secretAvailable !== false
      this.providers = Array.isArray(next.providers) ? next.providers : []
      this.defaults = {
        chat: next.defaults?.chat ?? null,
        artifact: next.defaults?.artifact ?? null,
        general: next.defaults?.general ?? null,
      }
    },
    async load() {
      this.loading = true
      try {
        this.apply(await bridge.model.list())
        this.error = null
      } catch (error) {
        this.error = { code: error.code, message: error.message }
      } finally {
        this.loading = false
        this.loaded = true
      }
    },
    async save(input) {
      this.saving = true
      try {
        this.apply(await bridge.model.save(input))
        this.error = null
      } catch (error) {
        this.error = { code: error.code, message: error.message }
        throw error
      } finally {
        this.saving = false
      }
    },
    async remove(id) {
      this.saving = true
      try {
        this.apply(await bridge.model.remove(id))
        this.error = null
      } catch (error) {
        this.error = { code: error.code, message: error.message }
        throw error
      } finally {
        this.saving = false
      }
    },
    async setDefault(id, scenario) {
      this.saving = true
      try {
        this.apply(await bridge.model.setDefault(id, scenario))
        this.error = null
      } catch (error) {
        this.error = { code: error.code, message: error.message }
        throw error
      } finally {
        this.saving = false
      }
    },
    /**
     * @param {Record<string, any>} payload
     * @returns {Promise<{ ok: boolean }|null>}
     */
    async test(payload = {}) {
      const key = payload.id ?? 'draft'
      this.testing = key
      try {
        const result = await bridge.model.test(payload)
        this.testResults[key] = { ok: true, ...result }
        return this.testResults[key]
      } catch (error) {
        this.testResults[key] = { ok: false, code: error.code, message: error.message }
        return this.testResults[key]
      } finally {
        this.testing = null
      }
    },
  },
})

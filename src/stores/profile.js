import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

const PROFILE_KEYS = ['preferences', 'weak_points', 'mastered', 'rhythm']

function emptyProfile() {
  return Object.fromEntries(PROFILE_KEYS.map((key) => [key, null]))
}

/**
 * 画像、记忆、用量与平台状态。
 */
export const useProfileStore = defineStore('profile', {
  state: () => ({
    profile: emptyProfile(),
    memories: [],
    usage: { rows: [], totals: { tokensIn: 0, tokensOut: 0, costMicro: 0 } },
    budget: { limitMicro: 0, usedMicro: 0, exceeded: false },
    update: null,
    loading: false,
    error: null,
  }),

  actions: {
    async load() {
      this.loading = true
      this.error = null
      try {
        const [profile, memories, usage, budget] = await Promise.all([
          bridge.profile.get(),
          bridge.memory.list({ limit: 200 }),
          bridge.usage.summary({}),
          bridge.usage.check(),
        ])
        this.profile = { ...emptyProfile(), ...profile }
        this.memories = memories
        this.usage = usage
        this.budget = budget
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      } finally {
        this.loading = false
      }
    },

    async setProfile(key, value) {
      this.profile = { ...emptyProfile(), ...(await bridge.profile.set(key, value)) }
    },

    async removeProfile(key) {
      this.profile = { ...emptyProfile(), ...(await bridge.profile.remove(key)) }
    },

    async saveMemory(payload) {
      const entry = await bridge.memory.save(payload)
      this.memories = await bridge.memory.list({ limit: 200 })
      return entry
    },

    async removeMemory(memoryId) {
      await bridge.memory.remove(memoryId)
      this.memories = await bridge.memory.list({ limit: 200 })
    },

    async clearMemory() {
      await bridge.memory.clear()
      this.memories = []
      this.profile = emptyProfile()
    },

    async setBudget(limitMicro) {
      await bridge.usage.setBudget(limitMicro)
      this.budget = await bridge.usage.check()
    },

    async backup() {
      return bridge.app.backup({ pick: true })
    },

    async restore() {
      return bridge.app.restore({ pick: true })
    },

    async checkUpdate() {
      this.update = await bridge.app.checkUpdate()
      return this.update
    },
  },
})

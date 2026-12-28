import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

/**
 * 练习状态：到期 / 全部 / 错题三种视图，作答结果与掌握度。
 */
export const usePracticeStore = defineStore('practice', {
  state: () => ({
    filter: 'due',
    items: [],
    selected: null,
    result: null,
    stats: { groups: [], overall: { mastery: 0 }, dueCount: 0 },
    loading: false,
    error: null,
  }),

  actions: {
    async refresh(filter = this.filter) {
      this.filter = filter
      this.loading = true
      this.error = null
      try {
        this.items = await bridge.practice.list({
          due: filter === 'due',
          weak: filter === 'weak',
        })
        if (!this.items.some((item) => item.id === this.selected?.id)) {
          this.selected = null
          this.result = null
        }
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      } finally {
        this.loading = false
      }
    },

    async open(itemId) {
      this.result = null
      try {
        this.selected = await bridge.practice.get(itemId)
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      }
    },

    async generate(count = 5) {
      const result = await bridge.practice.generate({ count })
      await this.refresh()
      await this.loadStats()
      return result
    },

    async submit(answer, durationMs) {
      if (!this.selected) return null
      this.result = await bridge.practice.answer({
        itemId: this.selected.id,
        answer,
        durationMs,
      })
      await this.refresh(this.filter)
      await this.loadStats()
      return this.result
    },

    async loadStats() {
      try {
        this.stats = await bridge.practice.stats({})
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      }
    },

    async remove(itemId) {
      await bridge.practice.remove(itemId)
      await this.refresh(this.filter)
      await this.loadStats()
    },
  },
})

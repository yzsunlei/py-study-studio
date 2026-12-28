import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

/**
 * 复盘状态：日报、周报、历史报告与学习时间线。
 * 报告由主进程聚合生成，渲染层只负责展示与导出。
 */
export const useReviewStore = defineStore('review', {
  state: () => ({
    period: 'daily',
    current: null,
    reports: [],
    timeline: [],
    loading: false,
    error: null,
  }),

  actions: {
    async loadReports() {
      try {
        this.reports = await bridge.review.list({ limit: 30 })
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      }
    },

    async generate(period = this.period) {
      this.loading = true
      this.error = null
      try {
        this.period = period
        this.current =
          period === 'weekly' ? await bridge.review.weekly({}) : await bridge.review.daily({})
        await this.loadReports()
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      } finally {
        this.loading = false
      }
    },

    async open(reportId) {
      try {
        this.current = await bridge.review.get(reportId)
        this.period = this.current.period
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      }
    },

    async loadTimeline() {
      try {
        this.timeline = await bridge.review.timeline({})
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      }
    },

    async exportCurrent() {
      if (!this.current) return { cancelled: true }
      return bridge.review.exportReport(this.current.id)
    },
  },
})

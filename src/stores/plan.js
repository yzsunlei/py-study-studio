import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

/**
 * 学习计划状态：目标、看板任务与计划草案。
 * 草案在确认前只存在内存，确认后才写入数据库。
 */
export const usePlanStore = defineStore('plan', {
  state: () => ({
    goals: [],
    board: { goals: [], unassigned: [], overdue: 0 },
    draft: null,
    warnings: [],
    loading: false,
    error: null,
  }),

  getters: {
    activeGoals: (state) => state.goals.filter((goal) => goal.status === 'active'),
    boardTasks: (state) =>
      state.board.goals.flatMap((group) => group.tasks).concat(state.board.unassigned ?? []),
  },

  actions: {
    async refresh() {
      this.loading = true
      this.error = null
      try {
        const [goals, board] = await Promise.all([bridge.plan.goals(), bridge.plan.board({})])
        this.goals = goals
        this.board = board
      } catch (error) {
        this.error = { message: error.message, code: error.code }
      } finally {
        this.loading = false
      }
    },

    async saveGoal(payload) {
      const goal = await bridge.plan.saveGoal(payload)
      await this.refresh()
      return goal
    },

    async removeGoal(goalId, keepTasks = false) {
      await bridge.plan.removeGoal(goalId, keepTasks)
      await this.refresh()
    },

    async generate(goalId) {
      this.draft = await bridge.plan.generate(goalId)
      this.warnings = this.draft?.warnings ?? []
      return this.draft
    },

    async confirmDraft(goalId) {
      if (!this.draft) return { created: [], warnings: [] }
      const result = await bridge.plan.confirm(goalId, this.draft.tasks)
      this.warnings = result.warnings ?? []
      this.draft = null
      await this.refresh()
      return result
    },

    clearDraft() {
      this.draft = null
      this.warnings = []
    },

    async toggleTask(task) {
      await bridge.plan.saveTask({
        taskId: task.id,
        status: task.status === 'done' ? 'todo' : 'done',
      })
      await this.refresh()
    },

    async removeTask(taskId) {
      await bridge.plan.removeTask(taskId)
      await this.refresh()
    },

    async saveTask(payload) {
      const task = await bridge.plan.saveTask(payload)
      await this.refresh()
      return task
    },
  },
})

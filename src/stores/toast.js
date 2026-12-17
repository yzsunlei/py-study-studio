import { defineStore } from 'pinia'

let seed = 0

export const useToastStore = defineStore('toast', {
  state: () => ({
    items: [],
  }),
  actions: {
    push(message, type = 'info', duration = 4000) {
      seed += 1
      const id = seed
      this.items.push({ id, message, type })
      if (duration > 0) setTimeout(() => this.remove(id), duration)
      return id
    },
    success(message) {
      return this.push(message, 'success')
    },
    error(message) {
      return this.push(message, 'error', 6000)
    },
    remove(id) {
      this.items = this.items.filter((item) => item.id !== id)
    },
  },
})

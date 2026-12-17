import { defineStore } from 'pinia'
import { bridge } from '@/services/bridge'

export const useAppStore = defineStore('app', {
  state: () => ({
    info: null,
    ready: false,
    bootError: null,
    isDesktop: bridge.isDesktop,
  }),
  getters: {
    version: (state) => state.info?.version ?? '0.0.0',
    platformLabel: (state) => {
      if (state.info?.platform === 'win32') return 'Windows'
      if (state.info?.platform === 'darwin') return 'macOS'
      return state.info?.platform ?? '未知平台'
    },
  },
  actions: {
    async loadInfo() {
      try {
        this.info = await bridge.app.info()
      } catch (error) {
        this.bootError = { code: error.code, message: error.message }
      } finally {
        this.ready = true
      }
    },
  },
})

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import electron from 'vite-plugin-electron/simple'
import path from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(process.cwd(), 'src'),
    },
  },
  plugins: [
    vue(),
    electron({
      main: {
        entry: 'electron/main.js',
        vite: {
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              // SDK 不打包：主进程运行时从 node_modules 解析，避免 ESM/CJS 互操作问题
              external: [
                'better-sqlite3',
                'node-pty',
                'electron',
                /^openai(\/.*)?$/,
                /^@langchain\/.*/,
              ],
              output: { format: 'es', entryFileNames: 'main.js' },
            },
          },
        },
      },
      preload: {
        input: 'electron/preload.js',
        vite: {
          build: {
            outDir: 'dist-electron',
            rollupOptions: {
              output: { format: 'cjs', entryFileNames: 'preload.cjs', inlineDynamicImports: true },
            },
          },
        },
      },
    }),
  ],
  build: {
    outDir: 'dist',
    target: 'chrome120',
  },
  server: {
    port: 5273,
    strictPort: true,
  },
})

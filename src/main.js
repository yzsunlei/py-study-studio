import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { bridge } from './services/bridge'
import './styles/main.css'

const app = createApp(App)

app.config.errorHandler = (error, _instance, info) => {
  bridge.app.reportError({
    message: error?.message ?? String(error),
    stack: error?.stack ?? null,
    source: `vue:${info}`,
  })
}

window.addEventListener('error', (event) => {
  bridge.app.reportError({
    message: event.message,
    stack: event.error?.stack ?? null,
    source: event.filename ?? 'window:error',
  })
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  bridge.app.reportError({
    message: reason?.message ?? String(reason),
    stack: reason?.stack ?? null,
    source: 'window:unhandledrejection',
  })
})

app.use(createPinia())
app.use(router)
app.mount('#app')

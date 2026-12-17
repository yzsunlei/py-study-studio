<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
  call: { type: Object, required: true },
})

const expanded = ref(false)

const STATUS_LABELS = {
  running: '执行中',
  ok: '完成',
  error: '失败',
}

const statusLabel = computed(() => STATUS_LABELS[props.call.status] ?? props.call.status ?? '未知')

const inputText = computed(() => {
  try {
    const text = JSON.stringify(props.call.input ?? {}, null, 2)
    return text.length > 600 ? `${text.slice(0, 600)}…` : text
  } catch {
    return String(props.call.input ?? '')
  }
})

const resultText = computed(() => {
  if (props.call.error) {
    return `${props.call.error.code ?? 'ERROR'}：${props.call.error.message ?? '工具失败'}`
  }
  if (props.call.result === undefined) return ''
  try {
    const text = JSON.stringify(props.call.result, null, 2)
    return text.length > 1600 ? `${text.slice(0, 1600)}…` : text
  } catch {
    return String(props.call.result)
  }
})
</script>

<template>
  <div class="tool-card" :class="`tool-${call.status ?? 'running'}`">
    <div class="tool-head">
      <span class="badge" :class="{ active: call.status === 'running', warn: call.status === 'error' }">
        {{ statusLabel }}
      </span>
      <span class="tool-name mono">{{ call.name }}</span>
      <button class="tool-toggle" type="button" @click="expanded = !expanded">
        {{ expanded ? '收起' : '详情' }}
      </button>
    </div>
    <pre v-if="expanded" class="tool-block mono">{{ inputText }}</pre>
    <pre v-if="expanded && resultText" class="tool-block tool-result mono">{{ resultText }}</pre>
  </div>
</template>

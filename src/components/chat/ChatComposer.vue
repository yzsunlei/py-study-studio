<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  running: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  initialText: { type: String, default: '' },
})
const emit = defineEmits(['send', 'stop'])

const draft = ref('')

// 外部预填（如产物验证失败回灌）只填入输入框，是否发送仍由用户决定
watch(
  () => props.initialText,
  (value) => {
    if (typeof value === 'string' && value.trim() !== '') draft.value = value
  },
  { immediate: true },
)

function submit() {
  const text = draft.value.trim()
  if (!text || props.running || props.disabled) return
  emit('send', text)
  draft.value = ''
}

function onKeydown(event) {
  if (event.key !== 'Enter' || event.shiftKey) return
  event.preventDefault()
  submit()
}
</script>

<template>
  <div class="chat-composer">
    <textarea
      v-model="draft"
      class="chat-input"
      rows="3"
      :disabled="disabled"
      placeholder="描述你想了解或要做的改动，Enter 发送，Shift+Enter 换行"
      @keydown="onKeydown"
    />
    <div class="chat-composer-actions">
      <span class="hint">回答涉及代码时会带 path:行号，点击可跳转预览。</span>
      <button v-if="running" class="btn danger" type="button" @click="emit('stop')">停止</button>
      <button v-else class="btn primary" type="button" :disabled="disabled" @click="submit">
        发送
      </button>
    </div>
  </div>
</template>

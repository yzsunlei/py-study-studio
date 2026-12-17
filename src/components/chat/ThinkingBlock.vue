<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({
  text: { type: String, default: '' },
})

const expanded = ref(false)
const headline = computed(() => {
  const text = props.text.replace(/\s+/g, ' ').trim()
  return text.length > 72 ? `${text.slice(0, 72)}…` : text
})

watch(
  () => props.text,
  () => {
    expanded.value = false
  },
)
</script>

<template>
  <div v-if="text" class="thinking-block">
    <button class="thinking-toggle" type="button" @click="expanded = !expanded">
      {{ expanded ? '收起思考过程' : '展开思考过程' }}
      <span class="thinking-count">{{ text.length }} 字</span>
    </button>
    <p v-if="!expanded" class="thinking-preview">{{ headline }}</p>
    <pre v-else class="thinking-text mono">{{ text }}</pre>
  </div>
</template>

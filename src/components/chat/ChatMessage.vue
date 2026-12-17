<script setup>
import { computed } from 'vue'
import { splitCitations } from '@/utils/citations'
import ThinkingBlock from './ThinkingBlock.vue'
import ToolCallCard from './ToolCallCard.vue'

const props = defineProps({
  message: { type: Object, required: true },
})
const emit = defineEmits(['open-citation'])

const isUser = computed(() => props.message.role === 'user')
const segments = computed(() => splitCitations(props.message.content ?? ''))
const toolCalls = computed(() => props.message.toolCalls ?? [])

const invalidCitations = computed(() => {
  const list = props.message.meta?.citations ?? []
  const invalid = new Set()
  for (const citation of list) {
    if (citation.exists === false) {
      invalid.add(`${citation.path}:${citation.startLine}-${citation.endLine ?? citation.startLine}`)
    }
  }
  return invalid
})

const STATUS_LABELS = {
  streaming: '生成中',
  done: '完成',
  cancelled: '已取消',
  truncated: '已截断',
  error: '出错',
}

function citationKey(segment) {
  return `${segment.path}:${segment.startLine}-${segment.endLine ?? segment.startLine}`
}

function handleCitation(segment) {
  emit('open-citation', segment)
}
</script>

<template>
  <article class="chat-msg" :class="{ 'chat-msg-user': isUser }">
    <header class="chat-msg-head">
      <span class="chat-role">{{ isUser ? '我' : '助手' }}</span>
      <span v-if="!isUser && message.status" class="badge" :class="{ warn: message.status === 'error' || message.status === 'cancelled' }">
        {{ STATUS_LABELS[message.status] ?? message.status }}
      </span>
    </header>

    <ThinkingBlock v-if="!isUser && message.thinking" :text="message.thinking" />

    <div v-if="message.content" class="chat-content">
      <template v-for="(segment, index) in segments" :key="index">
        <button
          v-if="segment.type === 'citation'"
          type="button"
          class="citation-link mono"
          :class="{ 'citation-invalid': invalidCitations.has(citationKey(segment)) }"
          :title="invalidCitations.has(citationKey(segment)) ? '引用无效：项目中找不到该位置' : '跳转到该位置'"
          @click="handleCitation(segment)"
        >
          {{ segment.text }}<span v-if="invalidCitations.has(citationKey(segment))">（引用无效）</span>
        </button>
        <span v-else>{{ segment.text }}</span>
      </template>
    </div>

    <div v-if="toolCalls.length > 0" class="tool-list">
      <ToolCallCard v-for="call in toolCalls" :key="call.id" :call="call" />
    </div>
  </article>
</template>

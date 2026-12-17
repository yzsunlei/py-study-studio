<script setup>
import { computed, nextTick, ref, watch } from 'vue'

const props = defineProps({
  peek: { type: Object, required: true },
})
const emit = defineEmits(['close'])

const scroller = ref(null)
const lines = computed(() => String(props.peek.content ?? '').split(/\r?\n/))

watch(
  () => [props.peek.open, props.peek.content, props.peek.line],
  async () => {
    if (!props.peek.open) return
    await nextTick()
    const el = scroller.value
    if (!el) return
    const target = Math.max(0, (props.peek.line - 1) * 20 - el.clientHeight / 3)
    el.scrollTop = target
  },
  { immediate: true },
)
</script>

<template>
  <section v-if="peek.open" class="panel peek-panel">
    <header class="panel-head">
      <h2 class="mono peek-title">{{ peek.path }}</h2>
      <span v-if="peek.totalLines" class="badge">共 {{ peek.totalLines }} 行</span>
      <span class="badge active">定位第 {{ peek.line }} 行</span>
      <button class="btn" type="button" @click="emit('close')">关闭</button>
    </header>

    <p v-if="peek.loading" class="hint">加载中…</p>
    <div v-else-if="peek.error" class="inline-error">
      {{ peek.error.message }}
      <span class="error-code">{{ peek.error.code }}</span>
    </div>
    <pre v-else ref="scroller" class="peek-content mono"><span
      v-for="(line, index) in lines"
      :key="index"
      class="peek-line"
      :class="{ 'peek-line-active': index + 1 === peek.line }"
    ><span class="peek-no">{{ String(index + 1).padStart(5, ' ') }}</span>{{ line }}</span></pre>
  </section>
</template>

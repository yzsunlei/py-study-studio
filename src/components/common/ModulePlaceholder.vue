<script setup>
defineProps({
  title: { type: String, required: true },
  module: { type: String, required: true },
  summary: { type: String, default: '' },
  points: { type: Array, default: () => [] },
})
</script>

<template>
  <section class="panel">
    <header class="panel-head">
      <h2>{{ title }}</h2>
      <span class="module-tag">模块 {{ module }}</span>
    </header>
    <p v-if="summary" class="panel-summary">{{ summary }}</p>
    <ul v-if="points.length" class="panel-list">
      <li v-for="point in points" :key="point">{{ point }}</li>
    </ul>
    <p class="panel-note">该模块尚未实现，当前页面仅验证骨架与路由。</p>
  </section>
</template>

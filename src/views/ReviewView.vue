<script setup>
import { watch } from 'vue'
import { useReviewStore } from '@/stores/review'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'

const review = useReviewStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

watch(
  () => [workspace.ready, workspace.workspacePath],
  ([ready]) => {
    if (!ready) return
    review.loadReports()
    review.loadTimeline()
  },
  { immediate: true },
)

function formatTime(value) {
  if (!Number.isFinite(value)) return ''
  return new Date(value).toLocaleString()
}

function typeLabel(type) {
  return { task: '任务', artifact: '产物', note: '笔记', run: '运行' }[type] ?? type
}

async function generate(period) {
  try {
    const report = await review.generate(period)
    toast.success(`${period === 'weekly' ? '周报' : '日报'}已生成（${report.stats?.doneTasks ?? 0} 项完成）`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function exportCurrent() {
  try {
    const result = await review.exportCurrent()
    if (result?.cancelled) return
    toast.success(`已导出到 ${result.path}`)
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <div class="empty-hint">
      <h2>未选择工作区</h2>
      <p>复盘数据来自工作区数据库，先选择工作区。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>复盘</h2>
        <span class="module-tag">模块 11</span>
        <span class="badge">{{ review.period === 'weekly' ? '周报' : '日报' }}</span>
      </header>

      <div v-if="review.error" class="inline-error">
        {{ review.error.message }}
        <span class="error-code">{{ review.error.code }}</span>
      </div>

      <div class="row review-toolbar">
        <button class="btn" :class="{ primary: review.period === 'daily' }" @click="generate('daily')">
          生成日报
        </button>
        <button class="btn" :class="{ primary: review.period === 'weekly' }" @click="generate('weekly')">
          生成周报
        </button>
        <button class="btn" :disabled="!review.current" @click="exportCurrent">导出 Markdown</button>
        <button class="btn" @click="review.loadReports(); review.loadTimeline()">刷新</button>
        <span v-if="review.loading" class="hint">生成中…</span>
      </div>

      <div class="review-layout">
        <aside class="review-side">
          <h3>历史报告</h3>
          <ul class="report-list">
            <li
              v-for="report in review.reports"
              :key="report.id"
              class="report-item"
              :class="{ active: review.current?.id === report.id }"
              @click="review.open(report.id)"
            >
              <strong>{{ report.period === 'weekly' ? '周报' : '日报' }}</strong>
              <span class="hint">{{ formatTime(report.startAt) }}</span>
            </li>
          </ul>
          <p v-if="review.reports.length === 0" class="empty-hint">还没有报告。</p>
        </aside>

        <div class="review-main">
          <pre v-if="review.current" class="report-content">{{ review.current.content }}</pre>
          <p v-else class="empty-hint">点「生成日报」创建今天的复盘。</p>
        </div>
      </div>

      <section class="timeline">
        <h3>学习时间线（近 14 天）</h3>
        <ul class="timeline-list">
          <li v-for="event in review.timeline" :key="`${event.type}-${event.id}`" class="timeline-item">
            <span class="badge">{{ typeLabel(event.type) }}</span>
            <span class="timeline-title">{{ event.title }}</span>
            <span class="hint">{{ formatTime(event.at) }}</span>
          </li>
        </ul>
        <p v-if="review.timeline.length === 0" class="empty-hint">还没有学习记录。</p>
      </section>
    </section>
  </template>
</template>

<style scoped>
.review-layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 16px;
  margin-top: 12px;
}

.report-list,
.timeline-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.report-item {
  display: flex;
  justify-content: space-between;
  padding: 8px 10px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
  cursor: pointer;
}

.report-item.active {
  border-color: var(--accent, #4c8dff);
  background: rgba(76, 141, 255, 0.08);
}

.report-content {
  margin: 0;
  padding: 16px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
  white-space: pre-wrap;
  word-break: break-word;
  font-family: inherit;
  line-height: 1.7;
}

.timeline {
  margin-top: 20px;
}

.timeline-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.timeline-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

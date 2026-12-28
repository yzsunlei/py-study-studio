<script setup>
import { ref, watch } from 'vue'
import { usePracticeStore } from '@/stores/practice'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'

const practice = usePracticeStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const choice = ref('')
const blanks = ref('')
const code = ref('')
const questionCount = ref(5)

watch(
  () => [workspace.ready, workspace.workspacePath],
  ([ready]) => {
    if (!ready) return
    practice.refresh()
    practice.loadStats()
  },
  { immediate: true },
)

const kindLabels = {
  single_choice: '单选',
  fill_blank: '填空',
  code_completion: '代码补全',
  lab: 'lab',
}

function formatTime(value) {
  if (!Number.isFinite(value)) return '未安排'
  return new Date(value).toLocaleDateString()
}

function resetAnswer() {
  choice.value = ''
  blanks.value = ''
  code.value = ''
}

async function open(item) {
  resetAnswer()
  await practice.open(item.id)
}

function buildAnswer() {
  if (!practice.selected) return null
  if (practice.selected.kind === 'single_choice') return { value: choice.value }
  if (practice.selected.kind === 'fill_blank') {
    return { blanks: blanks.value.split('|').map((part) => part.trim()) }
  }
  return { code: code.value }
}

async function submit() {
  const answer = buildAnswer()
  if (!answer) return
  try {
    const result = await practice.submit(answer)
    if (result?.unverified) toast.error(result.feedback)
    else toast.success(result.correct ? '回答正确' : '回答错误，已安排重练')
  } catch (error) {
    toast.error(error.message)
  }
}

async function generate() {
  try {
    const result = await practice.generate(questionCount.value)
    if (result.created.length === 0) toast.error(result.warnings[0] ?? '没有生成题目')
    else toast.success(`已生成 ${result.created.length} 道题`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function remove(item) {
  try {
    await practice.remove(item.id)
    toast.success('题目已删除')
  } catch (error) {
    toast.error(error.message)
  }
}

function filterLabel(value) {
  return { due: '今日到期', all: '全部题目', weak: '错题本' }[value] ?? value
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <div class="empty-hint">
      <h2>未选择工作区</h2>
      <p>练习数据写入工作区数据库，先选择工作区。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>练习</h2>
        <span class="module-tag">模块 12</span>
        <span class="badge">到期 {{ practice.stats.dueCount }}</span>
        <span class="badge">掌握度 {{ Math.round((practice.stats.overall.mastery ?? 0) * 100) }}%</span>
      </header>

      <div v-if="practice.error" class="inline-error">
        {{ practice.error.message }}
        <span class="error-code">{{ practice.error.code }}</span>
      </div>

      <div class="row">
        <button
          v-for="value in ['due', 'all', 'weak']"
          :key="value"
          class="btn"
          :class="{ primary: practice.filter === value }"
          @click="practice.refresh(value)"
        >
          {{ filterLabel(value) }}
        </button>
        <input v-model.number="questionCount" type="number" min="1" max="20" class="count-input" />
        <button class="btn" @click="generate">从知识页 / 索引生成</button>
        <button class="btn" @click="practice.refresh()">刷新</button>
      </div>

      <div class="practice-layout">
        <aside class="practice-side">
          <ul class="item-list">
            <li
              v-for="item in practice.items"
              :key="item.id"
              class="item-card"
              :class="{ active: practice.selected?.id === item.id }"
              @click="open(item)"
            >
              <div class="row item-head">
                <span class="badge">{{ kindLabels[item.kind] ?? item.kind }}</span>
                <span class="hint">{{ formatTime(item.schedule?.dueAt) }}</span>
              </div>
              <p class="item-prompt">{{ item.prompt }}</p>
            </li>
          </ul>
          <p v-if="practice.items.length === 0" class="empty-hint">
            {{ practice.filter === 'due' ? '今天没有到期题目。' : '还没有题目，点上方生成。' }}
          </p>
        </aside>

        <div class="practice-main">
          <template v-if="practice.selected">
            <h3>{{ practice.selected.prompt }}</h3>
            <p class="hint">
              {{ kindLabels[practice.selected.kind] }} · 下次复习
              {{ formatTime(practice.selected.schedule?.dueAt) }}
            </p>

            <div v-if="practice.selected.kind === 'single_choice'" class="options">
              <label v-for="option in practice.selected.options" :key="option" class="option">
                <input v-model="choice" type="radio" :value="option" />
                <span>{{ option }}</span>
              </label>
            </div>

            <div v-else-if="practice.selected.kind === 'fill_blank'" class="fill">
              <input v-model="blanks" type="text" placeholder="多个空用 | 分隔" />
            </div>

            <div v-else class="code">
              <textarea v-model="code" placeholder="填写代码后提交；未配置执行验证时会标记为未验证"></textarea>
            </div>

            <div class="row">
              <button class="btn primary" @click="submit">提交作答</button>
              <button class="btn" @click="remove(practice.selected)">删除题目</button>
              <span class="hint">客观题立即判分，代码题以执行结果为准。</span>
            </div>

            <div v-if="practice.result" class="result-box" :class="{ ok: practice.result.correct }">
              <strong>
                {{ practice.result.unverified ? '未验证' : practice.result.correct ? '回答正确' : '回答错误' }}
              </strong>
              <p>{{ practice.result.feedback }}</p>
              <p v-if="practice.result.explanation" class="hint">解析：{{ practice.result.explanation }}</p>
              <p v-if="practice.result.dueAt" class="hint">
                下次复习：{{ formatTime(practice.result.dueAt) }}
              </p>
            </div>
          </template>
          <p v-else class="empty-hint">选择左侧题目开始作答。</p>

          <section class="mastery">
            <h3>掌握度分解</h3>
            <p class="hint">
              掌握度 = 0.4 × 近期正确率 + 0.3 × 稳定性 + 0.3 × 验证通过率
            </p>
            <ul class="mastery-list">
              <li v-for="group in practice.stats.groups" :key="group.key" class="mastery-item">
                <div class="row">
                  <strong>{{ group.key }}</strong>
                  <span class="badge">{{ Math.round(group.mastery * 100) }}%</span>
                </div>
                <span class="hint">
                  正确率 {{ Math.round(group.accuracy * 100) }}% · 稳定性
                  {{ Math.round(group.stability * 100) }}% · 验证 {{ Math.round(group.verifyRate * 100) }}%
                  · {{ group.attempts }} 次作答 / {{ group.itemCount }} 题
                </span>
              </li>
            </ul>
            <p v-if="practice.stats.groups.length === 0" class="empty-hint">还没有作答记录。</p>
          </section>
        </div>
      </div>
    </section>
  </template>
</template>

<style scoped>
.practice-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 16px;
  margin-top: 12px;
}

.item-list,
.mastery-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.item-card {
  padding: 10px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
  cursor: pointer;
}

.item-card.active {
  border-color: var(--accent, #4c8dff);
  background: rgba(76, 141, 255, 0.08);
}

.item-head {
  justify-content: space-between;
}

.item-prompt {
  margin: 6px 0 0;
  line-height: 1.5;
}

.practice-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
}

.fill input,
.code textarea {
  width: 100%;
}

.code textarea {
  min-height: 140px;
  resize: vertical;
}

.result-box {
  padding: 12px;
  border: 1px solid #7a3a3a;
  border-radius: 8px;
}

.result-box.ok {
  border-color: #3a7a4a;
}

.mastery {
  margin-top: 12px;
}

.mastery-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
}
</style>

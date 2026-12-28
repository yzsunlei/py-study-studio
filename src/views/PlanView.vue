<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { usePlanStore } from '@/stores/plan'
import { useProjectStore } from '@/stores/project'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'

const plan = usePlanStore()
const project = useProjectStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const selectedGoalId = ref(null)
const confirmRemove = ref(null)
const goalForm = reactive({ goalId: null, title: '', description: '', projectId: '', targetDate: '' })
const taskForm = reactive({ title: '', kind: 'read', dueAt: '' })

const selectedGoal = computed(() => plan.goals.find((goal) => goal.id === selectedGoalId.value) ?? null)

watch(
  () => [workspace.ready, workspace.workspacePath],
  ([ready]) => {
    if (ready) plan.refresh()
  },
  { immediate: true },
)

function toTimestamp(value) {
  if (!value) return null
  const time = new Date(`${value}T00:00:00`).getTime()
  return Number.isFinite(time) ? time : null
}

function toDateInput(value) {
  if (!Number.isFinite(value)) return ''
  const date = new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`
}

function formatDate(value) {
  if (!Number.isFinite(value)) return '未设截止'
  return new Date(value).toLocaleDateString()
}

function kindLabel(kind) {
  return { read: '阅读', practice: '练习', lab: 'lab', review: '复盘' }[kind] ?? kind
}

function editGoal(goal) {
  selectedGoalId.value = goal.id
  goalForm.goalId = goal.id
  goalForm.title = goal.title
  goalForm.description = goal.description ?? ''
  goalForm.projectId = goal.projectId ?? ''
  goalForm.targetDate = toDateInput(goal.targetDate)
  plan.clearDraft()
}

function resetGoalForm() {
  goalForm.goalId = null
  goalForm.title = ''
  goalForm.description = ''
  goalForm.projectId = ''
  goalForm.targetDate = ''
}

async function submitGoal() {
  if (goalForm.title.trim() === '') return
  try {
    const goal = await plan.saveGoal({
      goalId: goalForm.goalId,
      title: goalForm.title.trim(),
      description: goalForm.description.trim(),
      projectId: goalForm.projectId || null,
      targetDate: toTimestamp(goalForm.targetDate),
    })
    selectedGoalId.value = goal.id
    toast.success(goalForm.goalId ? '目标已更新' : '目标已创建')
  } catch (error) {
    toast.error(error.message)
  }
}

async function removeGoal(goal, keepTasks) {
  try {
    await plan.removeGoal(goal.id, keepTasks)
    if (selectedGoalId.value === goal.id) selectedGoalId.value = null
    confirmRemove.value = null
    toast.success('目标已删除')
  } catch (error) {
    toast.error(error.message)
  }
}

async function generatePlan() {
  if (!selectedGoal.value) {
    toast.error('先选择一个目标')
    return
  }
  try {
    const draft = await plan.generate(selectedGoal.value.id)
    if (draft.tasks.length === 0) toast.error('没有生成可用任务，请查看告警')
    else toast.success(`已生成 ${draft.tasks.length} 个任务草案`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function confirmDraft() {
  try {
    const result = await plan.confirmDraft(selectedGoal.value?.id)
    toast.success(`已加入 ${result.created.length} 个任务`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function addTask() {
  if (!selectedGoal.value || taskForm.title.trim() === '') return
  try {
    await plan.saveTask({
      goalId: selectedGoal.value.id,
      title: taskForm.title.trim(),
      kind: taskForm.kind,
      dueAt: toTimestamp(taskForm.dueAt),
    })
    taskForm.title = ''
    taskForm.dueAt = ''
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <div class="empty-hint">
      <h2>未选择工作区</h2>
      <p>学习计划写入工作区数据库，先选择工作区。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>学习计划</h2>
        <span class="module-tag">模块 11</span>
        <span class="badge">{{ plan.activeGoals.length }} 个进行中</span>
        <span v-if="plan.board.overdue > 0" class="badge danger">逾期 {{ plan.board.overdue }}</span>
      </header>

      <div v-if="plan.error" class="inline-error">
        {{ plan.error.message }}
        <span class="error-code">{{ plan.error.code }}</span>
      </div>

      <div class="plan-layout">
        <aside class="plan-side">
          <ul class="goal-list">
            <li
              v-for="goal in plan.goals"
              :key="goal.id"
              class="goal-item"
              :class="{ active: goal.id === selectedGoalId }"
              @click="editGoal(goal)"
            >
              <div class="row goal-item-head">
                <strong>{{ goal.title }}</strong>
                <span class="badge">{{ goal.status }}</span>
              </div>
              <span class="hint">{{ goal.doneCount }}/{{ goal.taskCount }} 完成</span>
            </li>
          </ul>
          <p v-if="plan.goals.length === 0" class="empty-hint">还没有目标，先在右侧创建。</p>
          <button class="btn" @click="resetGoalForm">新建目标</button>
        </aside>

        <div class="plan-main">
          <div class="plan-form">
            <div class="row">
              <input v-model="goalForm.title" type="text" placeholder="目标，如：三周读懂这个 FastAPI 项目" />
              <select v-model="goalForm.projectId">
                <option value="">不关联项目</option>
                <option v-for="item in project.projects" :key="item.id" :value="item.id">
                  {{ item.name }}
                </option>
              </select>
            </div>
            <div class="row">
              <input v-model="goalForm.description" type="text" placeholder="补充说明（可选）" />
              <input v-model="goalForm.targetDate" type="date" />
              <button class="btn primary" @click="submitGoal">
                {{ goalForm.goalId ? '保存目标' : '创建目标' }}
              </button>
            </div>
          </div>

          <div v-if="selectedGoal" class="row plan-actions">
            <button class="btn primary" @click="generatePlan">生成计划草案</button>
            <button class="btn" @click="confirmRemove = selectedGoal">删除目标</button>
            <span class="hint">草案确认前不会写入任务。</span>
          </div>

          <div v-if="confirmRemove" class="confirm-box">
            <p class="confirm-text">删除《{{ confirmRemove.title }}》时如何处理其任务？</p>
            <div class="row">
              <button class="btn primary" @click="removeGoal(confirmRemove, false)">一并删除任务</button>
              <button class="btn" @click="removeGoal(confirmRemove, true)">保留任务</button>
              <button class="btn" @click="confirmRemove = null">取消</button>
            </div>
          </div>

          <div v-if="plan.draft" class="draft-box">
            <header class="row">
              <strong>计划草案（{{ plan.draft.tasks.length }} 项）</strong>
              <span class="hint">来源：{{ plan.draft.mode === 'rule' ? '规则生成' : '模型生成' }}</span>
              <button class="btn primary" @click="confirmDraft">确认加入</button>
              <button class="btn" @click="plan.clearDraft">取消</button>
            </header>
            <ul class="draft-list">
              <li v-for="task in plan.draft.tasks" :key="task.id">
                <span class="badge">{{ kindLabel(task.kind) }}</span>
                <span>{{ task.title }}</span>
                <span class="hint">{{ formatDate(task.dueAt) }}</span>
              </li>
            </ul>
            <p v-for="warning in plan.warnings" :key="warning" class="hint warn">· {{ warning }}</p>
          </div>

          <div v-if="selectedGoal" class="row task-form">
            <input v-model="taskForm.title" type="text" placeholder="添加一个任务" />
            <select v-model="taskForm.kind">
              <option value="read">阅读</option>
              <option value="practice">练习</option>
              <option value="lab">lab</option>
              <option value="review">复盘</option>
            </select>
            <input v-model="taskForm.dueAt" type="date" />
            <button class="btn" @click="addTask">添加</button>
          </div>

          <div class="board">
            <div
              v-for="group in plan.board.goals"
              :key="group.goal.id"
              class="board-group"
              :class="{ active: group.goal.id === selectedGoalId }"
            >
              <header class="row board-group-head">
                <strong>{{ group.goal.title }}</strong>
                <span class="hint">{{ group.goal.doneCount }}/{{ group.goal.taskCount }}</span>
              </header>
              <ul class="task-list">
                <li v-for="task in group.tasks" :key="task.id" class="task-item">
                  <input
                    type="checkbox"
                    :checked="task.status === 'done'"
                    @change="plan.toggleTask(task)"
                  />
                  <span class="task-title" :class="{ done: task.status === 'done' }">{{ task.title }}</span>
                  <span class="badge">{{ kindLabel(task.kind) }}</span>
                  <span v-if="task.failCount > 0" class="badge danger">失败 {{ task.failCount }}</span>
                  <span class="hint">{{ formatDate(task.dueAt) }}</span>
                  <button class="btn subtle" @click="plan.removeTask(task.id)">删除</button>
                </li>
              </ul>
              <p v-if="group.tasks.length === 0" class="empty-hint">暂无任务。</p>
            </div>

            <div v-if="plan.board.unassigned?.length" class="board-group">
              <header class="row board-group-head"><strong>未归属任务</strong></header>
              <ul class="task-list">
                <li v-for="task in plan.board.unassigned" :key="task.id" class="task-item">
                  <input type="checkbox" :checked="task.status === 'done'" @change="plan.toggleTask(task)" />
                  <span class="task-title" :class="{ done: task.status === 'done' }">{{ task.title }}</span>
                  <button class="btn subtle" @click="plan.removeTask(task.id)">删除</button>
                </li>
              </ul>
            </div>

            <p v-if="plan.board.goals.length === 0 && !plan.board.unassigned?.length" class="empty-hint">
              创建目标后，这里会按目标展示任务看板。
            </p>
          </div>
        </div>
      </div>
    </section>
  </template>
</template>

<style scoped>
.plan-layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 16px;
}

.plan-side {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.goal-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.goal-item {
  padding: 10px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
  cursor: pointer;
}

.goal-item.active {
  border-color: var(--accent, #4c8dff);
  background: rgba(76, 141, 255, 0.08);
}

.goal-item-head {
  justify-content: space-between;
}

.plan-main {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.plan-form,
.draft-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
}

.draft-list,
.task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.draft-list li,
.task-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.task-title.done {
  text-decoration: line-through;
  opacity: 0.6;
}

.board {
  display: grid;
  gap: 12px;
}

.board-group {
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
  padding: 12px;
}

.board-group.active {
  border-color: var(--accent, #4c8dff);
}

.hint.warn {
  color: #d9a441;
}

.btn.subtle {
  padding: 2px 8px;
  font-size: 12px;
}
</style>

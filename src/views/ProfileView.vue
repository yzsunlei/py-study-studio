<script setup>
import { reactive, ref, watch } from 'vue'
import { useProfileStore } from '@/stores/profile'
import { useWorkspaceStore } from '@/stores/workspace'
import { useToastStore } from '@/stores/toast'

const PROFILE_KEYS = ['preferences', 'weak_points', 'mastered', 'rhythm']
const KEY_LABELS = {
  preferences: '学习偏好',
  weak_points: '薄弱点',
  mastered: '已掌握',
  rhythm: '学习节奏',
}

const profile = useProfileStore()
const workspace = useWorkspaceStore()
const toast = useToastStore()

const profileText = reactive(Object.fromEntries(PROFILE_KEYS.map((key) => [key, ''])))
const memoryForm = reactive({ kind: 'fact', content: '' })
const budgetInput = ref('')
const confirmClear = ref(false)

function syncProfileText() {
  for (const key of PROFILE_KEYS) {
    const value = profile.profile[key]
    // 没存过就留空，别在文本域里显示 null
    profileText[key] = value === null || value === undefined ? '' : JSON.stringify(value, null, 2)
  }
  budgetInput.value = profile.budget.limitMicro ? String(profile.budget.limitMicro / 1_000_000) : ''
}

watch(
  () => [workspace.ready, workspace.workspacePath],
  async ([ready]) => {
    if (!ready) return
    await profile.load()
    syncProfileText()
  },
  { immediate: true },
)

function money(micro) {
  return `¥${(Number(micro ?? 0) / 1_000_000).toFixed(3)}`
}

function formatTime(value) {
  if (!Number.isFinite(value)) return ''
  return new Date(value).toLocaleString()
}

async function saveProfile(key) {
  try {
    const value = JSON.parse(profileText[key] || 'null')
    await profile.setProfile(key, value)
    toast.success(`${KEY_LABELS[key]}已保存`)
  } catch (error) {
    toast.error(error instanceof SyntaxError ? 'JSON 格式不正确' : error.message)
  }
}

async function removeProfile(key) {
  try {
    await profile.removeProfile(key)
    profileText[key] = ''
    toast.success(`${KEY_LABELS[key]}已清空`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function addMemory() {
  if (!memoryForm.content.trim()) return
  try {
    await profile.saveMemory({ kind: memoryForm.kind, content: memoryForm.content.trim() })
    memoryForm.content = ''
    toast.success('记忆已保存')
  } catch (error) {
    toast.error(error.message)
  }
}

async function removeMemory(entry) {
  try {
    await profile.removeMemory(entry.id)
    toast.success('记忆已删除')
  } catch (error) {
    toast.error(error.message)
  }
}

async function clearMemory() {
  try {
    await profile.clearMemory()
    confirmClear.value = false
    syncProfileText()
    toast.success('已清空全部记忆与画像')
  } catch (error) {
    toast.error(error.message)
  }
}

async function saveBudget() {
  const yuan = Number(budgetInput.value)
  if (!Number.isFinite(yuan) || yuan < 0) {
    toast.error('请输入有效预算金额')
    return
  }
  try {
    await profile.setBudget(Math.round(yuan * 1_000_000))
    toast.success('预算已保存')
  } catch (error) {
    toast.error(error.message)
  }
}

async function backup() {
  try {
    const result = await profile.backup()
    if (result?.cancelled) return
    toast.success(`备份已保存：${result.path}`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function restore() {
  try {
    const result = await profile.restore()
    if (result?.cancelled) return
    toast.success(`恢复文件已准备：${result.path}，重启应用后生效`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function checkUpdate() {
  try {
    const result = await profile.checkUpdate()
    if (!result.configured) toast.success('未配置更新源，当前版本 ' + result.currentVersion)
    else if (result.hasUpdate) toast.success(`有新版本 ${result.latest}`)
    else toast.success(`已是最新版本 ${result.currentVersion}`)
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <div class="empty-hint">
      <h2>未选择工作区</h2>
      <p>画像、记忆与用量都存于工作区，先选择工作区。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>画像与设置</h2>
        <span class="module-tag">模块 14</span>
        <span class="badge">{{ profile.memories.length }} 条记忆</span>
        <span v-if="profile.budget.exceeded" class="badge danger">已超预算</span>
      </header>

      <div v-if="profile.error" class="inline-error">
        {{ profile.error.message }}
        <span class="error-code">{{ profile.error.code }}</span>
      </div>

      <section class="block">
        <h3>学习画像</h3>
        <p class="hint">每条画像都保存在本地，可随时修改或清空；保持 JSON 结构。</p>
        <div class="profile-grid">
          <label v-for="key in PROFILE_KEYS" :key="key" class="profile-item">
            <span>{{ KEY_LABELS[key] }}</span>
            <textarea v-model="profileText[key]" rows="4"></textarea>
            <div class="row">
              <button class="btn subtle" @click="saveProfile(key)">保存</button>
              <button class="btn subtle" @click="removeProfile(key)">清空</button>
            </div>
          </label>
        </div>
      </section>

      <section class="block">
        <h3>记忆</h3>
        <div class="row">
          <select v-model="memoryForm.kind">
            <option value="fact">事实</option>
            <option value="preference">偏好</option>
            <option value="summary">摘要</option>
          </select>
          <input
            v-model="memoryForm.content"
            type="text"
            placeholder="8–500 字，不能包含密钥或口令"
          />
          <button class="btn primary" @click="addMemory">添加记忆</button>
          <button class="btn" @click="confirmClear = true">清空全部</button>
        </div>

        <div v-if="confirmClear" class="confirm-box">
          <p>清空会删除全部记忆与画像，历史会话与笔记保留。确认？</p>
          <div class="row">
            <button class="btn primary" @click="clearMemory">确认清空</button>
            <button class="btn" @click="confirmClear = false">取消</button>
          </div>
        </div>

        <ul class="memory-list">
          <li v-for="entry in profile.memories" :key="entry.id" class="memory-item">
            <div class="row">
              <span class="badge">{{ entry.kind }}</span>
              <span class="badge">{{ entry.status }}</span>
              <span class="hint">{{ formatTime(entry.updatedAt) }}</span>
              <button class="btn subtle" @click="removeMemory(entry)">删除</button>
            </div>
            <p>{{ entry.content }}</p>
            <span class="hint"
              >来源：{{ entry.source ? JSON.stringify(entry.source) : '未标注' }}</span
            >
          </li>
        </ul>
        <p v-if="profile.memories.length === 0" class="empty-hint">还没有记忆。</p>
      </section>

      <section class="block">
        <h3>用量与预算</h3>
        <p class="hint">
          本月 token {{ profile.usage.totals.tokensIn }} / {{ profile.usage.totals.tokensOut }} ·
          费用 {{ money(profile.usage.totals.costMicro) }}
        </p>
        <div class="row">
          <input
            v-model="budgetInput"
            type="number"
            min="0"
            step="0.01"
            placeholder="月度预算（元）"
          />
          <button class="btn" @click="saveBudget">保存预算</button>
          <span v-if="profile.budget.limitMicro" class="hint">
            已用 {{ money(profile.budget.usedMicro) }} / 预算 {{ money(profile.budget.limitMicro) }}
          </span>
        </div>
        <ul class="usage-list">
          <li
            v-for="row in profile.usage.rows.slice(0, 20)"
            :key="`${row.day}-${row.model}-${row.purpose}`"
          >
            {{ row.day }} · {{ row.model }} · {{ row.purpose }} · token {{ row.tokensIn }}/{{
              row.tokensOut
            }}
            ·
            {{ money(row.costMicro) }}
          </li>
        </ul>
        <p v-if="profile.usage.rows.length === 0" class="empty-hint">还没有用量记录。</p>
      </section>

      <section class="block">
        <h3>数据与版本</h3>
        <div class="row">
          <button class="btn" @click="backup">备份数据库</button>
          <button class="btn" @click="restore">从备份恢复</button>
          <button class="btn" @click="checkUpdate">检查更新</button>
        </div>
        <p class="hint">备份使用 SQLite 一致性快照；恢复会写入 `.restore` 文件，重启应用后生效。</p>
        <p v-if="profile.update" class="hint">
          <template v-if="profile.update.configured">
            当前 {{ profile.update.currentVersion }} · 最新 {{ profile.update.latest }}
          </template>
          <template v-else>未配置更新源，当前版本 {{ profile.update.currentVersion }}</template>
        </p>
      </section>
    </section>
  </template>
</template>

<style scoped>
.block {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border, #2a2f3a);
}

.profile-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}

.profile-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.profile-item textarea {
  width: 100%;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12.5px;
}

.memory-list,
.usage-list {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.memory-item {
  padding: 10px 12px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
}

.memory-item p {
  margin: 6px 0;
}

.btn.subtle {
  padding: 2px 8px;
  font-size: 12px;
}
</style>

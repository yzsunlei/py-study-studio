<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useWorkspaceStore } from '@/stores/workspace'
import { useModelStore } from '@/stores/model'
import { useProjectStore } from '@/stores/project'
import { useToastStore } from '@/stores/toast'
import {
  ONBOARDING_STEPS,
  TRY_COMMANDS,
  markOnboardingDone,
} from '@/utils/onboarding'

const router = useRouter()
const workspace = useWorkspaceStore()
const model = useModelStore()
const project = useProjectStore()
const toast = useToastStore()

const step = ref(0)
const online = ref(typeof navigator === 'undefined' ? true : navigator.onLine)
const cloning = ref(false)

const modelForm = reactive({
  name: '',
  apiFormat: 'openai',
  baseUrl: '',
  model: '',
  apiKey: '',
  thinking: 'off',
  isDefault: true,
})

const cloneForm = reactive({ url: '', name: '' })

const current = computed(() => ONBOARDING_STEPS[step.value])
const isLast = computed(() => step.value === ONBOARDING_STEPS.length - 1)
const workspaceReady = computed(() => workspace.accessible)
const modelReady = computed(() => model.providers.length > 0)
const projectReady = computed(() => Boolean(project.currentProjectId))
const draftTest = computed(() => model.testResults.onboarding ?? null)

const BASE_URL_HINTS = {
  openai: '官方留空；本地填 http://127.0.0.1:11434/v1（Ollama）或 http://127.0.0.1:1234/v1（LM Studio）',
  openai_responses: '填到 /v1 一级，例如 https://api.openai.com/v1',
  anthropic: '只填域名，不带 /v1，例如 https://api.anthropic.com',
}

const baseUrlHint = computed(() => BASE_URL_HINTS[modelForm.apiFormat] ?? '')
const testKey = 'onboarding'

onMounted(() => {
  model.load()
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
})

onUnmounted(() => {
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
})

function handleOnline() {
  online.value = true
}

function handleOffline() {
  online.value = false
}

function next() {
  if (!isLast.value) step.value += 1
}

function prev() {
  if (step.value > 0) step.value -= 1
}

async function chooseWorkspace() {
  try {
    const ok = await workspace.choose()
    if (!ok) return
    await project.refresh()
    toast.success('工作区已就绪')
  } catch (error) {
    toast.error(error.message)
  }
}

function modelPayload() {
  return {
    name: modelForm.name.trim() || modelForm.model.trim() || '默认模型',
    apiFormat: modelForm.apiFormat,
    baseUrl: modelForm.baseUrl.trim(),
    model: modelForm.model.trim(),
    apiKey: modelForm.apiKey.trim() || undefined,
    thinking: modelForm.thinking,
    isDefault: modelForm.isDefault,
  }
}

async function testModel() {
  if (!modelForm.model.trim()) {
    toast.error('请先填写模型名称')
    return
  }
  const result = await model.test(modelPayload())
  if (result?.ok) toast.success(`连接正常，耗时 ${result.latencyMs} ms`)
  else toast.error(result?.message ?? '连接失败')
}

async function saveModel() {
  if (!modelForm.model.trim()) {
    toast.error('请先填写模型名称')
    return
  }
  try {
    await model.save(modelPayload())
    toast.success('模型配置已保存')
    modelForm.apiKey = ''
  } catch (error) {
    toast.error(error.message)
  }
}

async function importProject() {
  try {
    const result = await project.choose()
    if (!result) return
    toast.success(`已导入项目：${project.currentName}`)
  } catch (error) {
    toast.error(error.message)
  }
}

async function cloneProject() {
  if (!cloneForm.url.trim()) {
    toast.error('请填写 Git 地址')
    return
  }
  cloning.value = true
  try {
    if (!project.cloneParent) await project.chooseCloneParent()
    if (!project.cloneParent) return
    await project.clone({ url: cloneForm.url.trim(), name: cloneForm.name.trim() })
    toast.success('克隆完成并已导入')
    cloneForm.url = ''
    cloneForm.name = ''
  } catch (error) {
    toast.error(error.message)
  } finally {
    cloning.value = false
  }
}

async function chooseCloneParent() {
  try {
    await project.chooseCloneParent()
  } catch (error) {
    toast.error(error.message)
  }
}

async function copyCommand(command) {
  try {
    await navigator.clipboard.writeText(command)
    toast.success('命令已复制')
  } catch {
    toast.error('复制失败，请手动选择命令文本')
  }
}

function finish() {
  markOnboardingDone(window.localStorage)
  router.push(workspaceReady.value ? '/workbench' : '/projects')
}

function exit() {
  markOnboardingDone(window.localStorage)
  router.push('/projects')
}
</script>

<template>
  <section class="panel onboarding">
    <header class="panel-head">
      <h2>首次启动引导</h2>
      <span class="module-tag">模块 10</span>
      <span v-if="!online" class="badge warn">离线</span>
      <span class="hint">每一步都可以稍后配置，入口会保留在对应页面。</span>
    </header>

    <ol class="onboarding-steps">
      <li
        v-for="(item, index) in ONBOARDING_STEPS"
        :key="item.key"
        class="onboarding-step"
        :class="{ active: index === step, done: index < step }"
      >
        <span class="onboarding-index">{{ index + 1 }}</span>
        <div>
          <strong>{{ item.title }}</strong>
          <p class="hint">{{ item.hint }}</p>
        </div>
      </li>
    </ol>

    <div class="onboarding-body">
      <template v-if="current.key === 'workspace'">
        <p>
          选择一个本地目录作为工作区，数据库、索引、日志与笔记都写在
          <code>.pystudy/</code> 下，不会上传。
        </p>
        <div class="row">
          <button class="btn primary" :disabled="workspace.loading" @click="chooseWorkspace">
            {{ workspaceReady ? '重新选择工作区' : '选择工作区目录' }}
          </button>
          <span class="badge" :class="{ active: workspaceReady }">
            {{ workspaceReady ? workspace.displayPath : '尚未选择' }}
          </span>
        </div>
        <p v-if="workspace.error" class="inline-error">{{ workspace.error.message }}</p>
      </template>

      <template v-else-if="current.key === 'model'">
        <p>
          配置一个模型端点为对话与产物生成提供能力。密钥经系统安全存储加密，只保存在本机。
        </p>
        <p v-if="!online" class="inline-warning">
          当前看起来没有网络：可以只配置本地端点（Ollama / LM Studio），或稍后到「设置」再配。
        </p>
        <p v-if="modelReady" class="hint">
          已有 {{ model.providers.length }} 个模型配置，可直接下一步；也可以再补一个。
        </p>

        <div class="form-grid">
          <label class="field">
            <span>显示名</span>
            <input v-model="modelForm.name" type="text" placeholder="例如 DeepSeek 官方" />
          </label>
          <label class="field">
            <span>API 格式</span>
            <select v-model="modelForm.apiFormat">
              <option value="openai">Chat Completions（OpenAI 兼容）</option>
              <option value="openai_responses">Responses（OpenAI 新接口）</option>
              <option value="anthropic">Anthropic Messages（Claude）</option>
            </select>
          </label>
          <label class="field">
            <span>模型名称</span>
            <input v-model="modelForm.model" type="text" placeholder="gpt-4o-mini / claude-3-7-sonnet-latest" />
          </label>
          <label class="field">
            <span>Base URL</span>
            <input v-model="modelForm.baseUrl" type="text" :placeholder="baseUrlHint" />
          </label>
          <label class="field field-wide">
            <span>API Key</span>
            <input v-model="modelForm.apiKey" type="password" placeholder="粘贴 API Key（本地端点可留空）" autocomplete="off" />
          </label>
        </div>

        <div class="row">
          <button class="btn" :disabled="model.testing === testKey" @click="testModel">
            {{ model.testing === testKey ? '测试中…' : '测试连接' }}
          </button>
          <button class="btn primary" :disabled="model.saving" @click="saveModel">保存配置</button>
          <span v-if="draftTest" class="test-result" :class="{ ok: draftTest.ok }">
            {{ draftTest.ok ? `连接成功 · ${draftTest.latencyMs} ms` : draftTest.message }}
          </span>
        </div>
      </template>

      <template v-else-if="current.key === 'project'">
        <p>导入一个已有的本地项目，或从 Git 克隆。导入后会自动识别技术栈与建立索引。</p>
        <p v-if="projectReady" class="badge active">当前项目：{{ project.currentName }}</p>

        <div class="row">
          <button class="btn primary" :disabled="project.loading" @click="importProject">导入本地目录</button>
          <span class="hint">只登记路径，不复制、不修改源目录。</span>
        </div>

        <div class="form-grid">
          <label class="field field-wide">
            <span>Git 地址</span>
            <input v-model="cloneForm.url" type="text" placeholder="https://github.com/user/repo.git" />
          </label>
          <label class="field">
            <span>目录名（可选）</span>
            <input v-model="cloneForm.name" type="text" placeholder="留空使用仓库名" />
          </label>
          <label class="field">
            <span>克隆到</span>
            <div class="row">
              <button class="btn" @click="chooseCloneParent">
                {{ project.cloneParent || '选择父目录' }}
              </button>
            </div>
          </label>
        </div>
        <div class="row">
          <button class="btn" :disabled="cloning" @click="cloneProject">
            {{ cloning ? '克隆中…' : '克隆并导入' }}
          </button>
          <span class="hint">克隆会经执行层审批，不自动运行安装脚本。</span>
        </div>
      </template>

      <template v-else>
        <p>环境已就绪。可以从下面三条命令开始，在工作台里让 Agent 帮你解读结果。</p>
        <ul class="try-commands">
          <li v-for="item in TRY_COMMANDS" :key="item.command" class="try-command">
            <div>
              <strong>{{ item.title }}</strong>
              <p class="hint">{{ item.hint }}</p>
              <code class="mono">{{ item.command }}</code>
            </div>
            <button class="btn" @click="copyCommand(item.command)">复制</button>
          </li>
        </ul>
        <p class="hint">
          想重新看这份引导，可随时从左侧「新手引导」进入；也可以在设置里改模型、在项目页导入更多项目。
        </p>
      </template>
    </div>

    <footer class="row onboarding-actions">
      <button class="btn" :disabled="step === 0" @click="prev">上一步</button>
      <button v-if="!isLast" class="btn" @click="next">稍后配置，跳过此步</button>
      <button v-if="!isLast" class="btn primary" @click="next">下一步</button>
      <button v-else class="btn primary" @click="finish">完成并进入工作台</button>
      <button class="btn" @click="exit">退出引导</button>
    </footer>
  </section>
</template>

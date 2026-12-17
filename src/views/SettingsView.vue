<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useAppStore } from '@/stores/app'
import { useWorkspaceStore } from '@/stores/workspace'
import { useModelStore } from '@/stores/model'
import { useToastStore } from '@/stores/toast'

const app = useAppStore()
const workspace = useWorkspaceStore()
const model = useModelStore()
const toast = useToastStore()

const FORMAT_OPTIONS = [
  { value: 'openai', label: 'Chat Completions（OpenAI 兼容）' },
  { value: 'openai_responses', label: 'Responses（OpenAI 新接口）' },
  { value: 'anthropic', label: 'Anthropic Messages（Claude）' },
]

const THINKING_OPTIONS = [
  { value: 'off', label: '关闭' },
  { value: 'auto', label: '自动（仅推理模型）' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
]

const BASE_URL_HINTS = {
  openai: '官方留空即可；本地模型填 http://127.0.0.1:11434/v1（Ollama）或 http://127.0.0.1:1234/v1（LM Studio）',
  openai_responses: '填写到 /v1 一级，例如 https://api.openai.com/v1',
  anthropic: '只填域名，不要带 /v1，例如 https://api.anthropic.com',
}

const THINKING_HINT =
  '自动模式只对 OpenAI 的推理模型（o 系列 / gpt-5）下发；Anthropic 会换算为思考预算，且不超过最大输出 - 256。'

const formOpen = ref(false)

function emptyForm() {
  return {
    id: null,
    name: '',
    apiFormat: 'openai',
    baseUrl: '',
    model: '',
    apiKey: '',
    maxTokens: '',
    thinking: 'off',
    isDefault: false,
    clearKey: false,
  }
}

const form = reactive(emptyForm())

const editingProvider = computed(() =>
  form.id ? model.providers.find((item) => item.id === form.id) ?? null : null,
)

const secretPlaceholder = computed(() => {
  if (editingProvider.value?.secretMask) return `已保存：${editingProvider.value.secretMask}（留空表示不修改）`
  return '粘贴 API Key'
})

const baseUrlHint = computed(() => BASE_URL_HINTS[form.apiFormat] ?? '')

const draftTestKey = computed(() => form.id ?? 'draft')

onMounted(() => {
  model.load()
})

function formatLabel(value) {
  return FORMAT_OPTIONS.find((item) => item.value === value)?.label ?? value
}

function thinkingLabel(value) {
  return THINKING_OPTIONS.find((item) => item.value === value)?.label ?? value
}

function secretText(provider) {
  if (!provider.secretMask) return '未设置'
  return provider.secretSessionOnly ? `${provider.secretMask}（仅本次会话）` : provider.secretMask
}

function isChatDefault(provider) {
  return model.defaultChatId === provider.id
}

function isArtifactDefault(provider) {
  return model.defaultArtifactId === provider.id
}

function testResult(key) {
  return model.testResults[key] ?? null
}

function startCreate() {
  Object.assign(form, emptyForm())
  formOpen.value = true
}

function startEdit(provider) {
  Object.assign(form, {
    id: provider.id,
    name: provider.name,
    apiFormat: provider.apiFormat,
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: '',
    maxTokens: provider.maxTokens ?? '',
    thinking: provider.thinking,
    isDefault: provider.isDefault,
    clearKey: false,
  })
  formOpen.value = true
}

function closeForm() {
  formOpen.value = false
  Object.assign(form, emptyForm())
}

function buildPayload() {
  const payload = {
    name: form.name.trim(),
    apiFormat: form.apiFormat,
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
    maxTokens: form.maxTokens === '' ? null : Number(form.maxTokens),
    thinking: form.thinking,
    isDefault: form.isDefault,
  }
  if (form.id) payload.id = form.id
  if (form.apiKey.trim()) payload.apiKey = form.apiKey.trim()
  if (form.clearKey) payload.clearKey = true
  return payload
}

async function submit() {
  if (!form.model.trim()) {
    toast.error('请填写模型名称')
    return
  }
  try {
    await model.save(buildPayload())
    toast.success('模型配置已保存')
    closeForm()
  } catch (error) {
    toast.error(error.message)
  }
}

async function testDraft() {
  if (!form.model.trim()) {
    toast.error('请先填写模型名称')
    return
  }
  const result = await model.test(buildPayload())
  if (result?.ok) toast.success(`连接正常，耗时 ${result.latencyMs} ms`)
  else toast.error(result?.message ?? '连接失败')
}

async function testProvider(provider) {
  const result = await model.test({ id: provider.id })
  if (result?.ok) toast.success(`连接正常，耗时 ${result.latencyMs} ms`)
  else toast.error(result?.message ?? '连接失败')
}

async function setDefault(provider, scenario) {
  try {
    await model.setDefault(provider.id, scenario)
    toast.success(scenario ? `已设为${scenario === 'chat' ? '对话' : '产物生成'}默认模型` : '已设为默认模型')
  } catch (error) {
    toast.error(error.message)
  }
}

async function removeProvider(provider) {
  try {
    await model.remove(provider.id)
    if (form.id === provider.id) closeForm()
    toast.success('模型配置已删除')
  } catch (error) {
    toast.error(error.message)
  }
}
</script>

<template>
  <section class="panel">
    <header class="panel-head">
      <h2>模型配置</h2>
      <span class="module-tag">模块 02</span>
    </header>

    <div v-if="model.error" class="inline-error">
      {{ model.error.message }}
      <span class="error-code">{{ model.error.code }}</span>
    </div>

    <div v-if="!model.dbReady" class="inline-warning">
      {{ model.reason ?? '模型配置暂不可用' }}
    </div>

    <div v-if="!model.secretAvailable" class="inline-warning">
      当前系统无法使用安全存储，密钥仅在本次会话可用，不会写入磁盘。
    </div>

    <div class="row model-toolbar">
      <button class="btn primary" :disabled="!model.dbReady" @click="startCreate">新增配置</button>
      <button class="btn" :disabled="model.loading" @click="model.load">刷新</button>
      <span class="hint">密钥经系统安全存储加密后写入独立文件，数据库只保存引用名。</span>
    </div>

    <p v-if="model.loaded && model.providers.length === 0 && model.dbReady" class="empty-hint">
      还没有模型配置。先新增一个：云端可填官方 Key，本地可用 Ollama / LM Studio 的 OpenAI 兼容端点。
    </p>

    <ul v-else class="provider-list">
      <li v-for="provider in model.providers" :key="provider.id" class="provider-card">
        <div class="provider-main">
          <div class="provider-title">
            <strong>{{ provider.name }}</strong>
            <span v-if="provider.isDefault" class="badge active">默认</span>
            <span v-if="isChatDefault(provider)" class="badge">对话</span>
            <span v-if="isArtifactDefault(provider)" class="badge">产物生成</span>
            <span v-if="provider.secretSessionOnly" class="badge warn">仅本次会话</span>
          </div>
          <div class="provider-meta mono">
            {{ formatLabel(provider.apiFormat) }} · {{ provider.model }}
          </div>
          <div class="provider-meta">
            {{ provider.baseUrl || '官方端点' }} · 密钥 {{ secretText(provider) }} · 思考
            {{ thinkingLabel(provider.thinking) }}
          </div>
        </div>

        <div class="provider-actions">
          <button
            class="btn"
            :disabled="model.testing === provider.id"
            @click="testProvider(provider)"
          >
            {{ model.testing === provider.id ? '测试中…' : '测试连接' }}
          </button>
          <button class="btn" @click="startEdit(provider)">编辑</button>
          <button class="btn" :disabled="model.saving" @click="setDefault(provider, 'chat')">
            设为对话默认
          </button>
          <button class="btn" :disabled="model.saving" @click="setDefault(provider, 'artifact')">
            设为产物默认
          </button>
          <button class="btn danger" :disabled="model.saving" @click="removeProvider(provider)">
            删除
          </button>
        </div>

        <div v-if="testResult(provider.id)" class="test-result" :class="{ ok: testResult(provider.id).ok }">
          <template v-if="testResult(provider.id).ok">
            连接成功 · 耗时 {{ testResult(provider.id).latencyMs }} ms · 模型回显
            {{ testResult(provider.id).model }}
            <span v-if="testResult(provider.id).usageMissing" class="badge warn">用量未返回</span>
          </template>
          <template v-else>
            {{ testResult(provider.id).message }}
            <span class="error-code">{{ testResult(provider.id).code }}</span>
          </template>
        </div>
      </li>
    </ul>
  </section>

  <section v-if="formOpen" class="panel">
    <header class="panel-head">
      <h2>{{ form.id ? '编辑配置' : '新增配置' }}</h2>
    </header>

    <div class="form-grid">
      <label class="field">
        <span>显示名</span>
        <input v-model="form.name" type="text" placeholder="例如 DeepSeek 官方" />
      </label>

      <label class="field">
        <span>API 格式</span>
        <select v-model="form.apiFormat">
          <option v-for="option in FORMAT_OPTIONS" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </label>

      <label class="field">
        <span>模型名称</span>
        <input v-model="form.model" type="text" placeholder="例如 gpt-4o-mini / claude-3-7-sonnet-latest" />
      </label>

      <label class="field">
        <span>最大输出 tokens</span>
        <input v-model="form.maxTokens" type="number" min="1" placeholder="留空使用端点默认" />
      </label>

      <label class="field field-wide">
        <span>Base URL</span>
        <input v-model="form.baseUrl" type="text" :placeholder="baseUrlHint" />
      </label>

      <label class="field field-wide">
        <span>API Key</span>
        <input v-model="form.apiKey" type="password" :placeholder="secretPlaceholder" autocomplete="off" />
      </label>

      <label class="field">
        <span>思考参数</span>
        <select v-model="form.thinking">
          <option v-for="option in THINKING_OPTIONS" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </label>

      <label class="field checkbox">
        <input v-model="form.isDefault" type="checkbox" />
        <span>设为默认模型</span>
      </label>

      <label v-if="form.id" class="field checkbox">
        <input v-model="form.clearKey" type="checkbox" />
        <span>清除已保存的密钥</span>
      </label>
    </div>

    <p class="hint">{{ THINKING_HINT }}</p>

    <div class="row form-actions">
      <button class="btn primary" :disabled="model.saving" @click="submit">保存</button>
      <button class="btn" :disabled="model.testing === draftTestKey" @click="testDraft">
        {{ model.testing === draftTestKey ? '测试中…' : '测试连接' }}
      </button>
      <button class="btn" @click="closeForm">取消</button>
    </div>

    <div v-if="testResult(draftTestKey)" class="test-result" :class="{ ok: testResult(draftTestKey).ok }">
      <template v-if="testResult(draftTestKey).ok">
        连接成功 · 耗时 {{ testResult(draftTestKey).latencyMs }} ms · 回复
        {{ testResult(draftTestKey).reply || '（空）' }}
        <span v-if="testResult(draftTestKey).usageMissing" class="badge warn">用量未返回</span>
      </template>
      <template v-else>
        {{ testResult(draftTestKey).message }}
        <span class="error-code">{{ testResult(draftTestKey).code }}</span>
      </template>
    </div>
  </section>

  <section class="panel">
    <header class="panel-head">
      <h2>应用信息</h2>
    </header>

    <dl class="kv">
      <div>
        <dt>应用</dt>
        <dd>{{ app.info?.fullName ?? 'AI 全栈学习工作台' }} · v{{ app.version }}</dd>
      </div>
      <div>
        <dt>运行环境</dt>
        <dd>{{ app.platformLabel }} · {{ app.isDesktop ? '桌面端' : '浏览器预览（能力降级）' }}</dd>
      </div>
      <div>
        <dt>工作区</dt>
        <dd class="mono">{{ workspace.displayPath }}</dd>
      </div>
      <div>
        <dt>数据与隐私</dt>
        <dd>全部数据与日志仅保存在本地，不上传、不埋点；密钥只存密文。</dd>
      </div>
    </dl>
  </section>
</template>

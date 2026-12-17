<script setup>
import { computed, ref } from 'vue'
import { useExecStore } from '@/stores/exec'
import { useToastStore } from '@/stores/toast'

const props = defineProps({
  approval: { type: Object, required: true },
})

const exec = useExecStore()
const toast = useToastStore()
const busy = ref(false)

const RISK_LABELS = {
  destructive: '破坏性',
  'supply-chain': '供应链',
  network: '联网',
  'outside-project': '越界',
  privilege: '提权',
  unknown: '未知命令',
  invalid: '非法命令',
}

const KIND_LABELS = {
  command: '命令执行',
  write: '文件写入',
  delete: '文件删除',
}

const payload = computed(() => props.approval.payload ?? {})
const isCommand = computed(() => props.approval.kind === 'command')
const commandKind = computed(() => payload.value.kind ?? 'build')

function riskLabel(risk) {
  return RISK_LABELS[risk] ?? risk
}

function kindLabel(kind) {
  return KIND_LABELS[kind] ?? kind
}

function timeoutLabel(ms) {
  if (!ms) return '不限时'
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} 分钟`
  return `${Math.round(ms / 1000)} 秒`
}

async function decide(decision) {
  busy.value = true
  try {
    const result = await exec.approve(props.approval.approvalId, decision)
    if (decision === 'approve' && result?.ok === false) toast.error('审批已失效，请重试')
  } catch (error) {
    toast.error(error.message)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="approval-card">
    <header class="approval-head">
      <h3>{{ kindLabel(approval.kind) }}需要确认</h3>
      <span class="badge warn">待审批</span>
    </header>

    <template v-if="isCommand">
      <pre class="approval-command mono">{{ payload.command }}</pre>
      <dl class="approval-meta">
        <div>
          <dt>工作目录</dt>
          <dd class="mono">{{ payload.cwd ?? '.' }}</dd>
        </div>
        <div>
          <dt>命令类型</dt>
          <dd>{{ commandKind }} · 超时 {{ timeoutLabel(payload.timeoutMs) }}</dd>
        </div>
        <div v-if="payload.viaPty">
          <dt>终端</dt>
          <dd>交互式（PTY）</dd>
        </div>
      </dl>
      <div v-if="payload.risks?.length" class="approval-risks">
        <span v-for="risk in payload.risks" :key="risk" class="badge warn">{{ riskLabel(risk) }}</span>
      </div>
      <ul v-if="payload.reasons?.length" class="approval-reasons">
        <li v-for="reason in payload.reasons" :key="reason">{{ reason }}</li>
      </ul>
      <p v-if="commandKind === 'install'" class="hint">
        安装类命令每次都需要单独确认，不会记住本次会话的选择。
      </p>
    </template>

    <template v-else>
      <dl class="approval-meta">
        <div>
          <dt>路径</dt>
          <dd class="mono">{{ payload.path ?? payload.display ?? '—' }}</dd>
        </div>
        <div v-if="payload.isNew !== undefined">
          <dt>文件状态</dt>
          <dd>{{ payload.isNew ? '新建' : '修改' }}</dd>
        </div>
        <div v-if="payload.diffSummary">
          <dt>差异</dt>
          <dd>{{ payload.diffSummary }}</dd>
        </div>
      </dl>
      <pre v-if="payload.diffPreview" class="approval-diff mono">{{ payload.diffPreview }}</pre>
    </template>

    <p class="hint">5 分钟内无响应将自动拒绝。</p>

    <div class="approval-actions">
      <button class="btn primary" :disabled="busy" @click="decide('approve')">批准执行</button>
      <button class="btn danger" :disabled="busy" @click="decide('deny')">拒绝</button>
    </div>
  </section>
</template>

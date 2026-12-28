<script setup>
import { onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { useWorkspaceStore } from '@/stores/workspace'
import { useProjectStore } from '@/stores/project'
import { useExecStore } from '@/stores/exec'
import { useToastStore } from '@/stores/toast'
import { isOnboardingDone, shouldAutoOpenOnboarding } from '@/utils/onboarding'
import ToastHost from '@/components/common/ToastHost.vue'
import ApprovalCard from '@/components/exec/ApprovalCard.vue'

const app = useAppStore()
const workspace = useWorkspaceStore()
const project = useProjectStore()
const exec = useExecStore()
const toast = useToastStore()
const route = useRoute()
const router = useRouter()

const navItems = [
  { to: '/projects', label: '项目', hint: '空间与索引' },
  { to: '/workbench', label: '工作台', hint: '对话与执行' },
  { to: '/plan', label: '学习计划', hint: '目标与看板' },
  { to: '/practice', label: '练习', hint: '刷题与复习' },
  { to: '/materials', label: '资料库', hint: '文档与检索' },
  { to: '/code', label: '代码浏览', hint: '文件与符号' },
  { to: '/profile', label: '画像与设置', hint: '记忆与用量' },
  { to: '/review', label: '复盘', hint: '日报与时间线' },
  { to: '/knowledge', label: '知识', hint: '页面与提案' },
  { to: '/artifacts', label: '产物', hint: 'lab 与验证' },
  { to: '/notes', label: '笔记', hint: '沉淀与导出' },
  { to: '/settings', label: '设置', hint: '模型与偏好' },
  { to: '/welcome', label: '新手引导', hint: '四步配置' },
]

onMounted(async () => {
  exec.init()
  await Promise.all([app.loadInfo(), workspace.refresh()])
  if (workspace.accessible) await project.refresh()

  const done = isOnboardingDone(window.localStorage)
  if (
    shouldAutoOpenOnboarding({
      done,
      accessible: workspace.accessible,
      desktop: app.isDesktop,
    }) &&
    route.name !== 'welcome'
  ) {
    router.replace('/welcome')
  }
})

async function cleanupOrphans(mode) {
  try {
    const result = await exec.cleanup(mode)
    if (result?.failed?.length) toast.error(result.failed[0].reason)
    else toast.success(mode === 'kill' ? '残留进程已清理' : '遗留记录已清除')
  } catch (error) {
    toast.error(error.message)
  }
}

async function handleChoose() {
  try {
    const ok = await workspace.choose()
    if (!ok) return
    toast.success('工作区已就绪')
    await project.refresh()
  } catch (error) {
    toast.error(error.message)
  }
}

async function retryWorkspace() {
  const ok = await workspace.reopen(workspace.workspacePath)
  if (ok) {
    await project.refresh()
    toast.success('数据库已恢复')
    return
  }
  toast.error(workspace.dbError?.message ?? workspace.error?.message ?? '数据库仍不可用')
}
</script>

<template>
  <div class="layout">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark">PS</span>
        <div class="brand-text">
          <strong>PyStudy</strong>
          <small>AI 全栈学习工作台</small>
        </div>
      </div>

      <nav class="nav">
        <RouterLink v-for="item in navItems" :key="item.to" :to="item.to" class="nav-item">
          <span class="nav-label">{{ item.label }}</span>
          <span class="nav-hint">{{ item.hint }}</span>
        </RouterLink>
      </nav>

      <div class="sidebar-foot">
        <span v-if="app.info">v{{ app.info.version }} · {{ app.platformLabel }}</span>
        <span v-else>版本信息加载中</span>
        <span v-if="!app.isDesktop" class="warn-text">浏览器预览模式</span>
      </div>
    </aside>

    <div class="main">
      <header class="topbar">
        <div class="topbar-title">
          <h1>{{ route.meta?.title ?? '工作台' }}</h1>
          <span v-if="route.meta?.module" class="module-tag">模块 {{ route.meta.module }}</span>
        </div>
        <div class="topbar-actions">
          <span v-if="project.current" class="workspace-chip" :title="project.current.rootPath">
            项目：{{ project.current.name }}
          </span>
          <span class="workspace-chip" :title="workspace.displayPath">
            {{ workspace.displayPath }}
          </span>
          <button class="btn" :disabled="workspace.loading" @click="handleChoose">
            {{ workspace.accessible ? '切换工作区' : '选择工作区' }}
          </button>
        </div>
      </header>

      <div v-if="!workspace.accessible" class="banner warning">
        尚未选择工作区，除设置外的功能需要先选定一个本地目录（数据将写入该目录下的
        <code>.pystudy/</code>）。
      </div>
      <div v-else-if="!workspace.dbReady" class="banner warning">
        数据库不可用：{{ workspace.dbError?.message ?? '请检查工作区目录与原生模块' }}
        <button class="btn" :disabled="workspace.loading" @click="retryWorkspace">重新检查</button>
      </div>
      <div v-else-if="exec.orphanCount > 0" class="banner warning">
        检测到上次会话有 {{ exec.orphanCount }} 个进程未正常结束。
        <button class="btn" @click="cleanupOrphans('kill')">结束残留并清除</button>
        <button class="btn" @click="cleanupOrphans('forget')">仅清除记录</button>
      </div>

      <main class="content">
        <RouterView />
      </main>
    </div>

    <div v-if="exec.approvals.length > 0" class="approval-host">
      <ApprovalCard
        v-for="approval in exec.approvals"
        :key="approval.approvalId"
        :approval="approval"
      />
    </div>

    <ToastHost />
  </div>
</template>

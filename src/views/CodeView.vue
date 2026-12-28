<script setup>
import { watch } from 'vue'
import { useCodeStore } from '@/stores/code'
import { useProjectStore } from '@/stores/project'
import { useWorkspaceStore } from '@/stores/workspace'

const code = useCodeStore()
const project = useProjectStore()
const workspace = useWorkspaceStore()

watch(
  () => [workspace.ready, workspace.workspacePath, project.currentProjectId],
  ([ready, _path, projectId]) => {
    if (ready && projectId) code.openDir(projectId, '')
  },
  { immediate: true },
)

function formatSize(size) {
  if (!Number.isFinite(size)) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function symbolLine(symbol) {
  return `${symbol.name} · ${symbol.kind ?? '符号'} · L${symbol.startLine}-${symbol.endLine}`
}
</script>

<template>
  <section v-if="!workspace.accessible" class="panel">
    <div class="empty-hint">
      <h2>未选择工作区</h2>
      <p>先选择工作区，再浏览项目代码。</p>
    </div>
  </section>

  <section v-else-if="!project.currentProjectId" class="panel">
    <div class="empty-hint">
      <h2>未选择项目</h2>
      <p>在项目空间中选择一个项目后即可浏览代码。</p>
    </div>
  </section>

  <template v-else>
    <section class="panel">
      <header class="panel-head">
        <h2>代码浏览</h2>
        <span class="module-tag">模块 13</span>
        <span class="badge">{{ code.path || '/' }}</span>
      </header>

      <div v-if="code.error" class="inline-error">
        {{ code.error.message }}
        <span class="error-code">{{ code.error.code }}</span>
      </div>

      <div class="code-layout">
        <aside class="code-side">
          <div class="row">
            <button v-if="code.path" class="btn subtle" @click="code.goUp">上一级</button>
            <span class="hint">目录浏览</span>
          </div>
          <ul class="tree">
            <li
              v-for="entry in code.entries"
              :key="entry.path"
              class="tree-row"
              @click="code.toggle(project.currentProjectId, entry)"
            >
              <span class="tree-icon">{{ entry.type === 'dir' ? '▸' : '·' }}</span>
              <span class="tree-name">{{ entry.name }}</span>
              <span v-if="entry.type === 'file'" class="hint">{{ formatSize(entry.size) }}</span>
            </li>
          </ul>
          <p v-if="code.entries.length === 0" class="empty-hint">目录为空。</p>
        </aside>

        <div class="code-main">
          <template v-if="code.current">
            <div class="row">
              <strong>{{ code.current.path }}</strong>
              <span class="hint">{{ formatSize(code.current.size) }}</span>
              <button class="btn subtle" @click="code.loadReferences()">查看引用关系</button>
            </div>
            <p v-if="code.current.truncated" class="hint warn">文件较大，仅展示前 512 KB。</p>

            <div v-if="code.symbols.length" class="symbols">
              <button
                v-for="symbol in code.symbols"
                :key="`${symbol.name}-${symbol.startLine}`"
                class="btn subtle"
                @click="code.loadReferences(symbol.name)"
              >
                {{ symbolLine(symbol) }}
              </button>
            </div>

            <div v-if="code.references" class="references">
              <p>
                <strong>引用关系：</strong>{{ code.references.path }}
                <span v-if="code.references.symbol"> · {{ code.references.symbol }}</span>
              </p>
              <p class="hint">
                被这些文件引用：
                {{ code.references.incoming.map((item) => item.path).join('、') || '无' }}
              </p>
              <p class="hint">
                引用了这些文件：
                {{ code.references.outgoing.map((item) => item.path).join('、') || '无' }}
              </p>
            </div>

            <pre class="code-view">{{ code.current.content }}</pre>
          </template>
          <p v-else class="empty-hint">选择左侧文件查看内容。</p>
        </div>
      </div>
    </section>
  </template>
</template>

<style scoped>
.code-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 16px;
  margin-top: 12px;
}

.tree {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 70vh;
  overflow: auto;
}

.tree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.tree-row:hover {
  background: rgba(76, 141, 255, 0.08);
}

.tree-icon {
  width: 12px;
  opacity: 0.7;
}

.tree-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.code-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.symbols {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.references {
  padding: 8px 10px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
  font-size: 13px;
}

.code-view {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--border, #2a2f3a);
  border-radius: 8px;
  max-height: 60vh;
  overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.6;
}

.hint.warn {
  color: #d9a441;
}

.btn.subtle {
  padding: 2px 8px;
  font-size: 12px;
}
</style>

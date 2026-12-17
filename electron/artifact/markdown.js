/**
 * 产物转 Markdown：保留来源、验证命令与最近结果，供 09 的笔记模块直接落库。
 * 纯函数，便于单测与后续复用。
 */

export const TYPE_LABELS = {
  lab: '实验（lab）',
  scaffold: '项目骨架（scaffold）',
  exercise: '练习（exercise）',
  review: '代码评审（review）',
}

export const STATUS_LABELS = {
  unverified: '未验证',
  passed: '验证通过',
  failed: '验证失败',
}

function formatTime(value) {
  if (!value) return '未知'
  try {
    return new Date(value).toLocaleString()
  } catch {
    return String(value)
  }
}

function sourceLabel(source) {
  const start = source.startLine ?? 1
  if (source.endLine && source.endLine !== start) return `${source.path}:${start}-${source.endLine}`
  return `${source.path}:${start}`
}

function stepText(step) {
  if (typeof step === 'string') return step
  const title = step?.title ?? ''
  const detail = step?.detail ?? ''
  if (title && detail) return `${title}：${detail}`
  return title || detail
}

function bodyLines(artifact) {
  const body = artifact.body ?? {}
  const lines = []

  if (artifact.type === 'lab') {
    if (body.goal) lines.push(`**目标**：${body.goal}`, '')
    if (Array.isArray(body.prerequisites) && body.prerequisites.length > 0) {
      lines.push('**前置知识**：', ...body.prerequisites.map((item) => `- ${item}`), '')
    }
    lines.push('**步骤**：')
    ;(body.steps ?? []).forEach((step, index) => lines.push(`${index + 1}. ${stepText(step)}`))
    if (Array.isArray(body.pitfalls) && body.pitfalls.length > 0) {
      lines.push('', '**常见错误**：', ...body.pitfalls.map((item) => `- ${item}`))
    }
    return lines
  }

  if (artifact.type === 'scaffold') {
    lines.push('**文件结构**：')
    for (const file of body.files ?? []) {
      if (typeof file === 'string') lines.push(`- ${file}`)
      else lines.push(`- ${file.path}${file.purpose ? ` — ${file.purpose}` : ''}`)
    }
    if (body.startCommand) lines.push('', `**启动命令**：\`${body.startCommand}\``)
    return lines
  }

  if (artifact.type === 'exercise') {
    lines.push('**题干**：', body.prompt ?? '', '')
    if (body.startingCode) lines.push('**起始代码**：', '```', body.startingCode, '```', '')
    if (body.hiddenTests) lines.push(`**隐藏测试**：${body.hiddenTests}`, '')
    if (Array.isArray(body.scoring) && body.scoring.length > 0) {
      lines.push('**评分点**：', ...body.scoring.map((item) => `- ${item}`))
    }
    return lines
  }

  if (artifact.type === 'review') {
    if (body.summary) lines.push(body.summary, '')
    if (body.risk) lines.push(`**风险等级**：${body.risk}`, '')
    lines.push('**问题清单**：')
    ;(body.issues ?? []).forEach((issue, index) => {
      const location = issue.location ?? issue
      const position = location.startLine
        ? `${location.path}:${location.startLine}`
        : `${location.path}${location.line ? `:${location.line}` : ''}`
      lines.push(`${index + 1}. \`${position}\` — ${issue.reason}`)
      if (issue.suggestion) lines.push(`   - 建议：${issue.suggestion}`)
    })
    return lines
  }

  return lines
}

/**
 * 生成产物 Markdown
 * @param {any} artifact
 */
export function buildArtifactMarkdown(artifact) {
  const lines = [
    `# ${artifact.title}`,
    '',
    `> 类型：${TYPE_LABELS[artifact.type] ?? artifact.type} · 状态：${STATUS_LABELS[artifact.status] ?? artifact.status}`,
    `> 生成时间：${formatTime(artifact.createdAt)}`,
  ]

  if (artifact.summary) lines.push('', artifact.summary)

  lines.push('', '## 来源')
  for (const source of artifact.sources ?? []) lines.push(`- \`${sourceLabel(source)}\``)

  const body = bodyLines(artifact)
  if (body.length > 0) lines.push('', '## 内容', '', ...body)

  if (artifact.verify) {
    lines.push('', '## 验证')
    lines.push(`- 命令：\`${artifact.verify.command}\``)
    lines.push(`- 目录：\`${artifact.verify.cwdRel ?? '.'}\``)
    lines.push(
      `- 最近结果：${STATUS_LABELS[artifact.status] ?? artifact.status}${
        artifact.verifyCount ? `（第 ${artifact.verifyCount} 次验证）` : ''
      }`,
    )
    if (artifact.lastExitCode !== null && artifact.lastExitCode !== undefined) {
      lines.push(`- 退出码：${artifact.lastExitCode}`)
    }
    if (artifact.lastError) lines.push(`- 失败原因：${artifact.lastError}`)
    if (artifact.lastOutput) {
      lines.push('', '**输出尾部**：', '```text', artifact.lastOutput, '```')
    }
  } else {
    lines.push('', '## 验证', '', '该类型产物不要求可执行验证。')
  }

  return lines.join('\n')
}

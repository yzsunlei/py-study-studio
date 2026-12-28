/**
 * 产物服务：校验入库、列表详情、验证执行、失败回灌与转 Markdown。
 * 07 的 artifact_emit 工具与 08 的产物中心都只经过这里。
 */

import fsDefault from 'node:fs'
import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '../errors.js'
import { createArtifactRepository } from './repository.js'
import { buildArtifactMarkdown } from './markdown.js'
import { ARTIFACT_STATUSES, ARTIFACT_TYPES, validateArtifact } from './schema.js'
import { createArtifactVerifier } from './verifier.js'

export const MAX_STORED_OUTPUT = 8000

function slim(artifact) {
  if (!artifact) return null
  return {
    id: artifact.id,
    runId: artifact.runId,
    sessionId: artifact.sessionId,
    projectId: artifact.projectId,
    type: artifact.type,
    title: artifact.title,
    summary: artifact.summary,
    status: artifact.status,
    verifyCount: artifact.verifyCount,
    verifiedAt: artifact.verifiedAt,
    createdAt: artifact.createdAt,
  }
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   project?: any,
 *   guard?: any,
 *   exec?: any,
 *   logger?: any,
 *   fs?: typeof fsDefault,
 *   now?: () => number,
 *   verifier?: ReturnType<typeof createArtifactVerifier>,
 *   createRepository?: (db: any) => any,
 *   delay?: (ms: number) => Promise<unknown>,
 * }} options
 */
export function createArtifactService(options) {
  const {
    getDatabase,
    project = null,
    guard = null,
    exec = null,
    logger = null,
    fs = fsDefault,
    now = () => Date.now(),
    createRepository = (db) => createArtifactRepository(db),
    onEvent = null,
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '产物服务缺少数据库入口')

  /** 产物事件只用于学习计划回流，回调失败绝不影响产物主流程 */
  function notify(event) {
    if (!onEvent) return
    try {
      onEvent(event)
    } catch (error) {
      logger?.warn?.('产物事件回调失败', { message: error?.message })
    }
  }

  const verifier =
    options.verifier ?? createArtifactVerifier({ exec, guard, logger, now, delay: options.delay })

  let repository = null
  let repositoryDb = null

  /** 同一产物的并发验证复用同一个 Promise，绝不并发启动多个进程 */
  const activeVerifications = new Map()
  const runningProcesses = new Map()

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法保存产物')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function resolveProjectId(projectId) {
    if (typeof projectId === 'string' && projectId !== '') return projectId
    try {
      const current = project?.currentProject?.()
      if (current?.id) return current.id
    } catch {
      // 项目服务未就绪时按无项目处理
    }
    try {
      return project?.status?.().currentProjectId ?? null
    } catch {
      return null
    }
  }

  function projectRootOf(projectId) {
    try {
      return project?.getProjectRoot?.(projectId) ?? null
    } catch {
      return null
    }
  }

  /**
   * 提交产物（07 的 artifact_emit 与手动创建共用）
   * @param {Record<string, any>} input
   * @param {{ runId?: string|null, sessionId?: string|null, projectId?: string|null }} [context]
   */
  function submit(input, context = {}) {
    const projectId = resolveProjectId(context.projectId)
    if (!projectId) {
      throw new AppError(ErrorCodes.NO_PROJECT_CONTEXT, '提交产物前请先打开一个项目')
    }
    const projectRoot = projectRootOf(projectId)
    if (!projectRoot) {
      throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目目录不可访问，无法写入产物来源')
    }

    const normalized = validateArtifact(input, { projectRoot, fs })
    const artifact = repo().insert({
      id: randomUUID(),
      runId: context.runId ?? null,
      sessionId: context.sessionId ?? null,
      projectId,
      ...normalized,
      status: 'unverified',
      verifyCount: 0,
      createdAt: now(),
    })

    logger?.info('产物已入库', {
      artifactId: artifact.id,
      type: artifact.type,
      projectId,
      sources: artifact.sources.length,
      hasVerify: Boolean(artifact.verify),
    })

    notify({ type: 'submitted', artifact })
    return artifact
  }

  /**
   * 产物列表：可按项目、类型、状态筛选，返回轻量字段
   * @param {{ projectId?: string|null, type?: string|null, status?: string|null, limit?: number }} [query]
   */
  function list(query = {}) {
    const type = ARTIFACT_TYPES.includes(query.type) ? query.type : null
    const status = ARTIFACT_STATUSES.includes(query.status) ? query.status : null
    return repo()
      .list({
        projectId: query.projectId ?? null,
        type,
        status,
        limit: query.limit ?? 100,
      })
      .map(slim)
  }

  function requireArtifact(artifactId) {
    if (typeof artifactId !== 'string' || artifactId === '') {
      throw new AppError(ErrorCodes.ARTIFACT_NOT_FOUND, '未提供产物编号')
    }
    const artifact = repo().get(artifactId)
    if (!artifact) throw new AppError(ErrorCodes.ARTIFACT_NOT_FOUND, '产物不存在或已被删除')
    return artifact
  }

  function get(input = {}) {
    return requireArtifact(input.artifactId)
  }

  async function performVerify(artifactId) {
    const artifact = requireArtifact(artifactId)
    if (!artifact.verify?.command) {
      throw new AppError(
        ErrorCodes.ARTIFACT_VERIFY_REQUIRED,
        '该产物没有验证命令，无法验证（review 类型允许无验证）',
      )
    }
    const projectRoot = projectRootOf(artifact.projectId)
    if (!projectRoot) {
      throw new AppError(ErrorCodes.PROJECT_NOT_FOUND, '项目目录不可访问，无法执行验证')
    }

    const result = await verifier.verify({
      artifact,
      projectId: artifact.projectId,
      onStart: (processId) => runningProcesses.set(artifactId, processId),
    })

    const output = (result.output ?? '').slice(-MAX_STORED_OUTPUT)
    const updated = repo().updateVerification({
      id: artifactId,
      status: result.status,
      verifyCount: (artifact.verifyCount ?? 0) + 1,
      processId: result.processId ?? null,
      exitCode: result.exitCode ?? null,
      output,
      error: result.status === 'failed' ? result.reason ?? '验证失败' : null,
      verifiedAt: result.endedAt ?? now(),
    })

    notify({ type: result.status === 'verified' ? 'verified' : 'failed', artifact: updated })

    return {
      ...updated,
      verification: {
        reason: result.reason ?? null,
        code: result.code ?? null,
        expectMatched: result.expectMatched ?? null,
        timedOut: result.timedOut === true,
      },
    }
  }

  /**
   * 验证产物：同一产物并发调用只启动一次
   * @param {{ artifactId: string }} input
   */
  function verify(input = {}) {
    const artifactId = input.artifactId
    if (activeVerifications.has(artifactId)) return activeVerifications.get(artifactId)

    const promise = performVerify(artifactId).finally(() => {
      activeVerifications.delete(artifactId)
      runningProcesses.delete(artifactId)
    })
    activeVerifications.set(artifactId, promise)
    return promise
  }

  /**
   * 失败回灌内容：stderr 尾部与退出码，交给用户确认后在原会话发起修复
   * @param {{ artifactId: string }} input
   */
  function feedback(input = {}) {
    const artifact = requireArtifact(input.artifactId)
    if (artifact.status !== 'failed') {
      throw new AppError(
        ErrorCodes.ARTIFACT_STATE_INVALID,
        '只有验证失败的产物才需要回灌，请先执行验证',
      )
    }

    const reason =
      artifact.lastError ??
      (artifact.lastExitCode !== null && artifact.lastExitCode !== undefined
        ? `退出码 ${artifact.lastExitCode}`
        : '未知原因')

    const lines = [
      `验证失败：${artifact.title}`,
      `- 验证命令：${artifact.verify?.command ?? '—'}`,
      `- 失败原因：${reason}`,
    ]
    if (artifact.lastExitCode !== null && artifact.lastExitCode !== undefined) {
      lines.push(`- 退出码：${artifact.lastExitCode}`)
    }
    lines.push('')
    if (artifact.lastOutput) {
      lines.push('输出尾部（stderr 优先，最多 100 行）：', '```text', artifact.lastOutput, '```')
    } else {
      lines.push('没有捕获到输出，请先确认验证命令本身可执行。')
    }
    lines.push('', '请根据以上真实输出定位问题并修复，修好后重新验证。')

    return {
      artifactId: artifact.id,
      projectId: artifact.projectId,
      sessionId: artifact.sessionId,
      runId: artifact.runId,
      exitCode: artifact.lastExitCode ?? null,
      reason,
      content: lines.join('\n'),
    }
  }

  /** 转 Markdown：09 的笔记模块接入后由它落库，这里只负责生成内容 */
  function markdown(input = {}) {
    const artifact = requireArtifact(input.artifactId)
    return {
      artifactId: artifact.id,
      projectId: artifact.projectId,
      sessionId: artifact.sessionId,
      title: artifact.title,
      markdown: buildArtifactMarkdown(artifact),
    }
  }

  /** 项目移除时清理产物 */
  function forgetProject(projectId) {
    if (!projectId) return
    stopProjectVerifications(projectId)
    try {
      repo().deleteByProject(projectId)
    } catch (error) {
      logger?.warn('清理项目产物失败', { projectId, message: error?.message })
    }
  }

  function stopProjectVerifications(projectId) {
    for (const artifactId of [...activeVerifications.keys()]) {
      const artifact = (() => {
        try {
          return repo().get(artifactId)
        } catch {
          return null
        }
      })()
      if (artifact?.projectId !== projectId) continue
      const processId = runningProcesses.get(artifactId)
      if (processId && exec?.stop) {
        try {
          exec.stop(processId)
        } catch (error) {
          logger?.warn('停止验证进程失败', { artifactId, message: error?.message })
        }
      }
    }
  }

  function dispose() {
    for (const processId of runningProcesses.values()) {
      try {
        exec?.stop?.(processId)
      } catch {
        // 退出时停止失败不阻塞
      }
    }
    runningProcesses.clear()
    activeVerifications.clear()
  }

  return { submit, list, get, verify, feedback, markdown, forgetProject, dispose }
}

/**
 * 知识页提案服务：Agent 唯一的写入路径。
 * 提交时记录 baseHash 与来源快照；应用前校验 hash 一致与来源有效，冲突/失效都会被拒绝。
 */

import { randomUUID } from 'node:crypto'
import fsDefault from 'node:fs'
import { AppError, ErrorCodes } from '../errors.js'
import { createKnowledgeRepository } from './repository.js'
import { computeContentHash, createSourceValidator, normalizeSources } from './pageService.js'

/**
 * 简化 diff：只展示公共前后缀之间的变化行，足够人工审阅
 * @param {string} before
 * @param {string} after
 */
export function computeDiff(before, after) {
  const a = String(before ?? '').split('\n')
  const b = String(after ?? '').split('\n')

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1

  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1
    endB -= 1
  }

  const removed = a.slice(start, endA + 1).map((line) => `- ${line}`)
  const added = b.slice(start, endB + 1).map((line) => `+ ${line}`)
  if (removed.length === 0 && added.length === 0) return ''
  return [...removed, ...added].join('\n')
}

/**
 * @param {{
 *   getDatabase: () => any,
 *   project?: any,
 *   notes?: any,
 *   artifacts?: any,
 *   logger?: any,
 *   fs?: typeof fsDefault,
 *   now?: () => number,
 *   createRepository?: (db: any) => any,
 * }} options
 */
export function createProposalService(options) {
  const {
    getDatabase,
    logger = null,
    fs = fsDefault,
    now = () => Date.now(),
    createRepository = (db) => createKnowledgeRepository(db),
  } = options

  if (!getDatabase) throw new AppError(ErrorCodes.INTERNAL_ERROR, '提案服务缺少数据库入口')

  const validateSources = createSourceValidator({
    project: options.project,
    notes: options.notes,
    artifacts: options.artifacts,
    fs,
  })

  let repository = null
  let repositoryDb = null

  function repo() {
    const db = getDatabase()
    if (!db) throw new AppError(ErrorCodes.DB_UNAVAILABLE, '数据库不可用，无法提交提案')
    if (!repository || repositoryDb !== db) {
      repository = createRepository(db)
      repositoryDb = db
    }
    return repository
  }

  function requireProposal(proposalId) {
    if (typeof proposalId !== 'string' || proposalId === '') {
      throw new AppError(ErrorCodes.KNOWLEDGE_PROPOSAL_NOT_FOUND, '未提供提案编号')
    }
    const proposal = repo().getProposal(proposalId)
    if (!proposal) throw new AppError(ErrorCodes.KNOWLEDGE_PROPOSAL_NOT_FOUND, '提案不存在')
    return proposal
  }

  /**
   * 提交提案：只落库，不修改页面
   * @param {{ pageId?: string, title?: string, content: string, sources: any[] }} input
   * @param {{ projectId?: string|null, runId?: string|null, sessionId?: string|null }} [context]
   */
  function propose(input = {}, context = {}) {
    const content = typeof input.content === 'string' ? input.content : ''
    if (content.trim() === '') {
      throw new AppError(ErrorCodes.KNOWLEDGE_PAGE_INVALID, '提案正文不能为空')
    }

    const sources = normalizeSources(input.sources)
    if (sources.length === 0) {
      throw new AppError(ErrorCodes.KNOWLEDGE_SOURCE_INVALID, '提案必须至少包含一条来源')
    }

    let page = null
    if (typeof input.pageId === 'string' && input.pageId !== '') {
      page = repo().getPage(input.pageId)
    } else if (typeof input.title === 'string' && input.title.trim() !== '') {
      page = repo().findPageByTitle(input.title.trim())
    }
    if (!page) {
      throw new AppError(
        ErrorCodes.KNOWLEDGE_PAGE_NOT_FOUND,
        '目标知识页不存在；请先在「知识」页手工创建页面，Agent 只能提交改动提案',
      )
    }

    const check = validateSources(sources, { projectId: context.projectId })
    if (check.invalid.length > 0) {
      throw new AppError(
        ErrorCodes.KNOWLEDGE_SOURCE_INVALID,
        `来源失效：${check.describeInvalid()}`,
        { invalid: check.invalid.map((item) => item.source) },
      )
    }

    const proposal = repo().insertProposal({
      id: randomUUID(),
      pageId: page.id,
      title: page.title,
      content,
      baseHash: page.hash,
      sources: check.valid,
      diff: computeDiff(page.content, content),
      status: 'pending',
      createdAt: now(),
    })

    logger?.info('知识页提案已提交', {
      proposalId: proposal.id,
      pageId: page.id,
      sources: proposal.sources.length,
    })
    return proposal
  }

  /**
   * 应用提案：baseHash 与来源双重校验
   * @param {{ proposalId: string, projectId?: string|null }} input
   */
  function apply(input = {}) {
    const proposal = requireProposal(input.proposalId)
    if (proposal.status !== 'pending') {
      throw new AppError(
        ErrorCodes.KNOWLEDGE_PROPOSAL_STATE_INVALID,
        `提案当前状态为 ${proposal.status}，不能再应用`,
      )
    }

    const page = repo().getPage(proposal.pageId)
    if (!page) {
      const rejected = repo().updateProposalStatus(proposal.id, {
        status: 'rejected',
        reason: '目标知识页已被删除',
        decidedAt: now(),
      })
      return { status: 'rejected', proposal: rejected, page: null, invalidSources: [] }
    }

    if (page.hash !== proposal.baseHash) {
      const conflict = repo().updateProposalStatus(proposal.id, {
        status: 'conflict',
        reason: '页面已被人工修改，baseHash 不一致，请重新生成提案',
        decidedAt: now(),
      })
      logger?.info('提案冲突', { proposalId: proposal.id, pageId: page.id })
      return { status: 'conflict', proposal: conflict, page, invalidSources: [] }
    }

    const check = validateSources(proposal.sources, { projectId: input.projectId })
    if (check.invalid.length > 0) {
      const rejected = repo().updateProposalStatus(proposal.id, {
        status: 'rejected',
        reason: `来源失效：${check.describeInvalid()}`,
        decidedAt: now(),
      })
      logger?.info('提案来源失效', { proposalId: proposal.id, invalid: check.invalid.length })
      return {
        status: 'rejected',
        proposal: rejected,
        page,
        invalidSources: check.invalid.map((item) => item.source),
      }
    }

    const updatedPage = repo().updatePage(
      {
        id: page.id,
        title: proposal.title || page.title,
        content: proposal.content,
        hash: computeContentHash(proposal.content),
        updatedAt: now(),
      },
      check.valid,
    )
    const applied = repo().updateProposalStatus(proposal.id, {
      status: 'applied',
      reason: null,
      decidedAt: now(),
    })
    logger?.info('提案已应用', { proposalId: proposal.id, pageId: page.id })
    return { status: 'applied', proposal: applied, page: updatedPage, invalidSources: [] }
  }

  function reject(input = {}) {
    const proposal = requireProposal(input.proposalId)
    if (proposal.status !== 'pending') {
      throw new AppError(
        ErrorCodes.KNOWLEDGE_PROPOSAL_STATE_INVALID,
        `提案当前状态为 ${proposal.status}，不能再次处理`,
      )
    }
    const rejected = repo().updateProposalStatus(proposal.id, {
      status: 'rejected',
      reason: input.reason ?? '用户拒绝了提案',
      decidedAt: now(),
    })
    logger?.info('提案已拒绝', { proposalId: proposal.id })
    return rejected
  }

  function list(input = {}) {
    return repo().listProposals({
      pageId: input.pageId ?? null,
      status: input.status ?? null,
      limit: input.limit ?? 100,
    })
  }

  function get(input = {}) {
    return requireProposal(input.proposalId)
  }

  return { propose, apply, reject, list, get }
}

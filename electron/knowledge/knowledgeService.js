/**
 * 知识模块对外入口：组合页面服务与提案服务。
 * 07 的工具与 09 的界面都从这里取，避免两套实现。
 */

import { createPageService } from './pageService.js'
import { createProposalService } from './proposalService.js'

export function createKnowledgeService(options) {
  const pages = createPageService(options)
  const proposals = createProposalService(options)

  return {
    listPages: (input) => pages.list(input),
    getPage: (input) => pages.get(input),
    createPage: (input) => pages.create(input),
    updatePage: (input) => pages.update(input),
    validateSources: (sources, context) => pages.validateSources(sources, context),
    propose: (input, context) => proposals.propose(input, context),
    apply: (input) => proposals.apply(input),
    reject: (input) => proposals.reject(input),
    listProposals: (input) => proposals.list(input),
    getProposal: (input) => proposals.get(input),
  }
}

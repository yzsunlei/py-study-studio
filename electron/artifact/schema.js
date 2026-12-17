/**
 * 产物结构与校验（08 学习产物与验证）。
 *
 * 校验发生在入库之前：结构非法返回字段路径，来源必须真实存在于项目内，
 * lab / exercise 必须带验证命令；review 允许无验证，但每条问题必须带位置。
 */

import fsDefault from 'node:fs'
import path from 'node:path'
import { AppError, ErrorCodes } from '../errors.js'

export const ARTIFACT_TYPES = ['lab', 'scaffold', 'exercise', 'review']
export const ARTIFACT_STATUSES = ['unverified', 'passed', 'failed']

/** 默认验证超时：技术文档 §9.1 */
export const DEFAULT_VERIFY_TIMEOUT_MS = 300_000
export const MAX_VERIFY_TIMEOUT_MS = 600_000
/** 校验来源行号时最多读取的文件大小 */
const MAX_SOURCE_BYTES = 2 * 1024 * 1024

const VERIFY_REQUIRED_TYPES = new Set(['lab', 'exercise'])

function invalid(field, message) {
  throw new AppError(ErrorCodes.ARTIFACT_SCHEMA_INVALID, `产物字段不合法：${field} ${message}`, {
    field,
  })
}

function invalidSource(field, message) {
  throw new AppError(ErrorCodes.ARTIFACT_SOURCE_INVALID, `产物来源不合法：${field} ${message}`, {
    field,
  })
}

function normalizeRel(value) {
  return String(value ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
}

function isUnsafeRel(relPath) {
  if (relPath === '') return true
  if (path.isAbsolute(relPath) || /^[a-zA-Z]:/.test(relPath)) return true
  return relPath.split('/').some((segment) => segment === '..')
}

function readLineCount(absPath, fs) {
  let stat
  try {
    stat = fs.statSync(absPath)
  } catch {
    return null
  }
  if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) return null
  try {
    return fs.readFileSync(absPath, 'utf8').split(/\r?\n/).length
  } catch {
    return null
  }
}

function optionalPositiveInt(value, field) {
  if (value === undefined || value === null) return null
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) invalid(field, '必须是大于 0 的整数')
  return number
}

/**
 * 校验来源：至少一条、路径真实存在、行号在文件范围内
 * @param {any[]} sources
 * @param {{ projectRoot: string, fs?: typeof fsDefault }} context
 */
export function normalizeSources(sources, context) {
  const { projectRoot, fs = fsDefault } = context

  if (!Array.isArray(sources) || sources.length === 0) {
    throw new AppError(
      ErrorCodes.ARTIFACT_SOURCE_INVALID,
      '产物必须至少包含一条来源（sources），用于定位与追溯',
      { field: 'sources' },
    )
  }

  return sources.map((source, index) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      invalidSource(`sources[${index}]`, '必须是 { path, startLine?, endLine? } 对象')
    }

    const relPath = normalizeRel(source.path)
    if (isUnsafeRel(relPath)) {
      invalidSource(`sources[${index}].path`, '必须是项目内相对路径')
    }

    const absPath = path.resolve(projectRoot, relPath)
    const relative = path.relative(projectRoot, absPath)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      invalidSource(`sources[${index}].path`, '路径越出项目根')
    }

    let stat
    try {
      stat = fs.statSync(absPath)
    } catch {
      invalidSource(`sources[${index}].path`, `文件不存在：${relPath}`)
    }
    if (!stat.isFile()) invalidSource(`sources[${index}].path`, `不是文件：${relPath}`)

    const startLine = optionalPositiveInt(source.startLine, `sources[${index}].startLine`)
    const endLine = optionalPositiveInt(source.endLine, `sources[${index}].endLine`)
    if (startLine && endLine && endLine < startLine) {
      invalidSource(`sources[${index}].endLine`, '不能小于 startLine')
    }

    if (startLine || endLine) {
      const total = readLineCount(absPath, fs)
      if (total !== null) {
        if (startLine && startLine > total) {
          invalidSource(`sources[${index}].startLine`, `超出文件行数（共 ${total} 行）`)
        }
        if (endLine && endLine > total) {
          invalidSource(`sources[${index}].endLine`, `超出文件行数（共 ${total} 行）`)
        }
      }
    }

    return {
      path: relPath,
      startLine: startLine ?? 1,
      endLine: endLine ?? null,
    }
  })
}

/**
 * 校验 verify：命令必填、cwdRel 必须是项目内相对路径、超时在合理区间
 * @param {any} verify
 * @param {{ required: boolean }} options
 */
export function normalizeVerify(verify, options = {}) {
  const { required = false } = options

  if (verify === undefined || verify === null) {
    if (required) {
      throw new AppError(
        ErrorCodes.ARTIFACT_VERIFY_REQUIRED,
        'lab 与 exercise 产物必须提供 verify.command，验证是「学会」的唯一判据',
        { field: 'verify' },
      )
    }
    return null
  }
  if (typeof verify !== 'object' || Array.isArray(verify)) {
    invalid('verify', '必须是对象')
  }

  const command = typeof verify.command === 'string' ? verify.command.trim() : ''
  if (command === '') {
    if (required) {
      throw new AppError(ErrorCodes.ARTIFACT_VERIFY_REQUIRED, 'verify.command 不能为空', {
        field: 'verify.command',
      })
    }
    invalid('verify.command', '不能为空')
  }
  if (command.length > 4000) invalid('verify.command', '不能超过 4000 字符')

  let cwdRel = '.'
  if (verify.cwdRel !== undefined && verify.cwdRel !== null && verify.cwdRel !== '') {
    cwdRel = normalizeRel(verify.cwdRel)
    if (isUnsafeRel(cwdRel)) invalid('verify.cwdRel', '必须是项目内相对目录')
  }

  let timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS
  if (verify.timeoutMs !== undefined && verify.timeoutMs !== null) {
    const number = Number(verify.timeoutMs)
    if (!Number.isInteger(number) || number < 1000 || number > MAX_VERIFY_TIMEOUT_MS) {
      invalid('verify.timeoutMs', `必须是 1000–${MAX_VERIFY_TIMEOUT_MS} 之间的整数`)
    }
    timeoutMs = number
  }

  let expectContains = null
  if (verify.expectContains !== undefined && verify.expectContains !== null) {
    if (typeof verify.expectContains !== 'string') invalid('verify.expectContains', '必须是字符串')
    expectContains = verify.expectContains.trim() === '' ? null : verify.expectContains
  }

  return { command, cwdRel, timeoutMs, expectContains }
}

function requireArray(body, field) {
  const value = body[field]
  if (!Array.isArray(value) || value.length === 0) {
    invalid(`body.${field}`, '必须是非空数组')
  }
  return value
}

/**
 * 按类型校验 body
 * @param {string} type
 * @param {any} body
 */
export function validateBody(type, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    invalid('body', '必须是对象')
  }

  if (type === 'lab') {
    const steps = requireArray(body, 'steps')
    steps.forEach((step, index) => {
      if (typeof step === 'string' && step.trim() !== '') return
      if (step && typeof step === 'object') {
        const title = typeof step.title === 'string' ? step.title.trim() : ''
        const detail = typeof step.detail === 'string' ? step.detail.trim() : ''
        if (title !== '' || detail !== '') return
      }
      invalid(`body.steps[${index}]`, '必须是非空字符串或 { title, detail }')
    })
    if (body.goal !== undefined && typeof body.goal !== 'string') invalid('body.goal', '必须是字符串')
    if (body.prerequisites !== undefined && !Array.isArray(body.prerequisites)) {
      invalid('body.prerequisites', '必须是数组')
    }
    if (body.pitfalls !== undefined && !Array.isArray(body.pitfalls)) {
      invalid('body.pitfalls', '必须是数组')
    }
    return
  }

  if (type === 'scaffold') {
    const files = requireArray(body, 'files')
    files.forEach((file, index) => {
      if (typeof file === 'string' && file.trim() !== '') return
      if (file && typeof file === 'object' && typeof file.path === 'string' && file.path.trim() !== '') {
        return
      }
      invalid(`body.files[${index}]`, '必须是路径字符串或 { path, purpose?, content? }')
    })
    if (body.startCommand !== undefined && typeof body.startCommand !== 'string') {
      invalid('body.startCommand', '必须是字符串')
    }
    return
  }

  if (type === 'exercise') {
    if (typeof body.prompt !== 'string' || body.prompt.trim() === '') {
      invalid('body.prompt', '必须是非空字符串（题干）')
    }
    if (body.startingCode !== undefined && typeof body.startingCode !== 'string') {
      invalid('body.startingCode', '必须是字符串')
    }
    if (body.hiddenTests !== undefined && typeof body.hiddenTests !== 'string') {
      invalid('body.hiddenTests', '必须是字符串')
    }
    if (body.scoring !== undefined && !Array.isArray(body.scoring)) {
      invalid('body.scoring', '必须是数组')
    }
    return
  }

  if (type === 'review') {
    const issues = requireArray(body, 'issues')
    issues.forEach((issue, index) => {
      if (!issue || typeof issue !== 'object' || Array.isArray(issue)) {
        invalid(`body.issues[${index}]`, '必须是对象')
      }
      const location = issue.location && typeof issue.location === 'object' ? issue.location : issue
      const locationPath = typeof location.path === 'string' ? location.path.trim() : ''
      if (locationPath === '') {
        invalid(`body.issues[${index}].location`, '必须带位置（path + line）')
      }
      if (location.startLine !== undefined) {
        optionalPositiveInt(location.startLine, `body.issues[${index}].startLine`)
      }
      if (location.line !== undefined) {
        optionalPositiveInt(location.line, `body.issues[${index}].line`)
      }
      if (typeof issue.reason !== 'string' || issue.reason.trim() === '') {
        invalid(`body.issues[${index}].reason`, '必须说明原因')
      }
      if (typeof issue.suggestion !== 'string' || issue.suggestion.trim() === '') {
        invalid(`body.issues[${index}].suggestion`, '必须给出建议')
      }
    })
    if (body.risk !== undefined && typeof body.risk !== 'string') invalid('body.risk', '必须是字符串')
    if (body.summary !== undefined && typeof body.summary !== 'string') {
      invalid('body.summary', '必须是字符串')
    }
  }
}

/**
 * 完整校验并归一化产物
 * @param {Record<string, any>} input
 * @param {{ projectRoot: string, fs?: typeof fsDefault }} context
 */
export function validateArtifact(input, context) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    invalid('artifact', '必须是对象')
  }

  const type = String(input.type ?? '')
  if (!ARTIFACT_TYPES.includes(type)) {
    invalid('type', `必须是 ${ARTIFACT_TYPES.join(' / ')} 之一`)
  }

  if (typeof input.title !== 'string' || input.title.trim() === '') {
    invalid('title', '必须是非空字符串')
  }
  if (input.title.length > 200) invalid('title', '不能超过 200 字符')

  let summary = null
  if (input.summary !== undefined && input.summary !== null) {
    if (typeof input.summary !== 'string') invalid('summary', '必须是字符串')
    summary = input.summary.trim() === '' ? null : input.summary.trim().slice(0, 2000)
  }
  if (type === 'lab' && !summary) invalid('summary', 'lab 产物必须提供一句话目标（summary）')

  validateBody(type, input.body)
  const sources = normalizeSources(input.sources, context)
  const verify = normalizeVerify(input.verify, { required: VERIFY_REQUIRED_TYPES.has(type) })

  return { type, title: input.title.trim(), summary, body: input.body, sources, verify }
}

import path from 'node:path'

/**
 * 命令策略引擎：把完整命令行拆成段，逐段判决后取最严结果。
 * 纯函数实现（cwd 通过 projectRoot / resolveCwd 注入），不依赖 Electron 与进程。
 *
 * verdict：allow < ask < deny；风险标签：privilege / outside-project /
 * destructive / supply-chain / network / unknown。
 */

export const VERDICT_RANK = { allow: 0, ask: 1, deny: 2 }

/** 超时分级：查询 30s、构建 600s、安装 900s、长驻不设超时 */
export const TIMEOUT_MS = {
  query: 30_000,
  build: 600_000,
  install: 900_000,
  daemon: 0,
}

const KIND_PRIORITY = ['daemon', 'install', 'build', 'query']

const PRIVILEGE_BINS = new Set(['sudo', 'su', 'doas', 'pkexec', 'runas', 'gsudo', 'sudoedit'])

const NETWORK_BINS = new Set([
  'curl',
  'wget',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'nc',
  'ncat',
  'netcat',
  'telnet',
  'ftp',
  'ping',
  'tracert',
  'nslookup',
  'dig',
  'http',
  'https',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
  'irm',
])

/** 无副作用、可多次执行的查询命令 */
const READ_ONLY_BINS = new Set([
  'ls',
  'dir',
  'pwd',
  'cat',
  'type',
  'head',
  'tail',
  'wc',
  'echo',
  'which',
  'where',
  'whoami',
  'date',
  'tree',
  'df',
  'free',
  'ps',
  'tasklist',
  'env',
  'printenv',
  'grep',
  'rg',
  'findstr',
  'select-string',
  'jq',
  'sort',
  'uniq',
  'uname',
  'hostname',
  'stat',
  'du',
  'diff',
  'cmp',
  'less',
  'more',
  'basename',
  'dirname',
  'realpath',
  'id',
  'groups',
  'uptime',
  'get-childitem',
  'get-content',
  'get-location',
  'test-path',
  'resolve-path',
])

const PKG_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const PKG_INSTALL_VERBS = new Set([
  'install',
  'i',
  'ci',
  'add',
  'update',
  'upgrade',
  'uninstall',
  'remove',
  'rm',
  'sync',
  'require',
  'restore',
])
const BINX = new Set(['npx', 'pnpx', 'bunx'])
const DEV_BINS = new Set([
  'vite',
  'next',
  'nuxt',
  'webpack',
  'webpack-dev-server',
  'nodemon',
  'http-server',
  'serve',
  'live-server',
  'uvicorn',
  'gunicorn',
  'streamlit',
  'jupyter',
  'electron',
  'tauri',
])
const BUILD_BINS = new Set([
  'pytest',
  'jest',
  'vitest',
  'tsc',
  'eslint',
  'ruff',
  'black',
  'mypy',
  'make',
  'cargo',
  'go',
  'mvn',
  'gradle',
  'dotnet',
  'poetry',
])

/**
 * 按顶层 `&&`、`||`、`|`、`;`、换行拆段，保留每段原文。
 * 引号与重定向里的符号（`2>&1`、`&>log`）不参与拆分。
 * @param {string} command
 * @returns {string[]}
 */
export function splitSegments(command) {
  const text = typeof command === 'string' ? command : ''
  /** @type {string[]} */
  const segments = []
  let current = ''
  let quote = null

  const flush = () => {
    const value = current.trim()
    if (value !== '') segments.push(value)
    current = ''
  }

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]

    if (quote) {
      current += ch
      if (ch === quote) quote = null
      continue
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      current += ch
      continue
    }

    if (ch === ';' || ch === '\n' || ch === '\r') {
      flush()
      continue
    }

    if (ch === '&') {
      const next = text[i + 1]
      const prev = current.trimEnd().slice(-1)
      // 重定向形态：`2>&1`、`>&2`、`&>file`
      if (prev === '>' || next === '>') {
        current += ch
        continue
      }
      flush()
      if (next === '&') i += 1
      continue
    }

    if (ch === '|') {
      flush()
      if (text[i + 1] === '|') i += 1
      continue
    }

    current += ch
  }

  flush()
  return segments
}

/**
 * 简单分词：按空白切分，去掉成对引号，保留重定向符号
 * @param {string} segment
 * @returns {string[]}
 */
export function tokenizeSegment(segment) {
  const text = typeof segment === 'string' ? segment : ''
  /** @type {string[]} */
  const tokens = []
  let current = ''
  let quote = null
  let started = false

  const flush = () => {
    if (started) tokens.push(current)
    current = ''
    started = false
  }

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]

    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      started = true
      continue
    }

    if (ch === ' ' || ch === '\t') {
      flush()
      continue
    }

    current += ch
    started = true
  }

  flush()
  return tokens
}

function stripEnvAssignments(tokens) {
  let index = 0
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index += 1
  const rest = tokens.slice(index)
  if (rest[0] && rest[0].toLowerCase() === 'env') return stripEnvAssignments(rest.slice(1))
  return rest
}

/** 去掉扩展名与目录，得到用于规则匹配的命令名 */
export function normalizeBin(raw) {
  const base = String(raw ?? '')
    .split(/[\\/]/)
    .pop()
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1|sh)$/, '')
}

function firstNonFlag(args) {
  for (const arg of args) {
    if (!arg.startsWith('-')) return arg
  }
  return ''
}

function stripGitGlobals(args) {
  let index = 0
  while (index < args.length) {
    const arg = args[index]
    if (arg === '-C' || arg === '-c') {
      index += 2
      continue
    }
    if (arg === '--no-pager' || arg === '--no-optional-locks') {
      index += 1
      continue
    }
    return args.slice(index)
  }
  return []
}

function isGitReadOnly(args) {
  const rest = stripGitGlobals(args)
  const sub = firstNonFlag(rest)
  const tail = rest.slice(rest.indexOf(sub) + 1)
  if (
    ['status', 'log', 'diff', 'show', 'rev-parse', 'describe', 'blame', 'shortlog', 'ls-files', 'ls-tree', 'stash'].includes(
      sub,
    )
  ) {
    return true
  }
  if (sub === 'branch') return !tail.some((arg) => /^-[a-zA-Z]*[dDmMcC]$/.test(arg))
  if (sub === 'tag') return !tail.some((arg) => /^-[a-zA-Z]*[dD]$/.test(arg))
  if (sub === 'remote') return tail.every((arg) => arg === '-v' || arg === '--verbose')
  if (sub === 'config') {
    return tail.some((arg) => ['--list', '-l', '--get', '--get-all', '--show-origin'].includes(arg))
  }
  return false
}

function isPackageQuery(args) {
  const sub = firstNonFlag(args)
  if (sub === '') {
    return args.some((arg) => ['-v', '--version', '-h', '--help'].includes(arg))
  }
  if (['-v', '--version', 'version', 'list', 'ls', 'view', 'info', 'outdated', 'why', 'root', 'bin'].includes(sub)) {
    return true
  }
  if (sub === 'config') {
    return args.some((arg) => ['get', 'list', '--list'].includes(arg))
  }
  return false
}

function isVersionOnly(args) {
  return args.length > 0 && args.every((arg) => /^(-v|--version|-V|--help|-h)$/.test(arg))
}

function isPrivilege(bin, tokens) {
  if (PRIVILEGE_BINS.has(bin)) return true
  const joined = tokens.join(' ').toLowerCase()
  return /start-process[^\n]*(-verb\s+runas|runas)/.test(joined)
}

function isInstallLike(bin, args) {
  if (BINX.has(bin)) return true
  if (PKG_MANAGERS.has(bin)) {
    const sub = firstNonFlag(args)
    return PKG_INSTALL_VERBS.has(sub) || sub === 'dlx' || sub === 'exec' || sub === 'create'
  }
  if (['pip', 'pip3', 'uv', 'conda', 'mamba', 'poetry', 'gem', 'composer', 'dotnet', 'cargo', 'go'].includes(bin)) {
    const sub = firstNonFlag(args)
    const verbs = new Set([...PKG_INSTALL_VERBS, 'get', 'download', 'add', 'install'])
    if (verbs.has(sub)) return true
    if (bin === 'uv' && sub === 'pip') return args.includes('install')
    if (bin === 'go' && (sub === 'get' || sub === 'install')) return true
    return false
  }
  if (['apt', 'apt-get', 'brew', 'choco', 'winget', 'scoop', 'yum', 'dnf', 'pacman'].includes(bin)) {
    return ['install', 'add', 'upgrade', 'update'].includes(firstNonFlag(args))
  }
  return false
}

function isNetwork(bin, args) {
  if (NETWORK_BINS.has(bin)) return true
  if (bin === 'git') {
    return ['clone', 'fetch', 'pull', 'push', 'submodule'].includes(firstNonFlag(args))
  }
  if (bin === 'gh') return true
  if (bin === 'docker') return ['pull', 'push', 'login', 'run'].includes(firstNonFlag(args))
  return false
}

function isDestructive(bin, args) {
  if (bin === 'rm') {
    return args.some(
      (arg) =>
        /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(arg) || arg === '--recursive' || arg === '--force' || arg === '-f',
    )
  }
  if (['rmdir', 'rd', 'del', 'erase'].includes(bin)) {
    return args.some((arg) => /^\/s/i.test(arg) || /^-[a-zA-Z]*[rR]/.test(arg))
  }
  if (bin === 'format' || bin === 'mkfs' || bin === 'diskpart') return true
  if (['shutdown', 'reboot', 'halt', 'poweroff', 'init'].includes(bin)) return true
  if (bin === 'reg' && firstNonFlag(args) === 'delete') return true
  if (['remove-item', 'rm-item'].includes(bin)) {
    return args.some((arg) => /^-recurse$/i.test(arg)) || args.some((arg) => /^-force$/i.test(arg))
  }
  if (bin === 'git') {
    const rest = stripGitGlobals(args)
    const sub = firstNonFlag(rest)
    const tail = rest.slice(rest.indexOf(sub) + 1)
    if (sub === 'push') return tail.some((arg) => /^(--force|-f|--force-with-lease)$/.test(arg))
    if (sub === 'reset') return tail.includes('--hard')
    if (sub === 'clean') return tail.some((arg) => /^-[a-zA-Z]*[fxd]/.test(arg))
    if (sub === 'branch') return tail.some((arg) => /^-[a-zA-Z]*D/.test(arg))
    if (['checkout', 'restore', 'switch'].includes(sub)) return tail.includes('--') || tail.includes('.')
    return false
  }
  if (bin === 'find') return args.some((arg) => ['-delete', '-exec', '-execdir', '-ok'].includes(arg))
  if (bin === 'sed') return args.some((arg) => /^-i/.test(arg) || arg === '--in-place')
  if (bin === 'chmod' || bin === 'chown') return args.some((arg) => /^-[a-zA-Z]*R/.test(arg))
  if (bin === 'truncate' || bin === 'dd') return true
  return false
}

function isAllowlisted(bin, args) {
  if (bin === 'git') return isGitReadOnly(args)
  if (PKG_MANAGERS.has(bin)) return isPackageQuery(args)
  if (READ_ONLY_BINS.has(bin)) {
    if (bin === 'rg') return !args.includes('--pre')
    return true
  }
  if (bin === 'find') {
    return !args.some((arg) => ['-delete', '-exec', '-execdir', '-ok'].includes(arg))
  }
  if (
    ['node', 'python', 'python3', 'py', 'pip', 'pip3', 'uv', 'tsc', 'eslint', 'prettier', 'ruff', 'pytest', 'jest', 'vitest', 'vite', 'uvicorn', 'flask'].includes(
      bin,
    )
  ) {
    return isVersionOnly(args)
  }
  return false
}

function classifyKind(bin, args) {
  if (isInstallLike(bin, args)) return 'install'
  if (PKG_MANAGERS.has(bin)) {
    const sub = firstNonFlag(args)
    if (sub === 'run') {
      const script = args[args.indexOf('run') + 1] ?? ''
      return /(dev|serve|start|watch|preview)/.test(script) ? 'daemon' : 'build'
    }
    if (['dev', 'serve', 'start', 'watch', 'preview'].includes(sub)) return 'daemon'
    if (['test', 'build', 'lint', 'typecheck', 'check'].includes(sub)) return 'build'
    return isPackageQuery(args) ? 'query' : 'build'
  }
  if (DEV_BINS.has(bin)) {
    if (bin === 'vite' && ['build', 'optimize'].includes(args[0])) return 'build'
    if (bin === 'webpack' && !args.includes('serve')) return 'build'
    if (bin === 'electron') return 'daemon'
    return 'daemon'
  }
  if (bin === 'flask' || bin === 'django-admin') return 'daemon'
  if (BUILD_BINS.has(bin)) return 'build'
  if (bin === 'python' || bin === 'python3' || bin === 'py') {
    if (isVersionOnly(args)) return 'query'
    if (args[0] === '-m' && ['http.server', 'uvicorn', 'flask'].includes(args[1])) return 'daemon'
    return 'build'
  }
  if (bin === 'node') return isVersionOnly(args.filter((arg) => /^--?[vV]/.test(arg))) ? 'query' : 'build'
  if (READ_ONLY_BINS.has(bin) || (bin === 'git' && isGitReadOnly(args))) return 'query'
  return 'build'
}

function pickKind(kinds) {
  for (const kind of KIND_PRIORITY) {
    if (kinds.includes(kind)) return kind
  }
  return 'build'
}

function isBinOutsideProject(rawBin, projectRoot) {
  if (!/[\\/]/.test(rawBin)) return false
  const isAbsolute = path.isAbsolute(rawBin) || path.win32.isAbsolute(rawBin)
  if (!isAbsolute) return rawBin.split(/[\\/]/).includes('..')
  if (!projectRoot) return false
  const root = path.resolve(projectRoot)
  const target = path.resolve(rawBin)
  const rel = path.relative(root, target)
  return rel.startsWith('..') || path.isAbsolute(rel)
}

/** `cd` 到项目外的目标：绝对路径、含 `..`、或解析后越界，一律拒绝 */
function isCwdEscape(bin, args, projectRoot) {
  if (!['cd', 'chdir', 'pushd', 'set-location', 'sl'].includes(bin)) return false
  const target = args.find((arg) => !arg.startsWith('-')) ?? ''
  if (target === '' || target === '.' || target === './') return false
  if (target.split(/[\\/]/).includes('..')) return true
  const isAbsolute = path.isAbsolute(target) || path.win32.isAbsolute(target)
  if (!isAbsolute) return false
  if (!projectRoot) return true
  const root = path.resolve(projectRoot)
  const rel = path.relative(root, path.resolve(target))
  return rel.startsWith('..') || path.isAbsolute(rel)
}

function unique(list) {
  return [...new Set(list)]
}

/**
 * @param {string} raw
 * @param {{ projectRoot?: string|null }} context
 */
function analyzeSegment(raw, context) {
  const tokens = stripEnvAssignments(tokenizeSegment(raw))
  const rawBin = tokens[0] ?? ''
  const bin = rawBin ? normalizeBin(rawBin) : ''
  const args = tokens.slice(1)

  const result = {
    raw,
    bin,
    argv: args,
    verdict: 'ask',
    risks: [],
    reasons: [],
    code: null,
    kind: 'build',
  }

  if (!bin) {
    return { ...result, verdict: 'deny', risks: ['invalid'], reasons: ['空命令'], code: 'EXEC_INVALID' }
  }

  result.kind = classifyKind(bin, args)

  if (isPrivilege(bin, tokens)) {
    return {
      ...result,
      verdict: 'deny',
      risks: ['privilege'],
      reasons: ['禁止提权命令（sudo / runas）'],
      code: 'EXEC_PRIVILEGE_DENIED',
    }
  }

  if (isCwdEscape(bin, args, context.projectRoot ?? null)) {
    return {
      ...result,
      verdict: 'deny',
      risks: ['outside-project'],
      reasons: [`禁止切换到项目外目录：${raw}`],
      code: 'EXEC_CWD_OUTSIDE',
    }
  }

  if (isBinOutsideProject(rawBin, context.projectRoot ?? null)) {
    return {
      ...result,
      verdict: 'deny',
      risks: ['outside-project'],
      reasons: ['可执行文件不在项目根内'],
      code: 'EXEC_BIN_OUTSIDE',
    }
  }

  if (isDestructive(bin, args)) {
    return {
      ...result,
      verdict: 'ask',
      risks: ['destructive'],
      reasons: ['命令包含破坏性操作'],
    }
  }

  if (isInstallLike(bin, args)) {
    return {
      ...result,
      verdict: 'ask',
      risks: ['supply-chain', 'network'],
      reasons: ['安装或下载依赖会引入外部代码，需逐次确认'],
    }
  }

  if (isNetwork(bin, args)) {
    return {
      ...result,
      verdict: 'ask',
      risks: ['network'],
      reasons: ['命令会访问网络'],
    }
  }

  if (isAllowlisted(bin, args)) {
    return { ...result, verdict: 'allow', risks: [], reasons: ['白名单查询命令'] }
  }

  return { ...result, verdict: 'ask', risks: ['unknown'], reasons: ['未知命令'] }
}

/**
 * 判决完整命令
 * @param {{
 *   command?: string,
 *   segments?: (string|{raw: string})[],
 *   cwd?: string,
 *   projectId?: string|null,
 *   projectRoot?: string|null,
 *   resolveCwd?: ((cwd: string) => unknown)|null,
 * }} input
 */
export function evaluateCommand(input = {}) {
  const { command = '', cwd = '.', projectId = null, projectRoot = null, resolveCwd = null } = input
  const rawSegments = Array.isArray(input.segments)
    ? input.segments.map((item) => (typeof item === 'string' ? item : String(item?.raw ?? '')))
    : splitSegments(command)

  if (rawSegments.length === 0) {
    return {
      verdict: 'deny',
      risks: ['invalid'],
      reasons: ['命令为空'],
      code: 'EXEC_INVALID',
      kind: 'query',
      timeoutMs: TIMEOUT_MS.query,
      segments: [],
      normalized: { bin: '', argv: [], segments: [] },
    }
  }

  let cwdDenied = null
  if (typeof resolveCwd === 'function') {
    try {
      resolveCwd(cwd)
    } catch {
      cwdDenied = {
        code: 'EXEC_CWD_OUTSIDE',
        reason: '工作目录不在项目根内',
      }
    }
  }

  const segments = rawSegments.map((raw) => analyzeSegment(raw, { projectRoot }))
  if (cwdDenied) {
    segments.push({
      raw: String(cwd),
      bin: '',
      argv: [],
      verdict: 'deny',
      risks: ['outside-project'],
      reasons: [cwdDenied.reason],
      code: cwdDenied.code,
      kind: 'query',
    })
  }

  let verdict = 'allow'
  for (const segment of segments) {
    if (VERDICT_RANK[segment.verdict] > VERDICT_RANK[verdict]) verdict = segment.verdict
  }

  const denied = segments.find((segment) => segment.verdict === 'deny')
  const kind = pickKind(segments.map((segment) => segment.kind))
  const first = segments[0]

  return {
    verdict,
    risks: unique(segments.flatMap((segment) => segment.risks)),
    reasons: unique(segments.flatMap((segment) => segment.reasons)),
    code: denied?.code ?? null,
    kind,
    timeoutMs: TIMEOUT_MS[kind] ?? TIMEOUT_MS.build,
    segments,
    normalized: {
      bin: first?.bin ?? '',
      argv: first?.argv ?? [],
      segments: segments.map((segment) => ({ raw: segment.raw, bin: segment.bin, verdict: segment.verdict })),
    },
    projectId,
  }
}

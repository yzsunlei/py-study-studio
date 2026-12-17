import fsDefault from 'node:fs'
import path from 'node:path'
import { createIgnoreRules } from './ignoreRules.js'

/**
 * 技术栈识别：按扩展名统计语言分布，探测特征文件、包管理器、框架、常用脚本与候选入口。
 * 只读文件系统，不写数据库；结果写入 `projects.stack_json`。
 */

export const LANGUAGE_BY_EXT = {
  '.js': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.jsx': 'JavaScript',
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.vue': 'Vue',
  '.svelte': 'Svelte',
  '.py': 'Python',
  '.go': 'Go',
  '.rs': 'Rust',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.rb': 'Ruby',
  '.php': 'PHP',
  '.cs': 'C#',
  '.c': 'C',
  '.h': 'C',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.hpp': 'C++',
  '.swift': 'Swift',
  '.sh': 'Shell',
  '.ps1': 'PowerShell',
  '.sql': 'SQL',
  '.css': 'CSS',
  '.scss': 'SCSS',
  '.html': 'HTML',
}

/** 特征文件：命中任意一个即视为"已识别" */
export const FEATURE_FILES = [
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'setup.py',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'Gemfile',
  'composer.json',
  'Dockerfile',
  '.nvmrc',
]

const NODE_FRAMEWORKS = [
  { dep: 'vue', name: 'Vue' },
  { dep: 'react', name: 'React' },
  { dep: 'next', name: 'Next.js' },
  { dep: 'nuxt', name: 'Nuxt' },
  { dep: 'svelte', name: 'Svelte' },
  { dep: 'electron', name: 'Electron' },
  { dep: 'vite', name: 'Vite' },
  { dep: 'webpack', name: 'Webpack' },
  { dep: 'express', name: 'Express' },
  { dep: 'koa', name: 'Koa' },
  { dep: 'fastify', name: 'Fastify' },
  { dep: 'pinia', name: 'Pinia' },
  { dep: 'vue-router', name: 'Vue Router' },
  { dep: 'react-router', name: 'React Router' },
  { dep: 'tailwindcss', name: 'Tailwind CSS' },
  { dep: 'jest', name: 'Jest' },
  { dep: 'vitest', name: 'Vitest' },
  { dep: 'typescript', name: 'TypeScript' },
]

const PYTHON_HINTS = [
  { pattern: /(^|\n)\s*django\b/im, name: 'Django' },
  { pattern: /(^|\n)\s*flask\b/im, name: 'Flask' },
  { pattern: /(^|\n)\s*fastapi\b/im, name: 'FastAPI' },
  { pattern: /(^|\n)\s*pytest\b/im, name: 'pytest' },
  { pattern: /(^|\n)\s*pandas\b/im, name: 'pandas' },
  { pattern: /(^|\n)\s*streamlit\b/im, name: 'Streamlit' },
  { pattern: /(^|\n)\s*sqlalchemy\b/im, name: 'SQLAlchemy' },
]

export const ENTRY_CANDIDATES = [
  'src/main.ts',
  'src/main.js',
  'src/index.ts',
  'src/index.js',
  'src/index.tsx',
  'src/index.jsx',
  'src/App.vue',
  'index.js',
  'index.ts',
  'main.py',
  'app.py',
  'manage.py',
  'server.py',
  'src/main.py',
  'src/app.py',
  'main.go',
  'cmd/main.go',
  'src/main.rs',
]

function fileExists(fsImpl, root, name) {
  try {
    return fsImpl.statSync(path.join(root, name)).isFile()
  } catch {
    return false
  }
}

function readText(fsImpl, root, name, limit = 256 * 1024) {
  try {
    const target = path.join(root, name)
    if (fsImpl.statSync(target).size > limit) return ''
    return fsImpl.readFileSync(target, 'utf8')
  } catch {
    return ''
  }
}

function detectPackageManager(fsImpl, root, pyproject) {
  const has = (name) => fileExists(fsImpl, root, name)
  if (has('pnpm-lock.yaml')) return 'pnpm'
  if (has('yarn.lock')) return 'yarn'
  if (has('bun.lockb') || has('bun.lock')) return 'bun'
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) return 'npm'
  if (has('package.json')) return 'npm'
  if (has('poetry.lock') || /\[tool\.poetry\]/.test(pyproject)) return 'poetry'
  if (has('uv.lock') || /\[tool\.uv\]/.test(pyproject)) return 'uv'
  if (has('Pipfile')) return 'pipenv'
  if (has('requirements.txt') || /\[tool\.(?:pdm|hatch|setuptools)\]/.test(pyproject)) return 'pip'
  if (has('go.mod')) return 'go modules'
  if (has('Cargo.toml')) return 'cargo'
  if (has('pom.xml')) return 'maven'
  if (has('build.gradle')) return 'gradle'
  if (has('composer.json')) return 'composer'
  if (has('Gemfile')) return 'bundler'
  return null
}

function detectNodeStack(fsImpl, root, result) {
  const raw = readText(fsImpl, root, 'package.json')
  if (raw === '') return
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    result.frameworks.push('package.json（解析失败）')
    return
  }

  const scripts = parsed?.scripts && typeof parsed.scripts === 'object' ? Object.keys(parsed.scripts) : []
  result.scripts = scripts.slice(0, 20)

  const deps = {
    ...(parsed?.dependencies ?? {}),
    ...(parsed?.devDependencies ?? {}),
  }
  for (const item of NODE_FRAMEWORKS) {
    if (Object.prototype.hasOwnProperty.call(deps, item.dep)) result.frameworks.push(item.name)
  }
}

function detectPythonStack(fsImpl, root, result) {
  const pyproject = readText(fsImpl, root, 'pyproject.toml')
  const requirements = readText(fsImpl, root, 'requirements.txt')
  const source = `${pyproject}\n${requirements}`

  for (const hint of PYTHON_HINTS) {
    if (hint.pattern.test(source)) result.frameworks.push(hint.name)
  }
  if (/\[tool\.poetry\]/.test(pyproject)) result.frameworks.push('Poetry')
  if (/\[tool\.pytest\.ini_options\]/.test(pyproject)) {
    if (!result.frameworks.includes('pytest')) result.frameworks.push('pytest')
  }
}

function detectOtherStack(fsImpl, root, result) {
  const goMod = readText(fsImpl, root, 'go.mod')
  if (goMod !== '') {
    const moduleName = /^module\s+(\S+)/m.exec(goMod)?.[1]
    result.frameworks.push(moduleName ? `Go module ${moduleName}` : 'Go module')
  }
  if (fileExists(fsImpl, root, 'Cargo.toml')) result.frameworks.push('Cargo')
  if (fileExists(fsImpl, root, 'Dockerfile')) result.frameworks.push('Docker')
  if (fileExists(fsImpl, root, 'pom.xml')) result.frameworks.push('Maven')
  if (fileExists(fsImpl, root, 'build.gradle')) result.frameworks.push('Gradle')

  const nvmrc = readText(fsImpl, root, '.nvmrc', 1024).trim()
  if (nvmrc !== '') result.nodeVersion = nvmrc
}

/**
 * 遍历文件系统并聚合技术栈信息
 * @param {{
 *   root: string,
 *   fs?: typeof fsDefault,
 *   ignore?: { isIgnored: (relPath: string, context?: { isDir?: boolean }) => boolean },
 *   maxFiles?: number,
 *   maxDepth?: number,
 * }} options
 */
export function detectStack(options) {
  const {
    root,
    fs = fsDefault,
    ignore = createIgnoreRules(),
    maxFiles = 4000,
    maxDepth = 6,
  } = options

  const languageCounts = new Map()
  let filesScanned = 0
  let truncated = false

  /** @type {{ dir: string, rel: string, depth: number }[]} */
  const queue = [{ dir: root, rel: '', depth: 0 }]

  outer: while (queue.length > 0) {
    const current = queue.shift()
    let entries
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      const entryRel = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`
      let isDir = entry.isDirectory()
      let isFile = entry.isFile()

      if (entry.isSymbolicLink()) {
        try {
          const stat = fs.statSync(path.join(current.dir, entry.name))
          isDir = stat.isDirectory()
          isFile = stat.isFile()
        } catch {
          continue
        }
      }

      if (isDir) {
        if (ignore.isIgnored(entryRel, { isDir: true })) continue
        if (current.depth + 1 <= maxDepth) {
          queue.push({ dir: path.join(current.dir, entry.name), rel: entryRel, depth: current.depth + 1 })
        }
        continue
      }
      if (!isFile) continue
      if (ignore.isIgnored(entryRel, { isDir: false })) continue

      filesScanned += 1
      if (filesScanned > maxFiles) {
        truncated = true
        break outer
      }

      const language = LANGUAGE_BY_EXT[path.extname(entry.name).toLowerCase()]
      if (language) languageCounts.set(language, (languageCounts.get(language) ?? 0) + 1)
    }
  }

  const result = {
    frameworks: [],
    scripts: [],
    nodeVersion: null,
  }

  const featureFiles = FEATURE_FILES.filter((name) => fileExists(fs, root, name))
  detectNodeStack(fs, root, result)
  detectPythonStack(fs, root, result)
  detectOtherStack(fs, root, result)

  const entries = ENTRY_CANDIDATES.filter((name) => fileExists(fs, root, name))
  const totalCode = [...languageCounts.values()].reduce((sum, value) => sum + value, 0)
  const languages = [...languageCounts.entries()]
    .map(([name, files]) => ({
      name,
      files,
      percent: totalCode > 0 ? Math.round((files / totalCode) * 100) : 0,
    }))
    .sort((a, b) => b.files - a.files)
    .slice(0, 3)

  const recognized = featureFiles.length > 0 || totalCode > 0

  return {
    recognized,
    note: recognized ? null : '未识别到已知特征文件',
    languages,
    languageTotal: totalCode,
    packageManager: detectPackageManager(fs, root, readText(fs, root, 'pyproject.toml')),
    frameworks: [...new Set(result.frameworks)],
    scripts: result.scripts,
    entries,
    featureFiles,
    nodeVersion: result.nodeVersion,
    filesScanned,
    truncated,
    detectedAt: new Date().toISOString(),
  }
}

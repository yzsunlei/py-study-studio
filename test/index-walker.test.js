import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { walk } from '../electron/index/walker.js'
import { createIgnoreRules } from '../electron/project/ignoreRules.js'

const ROOT = path.resolve('C:/fake/project')

/**
 * 内存文件系统：key 为项目根相对路径，value 为文件内容
 */
function createFakeFs(entries, options = {}) {
  const files = new Map()
  for (const [relPath, content] of Object.entries(entries)) {
    files.set(relPath, {
      buffer: Buffer.isBuffer(content) ? content : Buffer.from(String(content)),
      mtimeMs: options.mtime ?? 1_700_000_000_000,
    })
  }
  const symlinks = new Set(options.symlinks ?? [])

  function relOf(absPath) {
    const rel = path.relative(ROOT, absPath).split(path.sep).join('/')
    return rel === '.' ? '' : rel
  }

  function direntsFor(relDir) {
    const names = new Map()
    const prefix = relDir === '' ? '' : `${relDir}/`
    for (const relPath of files.keys()) {
      if (!relPath.startsWith(prefix)) continue
      const rest = relPath.slice(prefix.length)
      const segments = rest.split('/')
      names.set(segments[0], segments.length > 1 ? 'dir' : 'file')
    }
    for (const relPath of symlinks) {
      if (!relPath.startsWith(prefix)) continue
      const rest = relPath.slice(prefix.length)
      const segments = rest.split('/')
      names.set(segments[0], 'symlink')
    }
    return [...names.entries()].map(([name, type]) => ({
      name,
      isDirectory: () => type === 'dir',
      isFile: () => type === 'file',
      isSymbolicLink: () => type === 'symlink',
    }))
  }

  return {
    reads: 0,
    readdirSync(absPath) {
      return direntsFor(relOf(absPath))
    },
    statSync(absPath) {
      const file = files.get(relOf(absPath))
      if (!file) throw new Error('ENOENT')
      return { size: file.buffer.length, mtimeMs: file.mtimeMs }
    },
    openSync(absPath) {
      return relOf(absPath)
    },
    readSync(fd, buffer, offset, length) {
      this.reads += 1
      const file = files.get(fd)
      const slice = file.buffer.subarray(0, length)
      slice.copy(buffer, offset)
      return slice.length
    },
    closeSync() {},
  }
}

function walkWith(entries, options = {}) {
  const fs = createFakeFs(entries, options)
  const rules = createIgnoreRules({ ignoreContent: options.ignoreContent ?? '' })
  const result = walk({
    root: ROOT,
    isIgnored: rules.isIgnored,
    fs,
    maxBytes: options.maxBytes,
    maxDepth: options.maxDepth,
    maxFiles: options.maxFiles,
  })
  return { result, fs }
}

test('只收集受支持语言，忽略目录与不支持扩展名', () => {
  const { result } = walkWith({
    'src/a.ts': 'export const a = 1',
    'src/b.py': 'def b():\n  pass',
    'node_modules/pkg/index.js': 'module.exports = 1',
    '.git/config': 'x',
    'dist/bundle.js': 'var x = 1',
    'README.md': '# 说明',
  })

  assert.deepEqual(
    result.files.map((file) => file.path),
    ['src/a.ts', 'src/b.py'],
  )
  assert.equal(result.status, 'ok')
  assert.ok(result.skipped.ignored >= 3)
  assert.equal(result.skipped.unsupported, 1)
})

test('用户 .pystudyignore 与内置规则共用同一判定', () => {
  const { result } = walkWith(
    {
      'src/a.ts': 'export const a = 1',
      'src/legacy/old.ts': 'export const old = 1',
      'docs/keep.py': 'x = 1',
    },
    { ignoreContent: 'legacy/\n' },
  )
  assert.deepEqual(
    result.files.map((file) => file.path),
    ['docs/keep.py', 'src/a.ts'],
  )
})

test('二进制与超大文件被跳过', () => {
  const binary = Buffer.from([0x61, 0x00, 0x62])
  const { result } = walkWith(
    {
      'src/binary.ts': binary,
      'src/big.py': 'x'.repeat(64),
      'src/ok.ts': 'export const ok = 1',
    },
    { maxBytes: 32 },
  )
  assert.deepEqual(
    result.files.map((file) => file.path),
    ['src/ok.ts'],
  )
  assert.equal(result.skipped.binary, 1)
  assert.equal(result.skipped.tooLarge, 1)
})

test('符号链接只记录不跟随', () => {
  const { result } = walkWith(
    {
      'src/a.ts': 'export const a = 1',
    },
    { symlinks: ['link-to-src'] },
  )
  assert.deepEqual(result.symlinks, ['link-to-src'])
  assert.deepEqual(
    result.files.map((file) => file.path),
    ['src/a.ts'],
  )
})

test('层级超过上限时停止遍历并标记 too_large', () => {
  const entries = {
    'a/b/c/d/deep.ts': 'export const deep = 1',
  }
  const { result } = walkWith(entries, { maxDepth: 2 })
  assert.equal(result.status, 'too_large')
  assert.equal(result.limit, 'depth')
})

test('文件数超过上限时停止遍历并标记 too_large', () => {
  const { result } = walkWith(
    {
      'src/a.ts': 'export const a = 1',
      'src/b.ts': 'export const b = 1',
    },
    { maxFiles: 1 },
  )
  assert.equal(result.status, 'too_large')
  assert.equal(result.limit, 'files')
  assert.equal(result.files.length, 1)
})

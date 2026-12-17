import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { detectStack } from '../electron/project/stackDetector.js'
import { loadIgnoreRules } from '../electron/project/ignoreRules.js'

function makeProject(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pystudy-stack-'))
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf8')
  }
  return root
}

test('识别 Node 项目的语言 Top3、包管理器、框架与脚本', () => {
  const root = makeProject({
    'package.json': JSON.stringify({
      scripts: { dev: 'vite', build: 'vite build' },
      dependencies: { vue: '^3.5.13', 'vue-router': '^4.5.0' },
      devDependencies: { vite: '^5.4.11' },
    }),
    'package-lock.json': '{}',
    'src/main.js': 'console.log(1)',
    'src/App.vue': '<template><div /></template>',
    'api/app.py': 'print(1)',
    'api/util.py': '',
    'api/lib.py': '',
    'README.md': '# 说明',
    'node_modules/vue/index.js': 'x',
  })

  const stack = detectStack({ root })

  assert.equal(stack.recognized, true)
  assert.equal(stack.note, null)
  assert.equal(stack.packageManager, 'npm')
  assert.deepEqual(
    [...stack.languages.map((item) => item.name)].sort(),
    ['JavaScript', 'Python', 'Vue'],
  )
  assert.equal(stack.languages[0].percent, 60)
  assert.deepEqual(stack.scripts, ['dev', 'build'])
  assert.deepEqual(stack.frameworks, ['Vue', 'Vite', 'Vue Router'])
  assert.deepEqual(stack.entries, ['src/main.js', 'src/App.vue'])
  // node_modules 被跳过，不参与统计
  assert.equal(stack.filesScanned, 8)
})

test('识别 Python 项目的框架、包管理器与候选入口', () => {
  const root = makeProject({
    'requirements.txt': 'flask==3.0.0\npytest==8.0.0\n',
    'app.py': 'print(1)',
    'tests/test_app.py': '',
  })

  const stack = detectStack({ root })

  assert.equal(stack.packageManager, 'pip')
  assert.ok(stack.frameworks.includes('Flask'))
  assert.ok(stack.frameworks.includes('pytest'))
  assert.deepEqual(stack.entries, ['app.py'])
  assert.equal(stack.languages[0].name, 'Python')
})

test('无特征文件时标记未识别但不抛错', () => {
  const root = makeProject({ 'notes.txt': 'hello' })
  const stack = detectStack({ root })

  assert.equal(stack.recognized, false)
  assert.equal(stack.note, '未识别到已知特征文件')
  assert.deepEqual(stack.languages, [])
  assert.equal(stack.packageManager, null)
})

test('遍历遵守 .pystudyignore 与内置忽略', () => {
  const root = makeProject({
    '.pystudyignore': 'generated/\n',
    'generated/big.js': 'x',
    'node_modules/lib/index.js': 'x',
    'src/a.py': 'x',
  })

  const stack = detectStack({ root, ignore: loadIgnoreRules(root) })

  assert.equal(stack.languages.length, 1)
  assert.equal(stack.languages[0].name, 'Python')
  // .pystudyignore 自身仍会被扫描，只是不参与语言统计
  assert.equal(stack.filesScanned, 2)
})

test('超过 maxFiles 时标记截断并停止遍历', () => {
  const files = {}
  for (let i = 0; i < 12; i += 1) files[`src/f${i}.py`] = 'x'
  const root = makeProject(files)

  const stack = detectStack({ root, maxFiles: 5 })

  assert.equal(stack.truncated, true)
  assert.equal(stack.filesScanned, 6)
})

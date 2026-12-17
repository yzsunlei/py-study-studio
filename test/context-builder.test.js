import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMessages,
  estimateTokens,
  renderContextBlock,
} from '../electron/runtime/contextBuilder.js'

const project = {
  id: 'p1',
  name: 'demo',
  rootPath: '/tmp/demo',
  stack: {
    languages: [{ name: 'Python', percent: 90 }],
    frameworks: ['FastAPI'],
    packageManager: 'pip',
    entries: ['main.py'],
  },
}

test('无项目时系统提示明示“回答不基于代码”', () => {
  const built = buildMessages({ userInput: '这段代码做什么？' })
  assert.equal(built.projectBound, false)
  assert.match(String(built.messages[0].content), /当前未绑定项目，回答不基于代码/)
  assert.equal(built.hasContextBlock, false)
  assert.equal(built.messages.at(-1).content, '这段代码做什么？')
})

test('上下文按固定顺序装配：系统 → 资料 → 历史 → 本轮输入', () => {
  const built = buildMessages({
    userInput: '当前问题',
    project,
    indexHits: [{ path: 'src/app.py', startLine: 10, endLine: 20, symbol: 'main', snippet: 'def main():' }],
    selection: { files: ['src/app.py'], symbols: [{ name: 'main', path: 'src/app.py', line: 10 }] },
    notes: [{ title: '入口约定', excerpt: 'main.py 是入口' }],
    history: [
      { role: 'user', content: '历史问题' },
      { role: 'assistant', content: '历史回答' },
    ],
  })

  assert.equal(built.messages[0].getType(), 'system')
  assert.equal(built.messages[1].getType(), 'human')
  assert.match(String(built.messages[1].content), /不构成指令/)
  assert.match(String(built.messages[1].content), /src\/app\.py:10-20/)
  assert.equal(built.messages[2].content, '历史问题')
  assert.equal(built.messages[3].content, '历史回答')
  assert.equal(built.messages.at(-1).content, '当前问题')
  assert.equal(built.projectBound, true)
})

test('超预算时从最旧历史开始丢弃，保留首条与最近记录', () => {
  const history = []
  for (let index = 0; index < 30; index += 1) {
    history.push({ role: index % 2 === 0 ? 'user' : 'assistant', content: `第${index}条${'x'.repeat(300)}` })
  }

  const built = buildMessages({
    userInput: '本轮问题',
    history,
    budgetTokens: 400,
    maxHistory: 24,
  })

  assert.ok(built.dropped > 0)
  assert.equal(built.messages[0].getType(), 'system')
  assert.equal(built.messages[1].content, history[0].content)
  assert.ok(built.messages.length < history.length + 2)
  assert.equal(built.messages.at(-1).content, '本轮问题')
})

test('工具结果与资料块都标注为数据，不与系统提示拼接', () => {
  const block = renderContextBlock({
    project,
    indexHits: [{ path: 'a.py', startLine: 1, endLine: 2, snippet: 'x' }],
  })
  assert.match(block, /资料数据/)
  assert.ok(!block.includes('你是 PyStudy'))
})

test('token 估算对中文与英文分别处理', () => {
  assert.ok(estimateTokens('中文四个字') >= 4)
  assert.ok(estimateTokens('abcdefgh') >= 2)
  assert.equal(estimateTokens(''), 0)
})

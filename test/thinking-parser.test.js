import test from 'node:test'
import assert from 'node:assert/strict'
import { createThinkingParser } from '../electron/runtime/thinkingParser.js'

test('无标签时全部进入正文', () => {
  const parser = createThinkingParser()
  const result = parser.push('普通回答内容')
  assert.equal(result.content, '普通回答内容')
  assert.equal(result.thinking, '')
  assert.equal(parser.flush().content, '')
})

test('正文标签被切成 3 块时仍正确分流且不泄露残片', () => {
  const parser = createThinkingParser()
  const first = parser.push('前言<thi')
  assert.equal(first.content, '前言')
  assert.equal(first.thinking, '')

  const second = parser.push('nking>先想')
  assert.equal(second.content, '')
  assert.equal(second.thinking, '先想')

  const third = parser.push('一下</thin')
  assert.equal(third.thinking, '一下')
  assert.equal(third.content, '')

  const fourth = parser.push('king>结论')
  assert.equal(fourth.content, '结论')

  const flushed = parser.flush()
  assert.equal(flushed.content, '')
  assert.equal(flushed.thinking, '')
})

test('未闭合的思考标签在 flush 时按思考处理', () => {
  const parser = createThinkingParser()
  const result = parser.push('说明<thinking>还没想完')
  assert.equal(result.content, '说明')
  assert.equal(result.thinking, '还没想完')
  assert.equal(parser.flush().thinking, '')
})

test('reasoning 标签同样可识别', () => {
  const parser = createThinkingParser()
  const result = parser.push('<reasoning>推理</reasoning>正文')
  assert.equal(result.thinking, '推理')
  assert.equal(result.content, '正文')
})

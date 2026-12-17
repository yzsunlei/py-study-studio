import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLikePatterns,
  buildMatchExpression,
  cjkBigrams,
  normalizeToken,
  splitIdentifier,
  tokenizeQuery,
  tokenizeText,
} from '../electron/search/tokenizer.js'

test('标识符拆分覆盖驼峰、下划线、常量与连字符', () => {
  assert.deepEqual(splitIdentifier('useEffect'), ['use', 'effect'])
  assert.deepEqual(splitIdentifier('get_user_by_id'), ['get', 'user', 'by', 'id'])
  assert.deepEqual(splitIdentifier('MAX_RETRY_COUNT'), ['max', 'retry', 'count'])
  assert.deepEqual(splitIdentifier('kebab-case-name'), ['kebab', 'case', 'name'])
  assert.deepEqual(splitIdentifier('HTTPResponse'), ['http', 'response'])
})

test('文本分词保留原标识符并同时拆词', () => {
  const tokens = tokenizeText('const value = useEffect(() => {})')
  assert.ok(tokens.includes('useeffect'), '应保留整体小写 token')
  assert.ok(tokens.includes('use'))
  assert.ok(tokens.includes('effect'))

  const snakeTokens = tokenizeText('def get_user_by_id(user_id):')
  assert.ok(snakeTokens.includes('get_user_by_id'))
  assert.ok(snakeTokens.includes('getuserbyid'))
  assert.ok(snakeTokens.includes('user'))
})

test('成员访问按标点切分，不依赖大小写', () => {
  assert.deepEqual(tokenizeQuery('req.body'), ['req', 'body'])
  const tokens = tokenizeText('const name = req.body.name')
  assert.ok(tokens.includes('req'))
  assert.ok(tokens.includes('body'))
})

test('中文按 bigram 切分，单字保留', () => {
  assert.deepEqual(cjkBigrams('用户登录'), ['用户', '户登', '登录'])
  assert.deepEqual(cjkBigrams('码'), ['码'])
  assert.deepEqual(tokenizeQuery('用户登录'), ['用户', '户登', '登录'])
})

test('查询分词包含原串与拆词，供 AND 精确匹配', () => {
  const tokens = tokenizeQuery('get_user_by_id')
  assert.ok(tokens.includes('get_user_by_id'))
  assert.ok(tokens.includes('getuserbyid'))
  assert.ok(tokens.includes('id'))
})

test('MATCH 表达式对 token 加引号并支持 AND / OR', () => {
  assert.equal(buildMatchExpression(['useEffect', 'body']), '"useeffect" AND "body"')
  assert.equal(buildMatchExpression(['useEffect', 'body'], 'or'), '"useeffect" OR "body"')
  assert.equal(buildMatchExpression([]), '')
  assert.equal(buildMatchExpression(['a-b']), '"ab"')
})

test('LIKE 降级模式使用空格包裹，避免前缀误命中', () => {
  assert.deepEqual(buildLikePatterns(['use', 'effect']), ['% use %', '% effect %'])
})

test('token 规范化只保留安全字符', () => {
  assert.equal(normalizeToken('  Use-Effect!! '), 'useeffect')
  assert.equal(normalizeToken('用户'), '用户')
})

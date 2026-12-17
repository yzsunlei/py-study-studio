import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyModelError } from '../electron/runtime/modelErrors.js'
import { ResponsesFormatError } from '../electron/runtime/modelAdapters.js'

function httpError(message, status) {
  const error = new Error(message)
  error.status = status
  return error
}

test('鉴权失败分类', () => {
  const info = classifyModelError(httpError('Unauthorized', 401))
  assert.equal(info.code, 'MODEL_AUTH_FAILED')
  assert.ok(info.hint.length > 0)

  const forbidden = classifyModelError(httpError('Forbidden', 403))
  assert.equal(forbidden.code, 'MODEL_AUTH_FAILED')
})

test('模型不存在分类', () => {
  const info = classifyModelError(httpError('The model `gpt-9` does not exist', 404))
  assert.equal(info.code, 'MODEL_NOT_FOUND')

  const plain404 = classifyModelError(httpError('Not Found', 404))
  assert.equal(plain404.code, 'MODEL_NOT_FOUND')
})

test('Responses 路由缺失归类为格式不支持', () => {
  const info = classifyModelError(httpError('Invalid URL (POST /v1/responses)', 404))
  assert.equal(info.code, 'MODEL_FORMAT_UNSUPPORTED')
  assert.match(info.hint, /Chat/)
})

test('限流与超时分类', () => {
  assert.equal(classifyModelError(httpError('Too Many Requests', 429)).code, 'MODEL_RATE_LIMITED')

  const timeout = Object.assign(new Error('request timed out'), { code: 'ETIMEDOUT' })
  assert.equal(classifyModelError(timeout).code, 'MODEL_TIMEOUT')

  const abort = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
  assert.equal(classifyModelError(abort).code, 'MODEL_TIMEOUT')
})

test('网络错误分类', () => {
  const dns = Object.assign(new Error('getaddrinfo ENOTFOUND api.openai.com'), { code: 'ENOTFOUND' })
  assert.equal(classifyModelError(dns).code, 'MODEL_NETWORK_ERROR')

  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), {
    code: 'ECONNREFUSED',
  })
  assert.equal(classifyModelError(refused).code, 'MODEL_NETWORK_ERROR')
  assert.match(classifyModelError(refused).hint, /本地服务|baseUrl/)
})

test('离线短路优先于其他判断', () => {
  const info = classifyModelError(httpError('Unauthorized', 401), { offline: true })
  assert.equal(info.code, 'MODEL_OFFLINE')
})

test('Responses 格式错误直接透传分类', () => {
  const info = classifyModelError(new ResponsesFormatError())
  assert.equal(info.code, 'MODEL_FORMAT_UNSUPPORTED')
})

test('错误信息中的密钥被脱敏', () => {
  const raw = 'Incorrect API key provided: sk-abcdefghijklmnopqrstuvwx'
  const info = classifyModelError(httpError(raw, 401))
  assert.ok(!info.message.includes('sk-abcdefghijklmnopqrstuvwx'))
  assert.ok(info.message.includes('sk-***'))
})

test('未知错误兜底且提示非空', () => {
  const info = classifyModelError(new Error('something odd'))
  assert.equal(info.code, 'MODEL_UNKNOWN_ERROR')
  assert.ok(info.hint.length > 0)

  const empty = classifyModelError(null)
  assert.equal(empty.code, 'MODEL_UNKNOWN_ERROR')
  assert.equal(empty.message, '未知错误')
})

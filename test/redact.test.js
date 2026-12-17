import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { redact, redactPaths, redactSecrets } from '../electron/redact.js'

test('密钥类内容被替换为掩码', () => {
  const input = [
    'key=sk-abcdefghijklmnopqrstuvwxyz012345',
    'anthropic=sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
    'header=Authorization: Bearer abcdefgh12345678',
    'aws=AKIAIOSFODNN7EXAMPLE',
    'github=ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'slack=xoxb-1234567890-abcdefghij',
  ].join('\n')

  const output = redactSecrets(input)

  assert.ok(output.includes('sk-***'))
  assert.ok(output.includes('sk-ant-***'))
  assert.ok(output.includes('Bearer ***'))
  assert.ok(output.includes('AKIA***'))
  assert.ok(output.includes('gh*_***'))
  assert.ok(output.includes('xox*-***'))
  assert.ok(!output.includes('abcdefghijklmnopqrstuvwxyz012345'))
  assert.ok(!output.includes('IOSFODNN7EXAMPLE'))
})

test('工作区绝对路径被替换为占位符', () => {
  const workspaceRoot = path.resolve('demo-ws')
  const input = `读取失败：${workspaceRoot}${path.sep}src${path.sep}index.ts`

  const output = redactPaths(input, { workspaceRoot })

  assert.ok(output.includes('<workspace>'))
  assert.ok(!output.includes(workspaceRoot))
})

test('两种分隔符写法都能被替换', () => {
  const workspaceRoot = path.resolve('demo-ws')
  const forward = workspaceRoot.replace(/\\/g, '/')
  const input = `a=${workspaceRoot}/src/a.ts b=${forward}/src/b.ts`

  const output = redactPaths(input, { workspaceRoot })

  assert.ok(!output.includes(workspaceRoot))
  assert.ok(!output.includes(forward))
  assert.equal(output.split('<workspace>').length - 1, 2)
})

test('redact 同时处理密钥与路径', () => {
  const workspaceRoot = path.resolve('demo-ws')
  const output = redact(`sk-abcdefghijklmnopqrstuvwxyz012345 @ ${workspaceRoot}`, {
    workspaceRoot,
  })

  assert.ok(output.includes('sk-***'))
  assert.ok(output.includes('<workspace>'))
})

test('JSON 转义后的路径同样被替换', () => {
  const workspaceRoot = path.resolve('demo-ws')
  const json = JSON.stringify({ file: path.join(workspaceRoot, 'src', 'a.ts') })

  const output = redactPaths(json, { workspaceRoot })

  assert.ok(output.includes('<workspace>'))
  assert.ok(!output.includes(workspaceRoot.replace(/\\/g, '\\\\')))
})

test('非字符串输入不会抛错', () => {
  assert.equal(redactSecrets(undefined), '')
  assert.equal(redactSecrets(123), '123')
  assert.equal(redactPaths(null), '')
})

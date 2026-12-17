import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPortScanner,
  parseLsof,
  parsePortFromOutput,
  parseWindowsNetstat,
} from '../electron/exec/portScanner.js'

/**
 * 端口识别单测：stdout 正则、netstat / lsof 解析与按 PID 反查。
 */

test('从常见启动输出中解析端口', () => {
  const cases = [
    ['  ➜  Local:   http://localhost:5173/', 5173],
    ['Serving at http://127.0.0.1:8000', 8000],
    ['Listening on :3000', 3000],
    ['Uvicorn running on http://0.0.0.0:8000 (Press CTRL+C to quit)', 8000],
    ['Server started on port 8080', 8080],
  ]
  for (const [text, expected] of cases) {
    assert.equal(parsePortFromOutput(text), expected, text)
  }
  assert.equal(parsePortFromOutput('running 10 tests'), null)
  assert.equal(parsePortFromOutput('build finished'), null)
})

test('解析 Windows netstat 输出', () => {
  const stdout = [
    '',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       24680',
    '  TCP    [::]:8000              [::]:0                 LISTENING       13579',
    '  TCP    127.0.0.1:1234         127.0.0.1:5173         ESTABLISHED     9001',
  ].join('\r\n')

  const entries = parseWindowsNetstat(stdout)
  assert.deepEqual(entries, [
    { port: 5173, pid: 24680 },
    { port: 8000, pid: 13579 },
  ])
})

test('解析 macOS lsof 输出', () => {
  const stdout = [
    'COMMAND   PID   USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
    'node    24680   user   23u  IPv6 0x1234567890abcdef      0t0  TCP *:5173 (LISTEN)',
  ].join('\n')

  const entries = parseLsof(stdout)
  assert.deepEqual(entries, [{ port: 5173, pid: 24680, command: 'node' }])
})

function scannerWith(platform, stdout) {
  return createPortScanner({
    platform,
    execFileImpl: (_file, _args, _options, callback) => callback(null, stdout),
  })
}

test('按 PID 反查（Windows / macOS）', async () => {
  const netstat = '  TCP    0.0.0.0:5173    0.0.0.0:0    LISTENING    4321\r\n'
  assert.deepEqual(await scannerWith('win32', netstat).findByPid(4321), [5173])

  const lsof = 'node 4321 user 23u IPv6 0t0 TCP *:5173 (LISTEN)\n'
  assert.deepEqual(await scannerWith('darwin', lsof).findByPid(4321), [5173])
})

test('查询端口占用者', async () => {
  const netstat = '  TCP    0.0.0.0:5173    0.0.0.0:0    LISTENING    4321\r\n'
  const owner = await scannerWith('win32', netstat).findOwner(5173)
  // tasklist 输出为空，命令名可能缺失，但 PID 必须命中
  assert.equal(owner.pid, 4321)

  const lsof = 'node 4321 user 23u IPv6 0t0 TCP *:5173 (LISTEN)\n'
  const macOwner = await scannerWith('darwin', lsof).findOwner(5173)
  assert.deepEqual(macOwner, { pid: 4321, command: 'node' })
})

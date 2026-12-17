import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TIMEOUT_MS,
  evaluateCommand,
  splitSegments,
  tokenizeSegment,
} from '../electron/exec/commandPolicy.js'

/**
 * 策略引擎单测：白名单、破坏性、安装/联网、提权、越界、复合取最严与超时分级。
 */

function evaluate(command, extra = {}) {
  return evaluateCommand({ command, projectRoot: process.cwd(), ...extra })
}

test('白名单查询命令直接放行', () => {
  const cases = ['git status', 'ls -la', 'npm -v', 'python -V', 'git remote -v', 'node --version']
  for (const command of cases) {
    const result = evaluate(command)
    assert.equal(result.verdict, 'allow', `${command} 应为 allow`)
    assert.equal(result.kind, 'query', `${command} 应为 query 类型`)
    assert.equal(result.timeoutMs, TIMEOUT_MS.query)
  }
})

test('破坏性命令需要审批并带 destructive 标签', () => {
  const cases = ['rm -rf build', 'git reset --hard', 'git push --force', 'git clean -fdx']
  for (const command of cases) {
    const result = evaluate(command)
    assert.equal(result.verdict, 'ask', `${command} 应为 ask`)
    assert.ok(result.risks.includes('destructive'), `${command} 缺少 destructive 标签`)
  }
})

test('安装与联网命令需要审批', () => {
  const install = evaluate('npm install')
  assert.equal(install.verdict, 'ask')
  assert.ok(install.risks.includes('supply-chain'))
  assert.ok(install.risks.includes('network'))
  assert.equal(install.kind, 'install')
  assert.equal(install.timeoutMs, TIMEOUT_MS.install)

  const pip = evaluate('pip install requests')
  assert.equal(pip.verdict, 'ask')
  assert.ok(pip.risks.includes('supply-chain'))

  const clone = evaluate('git clone https://example.com/repo.git')
  assert.equal(clone.verdict, 'ask')
  assert.ok(clone.risks.includes('network'))

  const curl = evaluate('curl https://example.com')
  assert.equal(curl.verdict, 'ask')
  assert.ok(curl.risks.includes('network'))
})

test('提权命令直接拒绝', () => {
  for (const command of ['sudo ls', 'runas /user:admin cmd', 'powershell Start-Process cmd -Verb RunAs']) {
    const result = evaluate(command)
    assert.equal(result.verdict, 'deny', `${command} 应为 deny`)
    assert.equal(result.code, 'EXEC_PRIVILEGE_DENIED')
    assert.ok(result.risks.includes('privilege'))
  }
})

test('切换到项目外目录直接拒绝', () => {
  const cases = ['cd .. && ls', 'cd /etc && ls', 'cd C:\\Windows && dir']
  for (const command of cases) {
    const result = evaluate(command)
    assert.equal(result.verdict, 'deny', `${command} 应为 deny`)
    assert.equal(result.code, 'EXEC_CWD_OUTSIDE')
  }
})

test('工作目录越界由注入的守卫判定为拒绝', () => {
  const result = evaluate('ls', {
    cwd: '../outside',
    resolveCwd: () => {
      throw new Error('outside')
    },
  })
  assert.equal(result.verdict, 'deny')
  assert.equal(result.code, 'EXEC_CWD_OUTSIDE')
})

test('复合命令逐段判决取最严', () => {
  const ask = evaluate('ls && npm install')
  assert.equal(ask.verdict, 'ask')

  const deny = evaluate('git status && sudo rm -rf /')
  assert.equal(deny.verdict, 'deny')
  assert.equal(deny.code, 'EXEC_PRIVILEGE_DENIED')

  const allow = evaluate('ls | grep src')
  assert.equal(allow.verdict, 'allow')

  const pipeInstall = evaluate('npm run build | tee build.log')
  assert.equal(pipeInstall.verdict, 'ask')
})

test('重定向中的 & 不被当作分段', () => {
  assert.deepEqual(splitSegments('git status 2>&1'), ['git status 2>&1'])
  assert.equal(evaluate('git status 2>&1').verdict, 'allow')
})

test('未知命令一律询问', () => {
  const result = evaluate('my-custom-script --flag')
  assert.equal(result.verdict, 'ask')
  assert.ok(result.risks.includes('unknown'))
})

test('长驻与构建命令的超时分级', () => {
  const dev = evaluate('npm run dev')
  assert.equal(dev.kind, 'daemon')
  assert.equal(dev.timeoutMs, 0)

  const build = evaluate('pytest -q')
  assert.equal(build.kind, 'build')
  assert.equal(build.timeoutMs, TIMEOUT_MS.build)

  const vite = evaluate('vite')
  assert.equal(vite.kind, 'daemon')
})

test('分词保留引号内容并剥离环境变量前缀', () => {
  assert.deepEqual(tokenizeSegment('node -e "console.log(1)"'), ['node', '-e', 'console.log(1)'])
  const result = evaluate('NODE_ENV=production npm run build')
  assert.equal(result.normalized.bin, 'npm')
})

test('空命令被拒绝', () => {
  const result = evaluate('   ')
  assert.equal(result.verdict, 'deny')
  assert.equal(result.code, 'EXEC_INVALID')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { selectTools, TOOL_IDS } from '../electron/runtime/toolPolicy.js'

test('chat 无项目时只暴露读工具，检索与写执行都不可见', () => {
  const result = selectTools({ scenario: 'chat', context: { hasProject: false } })
  assert.deepEqual(result.ids.sort(), ['list_dir', 'read_file'].sort())
  assert.equal(result.visible.length + result.hidden.length, TOOL_IDS.length)

  const hiddenIds = result.hidden.map((item) => item.id)
  assert.ok(hiddenIds.includes('search_code'))
  assert.ok(hiddenIds.includes('symbol_lookup'))
  assert.ok(hiddenIds.includes('write_file'))
  assert.ok(hiddenIds.includes('run_command'))
})

test('项目与索引就绪时检索类工具可见', () => {
  const result = selectTools({
    scenario: 'chat',
    context: { hasProject: true, hasIndex: true },
  })
  const ids = result.ids
  assert.ok(ids.includes('read_file'))
  assert.ok(ids.includes('search_code'))
  assert.ok(ids.includes('symbol_lookup'))
})

test('权限只开启执行时，执行类可见而写入仍隐藏', () => {
  const result = selectTools({
    scenario: 'chat',
    context: { hasProject: true, hasIndex: true },
    permissions: { allowExec: true },
  })
  assert.ok(result.ids.includes('run_command'))
  assert.ok(result.ids.includes('start_process'))
  assert.ok(result.ids.includes('stop_process'))
  assert.ok(!result.ids.includes('write_file'))
  assert.ok(!result.ids.includes('apply_patch'))
})

test('只读场景剔除全部写与执行工具', () => {
  const result = selectTools({
    scenario: 'review',
    context: { hasProject: true, hasIndex: true },
    permissions: { allowWrite: true, allowExec: true },
  })
  assert.ok(!result.ids.includes('write_file'))
  assert.ok(!result.ids.includes('apply_patch'))
  assert.ok(!result.ids.includes('run_command'))
  const hidden = new Map(result.hidden.map((item) => [item.id, item.reason]))
  assert.match(hidden.get('write_file'), /只读场景/)
  assert.match(hidden.get('run_command'), /只读场景/)
})

test('每个可见工具都带原因，场景扩展未接入时不暴露', () => {
  const lab = selectTools({ scenario: 'lab', context: { hasProject: true, hasIndex: true } })
  const reasons = new Map(lab.visible.map((item) => [item.id, item.reason]))
  assert.ok(reasons.size > 0)
  assert.ok(!lab.ids.includes('artifact_emit'))
  assert.match(new Map(lab.hidden.map((item) => [item.id, item.reason])).get('artifact_emit'), /尚未接入/)

  const retro = selectTools({ scenario: 'retro', context: { hasProject: true } })
  assert.ok(!retro.ids.includes('note_write'))
})

/**
 * 单通道事件流：所有运行过程都通过 `run:chunk` 推送，`seq` 全局单调递增。
 * 本模块只负责编号、类型校验与「done 唯一」，不关心事件如何渲染。
 */

export const RUN_EVENT_TYPES = [
  'content',
  'thinking',
  'tool_start',
  'tool_input',
  'tool_end',
  'tool_error',
  'approval_request',
  'approval_resolved',
  'process',
  'step',
  'usage',
  'artifact',
  'done',
  'error',
]

export const DONE_REASONS = ['ok', 'cancelled', 'budget', 'error']

/**
 * @param {{
 *   runId: string,
 *   emit?: (channel: string, payload: Record<string, any>) => void,
 *   channel?: string,
 *   now?: () => number,
 * }} options
 */
export function createEventStream(options = {}) {
  const {
    runId,
    emit = () => {},
    channel = 'run:chunk',
    now = () => Date.now(),
  } = options

  let seq = 0
  let doneEvent = null
  /** @type {Record<string, any>[]} */
  const history = []

  /**
   * 推送一条类型化事件
   * @param {string} type
   * @param {Record<string, any>} [payload]
   */
  function push(type, payload = {}) {
    if (!RUN_EVENT_TYPES.includes(type)) {
      throw new Error(`未知的运行动事件类型：${String(type)}`)
    }
    seq += 1
    const event = { runId, seq, type, at: now(), ...payload }
    history.push(event)
    if (history.length > 500) history.shift()
    emit(channel, event)
    return event
  }

  /**
   * 结束事件：一次运行恰好推送一次，重复调用直接忽略
   * @param {'ok'|'cancelled'|'budget'|'error'} reason
   * @param {Record<string, any>} [payload]
   */
  function done(reason, payload = {}) {
    if (doneEvent) return null
    if (!DONE_REASONS.includes(reason)) {
      throw new Error(`非法的结束原因：${String(reason)}`)
    }
    doneEvent = push('done', { reason, ...payload })
    return doneEvent
  }

  return {
    runId,
    push,
    done,
    /** 已推送事件快照（单测与排障使用） */
    snapshot: () => history.slice(),
    get seq() {
      return seq
    },
    get closed() {
      return Boolean(doneEvent)
    },
  }
}

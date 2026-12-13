// when 谓词六条（fail-closed）——少给不可误放。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createToolGate } from '../lib/tools/gate.js'
import { IM_TOOL } from '../lib/tools/names.js'

const bound = new Set(['s1'])

function gateWith(has = (sid) => bound.has(sid), warns = []) {
  return { gate: createToolGate({ hasSessionChat: has, logWarn: (m) => warns.push(m) }), warns }
}

const agent = (over = {}) => ({
  session: {
    id: 's1',
    header: { agentPreset: 'im-orchestrator', delegationDepth: 0, ...over.header },
    ...over.session,
  },
})

test('im-concise 会话 → 0 个', () => {
  const { gate } = gateWith()
  assert.equal(gate.exposed(agent({ header: { agentPreset: 'im-concise' } })).length, 0)
})

test('未绑定 IM 账号的会话 → 0 个', () => {
  const { gate } = gateWith(() => false)
  assert.equal(gate.exposed(agent()).length, 0)
})

test('orchestrator + 已绑定 → 4 个', () => {
  const { gate } = gateWith()
  assert.deepEqual(gate.exposed(agent()), [IM_TOOL.send, IM_TOOL.ask, IM_TOOL.approve, IM_TOOL.read])
})

test('im-worker 与 im-orchestrator 同权', () => {
  const { gate } = gateWith()
  assert.equal(gate.exposed(agent({ header: { agentPreset: 'im-worker' } })).length, 4)
})

test('子代理（delegationDepth>0）→ 只见 im_channel_read', () => {
  const { gate } = gateWith()
  assert.deepEqual(gate.exposed(agent({ header: { delegationDepth: 2 } })), [IM_TOOL.read])
})

test('agent===undefined → 0 个（与 browser-cdp 的 return true 相反）', () => {
  const { gate } = gateWith()
  assert.equal(gate.allows(undefined, IM_TOOL.read), false)
  assert.equal(gate.allows(null, IM_TOOL.read), false)
})

test('谓词抛错 → fail-closed 且首错只 warn 一次', () => {
  const warns = []
  const { gate } = gateWith(() => {
    throw new Error('boom')
  }, warns)
  assert.equal(gate.exposed(agent()).length, 0)
  assert.equal(gate.exposed(agent()).length, 0)
  assert.equal(warns.length, 1)
})

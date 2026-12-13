// im_approve：approved / denied / timeout / 非发起者点按被丢弃 / timeoutMs 钳制。
import test from 'node:test'
import assert from 'node:assert/strict'
import { InteractionBroker } from '../lib/engine/interactions.js'
import { InteractionTools } from '../lib/tools/interact.js'

const chat = { accountId: 'a1', address: { channel: 'telegram', kind: 'dm', chatId: 'c1' }, userId: 'u1' }
const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

function makeBroker() {
  return new InteractionBroker({
    resolveChat: (sid) => (sid === 's1' ? chat : undefined),
    getAdapter: () => ({
      id: 'telegram',
      label: 'Telegram',
      caps: { nativeChoices: false },
      async reply() {
        return { uncertain: false }
      },
    }),
    timeoutMs: 60,
    logWarn: () => {},
  })
}

test('批准：回复 1 → outcome=approved，byUserId=发起者', async () => {
  const broker = makeBroker()
  const pending = broker.approveInChat(chat, { toolName: 'bash', reason: '写文件' }, { timeoutMs: 2000 })
  await tick()
  assert.equal(broker.consumeInbound('a1', chat.address, 'u1', '1'), true)
  const result = await pending
  assert.equal(result.outcome, 'approved')
  assert.equal(result.byUserId, 'u1')
})

test('拒绝：回复 2 → outcome=denied', async () => {
  const broker = makeBroker()
  const pending = broker.approveInChat(chat, { toolName: 'bash' }, { timeoutMs: 2000 })
  await tick()
  assert.equal(broker.consumeInbound('a1', chat.address, 'u1', '2'), true)
  const result = await pending
  assert.equal(result.outcome, 'denied')
  assert.equal(result.byUserId, undefined)
})

test('超时 → outcome=timeout，不抛', async () => {
  const broker = makeBroker()
  const result = await broker.approveInChat(chat, { toolName: 'bash' }, { timeoutMs: 30 })
  assert.equal(result.outcome, 'timeout')
})

test('非发起者点按被丢弃：u2 无效，u1 仍可批准', async () => {
  const broker = makeBroker()
  const pending = broker.approveInChat(chat, { toolName: 'bash' }, { timeoutMs: 2000 })
  await tick()
  assert.equal(broker.consumeInbound('a1', chat.address, 'u2', '1'), false)
  const early = await Promise.race([pending, tick().then(() => 'pending')])
  assert.equal(early, 'pending', '非发起者回包不得终结裁决')
  assert.equal(broker.consumeInbound('a1', chat.address, 'u1', '1'), true)
  assert.equal((await pending).outcome, 'approved')
})

test('timeoutMs 钳制到 300000（999999 与 -1）', async () => {
  const seen = []
  const tools = new InteractionTools({
    resolveChat: () => chat,
    approveInChat: async (_chat, _request, opts) => {
      seen.push(opts.timeoutMs)
      return { outcome: 'timeout', elapsedMs: 1 }
    },
    logInfo: () => {},
  })
  await tools.approve('s1', { messageId: 'attention:a1', toolName: 'bash', timeoutMs: 999999 }, undefined)
  await tools.approve('s1', { messageId: 'attention:a2', toolName: 'bash', timeoutMs: -1 }, undefined)
  assert.deepEqual(seen, [300000, 300000])
})

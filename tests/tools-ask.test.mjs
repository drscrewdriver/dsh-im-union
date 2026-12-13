// im_ask：用户答 / 超时 / 拒绝 / 并发同 id 只问一次 / timeoutMs 钳制。
import test from 'node:test'
import assert from 'node:assert/strict'
import { InteractionBroker } from '../lib/engine/interactions.js'
import { InteractionTools } from '../lib/tools/interact.js'

const chat = { accountId: 'a1', address: { channel: 'telegram', kind: 'dm', chatId: 'c1' }, userId: 'u1' }
const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

function makeAdapter() {
  const calls = { reply: 0 }
  return {
    id: 'telegram',
    label: 'Telegram',
    caps: { nativeChoices: false },
    calls,
    async reply() {
      calls.reply += 1
      return { uncertain: false }
    },
  }
}

function makeBroker(adapter) {
  return new InteractionBroker({
    resolveChat: (sid) => (sid === 's1' ? chat : undefined),
    getAdapter: () => adapter,
    timeoutMs: 60,
    logWarn: () => {},
  })
}

test('用户回答：只认发起者，返回 source=user 与选项文本', async () => {
  const broker = makeBroker(makeAdapter())
  const pending = broker.askInChat(chat, { id: 'attention:q1', question: '选一个', options: ['允许', '拒绝'] }, { timeoutMs: 2000 })
  await tick()
  assert.equal(broker.consumeInbound('a1', chat.address, 'u2', '1'), false, '非发起者回包被丢弃')
  assert.equal(broker.consumeInbound('a1', chat.address, 'u1', '2'), true)
  const result = await pending
  assert.equal(result.source, 'user')
  assert.equal(result.answer, '拒绝')
})

test('超时：返回 source=timeout，不抛不挂死', async () => {
  const broker = makeBroker(makeAdapter())
  const started = Date.now()
  const result = await broker.askInChat(chat, { id: 'attention:q2', question: '还在吗' }, { timeoutMs: 30 })
  assert.equal(result.source, 'timeout')
  assert.equal(result.answer, '')
  assert.ok(Date.now() - started >= 20)
})

test('无适配器 → source=denied（fail-closed）', async () => {
  const broker = new InteractionBroker({
    resolveChat: () => chat,
    getAdapter: () => undefined,
    timeoutMs: 60,
    logWarn: () => {},
  })
  const result = await broker.askInChat(chat, { id: 'attention:q3', question: 'hi' }, { timeoutMs: 30 })
  assert.equal(result.source, 'denied')
})

test('并发同 messageId 只发一次问', async () => {
  let calls = 0
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const tools = new InteractionTools({
    resolveChat: () => chat,
    askInChat: async () => {
      calls += 1
      await gate
      return { answer: 'ok', source: 'user', elapsedMs: 1 }
    },
    logInfo: () => {},
  })
  const first = tools.ask('s1', { messageId: 'attention:q4', question: 'hi' }, undefined)
  const second = tools.ask('s1', { messageId: 'attention:q4', question: 'hi' }, undefined)
  await tick()
  assert.equal(calls, 1)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.answer, 'ok')
  assert.equal(b.answer, 'ok')
})

test('timeoutMs 钳制到 300000（999999 与 -1 同一条断言）', async () => {
  const seen = []
  const tools = new InteractionTools({
    resolveChat: () => chat,
    askInChat: async (_chat, _item, opts) => {
      seen.push(opts.timeoutMs)
      return { answer: '', source: 'timeout', elapsedMs: 1 }
    },
    logInfo: () => {},
  })
  await tools.ask('s1', { messageId: 'attention:q5', question: 'a', timeoutMs: 999999 }, undefined)
  await tools.ask('s1', { messageId: 'attention:q6', question: 'b', timeoutMs: -1 }, undefined)
  assert.deepEqual(seen, [300000, 300000])
})

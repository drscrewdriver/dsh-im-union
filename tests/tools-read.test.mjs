// im_channel_read：三态 + external 标记 + 零出站。
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerImTools } from '../lib/tools/index.js'

const chat = { accountId: 'a1', address: { channel: 'telegram', kind: 'dm', chatId: 'c1' }, userId: 'u1' }
const agent = { session: { id: 's1', header: { agentPreset: 'im-orchestrator' } } }

function setup() {
  const calls = { reply: 0, sendFile: 0, setTyping: 0 }
  const adapter = {
    id: 'telegram',
    label: 'Telegram',
    caps: { nativeChoices: false, fileOut: true, typing: true },
    calls,
    async reply() { calls.reply += 1; return { uncertain: false } },
    async sendFile() { calls.sendFile += 1; return { uncertain: false } },
    async setTyping() { calls.setTyping += 1 },
  }
  const service = {
    calls: [],
    register(def, opts) {
      service.calls.push(def)
      return () => {}
    },
  }
  const result = registerImTools(
    { get: (name) => (name === 'tools' ? service : undefined) },
    {
      resolveChat: (sid) => (sid === 's1' ? chat : undefined),
      getAdapter: () => adapter,
      logInfo: () => {},
      logWarn: () => {},
    },
  )
  const defs = new Map(service.calls.map((def) => [def.name, def]))
  return { calls, defs, ring: result.inboundRing }
}

test('有数据：按绑定线程取尾部，每条 external:true', async () => {
  const { defs, ring } = setup()
  for (let i = 1; i <= 3; i += 1) ring.push('im:union:telegram:dm:c1', { userId: 'u' + i, text: 'm' + i })
  const result = await defs.get('im_channel_read').execute({ limit: 2 }, { agent })
  assert.equal(result.ok, true)
  assert.equal(result.external, true)
  assert.equal(result.messages.length, 2)
  assert.equal(result.truncated, true)
  for (const message of result.messages) {
    assert.equal(message.external, true)
    assert.ok(message.seq > 0)
  }
})

test('空线程 → 空数组 + truncated:false', async () => {
  const { defs } = setup()
  const result = await defs.get('im_channel_read').execute({}, { agent })
  assert.deepEqual(result.messages, [])
  assert.equal(result.truncated, false)
})

test('beforeSeq 分页 + limit>50 钳制', async () => {
  const { defs, ring } = setup()
  const key = 'im:union:telegram:dm:c1'
  for (let i = 1; i <= 5; i += 1) ring.push(key, { userId: 'u1', text: 'm' + i })
  const all = await defs.get('im_channel_read').execute({ limit: 99 }, { agent })
  assert.equal(all.messages.length, 5)
  const cursor = all.messages[2].seq
  const page = await defs.get('im_channel_read').execute({ beforeSeq: cursor }, { agent })
  assert.deepEqual(page.messages.map((m) => m.text), ['m1', 'm2'])
})

test('零出站：读取前后 reply/sendFile/setTyping 均为 0', async () => {
  const { calls, defs, ring } = setup()
  ring.push('im:union:telegram:dm:c1', { userId: 'u1', text: 'm1' })
  await defs.get('im_channel_read').execute({}, { agent })
  assert.equal(calls.reply, 0)
  assert.equal(calls.sendFile, 0)
  assert.equal(calls.setTyping, 0)
})

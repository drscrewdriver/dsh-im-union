// im_send 契约：描述 / purpose 四值 / 跨账号拒绝 / 不判定 / 能力缺席降级。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerImTools } from '../lib/tools/index.js'
import { PURPOSE_VALUES } from '../lib/tools/names.js'

const chat = { accountId: 'a1', address: { channel: 'telegram', kind: 'dm', chatId: 'c1' }, userId: 'u1' }
const agent = { session: { id: 's1', header: { agentPreset: 'im-orchestrator' } } }

function setup(adapterOver = {}) {
  const calls = { reply: 0, sendFile: 0 }
  const adapter = {
    id: 'telegram',
    label: 'Telegram',
    caps: { nativeChoices: false, fileOut: true },
    calls,
    async reply() {
      calls.reply += 1
      return { uncertain: false, platformMessageId: 'p' }
    },
    async sendFile() {
      calls.sendFile += 1
      return { uncertain: false, platformMessageId: 'f' }
    },
    ...adapterOver,
  }
  const service = {
    calls: [],
    register(def, opts) {
      service.calls.push({ def, opts })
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
  const defs = new Map(service.calls.map(({ def }) => [def.name, def]))
  return { adapter, calls, defs, result }
}

test('描述写明「只投递不判定 / relay 并入 / uncertain 不自动重发」，purpose 四值', () => {
  const { defs } = setup()
  const send = defs.get('im_send')
  assert.match(send.description, /im_relay_result/)
  assert.match(send.description, /uncertain/)
  assert.match(send.description, /Execution only/)
  assert.deepEqual(send.parameters.properties.purpose.enum, [...PURPOSE_VALUES])
})

test('四个 purpose 各投递一次', async () => {
  const { calls, defs } = setup()
  const send = defs.get('im_send')
  const purposes = [
    ['acknowledgement', 'ack:t1'],
    ['answer', 'answer:q1'],
    ['result', 'result:t1'],
    ['attention', 'attention:q2'],
  ]
  for (const [purpose, messageId] of purposes) {
    const result = await send.execute({ purpose, messageId, text: 'x' }, { agent })
    assert.equal(result.ok, true, purpose + ' 应投递成功')
    assert.equal(result.status, 'delivered')
  }
  assert.equal(calls.reply, 4)
})

test('显式 accountId 不等于绑定账号 → E_ACCOUNT_MISMATCH 且零发送', async () => {
  const { calls, defs } = setup()
  const result = await defs.get('im_send').execute(
    { purpose: 'answer', messageId: 'answer:q1', text: 'x', accountId: 'a2' },
    { agent },
  )
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'E_ACCOUNT_MISMATCH')
  assert.equal(calls.reply, 0)
})

test('不判定守卫：outbox 源码不含 ticket/trigger/stage 判定标识符', () => {
  const source = readFileSync(new URL('../src/tools/outbox.ts', import.meta.url), 'utf8')
  assert.ok(!/\bticket\b/i.test(source), 'outbox 不得持工单归属')
  assert.ok(!/\btrigger\b/i.test(source), 'outbox 不得持触发器语义')
  assert.ok(!/\bstage\b/i.test(source), 'outbox 不得做阶段判定')
})

test('渠道缺 sendFile → E_CHANNEL_CAPABILITY，零出站', async () => {
  const { calls, defs } = setup({ sendFile: undefined })
  const result = await defs.get('im_send').execute(
    {
      purpose: 'result',
      messageId: 'result:t1',
      files: [{ name: 'a.txt', data: Buffer.from('x').toString('base64') }],
    },
    { agent },
  )
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'E_CHANNEL_CAPABILITY')
  assert.equal(calls.reply, 0)
  assert.equal(calls.sendFile, 0)
})

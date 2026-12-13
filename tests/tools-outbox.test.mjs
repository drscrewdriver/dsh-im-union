// Outbox 适配层：单一路径 / 在飞+历史幂等 / 回执三态 / uncertain 禁重试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Outbox } from '../lib/tools/outbox.js'
import { DeliveryLog } from '../lib/engine/delivery-log.js'

const chat = { accountId: 'a1', address: { channel: 'telegram', kind: 'dm', chatId: 'c1' }, userId: 'u1' }

function makeLog(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'imu-tool-out-'))
  return new DeliveryLog({ file: join(dir, 'deliveries.json'), ...opts })
}

function makeAdapter(over = {}) {
  const calls = { reply: 0, sendFile: 0 }
  const adapter = {
    id: 'telegram',
    label: 'Telegram',
    caps: { nativeChoices: false, fileOut: true },
    calls,
    async reply() {
      calls.reply += 1
      return { uncertain: false, platformMessageId: 'p1' }
    },
    async sendFile() {
      calls.sendFile += 1
      return { uncertain: false, platformMessageId: 'f1' }
    },
    ...over,
  }
  return adapter
}

function makeOutbox(adapter, deliveryLog) {
  return new Outbox({
    resolveChat: (sid) => (sid === 's1' ? chat : undefined),
    getAdapter: (aid) => (aid === 'a1' ? adapter : undefined),
    ...(deliveryLog !== undefined ? { deliveryLog } : {}),
    logInfo: () => {},
    logWarn: () => {},
  })
}

test('纯文本走 reply 一次；带文件走 sendFile；两者都缺 → E_EMPTY_MESSAGE', async () => {
  const adapter = makeAdapter()
  const outbox = makeOutbox(adapter)
  const sent = await outbox.deliver({ sessionId: 's1', messageId: 'ack:t1', purpose: 'acknowledgement', text: 'hi' })
  assert.equal(sent.ok, true)
  assert.equal(sent.status, 'delivered')
  assert.equal(sent.reused, false)
  assert.equal(sent.platformMessageId, 'p1')
  assert.equal(adapter.calls.reply, 1)

  const fileAdapter = makeAdapter()
  const fileSent = await makeOutbox(fileAdapter).deliver({
    sessionId: 's1',
    messageId: 'result:t1',
    purpose: 'result',
    files: [{ name: 'a.txt', data: Buffer.from('x').toString('base64') }],
  })
  assert.equal(fileSent.ok, true)
  assert.equal(fileAdapter.calls.sendFile, 1)
  assert.equal(fileAdapter.calls.reply, 0)

  const empty = await outbox.deliver({ sessionId: 's1', messageId: 'answer:q1', purpose: 'answer' })
  assert.equal(empty.ok, false)
  assert.equal(empty.error.code, 'E_EMPTY_MESSAGE')
})

test('同一 messageId 并发两次 → 渠道只发 1 次，第二次 reused:true', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const adapter = makeAdapter({
    async reply() {
      adapter.calls.reply += 1
      await gate
      return { uncertain: false, platformMessageId: 'p1' }
    },
  })
  const outbox = makeOutbox(adapter)
  const first = outbox.deliver({ sessionId: 's1', messageId: 'ack:t1', purpose: 'acknowledgement', text: 'hi' })
  const second = outbox.deliver({ sessionId: 's1', messageId: 'ack:t1', purpose: 'acknowledgement', text: 'hi' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(adapter.calls.reply, 1)
  assert.equal(a.reused, false)
  assert.equal(b.reused, true)
  assert.equal(b.status, a.status)
})

test('跨调用重放命中 DeliveryLog.dedupKey，不重发', async () => {
  const adapter = makeAdapter()
  const log = makeLog()
  const outbox = makeOutbox(adapter, log)
  const first = await outbox.deliver({ sessionId: 's1', messageId: 'result:t1', purpose: 'result', text: 'done' })
  assert.equal(first.reused, false)
  const second = await outbox.deliver({ sessionId: 's1', messageId: 'result:t1', purpose: 'result', text: 'done again' })
  assert.equal(second.reused, true)
  assert.equal(second.status, 'delivered')
  assert.equal(adapter.calls.reply, 1)
})

test('回执三态直出；uncertain 不进重试队列、attempts 不递增', async () => {
  const delivered = await makeOutbox(makeAdapter()).deliver({
    sessionId: 's1', messageId: 'ack:t1', purpose: 'acknowledgement', text: 'a',
  })
  assert.equal(delivered.status, 'delivered')

  const uncertainAdapter = makeAdapter({ async reply() { return { uncertain: true } } })
  const log = makeLog()
  const uncertain = await makeOutbox(uncertainAdapter, log).deliver({
    sessionId: 's1', messageId: 'ack:t2', purpose: 'acknowledgement', text: 'b',
  })
  assert.equal(uncertain.status, 'uncertain')
  const row = log.recent(1)[0]
  assert.equal(row.status, 'uncertain')
  assert.equal(row.attempts, 1)
  assert.equal(log.retryable().length, 0, 'uncertain 绝不进补发队列（D7）')

  const failedAdapter = makeAdapter({ async reply() { throw new Error('network reset') } })
  const failedLog = makeLog()
  const failed = await makeOutbox(failedAdapter, failedLog).deliver({
    sessionId: 's1', messageId: 'ack:t3', purpose: 'acknowledgement', text: 'c',
  })
  assert.equal(failed.status, 'failed')
  assert.equal(failedLog.recent(1)[0].error, 'network')
})

test('byDedupKey：命中最近一条 / 未命中 / 超 TTL 即查不到', () => {
  let now = 1_000
  const log = makeLog({ ttlMs: 100, now: () => now })
  log.append({ direction: 'out', channel: 'telegram', status: 'delivered', summary: 'x', dedupKey: 'ack:t1' })
  assert.equal(log.byDedupKey('ack:t1')?.status, 'delivered')
  assert.equal(log.byDedupKey('ack:none'), undefined)
  // 推进时钟后一次 append 触发 prune：旧行过期，幂等键不再命中。
  now += 10_000
  log.append({ direction: 'out', channel: 'telegram', status: 'delivered', summary: 'y' })
  assert.equal(log.byDedupKey('ack:t1'), undefined)
})

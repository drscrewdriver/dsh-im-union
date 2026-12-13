// 入站环形缓存：上限 / LRU / beforeSeq 分页。
import test from 'node:test'
import assert from 'node:assert/strict'
import { InboundRing } from '../lib/engine/inbound-ring.js'

test('每线程上限 50：只留尾部', () => {
  const ring = new InboundRing({ now: () => 1 })
  for (let i = 1; i <= 60; i += 1) ring.push('t', { userId: 'u1', text: 'm' + i })
  const page = ring.tail('t', 100)
  assert.equal(page.messages.length, 50)
  assert.equal(page.messages[0].text, 'm11')
  assert.equal(page.messages.at(-1).text, 'm60')
  // 环形只保留 50 条：请求 100 条也拿不到更早的（truncated 反映「页内还有更多」，
  // 已被环形淘汰的历史不在可声明范围内）。
  assert.equal(page.truncated, false)
})

test('线程上限 32 + LRU 淘汰最旧线程', () => {
  const ring = new InboundRing()
  for (let i = 0; i < 32; i += 1) ring.push('t' + i, { userId: 'u1', text: 'hello' })
  assert.equal(ring.threadCount(), 32)
  ring.tail('t0', 5) // 触碰 t0 → 最旧变 t1
  ring.push('t32', { userId: 'u1', text: 'new' })
  assert.equal(ring.threadCount(), 32)
  assert.equal(ring.tail('t1', 5).messages.length, 0, '最久未用线程被淘汰')
  assert.equal(ring.tail('t0', 5).messages.length, 1)
})

test('beforeSeq 向前分页 + truncated', () => {
  const ring = new InboundRing()
  for (let i = 1; i <= 5; i += 1) ring.push('t', { userId: 'u1', text: 'm' + i })
  const all = ring.tail('t', 10)
  assert.equal(all.truncated, false)
  const cursor = all.messages[2].seq
  const page = ring.tail('t', 10, cursor)
  assert.deepEqual(page.messages.map((m) => m.text), ['m1', 'm2'])
  assert.equal(page.truncated, false)
  const clamp = ring.tail('t', 1)
  assert.equal(clamp.messages.length, 1)
  assert.equal(clamp.truncated, true)
})

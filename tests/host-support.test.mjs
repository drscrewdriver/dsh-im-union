// 宿主 tools 面探测：register 形参表（默认值形参仍是第二参）/ include 断代互斥 / 缺面恒 false。
// 回归口径：把 include 判断删掉、或退回只看 .length，0.2.2 线会被误判成无收窄能力。
import test from 'node:test'
import assert from 'node:assert/strict'
import { hostScopedRegistries, hostSupportsWhen } from '../lib/tools/host-support.js'

test('hostSupportsWhen：0.2.2 线第二参带默认值时 .length 仍是 1，必须靠形参表判出 when', () => {
  const zero22 = { register: function register(definition, options = {}) {} }
  assert.equal(zero22.register.length, 1)
  assert.equal(hostSupportsWhen(zero22), true)

  const zero21 = { register: function register(definition) {} }
  assert.equal(hostSupportsWhen(zero21), false)

  const shorthand = { register(definition, options = {}) {} }
  assert.equal(hostSupportsWhen(shorthand), true)

  const arrowBody = { register: (def) => def.x(1, 2) }
  assert.equal(hostSupportsWhen(arrowBody), false)
})

test('hostSupportsWhen：include 在场即 0.2.3-alpha.3+ 断代，when 面恒 false；缺 register 也 false', () => {
  assert.equal(hostSupportsWhen({ register: function register(definition, options = {}) {}, include: () => () => {} }), false)
  assert.equal(hostSupportsWhen({ include: () => () => {} }), false)
  assert.equal(hostSupportsWhen(undefined), false)
  assert.equal(hostSupportsWhen({}), false)
})

test('hostScopedRegistries：只有 register + include 同时在位才算支持逐 agent 收窄', () => {
  assert.equal(hostScopedRegistries({ register() {}, include: () => () => {} }), true)
  assert.equal(hostScopedRegistries({ register() {} }), false)
  assert.equal(hostScopedRegistries(null), false)
})

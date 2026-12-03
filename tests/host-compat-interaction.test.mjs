// 交互接管面：订阅形态守卫 + waterfall 端到端（真 cordis，不用替身）。
//
// 这组用例存在的理由是一个真实事故（issue #3）：attachInteraction 曾把 `{}` 当
// listener 传给 ctx.on（探测"4 参形态"），cordis 注册阶段不校验 callable 于是照常
// 入表并 prepend 到链首，派发时才炸 —— ask_user_question / 审批因此 100% 失败，
// 网页面板整条链路消失，而当时 781 例测试全绿（没有一处用真 cordis 跑 waterfall）。
//
// 门禁纪律：本文件任何一条红了都不许发版；T-regression-guard 红了说明 cordis 改了
// 注册期校验，需重新审视上面的假设，而不是把它删掉。
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { attachInteraction, subscribeEvent } from '../lib/host-compat/interaction.js'

/** 记录 ctx.on 实参的替身，用于断言"传给总线的 listener 一律是函数"。 */
function recordingCtx() {
  const calls = []
  const warns = []
  return {
    calls,
    warns,
    on(event, ...rest) {
      calls.push({ event, rest })
      return () => {}
    },
    logger: () => ({ warn: (m) => warns.push(String(m)) }),
  }
}

test('T-listeners-are-functions：attachInteraction 传给 ctx.on 的 listener 全是函数', () => {
  const ctx = recordingCtx()
  attachInteraction(ctx, {
    onApproval: async () => 'allowed-once',
    onQuestion: async (_request, next) => next(),
  })
  assert.ok(ctx.calls.length >= 2, '两条事件都应被订阅')
  for (const call of ctx.calls) {
    const [listener, options] = call.rest
    assert.equal(typeof listener, 'function', `${call.event} 的 listener 必须是函数，实际 ${typeof listener}`)
    // 旧实现会把 handler 误当 options 塞进去（options 变成函数），这也是缺陷信号。
    assert.equal(typeof options, 'object', `${call.event} 的 options 必须是对象`)
    assert.notEqual(options, null)
  }
})

test('T-waterfall-delegates：观察者形态下 waterfall 原样返回下游答案（面板不被吞）', async () => {
  const ctx = new Context()
  const detach = attachInteraction(ctx, {
    // 观察者：发完 IM 卡片后无条件交出控制权。
    onQuestion: async (_request, next) => next(),
  })
  try {
    const value = await ctx.waterfall(
      'user-questions/request',
      { questions: [{ id: 'q1', question: '继续吗？' }] },
      async () => ({ answers: [{ id: 'q1', selected: ['继续'] }] }),
    )
    assert.deepEqual(value, { answers: [{ id: 'q1', selected: ['继续'] }] })
  } finally {
    detach()
  }
})

test('T-waterfall-claim：审批仍可接管（返回值即 outcome）', async () => {
  const ctx = new Context()
  const detach = attachInteraction(ctx, {
    onApproval: async () => 'rejected',
  })
  try {
    const value = await ctx.waterfall('approval/request', { toolName: 'shell' }, async () => 'allowed-once')
    assert.equal(value, 'rejected')
  } finally {
    detach()
  }
})

test('T-next-missing：next 缺位时不合成空答案（只 warn + 返回 undefined）', async () => {
  const warns = []
  const captured = []
  const ctx = {
    on(event, listener) {
      captured.push({ event, listener })
      return () => {}
    },
    logger: () => ({ warn: (m) => warns.push(String(m)) }),
  }
  attachInteraction(ctx, {
    // 就算处理器自己会合成答案，缺 next 时也绝不允许它被调用成 claim。
    onQuestion: async () => ({ answers: [] }),
  })
  const listener = captured.find((c) => c.event === 'user-questions/request')?.listener
  assert.equal(typeof listener, 'function')
  const out = await listener({ questions: [] }, undefined)
  assert.equal(out, undefined, '不得返回空答案批次 —— 那是替用户假答')
  assert.ok(
    warns.some((m) => m.includes('不合成答案')),
    `应有一条"不合成答案"的 warn，实际 ${JSON.stringify(warns)}`,
  )
})

test('T-subscribe-guard：非函数 handler 被拦下并 warn，不落到 ctx.on', () => {
  const ctx = recordingCtx()
  const dispose = subscribeEvent(ctx, 'user-questions/request', undefined)
  assert.equal(typeof dispose, 'function')
  assert.equal(ctx.calls.length, 0, '非函数 listener 绝不能进总线')
  assert.ok(ctx.warns.some((m) => m.includes('listener 不是函数')), `应有一条 warn，实际 ${JSON.stringify(ctx.warns)}`)
})

test('T-subscribe-throws：ctx.on 抛错时退化为 noop + warn，不炸插件 apply', () => {
  const warns = []
  const ctx = {
    on() {
      throw new Error('INACTIVE_EFFECT')
    },
    logger: () => ({ warn: (m) => warns.push(String(m)) }),
  }
  const dispose = subscribeEvent(ctx, 'approval/request', async () => 'cancelled', { global: true })
  assert.equal(typeof dispose, 'function')
  assert.ok(warns.some((m) => m.includes('事件订阅失败')), `应有一条 warn，实际 ${JSON.stringify(warns)}`)
})

// 反例守卫：锁死"坏 listener 会被本测试体系抓到"这一事实。
// 若哪天 cordis 改成注册期就校验 callable，本用例会红 —— 那是好事，会提醒我们
// 更新上面 T-listeners-are-functions 的注释，而不是让它悄悄失效。
//
// 注意报错文本随 cordis 版本不同（4.0.4 `hook.callback.bind is not a function`
// 走 dispatch 的 bind；4.1.0 `Function.prototype.apply was called on #<Object>`
// 走 Reflect.apply），所以这里只断言"抛出 TypeError"，不钉死文本。
test('T-regression-guard：{} 当 listener 在派发时必定抛错（防止测试退化成永绿）', async () => {
  const ctx = new Context()
  ctx.on('user-questions/request', {})
  let caught
  try {
    await ctx.waterfall('user-questions/request', { questions: [] }, async () => 'builtin')
  } catch (error) {
    caught = error
  }
  assert.ok(caught !== undefined, '坏 listener 必须在派发时炸；没炸说明守卫已失效，需重新审视本文件')
  assert.ok(caught instanceof TypeError, `应为 TypeError，实际 ${caught?.constructor?.name}: ${caught?.message}`)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectSettingsGeneration,
  installSettingsSectionCompat,
  volatileField,
  isLiveValue,
  unwrapLive,
  settingsNamespaceCompat,
} from '../lib/host-compat/settings-compat.js'
import { detectCapabilities, optionalService } from '../lib/host-compat/services.js'
import { messageSourceFor } from '../lib/host-compat/session-source.js'
import { readFileBytes } from '../lib/host-compat/fs-api.js'
import { subscribeEvent } from '../lib/host-compat/interaction.js'

const fakeLogger = () => ({ debug() {}, info() {}, warn() {}, error() {} })

test('设置面代际：gen2 优先 ctx.settings.installSection', () => {
  const ctx = { logger: fakeLogger, settings: { installSection() {} } }
  assert.equal(detectSettingsGeneration(ctx), 'gen2')
})

test('设置面代际：gen1 = 宿主模块级 installSettingsSection', () => {
  const ctx = { logger: fakeLogger }
  assert.equal(detectSettingsGeneration(ctx, { installSettingsSection() {} }), 'gen1')
})

test('设置面代际：两者皆无 = gen3（volatile 声明式）', () => {
  const ctx = { logger: fakeLogger }
  assert.equal(detectSettingsGeneration(ctx, {}), 'gen3')
})

test('installSettingsSectionCompat：gen3 到达即抛（分派错误不静默）', () => {
  const ctx = { logger: fakeLogger }
  assert.throws(() => installSettingsSectionCompat(ctx, 'ns', {}, {}, {}), /分派错误/)
})

test('installSettingsSectionCompat：gen2 走 ctx.settings.installSection', () => {
  let called = 0
  const ctx = { logger: fakeLogger, settings: { installSection: () => void called++ } }
  installSettingsSectionCompat(ctx, 'ns', {}, {}, {})
  assert.equal(called, 1)
})

test('volatileField：无 .volatile() 的旧 schemastery 原样返回', () => {
  const old = { type: 'string' }
  assert.equal(volatileField(old), old)
  let marked = false
  const neu = { type: 'string', volatile() { marked = true; return this } }
  volatileField(neu)
  assert.equal(marked, true)
})

test('isLiveValue/unwrapLive：volatile 稳定引用取快照', () => {
  assert.equal(isLiveValue({ get: () => 7 }), true)
  assert.equal(isLiveValue(7), false)
  assert.equal(unwrapLive({ get: () => 'x' }), 'x')
  assert.equal(unwrapLive('x'), 'x')
})

test('settingsNamespaceCompat：无助手时裸字符串透传', () => {
  assert.equal(settingsNamespaceCompat('im-union', {}), 'im-union')
  assert.equal(settingsNamespaceCompat('im-union', { settingsNamespace: (v) => `ns:${v}` }), 'ns:im-union')
})

test('optionalService：ctx.get 抛错归一 undefined（未注册服务禁直读）', () => {
  const ctx = { logger: fakeLogger, get: () => { throw new Error('not registered') } }
  assert.equal(optionalService(ctx, 'anything'), undefined)
  const ctx2 = { logger: fakeLogger, get: (n) => (n === 'webServer' ? { register() {} } : undefined) }
  assert.deepEqual(Object.keys(optionalService(ctx2, 'webServer')), ['register'])
})

test('detectCapabilities：一次求值冻结并按 ctx 缓存', () => {
  const ctx = {
    logger: fakeLogger,
    get: (name) => {
      if (name === 'connection') return { requestRejection: () => undefined }
      if (name === 'credentials') return { set: () => {}, resolve: () => {} }
      if (name === 'agents') return { create: () => {} }
      if (name === 'sessionController') return { prompt: () => {} }
      return undefined
    },
  }
  const first = detectCapabilities(ctx)
  assert.equal(detectCapabilities(ctx), first, '同一 ctx 必须命中缓存')
  assert.equal(first.sessionBackend, 'native')
  assert.equal(first.hasRequestRejection, true)
  assert.notEqual(first.credentials, undefined)
  assert.equal(Object.isFrozen(first), true)
})

test('messageSourceFor：gen3 用生产者自有署名，老线旧形制', () => {
  assert.deepEqual(messageSourceFor({ settingsGeneration: 'gen3' }), { kind: 'plugin:dsh-im-union' })
  assert.deepEqual(messageSourceFor({ settingsGeneration: 'gen2' }), { kind: 'plugin', plugin: 'dsh-im-union' })
})

test('readFileBytes：readBytes 优先、readAll 回退、双缺显式降级', async () => {
  assert.deepEqual(await readFileBytes({ readBytes: () => new Uint8Array([1]) }, 'p'), new Uint8Array([1]))
  assert.deepEqual(await readFileBytes({ readAll: () => 'hi' }, 'p'), new TextEncoder().encode('hi'))
  await assert.rejects(() => readFileBytes({}, 'p'), /UnsupportedError|缺少/)
})

// ---- ask_user_question apply 异常回归（im-union-ask-apply-fix）----
// 宿主形态 ctx.on(name, listener, options?)：把任意 listener 用 reflect.bind 的
// Proxy 包一层（模拟 events.ts:305 + reflect.ts:448），并记录实际注册进事件表的
// listener，供契约断言。
const makeHostCtx = () => {
  const registered = []
  const ctx = {
    logger: fakeLogger,
    on(name, listener, options) {
      // reflect.bind 对任意入参都包成 Proxy（对象是合法 target，不抛错）——
      // 正是这个特性让旧的 4 参探测把 {} 当 listener 时“误成功”。
      const bound = new Proxy(listener, { apply() { throw new Error('unused') } })
      registered.push({ name, listener, bound, options })
      return () => undefined
    },
  }
  return { ctx, registered }
}

test('subscribeEvent：注册进事件表的 listener 必为 function（非对象）', () => {
  const { ctx, registered } = makeHostCtx()
  const handler = () => ({ answers: [] })
  subscribeEvent(ctx, 'user-questions/request', handler, { global: true, prepend: true })
  assert.ok(registered.length >= 1, '至少命中一次订阅探测')
  // 首臂应为 3 参主形态：listener 位直接是我们的 handler（函数）
  const first = registered[0]
  assert.equal(first.name, 'user-questions/request')
  assert.equal(typeof first.listener, 'function', 'listener 位必须是函数，不能是 {} 对象')
})

test('subscribeEvent：waterfall 派发不抛 Function.prototype.apply was called on #<Object>', async () => {
  const { ctx, registered } = makeHostCtx()
  const nextResult = { answers: [{ id: 'q1', selected: ['a'] }] }
  let nextCalled = 0
  const handler = (request, next) => {
    // waterfall 接管语义：handler 返回值即 answer；next 透传给宿主回调
    nextCalled += 1
    return { answers: request.questions ? request.questions.map((q) => ({ id: q.id, selected: [] })) : [] }
  }
  subscribeEvent(ctx, 'user-questions/request', handler, { global: true, prepend: true })
  const { listener } = registered[0]
  // 模拟 events.ts waterfall 的 Reflect.apply(callback, thisArg, [request, next])
  const request = { questions: [{ id: 'q1' }] }
  const next = async () => nextResult
  let thrown
  let result
  try {
    result = Reflect.apply(listener, undefined, [request, next])
  } catch (error) {
    thrown = error
  }
  assert.equal(thrown, undefined, `waterfall 派发不应抛错：${thrown && thrown.message}`)
  assert.ok(!(thrown && /Function.prototype.apply was called/.test(thrown.message)))
  assert.equal(nextCalled, 1, 'handler 应被真正调用')
  assert.deepEqual(result, { answers: [{ id: 'q1', selected: [] }] }, 'handler 返回值需透传')
})

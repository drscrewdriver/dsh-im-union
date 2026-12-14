// 三路分派 + 自带 AgentToolRegistry 同形实现（tool-sink.ts）。
//
// 反向验证（每条都能变红）：
// 1) 把 createToolSink 的 canWhen 分支删掉 → "A 路径带 when" 变红；
// 2) 把 canRegistry 判据换成「恒 true」→ "无 include 时不走 registry" 变红；
// 3) 把 set() 的 try/catch 去掉 → "set 抛错不抛回宿主" 变红。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalRegistry, createToolSink } from '../lib/tools/tool-sink.js'

function makeCtx() {
  const effects = []
  const subs = []
  return {
    effects,
    subs,
    effect(fn) {
      effects.push(fn)
    },
    subscribe(event, handler) {
      subs.push({ event, handler })
      return () => {}
    },
  }
}

const namesFor = () => ['im_channel_read']

test('createLocalRegistry：set() 收窄 get/getAll，未知名字抛错（与宿主同文案）', () => {
  const reg = createLocalRegistry()
  reg.register({ name: 'im_send' })
  reg.register({ name: 'im_channel_read' })
  const agent = {}
  reg.set(agent, ['im_channel_read'])
  assert.equal(reg.get('im_send', agent), undefined)
  assert.ok(reg.get('im_channel_read', agent) !== undefined)
  assert.deepEqual(reg.getAll(agent).map((t) => t.name), ['im_channel_read'])
  // 无 scope：全量（include 的静态名单与目录用这个视图）
  assert.equal(reg.getAll().length, 2)
  assert.throws(() => reg.set(agent, ['im_nope']), /cannot add unregistered tool/)
})

test('A 路径：有 when 时 register 传 {when}、不碰注册表', () => {
  const ctx = makeCtx()
  const calls = []
  const tools = { register(tool, opts) { calls.push([tool, opts]); return () => {} } }
  const sink = createToolSink(ctx, tools, true, false, namesFor, { logWarn: () => {} })
  assert.equal(sink.mode, 'when')
  const when = () => true
  sink.register({ name: 'im_send' }, when)
  assert.deepEqual(calls[0][1], { when })
  sink.bind() // 空操作
  assert.equal(ctx.subs.length, 0)
})

test('B 路径：单参 register + include → 只进注册表，bind 挂 include 与 agent/created', () => {
  const ctx = makeCtx()
  const registered = []
  let included
  const tools = {
    register() { throw new Error('B 路径不应直接向宿主注册') },
    include(reg) { included = reg; return () => {} },
  }
  const sink = createToolSink(ctx, tools, false, true, namesFor, { logWarn: () => {} })
  assert.equal(sink.mode, 'registry')
  sink.register({ name: 'im_channel_read' })
  assert.ok(included === undefined, 'bind 之前不得 include')
  sink.bind()
  assert.ok(included !== undefined, 'bind 必须把注册表接进宿主作用域')
  assert.equal(ctx.effects.length, 2, 'include 的 disposer 与事件的 off 都要 effect 释放')
  assert.equal(ctx.subs.length, 1)
  assert.equal(ctx.subs[0].event, 'agent/created')
  // 事件到达 → 该 agent 收窄
  const agent = {}
  ctx.subs[0].handler({ agent })
  assert.deepEqual(included.getAll(agent).map((t) => t.name), ['im_channel_read'])
})

test('B 路径 fail-open：set() 抛错不抛回宿主、只 warn 一次', () => {
  const ctx = makeCtx()
  const warnings = []
  const sink = createToolSink(ctx, { register() {}, include() { return () => {} } }, false, true, namesFor, {
    logWarn: (m) => warnings.push(m),
  })
  sink.register({ name: 'im_channel_read' })
  sink.bind()
  const agent = {}
  ctx.subs[0].handler({ agent })
  // 未登记的名字 → 注册表拒绝；两次都要被兜住，且只 warn 一次。
  assert.doesNotThrow(() => sink.sync(agent, ['im_nope']))
  assert.doesNotThrow(() => sink.sync(agent, ['im_nope']))
  assert.equal(warnings.length, 1, '同一 agent 只 warn 一次')
  assert.match(warnings[0], /fail-open/)
})

test('C 路径：既无 when 也无 include → legacy（单参注册、不收窄、不抛）', () => {
  const ctx = makeCtx()
  const calls = []
  const sink = createToolSink(ctx, { register(tool) { calls.push(tool); return () => {} } }, false, false, namesFor, {
    logWarn: () => {},
  })
  assert.equal(sink.mode, 'legacy')
  sink.register({ name: 'im_send' }, () => false)
  assert.equal(calls.length, 1)
  assert.equal(ctx.subs.length, 0)
})

test('非对象 agent 不进注册表（WeakMap 无从下手，也不抛）', () => {
  const ctx = makeCtx()
  const sink = createToolSink(ctx, { register() {}, include() { return () => {} } }, false, true, namesFor, {
    logWarn: () => {},
  })
  assert.doesNotThrow(() => sink.sync(null, ['x']))
  assert.doesNotThrow(() => sink.sync('not-an-object', ['x']))
})

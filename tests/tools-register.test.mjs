// 注册门控四分支：无 tools 服务 / 无任何收窄能力 / 显式 allowUnscoped / rc.1 形状（include）。
// 反向验证：把「无 when」分支改成全注册 → 第二条必红；
//           把 hostScopedRegistries 判据删掉 → rc.1 形状那条必红（会退回 no-when 0 注册）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerImTools } from '../lib/tools/index.js'
import { IM_TOOL } from '../lib/tools/names.js'

const chat = { accountId: 'a1', address: { channel: 'telegram', kind: 'dm', chatId: 'c1' }, userId: 'u1' }

const baseDeps = (extra = {}) => ({
  resolveChat: (sid) => (sid === 's1' ? chat : undefined),
  getAdapter: () => ({ id: 'telegram', reply: async () => ({ uncertain: false }) }),
  logInfo: () => {},
  logWarn: () => {},
  ...extra,
})

function ctxWith(service) {
  return {
    get: (name) => (name === 'tools' ? service : undefined),
    effect: () => {},
    on: () => () => {},
  }
}

function makeService() {
  const calls = []
  return {
    calls,
    register(def, opts) {
      calls.push([def, opts])
      return () => {}
    },
  }
}

test('无 tools 服务 → 0 注册、不抛', () => {
  const result = registerImTools(ctxWith(undefined), baseDeps())
  assert.equal(result.status, 'absent')
  assert.equal(result.registered, 0)
})

test('有 tools 但无 when 能力（register 单参且无 resolve）→ 0 注册（退化方向朝「不给」）', () => {
  const service = { register(def) { return () => {} } } // length === 1
  const result = registerImTools(ctxWith(service), baseDeps())
  assert.equal(result.status, 'no-when')
  assert.equal(result.registered, 0)
  assert.equal(result.inboundRing, undefined, '0 注册时不得创建入站缓存')
})

test('0.2.2 线真实签名（第二参带默认值 → length 1，且无 include）→ 走 when 路', () => {
  const calls = []
  const service = {
    // 宿主原文：register(definition: ToolDefinition, options: ToolRegistrationOptions = {})
    register(definition, options = {}) {
      calls.push([definition, options])
      return () => {}
    },
  }
  assert.equal(service.register.length, 1, '默认值让 length 恒为 1——判据不能只看 length')
  const result = registerImTools(ctxWith(service), baseDeps())
  assert.equal(result.status, 'registered')
  assert.equal(result.mode, 'when', '0.2.2 线必须走 when 路，否则工具在声明范围内整段消失')
  assert.equal(result.registered, 4)
  assert.equal(calls.length, 4)
  assert.ok(calls.every(([, options]) => typeof options.when === 'function'),
    'when 谓词必须真的传给宿主')
})

test('rc.1 形状（单参 register + include）→ 走 registry 路，registered:4', () => {
  const registered = []
  let included
  const service = {
    // rc.1：register 单参，没有 resolve，但有 include
    register(def) {
      registered.push(def)
      return () => {}
    },
    include(registry) {
      included = registry
      return () => {}
    },
  }
  const result = registerImTools(ctxWith(service), baseDeps())
  assert.equal(result.status, 'registered')
  assert.equal(result.registered, 4)
  assert.equal(result.mode, 'registry', 'rc.1 形状必须走 registry 路')
  assert.deepEqual(result.names, [IM_TOOL.send, IM_TOOL.ask, IM_TOOL.approve, IM_TOOL.read])
  assert.equal(registered.length, 0, 'B 路径不得直接向宿主注册（那样 set 收不回来）')
  assert.ok(included !== undefined, 'bind 必须把注册表接进宿主作用域')
})

test('legacy 形状（单参且无 include）→ no-when 0 注册', () => {
  const registered = []
  const service = {
    register(def) {
      registered.push(def)
      return () => {}
    },
  }
  const result = registerImTools(ctxWith(service), baseDeps())
  assert.equal(result.status, 'no-when')
  assert.equal(result.registered, 0)
  assert.equal(result.mode, undefined, '0 注册不回报 mode')
  assert.equal(registered.length, 0)
})

test('无 when + allowUnscoped:true → 注册 4 个（唯一破例）', () => {
  const calls = []
  const service = {
    register(def) {
      calls.push(def)
      return () => {}
    },
  }
  const result = registerImTools(ctxWith(service), baseDeps({ allowUnscoped: true }))
  assert.equal(result.status, 'registered')
  assert.equal(result.registered, 4)
  assert.deepEqual(result.names, [IM_TOOL.send, IM_TOOL.ask, IM_TOOL.approve, IM_TOOL.read])
  assert.ok(result.inboundRing !== undefined)
  assert.equal(calls.length, 4)
})

test('when 宿主 → 4 个注册且每个带逐工具谓词', () => {
  const service = makeService()
  const result = registerImTools(ctxWith(service), baseDeps())
  assert.equal(result.registered, 4)
  const bound = { session: { id: 's1', header: { agentPreset: 'im-orchestrator' } } }
  const unbound = { session: { id: 'other', header: { agentPreset: 'im-orchestrator' } } }
  const byName = new Map(service.calls.map(([def, opts]) => [def.name, opts]))
  assert.equal(byName.get(IM_TOOL.send).when({ agent: bound }), true)
  assert.equal(byName.get(IM_TOOL.send).when({ agent: unbound }), false)
  assert.equal(byName.get(IM_TOOL.read).when({ agent: unbound }), false)
})

test('inject 逐字未变且不含 tools（硬依赖守卫）', () => {
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  assert.match(source, /export const inject = \['webServer', 'agents', 'agentPresets', 'credentials', 'llm'\]/)
  const line = source.split('\n').find((row) => row.startsWith('export const inject'))
  assert.ok(line !== undefined)
  assert.ok(!line.includes("'tools'"), '把 tools 塞进 inject 会让 16 条老宿主线装载失败')
})

/**
 * 工具注册面的**三路分派**（把「可见性怎么收窄」从注册调用里抽出来）。
 *
 * 宿主在 0.2.3-alpha.3 换掉了注册面（2026-12-14 复核 dsh-v0.3.0-rc.1）：
 *
 *   A: register(def,{when})    >= 0.2.2-alpha.2   宿主逐 agent/逐 step 求值 -> mode=when
 *   B: include(registry)       >= 0.2.3-alpha.3   AgentToolRegistry.set + include -> mode=registry
 *   C: 都没有                   <  0.2.2-alpha.2   无收窄手段（实例级全量）    -> mode=legacy
 *
 * 为什么 A 优先：A 比 B 更细（逐 step 而非逐 agent），过渡型宿主上两者可能同时成立。
 * 为什么不是「没有 when 就叫 legacy」：rc.1 上 `register` 是**单参**、`when` 不存在是正常的，
 * 把它当降级会让本插件的 4 个工具在每个 agent 上常驻——正是这次要修的缺口。
 *
 * 失败方向（与 gate 的 fail-closed 一致，但与 browser-cdp 的 fail-open 相反）：
 * B 路径 `set()` 抛错 -> 该 agent 记「全量可见」并 warn 一次（fail-open 只发生在**装配**层面：
 * 绝不把异常抛回宿主打断插件装载；真正的可见性仍由每次 set 的名单决定）。
 */
import { createRequire } from 'node:module'

/** 宿主 ctx.tools 的最小结构面（结构型：不 import cordis / dsh-tools 值）。 */
export interface SinkTools {
  /** 注册一个定义。rc.1 只接受一个参数；A 路径才接受 options。 */
  register(tool: unknown, options?: unknown): unknown
  /** 把一个注册表并入本作用域（rc.1）。 */
  include?(registry: unknown): () => void
  /** when 的同批判据之一（可缺省）。 */
  resolve?: unknown
}

/** AgentToolRegistry 的最小结构面。 */
export interface ScopedRegistry {
  register(tool: unknown): () => void
  get(name: string, scope?: unknown): unknown
  getAll(scope?: unknown): readonly { name?: string }[]
  set(agent: unknown, names: readonly string[]): void
}

/** sink 需要的宿主上下文（结构型）。 */
export interface SinkCtx {
  effect?: (fn: () => void | Promise<void> | (() => void | Promise<void>), name?: string) => unknown
  /**
   * 事件订阅：**由调用方注入**（本仓用 host-compat 的 `subscribeEvent`）。
   *
   * 不在本文件里直接摸 `ctx.on`：0.2.x 的真实签名是 `on(name, listener, options?)`，
   * 把 `{}` 塞进 listener 位会被宿主包成对象 Proxy 且**不抛错**，waterfall 派发时
   * 才在 `Reflect.apply` 上炸（见 host-compat/interaction.ts:54-62 的事故记录）。
   */
  subscribe?: (event: string, handler: (payload: unknown) => void) => (() => void) | undefined
}

/** 状态行 / 测试用的模式串。 */
export type ToolSinkMode = 'when' | 'registry' | 'legacy'

export interface ToolSink {
  readonly mode: ToolSinkMode
  /** 注册一个工具定义；A 路径带 when，B/C 路径忽略它（收窄由 sync 负责）。 */
  register(tool: unknown, when?: unknown): unknown
  /** B 路径：把内部注册表接进宿主作用域，并挂上 agent/created。其它路径是空操作。 */
  bind(): void
  /** B 路径：设置某个 agent 此刻能看见的工具名。其它路径是空操作。 */
  sync(agent: unknown, names: readonly string[]): void
}

export interface ToolSinkDeps {
  logWarn: (msg: string) => void
}

/**
 * 选一条路径并造出 sink。
 *
 * @param ctx - 宿主上下文（至少能 effect / on）
 * @param tools - ctx.get('tools') 的软读结果
 * @param canWhen - hostSupportsWhen(tools)
 * @param canRegistry - hostScopedRegistries(tools)
 * @param namesFor - 「该 agent 此刻能看见的名字」（不反向依赖 index.ts）
 * @param deps - 告警出口
 * @returns 三路 sink；mode 供状态行与测试使用
 */
export function createToolSink(
  ctx: SinkCtx,
  tools: SinkTools,
  canWhen: boolean,
  canRegistry: boolean,
  namesFor: (agent: unknown) => readonly string[],
  deps: ToolSinkDeps,
): ToolSink {
  if (canWhen) {
    return {
      mode: 'when',
      register: (tool, when) => callRegister(tools, tool, when ? { when } : undefined),
      bind: () => undefined,
      sync: () => undefined,
    }
  }
  // B 路径的两条判据缺一不可：宿主**真的**有 include（否则注册表进不了作用域，
  // 工具会静默消失），且注册表可用。少了前一条就是「装上了但一个工具都没有」。
  const registry = canRegistry && typeof tools.include === 'function' ? loadRegistry() : undefined
  if (registry === undefined) {
    return {
      mode: 'legacy',
      register: (tool) => callRegister(tools, tool, undefined),
      bind: () => undefined,
      sync: () => undefined,
    }
  }
  /** 已被注册表拒绝的 agent：保持全量可见（fail-open），不再重复 warn。 */
  const full = new WeakSet<object>()
  const setOne = (agent: unknown, names: readonly string[]): void => {
    // 注册表用 WeakMap 以 agent 为键，非对象无从下手：直接跳过，绝不在事件里抛。
    if (agent === null || typeof agent !== 'object') return
    if (full.has(agent)) return
    try {
      registry.set(agent, names)
    } catch (error) {
      full.add(agent)
      deps.logWarn(`工具注册表拒绝了某个 agent 的工具集（${(error as Error).message}）——该 agent 保持全量可见（fail-open）`)
    }
  }
  return {
    mode: 'registry',
    // 只进内部注册表：定义一旦直接交给宿主，每个 agent 都会继承它，set() 也就收不回来了。
    register: (tool) => registry.register(tool),
    bind: () => {
      const include = tools.include
      if (typeof include === 'function') {
        // 成员调用：宿主 close over `this`（detach 会抛 layers undefined）。
        const dispose = include.call(tools, registry)
        ctx.effect?.(() => dispose)
      }
      const subscribe = ctx.subscribe
      if (typeof subscribe === 'function') {
        const handler = (payload: unknown): void => {
          const agent = (payload as { agent?: unknown } | undefined)?.agent
          if (agent !== undefined) setOne(agent, namesFor(agent))
        }
        const off = subscribe('agent/created', handler)
        if (typeof off === 'function') ctx.effect?.(() => off)
      }
    },
    sync: (agent, names) => setOne(agent, names),
  }
}

/** Member call, never a detached reference: the host closes over `this`. */
function callRegister(tools: SinkTools, tool: unknown, options: unknown): unknown {
  return (tools.register as (t: unknown, o?: unknown) => unknown).call(tools, tool, options)
}

const PIPELINE_SPECIFIER = '@deepseek-ai/dsh-tools/pipeline'

/**
 * 取注册表：优先用宿主的 AgentToolRegistry，解析不到就用自带同形实现。
 *
 * 解析不到时**不退回实例级**：rc.1 的 `include()` 只要求 `Pick<ToolRegistry,'get'|'getAll'>`，
 * 所以自带一个同形注册表即可，逐 agent 收窄照样成立。从插件目录 `createRequire` 可能解析到
 * 上层 node_modules 的旧副本（0.2.x，无 AgentToolRegistry），若把它当成「宿主不支持」就会
 * 把 4 个工具放回每个 agent——本函数存在的理由就是不让一次脆弱的模块解析决定门控成败。
 */
function loadRegistry(): ScopedRegistry | undefined {
  try {
    const Ctor = resolveAgentToolRegistry()
    if (typeof Ctor === 'function') {
      const reg = new Ctor()
      if (typeof (reg as { set?: unknown }).set === 'function') return reg
    }
  } catch {
    // 解析失败不是错误路径，只是换成自带实现；不 warn（用户无法据此做任何事）。
  }
  return createLocalRegistry()
}

/** 取 AgentToolRegistry 构造器：先按 import.meta.url，再按宿主包根。 */
function resolveAgentToolRegistry(): (new () => ScopedRegistry) | undefined {
  const attempts: (() => unknown)[] = [
    () => createRequire(import.meta.url)(PIPELINE_SPECIFIER),
    () => createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-tools/package.json'))(PIPELINE_SPECIFIER),
  ]
  for (const attempt of attempts) {
    try {
      const mod = attempt() as { AgentToolRegistry?: new () => ScopedRegistry } | undefined
      const Ctor = mod?.AgentToolRegistry
      if (typeof Ctor === 'function') return Ctor
    } catch {
      // try the next resolution route
    }
  }
  return undefined
}

/**
 * 自带的最小注册表：语义对齐宿主 `AgentToolRegistry`（src/agent-tools.ts）——
 * `set(agent, names)` 只接受**已登记**的名字（否则抛错，与宿主同文案），
 * `get/getAll` 按 agent 收窄，无 scope 时给出全部（供 include 的静态名单与目录使用）。
 *
 * @returns 可以直接交给 `ctx.tools.include()` 的注册表
 */
export function createLocalRegistry(): ScopedRegistry {
  const entries: unknown[] = []
  const byName = new Map<string, unknown>()
  const added = new WeakMap<object, ReadonlySet<string>>()
  const nameOf = (tool: unknown): string => String((tool as { name?: unknown })?.name ?? '')
  return {
    register: (tool) => {
      const name = nameOf(tool)
      if (name === '') throw new Error('tool without a name cannot be registered')
      if (byName.has(name)) throw new Error(`tool "${name}" is already registered`)
      entries.push(tool)
      byName.set(name, tool)
      return () => {
        const idx = entries.indexOf(tool)
        if (idx >= 0) entries.splice(idx, 1)
        byName.delete(name)
      }
    },
    get: (name, scope) => {
      if (scope !== undefined && scope !== null
        && (typeof scope === 'object' || typeof scope === 'function')
        && added.get(scope)?.has(name) !== true) return undefined
      return byName.get(name)
    },
    getAll: (scope) => {
      const all = entries as readonly { name?: string }[]
      if (scope === undefined || scope === null) return all
      const names = (typeof scope === 'object' || typeof scope === 'function') ? added.get(scope) : undefined
      return names === undefined ? [] : all.filter((tool) => names.has(String(tool.name)))
    },
    set: (agent, names) => {
      if (agent === null || (typeof agent !== 'object' && typeof agent !== 'function')) {
        throw new Error('cannot add tools to a non-object agent')
      }
      const unknown = names.filter((name) => !byName.has(name))
      if (unknown.length > 0) {
        throw new Error(`cannot add unregistered tool${unknown.length > 1 ? 's' : ''} ${unknown.map((n) => `"${n}"`).join(', ')} to an Agent`)
      }
      added.set(agent, new Set(names))
    },
  }
}

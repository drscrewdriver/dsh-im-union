/**
 * 宿主 tools 面能力探测（when 与 include 都是能力，不是常量）。
 *
 * 注册面在本区间跨了一次断代（dsh-v0.2.2-rc.5 → dsh-v0.3.0-rc.1）：
 *
 *   0.2.2 线   `register(definition, options: ToolRegistrationOptions = {})`，options.when 逐 step 收窄
 *   0.2.3-alpha.3 起  `ToolRegistrationOptions` 整个删除，`register(tool)` 单参，
 *              收窄改由 `include(registry)` + `AgentToolRegistry.set(agent, names)`（rc.1 复核）
 *
 * 判据不能只看 `register.length`：0.2.2 线的第二参带默认值，编译后 `.length` **恒为 1**，
 * 与 0.2.1 线真·单参的 `register(definition)` 无法区分。只用 length 会把 0.2.2 线判成老宿主，
 * 调用方据此「0 注册」——工具在声明范围内整段消失。所以：
 *
 *   1. `include` 在场 → 一定是 0.2.3-alpha.3+（此时 when 已被删除），走 registry 路；
 *   2. 否则读形参表：有第二个形参（哪怕带默认值）→ 0.2.2 线，走 when 路；
 *   3. 只有真·单参（0.2.1 及更早）才是「无收窄能力」。
 *
 * 判不出 = 调用方退化到「0 注册」（与 browser-cdp 的「退化为全注册」相反：
 * 它的工具本该人人可见，本插件的工具只该给编排会话）。
 */
export interface ToolsServiceLike {
  register: (definition: Record<string, unknown>, options?: Record<string, unknown>) => unknown
  include?: (registry: unknown) => () => void
  resolve?: unknown
  restrict?: unknown
  guard?: unknown
  [key: string]: unknown
}

/**
 * @param fn - 宿主的 register 方法
 * @returns 形参表里是否声明了第二个参数
 */
function declaresSecondParameter(fn: (...args: never[]) => unknown): boolean {
  if (fn.length >= 2) return true
  let source = ''
  try {
    source = Function.prototype.toString.call(fn)
  } catch {
    return false
  }
  const open = source.indexOf('(')
  if (open < 0) return false
  // 仅在「函数名/function/(」开头时才信这段形参表：`def => f(a, b)` 的括号在函数体里。
  const head = source.slice(0, open).replace(/\s+/g, '')
  if (head !== '' && head !== 'register' && !/^(?:async)?function[\w$]*$/.test(head)) return false
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, index).includes(',')
    }
  }
  return false
}

/**
 * @param tools - ctx.get('tools') 的软读结果
 * @returns 宿主是否支持 tools.register(def,{when})
 */
export function hostSupportsWhen(tools: unknown): boolean {
  const t = tools as { register?: (...args: never[]) => unknown; include?: unknown } | undefined
  if (t === null || t === undefined || typeof t.register !== 'function') return false
  // 0.2.3-alpha.3+：include 取代了 when，此时第二参不存在。
  if (typeof t.include === 'function') return false
  return declaresSecondParameter(t.register)
}

/**
 * 宿主是否支持 `tools.include(registry)`（0.2.3-alpha.3 起的逐 agent 收窄路径）。
 *
 * 与 {@link hostSupportsWhen} 互斥：0.2.2 线没有 include，rc.1 线 register 是单参。
 * 只有 include 在场时，`AgentToolRegistry` + `set(agent,names)` 才有落点；
 * 否则注册表进不了作用域，工具会静默消失。
 *
 * @param tools - ctx.get('tools') 的软读结果
 * @returns 宿主是否支持 include 式注册表
 */
export function hostScopedRegistries(tools: unknown): boolean {
  const t = tools as { register?: unknown; include?: unknown } | undefined
  if (t === null || t === undefined || typeof t.register !== 'function') return false
  return typeof t.include === 'function'
}

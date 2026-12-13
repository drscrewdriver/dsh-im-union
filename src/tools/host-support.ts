/**
 * 宿主 tools 面能力探测（when 是能力，不是常量）。
 *
 * 本机 dsh-tools@0.2.1-rc.5 的 register(definition) 只有一个形参，when 是
 * 0.2.2+ 线的注册选项。判不出 = 调用方退化到「0 注册」（与 browser-cdp 的
 * 「退化为全注册」相反：它的工具本该人人可见，本插件的工具只该给编排会话）。
 */
export interface ToolsServiceLike {
  register: (definition: Record<string, unknown>, options?: Record<string, unknown>) => unknown
  resolve?: unknown
  restrict?: unknown
  guard?: unknown
  [key: string]: unknown
}

/**
 * @param tools - ctx.get('tools') 的软读结果
 * @returns 宿主是否支持 tools.register(def,{when})
 */
export function hostSupportsWhen(tools: unknown): boolean {
  const t = tools as { register?: (...args: never[]) => unknown; resolve?: unknown } | undefined
  if (t === null || t === undefined || typeof t.register !== 'function') return false
  if (typeof t.resolve === 'function') return true
  return t.register.length >= 2
}

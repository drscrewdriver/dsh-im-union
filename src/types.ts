/**
 * 净室外壳类型：本仓不 import 宿主包类型（编译自足、避免 devDeps 假绿），
 * 这里只声明 dsh-im-union 实际消费的宿主面的最小结构类型。
 * 一切运行时判定走 host-compat 的能力探测，禁止读宿主版本号。
 */

export interface LoggerLike {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export interface SettingsSectionHooks<T> {
  setSource(current: () => T): void
  onChange(): void
  validate?: (value: T) => void
}

/** ctx.settings 的跨代最小面：gen2 有 installSection；gen3 只剩 describe/update/mutate。 */
export interface SettingsServiceLike {
  installSection?: <T>(
    owner: CordisLike,
    namespace: unknown,
    schema: unknown,
    entry: T,
    hooks: SettingsSectionHooks<T>,
  ) => void
  describe?: () => ReadonlyArray<{ ns?: unknown; revision?: number }>
  update?: (namespace: string, patch: object, revision?: number) => Promise<void>
  mutate?: (
    namespace: string,
    ops: readonly { op: 'set'; path: readonly string[]; value: unknown }[],
    revision?: number,
  ) => Promise<void>
}

export interface WebServerLike {
  register(def: {
    kind?: string
    path: string
    handler: (
      req: import('node:http').IncomingMessage,
      res: import('node:http').ServerResponse,
      peer?: unknown,
    ) => void | Promise<void>
    /** 0.2.3-alpha.1+ 路由准入策略；老宿主忽略该字段（仍在 handler 内用 requestRejection）。 */
    auth?: WebAuthPolicy | ((request: { url: URL; method?: string }) => WebAuthPolicy)
  }): unknown | (() => void)
}

export type WebAuthPolicy = 'anonymous' | 'required' | 'deny'

export interface ConnectionLike {
  requestRejection?: (request: { headers: import('node:http').IncomingHttpHeaders }) => 401 | 403 | undefined
  /** 新时代认证入口（与 requestRejection 互斥）：宿主在 WebServer 路由层完成准入后才进 handler。 */
  admit?: unknown
  createSharedFetchHandler?: unknown
}

export interface CredentialsLike {
  set?: (ref: string, secret: string) => unknown | Promise<unknown>
  resolve?: (ref: string) => unknown | Promise<unknown>
  describe?: () => unknown | Promise<unknown>
  unset?: (ref: string) => unknown | Promise<unknown>
}

/**
 * 宿主 `ctx.tools` 的最小结构面（0.2.2 线与 0.2.3+ 线的并集，全部可缺）。
 *
 * 与 `src/tools/host-support.ts` 的同名结构保持一致：
 * - `register(def, {when})` —— 0.2.2 线的逐 step 收窄；
 * - `include(registry)`    —— 0.2.3-alpha.3 起的逐 agent 收窄（rc.1 复核：单参 register）。
 */
export interface ToolsServiceLike {
  register: (definition: Record<string, unknown>, options?: Record<string, unknown>) => unknown
  include?: (registry: unknown) => () => void
  resolve?: unknown
  restrict?: unknown
  guard?: unknown
  [key: string]: unknown
}

/** Cordis 上下文的最小结构面（各代并集，全部可缺）。 */
export interface CordisLike {
  logger(scope?: string): LoggerLike
  get?: (name: string) => unknown
  inject?: (names: string[], callback?: (services: Record<string, unknown>) => unknown) => unknown
  effect?: (fn: () => void | Promise<void> | (() => void | Promise<void>), name?: string) => void
  on?: (
    event: string,
    filter: unknown,
    handler: (...args: any[]) => void | Promise<void>,
    options?: { global?: boolean; prepend?: boolean },
  ) => () => void
  provide?: (name: string, impl: object, options?: object) => void
  settings?: SettingsServiceLike
  [key: string]: unknown
}

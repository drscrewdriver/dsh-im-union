/**
 * 跨版本窄腰·产物文件回传面（T2.4 后半）。
 *
 * 宿主面查实（dsh-repo 工作副本 0.2.x 线，证据=文件:行号）：
 * - 事件源：`deliverables/presented` —— packages/core/session/src/known-event-types.ts:36；
 *   payload 形 packages/fs/tool-present/src/types.ts:5-16
 *   `{turn, callId, files: Array<{path, description?}>}`——给的是**工作区文件系统路径**，
 *   插件必须再读一次字节才能回渠道（宿主不代发文件）；
 * - `tool/result` —— packages/core/session/src/types.ts:353-360
 *   形 `{turn, step, message, error?, meta?}`：**无文件引用字段**（查实为缺位）。
 *   本模块只在 `meta.files` 意外携带同形数组时防御式取用，不臆造宿主字段语义；
 * - 读字节面：`ctx.workspaceFiles` —— packages/api/workspace-files/src/index.ts（Context 声明）；
 *   宿主从未提供 `readAll`（旧代码里的该分支是死分支，已删）。唯一读面：
 *   · DSH 0.4.0-alpha.2+（含 rc.1）：
 *     `scopeOf(sessionId, signal?)` → `{sessionId, roots:[{host:{kind:'local'}|{kind:'exec-host',id}, rootDir}]}`；
 *     `readBytes(scope, { path, hostId? }, { range?: {offset?, length?} }, signal)`，path 必须绝对
 *     （scope-auth.ts assertAbsolutePath）；hostId 仅非本地主机才带。
 *   · DSH 0.1.x–0.4.0-alpha.1：
 *     `readBytes({ sessionId, workspaceRoot }, path, options, signal)`，path 可为工作区相对路径，
 *     旧 `scopeOf`（若在位）返回同样的 `{sessionId, workspaceRoot}`。
 *   rc.1 的 `range.length` 不得超过宿主 `maxBytes`（默认 2 MiB，resolveWindow），所以新线
 *   省略 range 走整文件读（上限 `maxFileBytes` 默认 32 MiB），再由本模块的 20 MiB 上限把关。
 *   两条线都按返回 scope 的形状（是否带 `roots` 数组）分派，不读宿主版本号。
 *
 * 纪律：探测一次冻结（B6）；老线缺位 mode='none' → 调用方走文字降级 + 诊断登记
 * unverified（E1/E5），engine 层禁直接 ctx.get。
 */
import { posix, win32 } from 'node:path'
import type { CordisLike, LoggerLike } from '../types.js'
import type { UnionCapabilities } from './services.js'

export interface DeliverableRef {
  /** 工作区内路径（新线先按授权根绝对化；旧线原样交给宿主按 workspaceRoot 归一）。 */
  path: string
  /** 渠道展示名（basename）。 */
  name: string
  description?: string
}

export interface DeliverableBytes {
  name: string
  data: Uint8Array
  description?: string
}

export interface DeliverablesCompat {
  /** workspace=宿主 workspaceFiles 读面可用；none=该线缺位（回传降级为文字）。 */
  readonly mode: 'workspace' | 'none'
  /** 读产物字节；缺面/读失败回 undefined（永不抛）。 */
  read(sessionId: string, ref: DeliverableRef, workspaceRoot?: string): Promise<DeliverableBytes | undefined>
  /** 诊断快照（登记到 /accounts/check 与 /status 用）。 */
  status(): { name: string; status: 'passed' | 'unverified'; hint?: string }
}

interface WorkspaceFilesLike {
  /** DSH 0.1.7–0.4.0-alpha.1 没有（旧线靠自组 scope）；alpha.2+ 解析会话授权范围。 */
  scopeOf?: (sessionId: string, signal?: AbortSignal) => unknown
  readBytes?: (...args: unknown[]) => unknown
}

/** rc.1 `WorkspaceRootBinding` 的最小结构面。 */
interface WorkspaceRootBindingLike {
  host?: { kind?: unknown; id?: unknown }
  rootDir?: unknown
}

/** rc.1 `WorkspaceFileScope`：以 `roots` 授权绑定数组为判别特征（旧线只有 `workspaceRoot`）。 */
interface NamespacedScopeLike {
  roots: readonly WorkspaceRootBindingLike[]
}

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/

/** 宿主 assertAbsolutePath 认可的三种绝对写法：POSIX / UNC / Windows 盘符。 */
function isAbsoluteHostPath(value: string): boolean {
  return value.startsWith('/') || value.startsWith('\\\\') || WINDOWS_DRIVE.test(value)
}

function isNamespacedScope(scope: unknown): scope is NamespacedScopeLike {
  return scope !== null && typeof scope === 'object' && Array.isArray((scope as { roots?: unknown }).roots)
}

function legacyWorkspaceRoot(scope: unknown): string | undefined {
  if (scope === null || typeof scope !== 'object') return undefined
  const root = (scope as { workspaceRoot?: unknown }).workspaceRoot
  return typeof root === 'string' && root !== '' ? root : undefined
}

/**
 * 把产物路径落成新线要求的绝对路径。已绝对则原样；相对路径按授权根解析
 * （优先本地主机绑定，否则取第一个合法绑定）。根的语法决定解析器：
 * Windows 盘符/UNC 走 win32，POSIX 走 posix；根不是绝对目录时返回 undefined。
 */
function locateInScope(scope: NamespacedScopeLike, refPath: string): { path: string; hostId?: string } | undefined {
  if (isAbsoluteHostPath(refPath)) return { path: refPath }
  const bindings = scope.roots.filter((row): row is WorkspaceRootBindingLike & { rootDir: string } =>
    row !== null && typeof row === 'object' && typeof row.rootDir === 'string' && row.rootDir !== '')
  const binding = bindings.find((row) => row.host?.kind === 'local') ?? bindings[0]
  if (binding === undefined) return undefined
  const rootDir = binding.rootDir
  let absolute: string
  if (WINDOWS_DRIVE.test(rootDir) || rootDir.startsWith('\\\\')) absolute = win32.resolve(rootDir, refPath)
  else if (rootDir.startsWith('/')) absolute = posix.resolve(rootDir, refPath)
  else return undefined
  const execId = binding.host?.kind === 'exec-host' ? binding.host.id : undefined
  return typeof execId === 'string' && execId !== '' ? { path: absolute, hostId: execId } : { path: absolute }
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter((p) => p !== '')
  return parts[parts.length - 1] ?? path
}

/** 从 turn 事件里抽产物引用（present 主源 + tool/result 防御式兼容）。 */
export function extractDeliverables(event: unknown): DeliverableRef[] {
  const e = event as { data?: { files?: unknown; meta?: { files?: unknown } } } | undefined
  const candidates = [e?.data?.files, e?.data?.meta?.files]
  for (const raw of candidates) {
    if (!Array.isArray(raw)) continue
    const refs = raw
      .map((row): DeliverableRef | undefined => {
        if (row === null || typeof row !== 'object') return undefined
        const r = row as Record<string, unknown>
        const path = typeof r.path === 'string' ? r.path : typeof r.file === 'string' ? r.file : undefined
        if (path === undefined) return undefined
        return {
          path,
          name: typeof r.name === 'string' && r.name !== '' ? r.name : basename(path),
          description: typeof r.description === 'string' ? r.description : undefined,
        }
      })
      .filter((row): row is DeliverableRef => row !== undefined)
    if (refs.length > 0) return refs
  }
  return []
}

/** 一次求值冻结产物读面。 */
export function createDeliverablesCompat(ctx: CordisLike, caps: UnionCapabilities): DeliverablesCompat {
  const log: LoggerLike = ctx.logger('dsh-im-union')
  const service = caps.workspaceFiles as WorkspaceFilesLike | undefined
  // readBytes 是唯一读面；scopeOf 只在 alpha.2+ 才有，旧线由调用点用旧 scope 形状兜底。
  const canRead = typeof service?.readBytes === 'function'
  const sizeCap = 20 * 1024 * 1024
  /** 最近一次读取的诊断：成功清空；失败记下原因，status() 如实报 unverified。 */
  let lastFailure: string | undefined
  const fail = (hint: string): undefined => {
    lastFailure = hint
    return undefined
  }

  function decode(value: unknown): Uint8Array | undefined {
    if (value === null || typeof value !== 'object') return undefined
    const data = (value as { data?: unknown }).data
    if (typeof data === 'string') return new Uint8Array(Buffer.from(data, 'base64'))
    if (data instanceof Uint8Array) return data
    if (Array.isArray(data)) return new Uint8Array(data)
    return undefined
  }

  async function readOnce(
    sessionId: string,
    ref: DeliverableRef,
    workspaceRoot: string | undefined,
    signal: AbortSignal,
  ): Promise<Uint8Array | undefined> {
    const readBytes = service?.readBytes
    if (typeof readBytes !== 'function' || service === undefined) return fail('宿主无 workspaceFiles.readBytes 读面')

    let resolvedScope: unknown
    const scopeOf = service.scopeOf
    if (typeof scopeOf === 'function') {
      try {
        resolvedScope = await scopeOf.call(service, sessionId, signal)
      } catch (error) {
        log.warn(`workspaceFiles.scopeOf 失败（${sessionId}）: ${(error as Error).message}`)
        return fail(`workspaceFiles.scopeOf 失败：${(error as Error).message}`)
      }
    }

    if (isNamespacedScope(resolvedScope)) {
      // DSH 0.4.0-alpha.2+：scope 带 roots；readBytes(scope, { path, hostId? }, options, signal)。
      const location = locateInScope(resolvedScope, ref.path)
      if (location === undefined) {
        log.warn(`产物路径无法绝对化（${ref.path}）：会话没有可用的授权工作区根`)
        return fail(`产物路径无法绝对化（${ref.path}）：无可用授权工作区根`)
      }
      try {
        // 不给 range：rc.1 的 range.length 受宿主 maxBytes（默认 2 MiB）限制；整文件读由
        // 宿主 maxFileBytes（默认 32 MiB）封顶，调用方再按 20 MiB 契约拒收。
        const value = await readBytes.call(service, resolvedScope, location, {}, signal)
        const bytes = decode(value)
        if (bytes === undefined) {
          log.warn(`workspaceFiles 返回了无法解码的字节（${ref.path}）`)
          return fail('workspaceFiles.readBytes 返回形态无法解码')
        }
        lastFailure = undefined
        return bytes
      } catch (error) {
        log.warn(`workspaceFiles 读取失败（${ref.path}）: ${(error as Error).message}`)
        return fail(`workspaceFiles.readBytes 失败：${(error as Error).message}`)
      }
    }

    // 旧线（0.1.x–0.4.0-alpha.1）：scope 形 {sessionId, workspaceRoot}，path 可为相对。
    let legacyScope: Record<string, unknown> | undefined
    if (typeof scopeOf === 'function') {
      const legacyRoot = legacyWorkspaceRoot(resolvedScope)
      if (legacyRoot === undefined) {
        // rc.1 查不到会话（或旧线 scopeOf 未解析）时没有授权范围，如实放弃。
        log.warn(`workspaceFiles.scopeOf 未解析到会话工作区（${sessionId}）`)
        return fail(`workspaceFiles.scopeOf 未解析到会话工作区（${sessionId}）`)
      }
      legacyScope = workspaceRoot !== undefined && workspaceRoot !== ''
        ? { sessionId, workspaceRoot }
        : { ...(resolvedScope as Record<string, unknown>), sessionId, workspaceRoot: legacyRoot }
    } else {
      // 0.1.7/0.2.0 没有 scopeOf：沿用旧自组 scope；workspaceRoot 仅此旧路径可作覆盖。
      legacyScope = workspaceRoot !== undefined && workspaceRoot !== '' ? { sessionId, workspaceRoot } : { sessionId }
    }
    try {
      const value = await readBytes.call(service, legacyScope, ref.path, { offset: 0, length: sizeCap }, signal)
      const bytes = decode(value)
      if (bytes === undefined) {
        log.warn(`workspaceFiles 返回了无法解码的字节（${ref.path}）`)
        return fail('workspaceFiles.readBytes 返回形态无法解码')
      }
      lastFailure = undefined
      return bytes
    } catch (error) {
      log.warn(`workspaceFiles 读取失败（${ref.path}）: ${(error as Error).message}`)
      return fail(`workspaceFiles.readBytes 失败：${(error as Error).message}`)
    }
  }

  if (!canRead) {
    return Object.freeze({
      mode: 'none' as const,
      async read(): Promise<DeliverableBytes | undefined> {
        return fail('宿主无 workspaceFiles 读面')
      },
      status: () => ({ name: 'file-out', status: 'unverified' as const, hint: '宿主无 workspaceFiles 读面' }),
    })
  }

  return Object.freeze({
    mode: 'workspace' as const,
    async read(sessionId: string, ref: DeliverableRef, workspaceRoot?: string): Promise<DeliverableBytes | undefined> {
      const bytes = await readOnce(sessionId, ref, workspaceRoot, new AbortController().signal)
      if (bytes === undefined) return undefined
      if (bytes.byteLength > sizeCap) {
        log.warn(`产物超过 20 MiB，未回传：${ref.path}`)
        return fail('产物超过 20 MiB 回传上限，未回传')
      }
      return { name: ref.name, data: bytes, description: ref.description }
    },
    status: () => lastFailure === undefined
      ? { name: 'file-out', status: 'passed' as const, hint: 'workspaceFiles 读面在位' }
      : { name: 'file-out', status: 'unverified' as const, hint: lastFailure },
  })
}

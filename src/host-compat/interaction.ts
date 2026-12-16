/**
 * 跨版本窄腰·事件与交互接管（审批 / 交互提问 / 会话事件流）。
 *
 * 接管姿态（红线）：approval/request 与 user-questions/request 是宿主
 * **waterfall** 事件（@0.2.x 锚点 packages/interaction/user-approval/src/types.ts）：
 * handler **返回值即 outcome/answer**，调 next() 才委派下游（网页 UI）；
 * 因此本层必须把返回值透传给 cordis、把 next 透传给 handler——吞返回值
 * 等于整个接管面假接管（订阅了但永远委派）。以 {global, prepend} 抢在
 * 网页 UI 之前拿到请求。ctx.on 签名代际差异（4 参带 options vs 2 参直挂）
 * 一次探测收敛分派；老线 userQuestions.ask 装饰分支在 P1 落地（见 TODO）。
 */
import type { CordisLike } from '../types.js'

/** 宿主审批四值（字面量对齐 api-catalog ApprovalOutcome）。 */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export interface ApprovalRequest {
  agent?: unknown
  toolName?: string
  callId?: unknown
  reason?: string
  signal?: AbortSignal
  [key: string]: unknown
}

export interface QuestionRequest {
  questions?: Array<{
    id: string
    question?: string
    detail?: string
    header?: string
    multiSelect?: boolean
    options?: Array<{ label: string; description?: string }>
  }>
  agent?: unknown
  signal?: AbortSignal
  /**
   * 宿主强期限（0.3.0-rc.3+）：带 `timeout.id` 的请求由宿主计时，到期宿主取消请求并
   * 以 `ASK_TIMED_OUT` 收尾。本层看不到剩余时间（`watchTimeout` 是 Client 面）。
   */
  timeout?: { id?: string }
  /** 前台可认领等待（timed 形态）；与 `timeout` 互斥（rc.3 起两支只能命中一支）。 */
  wait?: { callId?: string; timed?: boolean }
  [key: string]: unknown
}

export interface QuestionAnswer {
  answers: Array<{ id: string; selected: string[]; custom?: string }>
}

export interface InteractionHandlers {
  /** 返回 outcome 即接管；不调 next 则网页 UI 拿不到。 */
  onApproval?: (request: ApprovalRequest, next: () => Promise<ApprovalOutcome>) => Promise<ApprovalOutcome> | ApprovalOutcome
  onQuestion?: (request: QuestionRequest, next: () => Promise<QuestionAnswer>) => Promise<QuestionAnswer | undefined> | QuestionAnswer | undefined
  onSessionEvent?: (event: unknown) => void
  onAssistantStream?: (chunk: unknown) => void
}

type Unsubscribe = () => void

/** 探测式订阅：当前宿主（0.2.x）真实签名是 `ctx.on(name, listener, options?)`，
 * 因此 **3 参主形态优先**——把 handler 直接放进 listener 位。老宿主的重载
 * 依次回退；早期那版把 `{}` 塞进 listener 位的 4 参探测 (`ctx.on(event, {},
 * handler, options)`) 在 0.2.x 上会被 `reflect.bind` 包成对象 Proxy 且**不抛错**，
 * 探测误判成功、注册进去的 listener 是个对象——waterfall 派发时
 * `Reflect.apply` 即抛 `Function.prototype.apply was called on #<Object>`。
 * 故对每个探测显式声明 listener 位实参，只有该位确为函数时才认作真接管；
 * 非函数形态（legacy 4 参）仅在所有函数形态都抛错后作兜底，杜绝再次假订阅。
 * handler 允许返回值（waterfall 接管语义长在返回值上）。 */
export function subscribeEvent(
  ctx: CordisLike,
  event: string,
  handler: (...args: any[]) => unknown,
  options?: { global?: boolean; prepend?: boolean },
): Unsubscribe {
  if (typeof ctx.on !== 'function') return () => undefined
  const attempts: Array<{ run: () => unknown; listener: unknown }> = [
    // 主形态：ctx.on(event, handler, options) —— listener 位是 handler（函数）
    { run: () => (ctx.on as any)(event, handler, options), listener: handler },
    // 无 options 重载：ctx.on(event, handler)
    { run: () => (ctx.on as any)(event, handler), listener: handler },
    // legacy 4 参回退（某些老宿主第二参是 filter/scope，handler 在第三位）：
    // listener 位（第二参）是对象，不作为确认成功，仅在上面两臂都抛错后兜底。
    { run: () => (ctx.on as any)(event, {}, handler, options), listener: undefined },
  ]
  let lastError: unknown
  let fallbackUnsub: Unsubscribe | undefined
  for (const attempt of attempts) {
    try {
      const ret = attempt.run()
      const unsub: Unsubscribe = typeof ret === 'function' ? (ret as Unsubscribe) : () => undefined
      if (typeof attempt.listener === 'function') {
        // listener 位确为函数 → 真接管，立即返回。
        return unsub
      }
      // 非函数形态：记为兜底，继续尝试；不认作确认成功。
      fallbackUnsub = unsub
    } catch (error) {
      lastError = error
    }
  }
  if (fallbackUnsub) return fallbackUnsub
  ctx.logger('dsh-im-union').warn(`事件订阅失败 ${event}: ${lastError instanceof Error ? lastError.message : String(lastError)}`)
  return () => undefined
}

/** 挂全部交互监听，返回总退订。 */
export function attachInteraction(ctx: CordisLike, handlers: InteractionHandlers): Unsubscribe {
  const disposers: Unsubscribe[] = []
  if (handlers.onApproval) {
    disposers.push(
      subscribeEvent(
        ctx,
        'approval/request',
        // 返回值透传：waterfall 的接管语义就长在返回值上，这里吞一下
        // 下游（网页 UI）就永远拿回请求——接管面变监听面的静默假死。
        (request: ApprovalRequest, next: () => Promise<ApprovalOutcome>) =>
          handlers.onApproval?.(request, typeof next === 'function' ? next : async () => 'unavailable'),
        { global: true, prepend: true },
      ),
    )
  }
  if (handlers.onQuestion) {
    disposers.push(
      subscribeEvent(
        ctx,
        'user-questions/request',
        (request: QuestionRequest, next: () => Promise<QuestionAnswer>) =>
          handlers.onQuestion?.(request, typeof next === 'function' ? next : async () => ({ answers: [] })),
        { global: true, prepend: true },
      ),
    )
  }
  // TODO(P1): legacy userQuestions.ask 装饰分支（0.1.1 线可变 provider 藏在
  // 稳定 service.ask 后，需 Object.defineProperty 包裹接管）。
  if (handlers.onSessionEvent) {
    disposers.push(
      subscribeEvent(ctx, 'session/event', (event: unknown) => handlers.onSessionEvent?.(event), { global: true }),
    )
  }
  if (handlers.onAssistantStream) {
    disposers.push(
      subscribeEvent(ctx, 'agent/assistant-stream', (chunk: unknown) => handlers.onAssistantStream?.(chunk), {
        global: true,
      }),
    )
  }
  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // 退订失败不阻断卸载。
      }
    }
  }
}

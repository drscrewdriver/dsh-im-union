/**
 * 跨版本窄腰·事件与交互接管（审批 / 交互提问 / 会话事件流）。
 *
 * 接管姿态（红线）：approval/request 与 user-questions/request 是宿主
 * **waterfall** 事件（@0.2.x 锚点 packages/interaction/user-approval/src/types.ts）：
 * handler **返回值即 outcome/answer**，调 next() 才委派下游（网页 UI）；
 * 因此本层必须把返回值透传给 cordis、把 next 透传给 handler——吞返回值
 * 等于整个接管面假接管（订阅了但永远委派）。以 {global, prepend} 抢在
 * 网页 UI 之前拿到请求。ctx.on 只有一个真实签名 `on(name, listener, options?)`
 * （4.0.4 / 4.0.5 / 4.1.0 逐字一致，且 `on.length` 恒为 3）；「4 参带 filter」这个
 * 形态在宿主历史上**从未存在**，不许再拿它当兼容分支去探测——探测在 cordis 上从根上
 * 不成立（注册期不校验 callable），见 subscribeEvent 的注释。
 * 老线 userQuestions.ask 装饰分支在 P1 落地（见 TODO）。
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

/**
 * 订阅事件，返回退订函数。handler 允许返回值（waterfall 接管语义长在返回值上）。
 *
 * 只走 cordis 的唯一真实签名 `on(name, listener, options?)`。探测式兼容在这里
 * 从根上不成立（实测两种死法，都由「把非函数塞进 listener 位」引起）：
 * - 注册期不校验 callable：`on` 内部只做 `reflect.bind(listener)`，而它是
 *   `new Proxy(target, {apply})`——对 `{}` 也构造成功，于是「注册没抛错」被误读成
 *   「该形态被支持」，后续正确形态永不尝试；
 * - 炸在派发：`Reflect.apply({}, ...)`（4.1.0 → Function.prototype.apply was called
 *   on #<Object>）或 `hook.callback.bind(...)`（4.0.4 → hook.callback.bind is not a function）。
 * 又因为探测时把 handler 误写成第四参，options 变成 `{prepend: true}`，这个坏监听器
 * 被 unshift 到链首，整条 waterfall 在第一个节点就断——审批与提问双双静默失效。
 *
 * 铁律：listener 必须是函数；订阅失败只降级为 noop + 一条 warn，绝不拖垮 apply。
 */
export function subscribeEvent(
  ctx: CordisLike,
  event: string,
  handler: (...args: any[]) => unknown,
  options?: { global?: boolean; prepend?: boolean },
): Unsubscribe {
  if (typeof ctx.on !== 'function') return () => undefined
  if (typeof handler !== 'function') {
    ctx.logger('dsh-im-union').warn(`事件订阅跳过 ${event}：listener 不是函数`)
    return () => undefined
  }
  try {
    const ret = (ctx.on as any)(event, handler, options ?? {})
    return typeof ret === 'function' ? (ret as Unsubscribe) : () => undefined
  } catch (error) {
    ctx.logger('dsh-im-union').warn(
      `事件订阅失败 ${event}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return () => undefined
  }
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
        // 观察者形态**只有一个出口**：`return next()`。`next` 缺位时绝不能合成答案——
        // 旧实现用「空答案数组」兜底，等于替用户答了一批空答案，观察者当场变成 claim 者，
        // 「面板消失」会以「模型收到空答案」的形式重现。这里只 warn + 返回 undefined，
        // 把失败交还宿主的 no-answerer 路径（宿主自己的 NO_PROVIDER 比一张假答案诚实）。
        (request: QuestionRequest, next: () => Promise<QuestionAnswer>) => {
          if (typeof next !== 'function') {
            ctx.logger('dsh-im-union').warn(
              'user-questions/request 未提供 next：观察者不合成答案，交还宿主',
            )
            return undefined
          }
          return handlers.onQuestion?.(request, next)
        },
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

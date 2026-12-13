/**
 * im_ask / im_approve：包既有 InteractionBroker（发起者限定 + 5 分钟默认拒绝 + 超时闭环）。
 *
 * 纪律：
 * - 超时返回结果、不抛；「默认拒绝」是渠道策略常量，不是本工具的业务判定；
 * - 同一 messageId 并发只发一次问（在飞 Map 合并），不缓存裁决；
 * - 不代替宿主审批策略：只透传一次人工裁决。
 */
import type { ChatSessionRef, ToolApproveOutcome, ToolAskOutcome } from '../engine/interactions.js'
import { assertMessageId, clampTimeoutMs, toolError, type ToolError } from './schema.js'

export interface AskArgs {
  messageId: string
  question: string
  options?: string[]
  multi?: boolean
  ownerUserId?: string
  timeoutMs?: number
}

export interface ApproveArgs {
  messageId: string
  toolName: string
  reason?: string
  diffSummary?: string
  timeoutMs?: number
}

export interface InteractDeps {
  resolveChat: (sessionId: string) => ChatSessionRef | undefined
  askInChat?: (
    chat: ChatSessionRef,
    item: { id: string; question: string; options?: string[]; multiSelect?: boolean },
    opts: { timeoutMs: number; signal?: AbortSignal },
  ) => Promise<ToolAskOutcome>
  approveInChat?: (
    chat: ChatSessionRef,
    request: { toolName: string; reason?: string; diffSummary?: string },
    opts: { timeoutMs: number; signal?: AbortSignal },
  ) => Promise<ToolApproveOutcome>
  logInfo?: (msg: string) => void
}

export type AskResult = ({ ok: true } & ToolAskOutcome) | ToolError
export type ApproveResult = ({ ok: true } & ToolApproveOutcome) | ToolError

function normalizeOptions(raw: unknown): string[] | undefined | ToolError {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) return toolError('E_ASK_INVALID', 'options 需为字符串数组')
  const options = raw.map((v) => String(v)).filter((v) => v.trim() !== '')
  return options.length === 0 ? undefined : options
}

export class InteractionTools {
  private readonly inflight = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: InteractDeps) {}

  private merge<T>(key: string, run: () => Promise<T>): Promise<T> {
    const hit = this.inflight.get(key)
    if (hit !== undefined) return hit as Promise<T>
    const task = run()
    this.inflight.set(key, task)
    const cleanup = (): void => {
      if (this.inflight.get(key) === task) this.inflight.delete(key)
    }
    void task.then(cleanup, cleanup)
    return task
  }

  async ask(sessionId: string, args: AskArgs, signal?: AbortSignal): Promise<AskResult> {
    const started = Date.now()
    const keyCheck = assertMessageId(args.messageId)
    if (!keyCheck.ok) return toolError(keyCheck.code, keyCheck.message)
    const chat = this.deps.resolveChat(sessionId)
    if (chat === undefined) return toolError('E_BINDING_REQUIRED', '当前会话未绑定 IM 聊天（工具仅对已绑定会话可见）')
    const question = typeof args.question === 'string' ? args.question.trim() : ''
    if (question === '') return toolError('E_QUESTION_REQUIRED', 'question 必填')
    const optionsCheck = normalizeOptions(args.options)
    if (optionsCheck !== undefined && !Array.isArray(optionsCheck)) return optionsCheck
    const options = optionsCheck
    if (this.deps.askInChat === undefined) {
      return toolError('E_CHANNEL_CAPABILITY', '交互提问面不可用（宿主交互服务缺席）')
    }
    const target: ChatSessionRef =
      typeof args.ownerUserId === 'string' && args.ownerUserId !== ''
        ? { ...chat, userId: args.ownerUserId }
        : chat
    const timeoutMs = clampTimeoutMs(args.timeoutMs)
    const outcome = await this.merge(`ask:${keyCheck.id}`, () =>
      this.deps.askInChat!(target, { id: keyCheck.id, question, ...(options !== undefined ? { options } : {}), multiSelect: args.multi === true }, { timeoutMs, ...(signal !== undefined ? { signal } : {}) }),
    )
    const result: AskResult = { ok: true, ...outcome, elapsedMs: outcome.elapsedMs > 0 ? outcome.elapsedMs : Date.now() - started }
    this.deps.logInfo?.(
      `[im-tool] im_ask messageId=${keyCheck.id} source=${outcome.source} elapsedMs=${result.elapsedMs}`,
    )
    return result
  }

  async approve(sessionId: string, args: ApproveArgs, signal?: AbortSignal): Promise<ApproveResult> {
    const started = Date.now()
    const keyCheck = assertMessageId(args.messageId)
    if (!keyCheck.ok) return toolError(keyCheck.code, keyCheck.message)
    const chat = this.deps.resolveChat(sessionId)
    if (chat === undefined) return toolError('E_BINDING_REQUIRED', '当前会话未绑定 IM 聊天（工具仅对已绑定会话可见）')
    const toolName = typeof args.toolName === 'string' ? args.toolName.trim() : ''
    if (toolName === '') return toolError('E_APPROVAL_INVALID', 'toolName 必填')
    if (this.deps.approveInChat === undefined) {
      return toolError('E_CHANNEL_CAPABILITY', '人工审批面不可用（宿主交互服务缺席）')
    }
    const timeoutMs = clampTimeoutMs(args.timeoutMs)
    const outcome = await this.merge(`approve:${keyCheck.id}`, () =>
      this.deps.approveInChat!(
        chat,
        {
          toolName,
          ...(typeof args.reason === 'string' ? { reason: args.reason } : {}),
          ...(typeof args.diffSummary === 'string' ? { diffSummary: args.diffSummary } : {}),
        },
        { timeoutMs, ...(signal !== undefined ? { signal } : {}) },
      ),
    )
    const result: ApproveResult = {
      ok: true,
      ...outcome,
      elapsedMs: outcome.elapsedMs > 0 ? outcome.elapsedMs : Date.now() - started,
    }
    this.deps.logInfo?.(
      `[im-tool] im_approve messageId=${keyCheck.id} outcome=${outcome.outcome} elapsedMs=${result.elapsedMs}`,
    )
    return result
  }
}

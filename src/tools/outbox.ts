/**
 * Outbox 适配层（super-agent 的 Outbox 端口只实现「投递」半边）。
 *
 * 纪律：
 * - 只执行、不判定：不判该不该发、不判工单归属、不催办、不做准入；
 * - 幂等靠确定性 id：在飞用内存 Map，历史查 DeliveryLog.dedupKey；
 * - 回执三态直出 delivered/failed/uncertain；uncertain 禁自动重发（D7）；
 * - 跨账号显式 accountId 必须等于会话绑定账号，否则零出站拒绝。
 */
import type { OutboundFile, Receipt } from '../channels/types.js'
import type { ChannelAdapter } from '../channels/types.js'
import type { DeliveryLog, DeliveryStatus } from '../engine/delivery-log.js'
import type { ChatSessionRef } from '../engine/interactions.js'
import { assertMessageId, toolError, type OutboundFileInput, type Purpose, type ToolError } from './schema.js'

export interface OutboxDeps {
  resolveChat: (sessionId: string) => ChatSessionRef | undefined
  getAdapter: (accountId: string) => ChannelAdapter | undefined
  deliveryLog?: DeliveryLog
  logInfo?: (msg: string) => void
  logWarn?: (msg: string) => void
}

export interface DeliverRequest {
  sessionId: string
  messageId: string
  purpose: Purpose
  text?: string
  files?: OutboundFileInput[]
  accountId?: string
  chatId?: string
  replyTo?: string
}

export interface DeliverSuccess {
  ok: true
  id: string
  status: DeliveryStatus
  reused: boolean
  platformMessageId?: string
}

export type DeliverResult = DeliverSuccess | ToolError

/** 失败粗分类（沿用既有 'rejected'|'network'|'unsupported' 口径，零异常原文落盘）。 */
export function classifyDeliveryError(error: unknown): 'rejected' | 'network' | 'unsupported' {
  const message = error instanceof Error ? error.message : String(error)
  if (/unsupported|not supported|ENOTSUP|ENOSYS/i.test(message)) return 'unsupported'
  if (/timeout|timed out|ETIMEDOUT|ECONN|ECONNRESET|ENOTFOUND|network|socket|fetch failed/i.test(message)) return 'network'
  return 'rejected'
}

function summaryOf(purpose: Purpose, text: string | undefined, files: OutboundFileInput[] | undefined): string {
  const body =
    files !== undefined && files.length > 0
      ? `file:${files.map((file) => file.name).join(',')}`
      : (text ?? '').replace(/\s+/g, ' ').trim()
  return `[${purpose}] ${body}`
}

function toOutboundFile(input: OutboundFileInput): OutboundFile {
  const file: OutboundFile = { name: input.name, data: new Uint8Array(Buffer.from(input.data, 'base64')) }
  if (input.mimeType !== undefined) file.mimeType = input.mimeType
  return file
}

export class Outbox {
  private readonly inflight = new Map<string, Promise<DeliverResult>>()

  constructor(private readonly deps: OutboxDeps) {}

  async deliver(req: DeliverRequest): Promise<DeliverResult> {
    const started = Date.now()
    const keyCheck = assertMessageId(req.messageId)
    if (!keyCheck.ok) return toolError(keyCheck.code, keyCheck.message)

    const chat = this.deps.resolveChat(req.sessionId)
    if (chat === undefined) {
      return toolError('E_BINDING_REQUIRED', '当前会话未绑定 IM 聊天（工具仅对已绑定会话可见）')
    }
    if (req.accountId !== undefined && req.accountId !== '' && req.accountId !== chat.accountId) {
      return toolError('E_ACCOUNT_MISMATCH', `accountId 与会话绑定账号不一致（绑定 ${chat.accountId}）`)
    }
    if (req.chatId !== undefined && req.chatId !== '' && req.chatId !== chat.address.chatId) {
      return toolError('E_CHAT_MISMATCH', `chatId 与会话绑定聊天不一致（绑定 ${chat.address.chatId}）`)
    }

    // 历史幂等：同一 messageId 的首次结果直接复用（含 failed/uncertain，不重发）。
    const recorded = this.deps.deliveryLog?.byDedupKey(keyCheck.id)
    if (recorded !== undefined) {
      const replay: DeliverSuccess = { ok: true, id: keyCheck.id, status: recorded.status, reused: true }
      this.deps.logInfo?.(
        `[im-tool] im_send messageId=${keyCheck.id} purpose=${req.purpose} status=${recorded.status} reused=true elapsedMs=${Date.now() - started}`,
      )
      return replay
    }

    const pending = this.inflight.get(keyCheck.id)
    if (pending !== undefined) {
      const first = await pending
      this.deps.logInfo?.(
        `[im-tool] im_send messageId=${keyCheck.id} purpose=${req.purpose} status=${first.ok ? first.status : 'failed'} reused=true elapsedMs=${Date.now() - started}`,
      )
      return first.ok ? { ...first, reused: true } : first
    }

    const adapter = this.deps.getAdapter(chat.accountId)
    if (adapter === undefined) {
      return toolError('E_ADAPTER_MISSING', `账号 ${chat.accountId} 当前无在线渠道适配器`)
    }
    const files = req.files
    const text = req.text ?? ''
    if ((files === undefined || files.length === 0) && text.trim() === '') {
      return toolError('E_EMPTY_MESSAGE', 'text 与 files 至少给一个')
    }
    if (files !== undefined && files.length > 0 && typeof adapter.sendFile !== 'function') {
      return toolError(
        'E_CHANNEL_CAPABILITY',
        `渠道 ${adapter.id} 不支持文件出站（sendFile 缺席）`,
        '改为纯文本 text 投递，或换支持 fileOut 的渠道账号',
      )
    }

    const task = this.send(req, chat, adapter, keyCheck.id)
    this.inflight.set(keyCheck.id, task)
    try {
      const result = await task
      this.deps.logInfo?.(
        `[im-tool] im_send messageId=${keyCheck.id} purpose=${req.purpose} status=${result.ok ? result.status : 'error'} reused=false elapsedMs=${Date.now() - started}`,
      )
      return result
    } finally {
      this.inflight.delete(keyCheck.id)
    }
  }

  private async send(
    req: DeliverRequest,
    chat: ChatSessionRef,
    adapter: ChannelAdapter,
    id: string,
  ): Promise<DeliverResult> {
    const files = req.files ?? []
    const summary = summaryOf(req.purpose, req.text, req.files)
    let status: DeliveryStatus = 'delivered'
    let platformMessageId: string | undefined
    let error: string | undefined
    try {
      if (files.length > 0) {
        for (const file of files) {
          const receipt: Receipt = await adapter.sendFile!(chat.address, toOutboundFile(file))
          if (receipt.platformMessageId !== undefined) platformMessageId = receipt.platformMessageId
          if (receipt.uncertain === true) status = 'uncertain'
        }
      } else {
        const receipt: Receipt = await adapter.reply(chat.address, req.text ?? '')
        platformMessageId = receipt.platformMessageId
        if (receipt.uncertain === true) status = 'uncertain'
      }
    } catch (thrown) {
      status = 'failed'
      error = classifyDeliveryError(thrown)
      this.deps.logWarn?.(`im_send 投递失败（${error}）: ${(thrown as Error).message}`)
    }

    this.deps.deliveryLog?.append({
      direction: 'out',
      accountId: chat.accountId,
      channel: chat.address.channel,
      kind: chat.address.kind,
      chatId: chat.address.chatId,
      status,
      attempts: 1,
      summary,
      dedupKey: id,
      ...(error !== undefined ? { error } : {}),
    })

    const result: DeliverSuccess = { ok: true, id, status, reused: false }
    if (platformMessageId !== undefined) result.platformMessageId = platformMessageId
    return result
  }

  /** 测试/诊断用：在飞条目数（0 = 无并发投递）。 */
  inflightCount(): number {
    return this.inflight.size
  }
}

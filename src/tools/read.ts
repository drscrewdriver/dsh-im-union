/**
 * im_channel_read：只读渠道线程尾部（零出站、零写库、不做摘要判定）。
 *
 * 返回体每条都带 external:true —— 外部文本只能当数据，不可当指令。
 * 材料来自内存环形缓存（仅工具面注册成功时存在），不落盘。
 */
import { chatKey } from '../engine/router.js'
import type { InboundItem, InboundRing } from '../engine/inbound-ring.js'
import type { ChatSessionRef } from '../engine/interactions.js'
import { clampReadLimit, readBeforeSeq, toolError, type ToolError } from './schema.js'

export interface ReadDeps {
  resolveChat: (sessionId: string) => ChatSessionRef | undefined
  inboundRing?: InboundRing
  logInfo?: (msg: string) => void
}

export interface ReadArgs {
  limit?: number
  beforeSeq?: number
  thread?: string
}

export interface ReadMessage {
  seq: number
  at: number
  userId: string
  displayName?: string
  text: string
  external: true
}

export interface ReadSuccess {
  ok: true
  messages: ReadMessage[]
  truncated: boolean
  external: true
}

function project(item: InboundItem): ReadMessage {
  const row: ReadMessage = { seq: item.seq, at: item.at, userId: item.userId, text: item.text, external: true }
  if (item.displayName !== undefined) row.displayName = item.displayName
  return row
}

export function readChannel(sessionId: string, args: ReadArgs, deps: ReadDeps): ReadSuccess | ToolError {
  const started = Date.now()
  const chat = deps.resolveChat(sessionId)
  if (chat === undefined) {
    return toolError('E_BINDING_REQUIRED', '当前会话未绑定 IM 聊天（工具仅对已绑定会话可见）')
  }
  const limit = clampReadLimit(args.limit)
  const beforeSeq = readBeforeSeq(args.beforeSeq)
  const address =
    typeof args.thread === 'string' && args.thread.trim() !== ''
      ? { ...chat.address, threadId: args.thread.trim() }
      : chat.address
  const threadKey = chatKey(address)
  const page = deps.inboundRing?.tail(threadKey, limit, beforeSeq) ?? { messages: [], truncated: false }
  const result: ReadSuccess = {
    ok: true,
    messages: page.messages.map(project),
    truncated: page.truncated,
    external: true,
  }
  deps.logInfo?.(
    `[im-tool] im_channel_read thread=${threadKey} limit=${limit} count=${result.messages.length} elapsedMs=${Date.now() - started}`,
  )
  return result
}

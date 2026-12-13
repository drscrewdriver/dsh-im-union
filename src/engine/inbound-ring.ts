/**
 * 入站尾部环形缓存（im_channel_read 的唯一材料面）。
 *
 * 纪律：
 * - 纯内存、不落盘（SECURITY：入站内容只在内存保留，进程退出即消失）；
 * - 每线程上限 50、线程上限 32、LRU 淘汰（普通用户不该多存一份聊天记录）；
 * - **仅工具面实际注册成功时**由 index 创建并挂到 engine（探测失败/0 注册时
 *   对象根本不存在，gateway 的 push 是可选调用）。
 */
export interface InboundItem {
  /** 全局单调序号（beforeSeq 分页 / truncated 判定用）。 */
  seq: number
  at: number
  userId: string
  displayName?: string
  text: string
}

export interface InboundRingOptions {
  perThread?: number
  threads?: number
  now?: () => number
}

export const INBOUND_PER_THREAD = 50
export const INBOUND_THREADS = 32

export class InboundRing {
  private readonly byThread = new Map<string, InboundItem[]>()
  private readonly perThread: number
  private readonly maxThreads: number
  private readonly now: () => number
  private nextSeq = 1

  constructor(options: InboundRingOptions = {}) {
    this.perThread = Math.max(1, options.perThread ?? INBOUND_PER_THREAD)
    this.maxThreads = Math.max(1, options.threads ?? INBOUND_THREADS)
    this.now = options.now ?? (() => Date.now())
  }

  private touch(threadKey: string): InboundItem[] {
    const rows = this.byThread.get(threadKey)
    if (rows === undefined) {
      const created: InboundItem[] = []
      this.byThread.set(threadKey, created)
      if (this.byThread.size > this.maxThreads) {
        const oldest = this.byThread.keys().next().value
        if (oldest !== undefined && oldest !== threadKey) this.byThread.delete(oldest)
      }
      return created
    }
    // LRU：读/写都算活跃。
    this.byThread.delete(threadKey)
    this.byThread.set(threadKey, rows)
    return rows
  }

  push(threadKey: string, input: { userId: string; displayName?: string; text: string; at?: number }): InboundItem {
    const rows = this.touch(threadKey)
    const item: InboundItem = {
      seq: this.nextSeq++,
      at: input.at ?? this.now(),
      userId: input.userId,
      text: input.text,
    }
    if (input.displayName !== undefined && input.displayName !== '') item.displayName = input.displayName
    rows.push(item)
    if (rows.length > this.perThread) rows.splice(0, rows.length - this.perThread)
    return item
  }

  /** 取尾部 limit 条；beforeSeq 为严格小于的游标（向前翻页）。 */
  tail(threadKey: string, limit: number, beforeSeq?: number): { messages: InboundItem[]; truncated: boolean } {
    const rows = this.byThread.get(threadKey)
    if (rows === undefined) return { messages: [], truncated: false }
    this.touch(threadKey)
    const matched = beforeSeq === undefined ? rows : rows.filter((row) => row.seq < beforeSeq)
    const take = Math.max(1, Math.min(limit, this.perThread))
    const messages = matched.slice(-take)
    return { messages, truncated: matched.length > messages.length }
  }

  dropThread(threadKey: string): void {
    this.byThread.delete(threadKey)
  }

  threadCount(): number {
    return this.byThread.size
  }

  dispose(): void {
    this.byThread.clear()
  }
}

/**
 * 模型工具名常量（唯一出处）：README / 门控 / 测试共用，禁止手写字符串。
 *
 * 设计纪律（0.6.0）：工具只执行、不判定——名字里也不带 stage/accept/route 这类
 * 会诱导模型把判定搬进渠道层的词。
 */
export const IM_TOOL = {
  send: 'im_send',
  ask: 'im_ask',
  approve: 'im_approve',
  read: 'im_channel_read',
} as const

export type ImToolName = (typeof IM_TOOL)[keyof typeof IM_TOOL]

/** 编排会话可见的全部工具（顺序即 schema 顺序）。 */
export const ALL_IM_TOOLS: readonly ImToolName[] = [IM_TOOL.send, IM_TOOL.ask, IM_TOOL.approve, IM_TOOL.read]

/**
 * 确定性幂等键前缀白名单（super-agent 的 reply id 约定）：
 * ack:<triggerId> / answer:<questionId> / result:<ticketId> / attention:<questionId> / user:<opaqueId>。
 * 空键或未知前缀直接拒绝——幂等键空间是协议面，不做猜测归一。
 */
export const MESSAGE_ID_PREFIXES = ['ack', 'answer', 'result', 'attention', 'user'] as const

/** im_send 的四个 purpose（super-agent ReplyPurpose 收窄后保留的语义面）。 */
export const PURPOSE_VALUES = ['acknowledgement', 'answer', 'result', 'attention'] as const

/** im_relay_result 并入 im_send(purpose='result')：不注册同名工具，README 写明映射。 */
export const RELAY_TOOL_REPLACED_BY = IM_TOOL.send

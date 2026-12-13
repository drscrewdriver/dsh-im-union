/**
 * 工具入参出参的窄契约 + 校验（不引新依赖：仓库既有手写校验风格）。
 *
 * 契约纪律：失败一律返回结构化 {ok:false,error}，不抛；schema 常量同时供
 * 宿主注册（JSON Schema 子集）与测试断言使用，避免 README 与实现漂移。
 */
import { ALL_IM_TOOLS, MESSAGE_ID_PREFIXES, PURPOSE_VALUES, type ImToolName } from './names.js'

export type Purpose = (typeof PURPOSE_VALUES)[number]

export interface ToolError {
  ok: false
  error: {
    code: string
    message: string
    hint?: string
  }
}

export function toolError(code: string, message: string, hint?: string): ToolError {
  return { ok: false, error: hint === undefined ? { code, message } : { code, message, hint } }
}

export function isPurpose(value: unknown): value is Purpose {
  return typeof value === 'string' && (PURPOSE_VALUES as readonly string[]).includes(value)
}

/**
 * 幂等键校验。前缀不在白名单 = 协议错误（不猜、不归一）；
 * `ack:` 必须带非空 scope（"我确认了什么"不能是空事实）。
 */
export function assertMessageId(raw: unknown): { ok: true; id: string } | { ok: false; code: string; message: string } {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (id === '') {
    return { ok: false, code: 'E_MESSAGE_ID_REQUIRED', message: 'messageId 必填（确定性幂等键，重复调用不会重发）' }
  }
  const prefix = id.split(':')[0] ?? ''
  if (!(MESSAGE_ID_PREFIXES as readonly string[]).includes(prefix)) {
    return {
      ok: false,
      code: 'E_MESSAGE_ID_PREFIX',
      message: `messageId 前缀「${prefix}」不在白名单：${MESSAGE_ID_PREFIXES.join(' / ')}`,
    }
  }
  if (prefix === 'ack' && id.slice('ack:'.length).trim() === '') {
    return { ok: false, code: 'E_MESSAGE_ID_PREFIX', message: 'ack: 键必须带非空 scope（ack:<triggerId>）' }
  }
  return { ok: true, id }
}

/** 交互等待上限：默认/上限都是 300000（5 分钟），非正数回落默认。 */
export const MAX_INTERACTION_TIMEOUT_MS = 300_000

export function clampTimeoutMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return MAX_INTERACTION_TIMEOUT_MS
  return Math.min(Math.floor(raw), MAX_INTERACTION_TIMEOUT_MS)
}

export function clampReadLimit(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.floor(raw) : 20
  if (n <= 0) return 20
  return Math.min(n, 50)
}

export function readBeforeSeq(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) return undefined
  return raw
}

export interface OutboundFileInput {
  name: string
  /** base64 文本（工具参数只能走 JSON，二进制由调用方编码）。 */
  data: string
  mimeType?: string
}

export function normalizeFiles(raw: unknown): { ok: true; files?: OutboundFileInput[] } | ToolError {
  if (raw === undefined || raw === null) return { ok: true }
  if (!Array.isArray(raw)) return toolError('E_FILES_INVALID', 'files 需为数组')
  if (raw.length === 0) return { ok: true }
  const files: OutboundFileInput[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') return toolError('E_FILES_INVALID', 'files 每项需为 {name,data,mimeType?}')
    const row = item as Record<string, unknown>
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    const data = typeof row.data === 'string' ? row.data : ''
    if (name === '' || data === '') return toolError('E_FILES_INVALID', 'files 每项需要非空 name 与 base64 data')
    const file: OutboundFileInput = { name, data }
    if (typeof row.mimeType === 'string' && row.mimeType !== '') file.mimeType = row.mimeType
    files.push(file)
  }
  return { ok: true, files }
}

/** 工具返回值的统一 render（text 块，JSON 稳定序列化）。 */
export function renderToolResult(_args: unknown, value: unknown): Array<{ type: 'text'; text: string }> {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

/** 宿主 JSON Schema 子集（type/oneOf/properties/required/items/enum/const + annotations）。 */
export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
  },
} as const

const FILE_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', description: 'File name shown in the chat' },
    data: { type: 'string', description: 'base64-encoded file bytes' },
    mimeType: { type: 'string' },
  },
  required: ['name', 'data'],
} as const

export const SEND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    purpose: {
      type: 'string',
      enum: [...PURPOSE_VALUES],
      description:
        'Reply purpose. acknowledgement = accept receipt; answer = answer to a question; result = terminal result; attention = needs human attention. im_relay_result is folded into purpose=result.',
    },
    messageId: {
      type: 'string',
      description:
        'Deterministic idempotency key: ack:<triggerId> | answer:<questionId> | result:<ticketId> | attention:<questionId> | user:<opaqueId>. The same id is sent at most once; replays return reused:true.',
    },
    text: { type: 'string', description: 'Plain text body. Ignored when files are present.' },
    files: { type: 'array', items: FILE_ITEM_SCHEMA },
    accountId: { type: 'string', description: 'Optional guard: must equal the account bound to this session.' },
    chatId: { type: 'string', description: 'Optional guard: must equal the chat bound to this session.' },
    replyTo: { type: 'string', description: 'Platform message id this reply responds to (informational).' },
  },
  required: ['purpose', 'messageId'],
} as const

export const ASK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    messageId: {
      type: 'string',
      description: 'Deterministic idempotency key for this question (attention:<questionId> is the usual prefix).',
    },
    question: { type: 'string', description: 'Question shown to the human.' },
    options: { type: 'array', items: { type: 'string' }, description: 'Optional choices; the human may also type a free-form answer.' },
    multi: { type: 'boolean', description: 'Allow multiple choices (comma-separated reply).' },
    ownerUserId: { type: 'string', description: 'Only this user may answer (defaults to the task initiator).' },
    timeoutMs: { type: 'integer', description: 'Wait budget in ms, clamped to 300000. Timeout returns source=timeout (never throws).' },
  },
  required: ['messageId', 'question'],
} as const

export const APPROVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    messageId: { type: 'string', description: 'Deterministic idempotency key for this approval request.' },
    toolName: { type: 'string', description: 'Tool or action awaiting human approval.' },
    reason: { type: 'string' },
    diffSummary: { type: 'string', description: 'Short change summary shown with the approval request.' },
    timeoutMs: { type: 'integer', description: 'Wait budget in ms, clamped to 300000. Timeout returns outcome=timeout.' },
  },
  required: ['messageId', 'toolName'],
} as const

export const READ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', description: 'Max messages (default 20, clamped to 50).' },
    beforeSeq: { type: 'integer', description: 'Page backwards: only messages with seq < beforeSeq.' },
    thread: { type: 'string', description: 'Optional thread id inside the bound chat.' },
  },
} as const

/** 工具名 → schema（README/测试比对用）。 */
export const TOOL_SCHEMAS: Record<ImToolName, Record<string, unknown>> = {
  im_send: SEND_SCHEMA as unknown as Record<string, unknown>,
  im_ask: ASK_SCHEMA as unknown as Record<string, unknown>,
  im_approve: APPROVE_SCHEMA as unknown as Record<string, unknown>,
  im_channel_read: READ_SCHEMA as unknown as Record<string, unknown>,
}

export const TOOL_NAMES_IN_SCHEMAS: readonly string[] = ALL_IM_TOOLS

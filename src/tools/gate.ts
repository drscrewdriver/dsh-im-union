/**
 * 工具可见性谓词（纯内存、无 IO、fail-closed）。
 *
 * 与 browser-cdp 的 gateAllows 方向相反：那边「多给不可误封」，这里
 * 「少给不可误放」——失败方向必须朝「不暴露」。
 *
 * 字段全部取自持久 header（dsh-session/lib/types/types.d.ts:88/95）：
 *   agent.session.header.agentPreset / .delegationDepth
 * 不读 agent/created.source（不含 delegation 信息）。
 */
import { ALL_IM_TOOLS, IM_TOOL } from './names.js'
import { ORCHESTRATOR_PRESET_ID, SUPER_AGENT_PRESET_IDS, WORKER_PRESET_ID } from '../engine/preset-supply.js'

export { ORCHESTRATOR_PRESET_ID, SUPER_AGENT_PRESET_IDS, WORKER_PRESET_ID }

export interface ToolGateDeps {
  /** 该宿主会话是否绑定到 IM 聊天（sessionChats.has）。 */
  hasSessionChat: (sessionId: string) => boolean
  logWarn: (msg: string) => void
}

export interface ToolGate {
  allows: (agent: unknown, toolName: string) => boolean
  exposed: (agent: unknown) => string[]
}

/**
 * @param deps - 绑定查询 + 告警出口
 * @returns 逐 agent 求值的可见性判定（异常一律 false，首错只 warn 一次）
 */
export function createToolGate(deps: ToolGateDeps): ToolGate {
  let warned = false
  const allows = (agent: unknown, toolName: string): boolean => {
    try {
      if (agent === null || agent === undefined || typeof agent !== 'object') return false
      const a = agent as Record<string, unknown>
      const session = a.session as Record<string, unknown> | undefined
      const nestedId = session?.id
      const sid = typeof nestedId === 'string' && nestedId !== '' ? nestedId : typeof a.id === 'string' ? a.id : ''
      if (sid === '') return false
      const header = session?.header as Record<string, unknown> | undefined
      const preset = typeof header?.agentPreset === 'string' ? header.agentPreset : ''
      if (!(SUPER_AGENT_PRESET_IDS as readonly string[]).includes(preset)) return false
      if (!deps.hasSessionChat(sid)) return false
      const depth = typeof header?.delegationDepth === 'number' ? header.delegationDepth : 0
      // 子代理（委派深度 > 0）只保留只读面；send/ask/approve 一律 0 注册。
      if (depth > 0) return toolName === IM_TOOL.read
      return (ALL_IM_TOOLS as readonly string[]).includes(toolName)
    } catch (error) {
      if (!warned) {
        warned = true
        deps.logWarn(`工具可见性谓词异常（fail-closed，全部不暴露）: ${(error as Error).message}`)
      }
      return false
    }
  }
  return { allows, exposed: (agent: unknown) => ALL_IM_TOOLS.filter((name) => allows(agent, name)) }
}

// 工具名/幂等键/README 一致性（0.6.0 契约面）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { IM_TOOL, ALL_IM_TOOLS, MESSAGE_ID_PREFIXES, PURPOSE_VALUES, RELAY_TOOL_REPLACED_BY } from '../lib/tools/names.js'

test('工具名常量：4 个名字且顺序固定', () => {
  assert.deepEqual(IM_TOOL, {
    send: 'im_send',
    ask: 'im_ask',
    approve: 'im_approve',
    read: 'im_channel_read',
  })
  assert.deepEqual(ALL_IM_TOOLS, ['im_send', 'im_ask', 'im_approve', 'im_channel_read'])
})

test('幂等键前缀白名单 5 项 + purpose 四值', () => {
  assert.deepEqual([...MESSAGE_ID_PREFIXES], ['ack', 'answer', 'result', 'attention', 'user'])
  assert.deepEqual([...PURPOSE_VALUES], ['acknowledgement', 'answer', 'result', 'attention'])
  assert.equal(RELAY_TOOL_REPLACED_BY, 'im_send')
})

test('双语 README 列出 4 个工具且写明 relay 并入 send', () => {
  for (const file of ['README.md', 'README.en.md']) {
    const text = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    for (const name of ALL_IM_TOOLS) assert.ok(text.includes(name), file + ' 缺工具名 ' + name)
    assert.ok(/im_relay_result/.test(text), file + ' 未写明 im_relay_result 映射')
    assert.ok(/purpose/.test(text), file + ' 未写明 purpose')
  }
})

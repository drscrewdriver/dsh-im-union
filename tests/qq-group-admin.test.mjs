// QQ 群管门控表 / 错误码人话映射：7 门开放度分档、未开放门恒 false、映射不到回落含码文案。
// 回归口径：把 listMembers 改成 open:true、或让 qqGroupErrHuman 丢掉未知码，任一断言必红。
import test from 'node:test'
import assert from 'node:assert/strict'
import { QQ_GROUP_FEATURE_GATES, qqGroupErrHuman } from '../lib/channels/qq-group-admin.js'

test('群管门控：内邀中的成员面恒关，管理员门槛面恒开', () => {
  assert.equal(QQ_GROUP_FEATURE_GATES.listMembers.open, false)
  assert.equal(QQ_GROUP_FEATURE_GATES.getMemberInfo.open, false)
  for (const key of ['listJoinRequests', 'approveJoinRequest', 'getMuteState', 'setMute', 'recallMessage']) {
    assert.equal(QQ_GROUP_FEATURE_GATES[key].open, true, key)
    assert.equal(typeof QQ_GROUP_FEATURE_GATES[key].human, 'string', key)
  }
  assert.equal(Object.keys(QQ_GROUP_FEATURE_GATES).length, 7)
})

test('错误码人话：已登记码逐条命中，字符串/数字两种入参同文案，未知码回落带码', () => {
  assert.match(qqGroupErrHuman('11253'), /尚未开放/)
  assert.equal(qqGroupErrHuman(11253), qqGroupErrHuman('11253'))
  assert.match(qqGroupErrHuman('40103004'), /不可被禁言/)
  assert.equal(qqGroupErrHuman(666666), '调用失败（错误码 666666），请稍后重试')
  assert.match(qqGroupErrHuman('nope'), /nope/)
})

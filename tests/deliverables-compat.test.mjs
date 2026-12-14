// 产物回传面：事件抽引用（present 主源 → tool/result meta 兜底） + 读面冻结（none/workspace）
// + 三种入参形态（base64 / Uint8Array / 数字数组）+ 首个签名失败后换位重试。
// 回归口径：extractDeliverables 返回空、或 mode 判定写死，任一断言必红。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeliverablesCompat, extractDeliverables } from '../lib/host-compat/deliverables-compat.js'

function fakeCtx(warnings) {
  return { logger: () => ({ warn: (line) => warnings.push(String(line)) }) }
}

test('extractDeliverables：present files 主源取路径与 basename，缺 name 时回落路径尾段', () => {
  const refs = extractDeliverables({ data: { files: [{ path: 'out/report.pdf', description: '报表' }] } })
  assert.equal(refs.length, 1)
  assert.equal(refs[0].path, 'out/report.pdf')
  assert.equal(refs[0].name, 'report.pdf')
  assert.equal(refs[0].description, '报表')

  const named = extractDeliverables({ data: { files: [{ path: 'a/b.txt', name: 'shown.txt' }] } })
  assert.equal(named[0].name, 'shown.txt')
  assert.equal(named[0].description, undefined)
})

test('extractDeliverables：主源为空时退回 meta.files，无路径行与非数组一律丢弃', () => {
  assert.deepEqual(extractDeliverables({ data: { files: [] } }), [])
  assert.deepEqual(extractDeliverables({ data: { files: 'nope' } }), [])
  assert.deepEqual(extractDeliverables(null), [])

  const viaMeta = extractDeliverables({ data: { meta: { files: [{ file: 'x/y.zip' }, null, { desc: 'no path' }] } } })
  assert.equal(viaMeta.length, 1)
  assert.equal(viaMeta[0].path, 'x/y.zip')
  assert.equal(viaMeta[0].name, 'y.zip')
})

test('createDeliverablesCompat：缺读面冻结为 none，read 永不抛且回 undefined，诊断 unverified', async () => {
  const warnings = []
  const compat = createDeliverablesCompat(fakeCtx(warnings), {})
  assert.equal(compat.mode, 'none')
  assert.equal(await compat.read('s1', { path: 'a.txt', name: 'a.txt' }), undefined)
  assert.equal(compat.status().status, 'unverified')
  assert.match(compat.status().hint, /workspaceFiles/)
})

test('createDeliverablesCompat：workspace 读面在位时解码三种 data 形态，失败换 readBytes 兜底', async () => {
  const base64 = Buffer.from('hi').toString('base64')
  const calls = []
  const service = {
    readAll: async (...args) => {
      calls.push(args)
      if (typeof args[0] === 'object') throw new Error('old signature')
      return { data: base64 }
    },
    readBytes: async (...args) => {
      calls.push(args)
      return { data: [104, 105] }
    },
  }
  const compat = createDeliverablesCompat(fakeCtx([]), { workspaceFiles: service })
  assert.equal(compat.mode, 'workspace')
  assert.equal(compat.status().status, 'passed')

  const bytes = await compat.read('s1', { path: 'a.txt', name: 'a.txt' })
  assert.deepEqual(Array.from(bytes.data), [104, 105])
  assert.equal(bytes.name, 'a.txt')
  // 首个签名（scope, path）抛错后换位重试成功，第三个尝试根本没走到。
  assert.equal(calls.length, 2)
  assert.equal(calls[1][0], 'a.txt')

  const raw = await createDeliverablesCompat(fakeCtx([]), { workspaceFiles: { readAll: async () => ({ data: new Uint8Array([7, 8]) }) } }).read('s', { path: 'b.bin', name: 'b.bin' })
  assert.deepEqual(Array.from(raw.data), [7, 8])

  const failed = await createDeliverablesCompat(fakeCtx([]), {
    workspaceFiles: { readAll: async () => { throw new Error('boom') } },
  }).read('s', { path: 'c.bin', name: 'c.bin' })
  assert.equal(failed, undefined)
})

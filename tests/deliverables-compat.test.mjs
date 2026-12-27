// 产物回传面：事件抽引用（present 主源 → tool/result meta 兜底） + 读面冻结（none/workspace）
// + 两种代际签名：rc.1 readBytes(scope, {path,hostId?}, options, signal) 与旧线 readBytes(scope, path, options, signal)。
// 回归口径：scopeOf 返回值/绝对路径/signal 参数形状任一回退，或 readAll 死分支复活，断言必红。
import test from 'node:test'
import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { createDeliverablesCompat, extractDeliverables } from '../lib/host-compat/deliverables-compat.js'

const SIZE_CAP = 20 * 1024 * 1024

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

test('createDeliverablesCompat：缺 readBytes 冻结为 none，read 永不抛且回 undefined，诊断 unverified', async () => {
  const warnings = []
  const compat = createDeliverablesCompat(fakeCtx(warnings), {})
  assert.equal(compat.mode, 'none')
  assert.equal(await compat.read('s1', { path: 'a.txt', name: 'a.txt' }), undefined)
  assert.equal(compat.status().status, 'unverified')
  assert.match(compat.status().hint, /workspaceFiles/)
  // 只有宿主从未提供的 readAll 也不算读面。
  const onlyReadAll = createDeliverablesCompat(fakeCtx(warnings), { workspaceFiles: { readAll: async () => ({ data: [1] }) } })
  assert.equal(onlyReadAll.mode, 'none')
  assert.equal(await onlyReadAll.read('s1', { path: 'a.txt', name: 'a.txt' }), undefined)
})

test('rc.1：scopeOf 返回值作 scope，相对路径绝对化，readBytes(scope, {path}, {}, signal) 四参形状', async () => {
  const warnings = []
  const scope = { sessionId: 's1', roots: [{ host: { kind: 'local' }, rootDir: 'E:\\ws\\proj' }] }
  const scopeCalls = []
  const readCalls = []
  const readAllCalls = []
  const service = {
    async scopeOf(...args) {
      scopeCalls.push(args)
      return scope
    },
    async readBytes(...args) {
      readCalls.push(args)
      return { offset: 0, data: new Uint8Array([104, 105]), eof: true }
    },
    async readAll(...args) {
      readAllCalls.push(args)
      throw new Error('readAll must never be called')
    },
  }
  const compat = createDeliverablesCompat(fakeCtx(warnings), { workspaceFiles: service })
  assert.equal(compat.mode, 'workspace')
  assert.equal(compat.status().status, 'passed')

  const bytes = await compat.read('s1', { path: 'out/report.txt', name: 'report.txt', description: '报表' })
  assert.deepEqual(Array.from(bytes.data), [104, 105])
  assert.equal(bytes.name, 'report.txt')
  assert.equal(bytes.description, '报表')

  assert.equal(scopeCalls.length, 1)
  assert.equal(scopeCalls[0][0], 's1')
  assert.ok(scopeCalls[0][1] instanceof AbortSignal)
  assert.equal(readAllCalls.length, 0, 'readAll 是从不存在的宿主面，不得调用')
  assert.equal(readCalls.length, 1, '失败不换位重试')
  const [passedScope, location, options, signal] = readCalls[0]
  assert.equal(readCalls[0].length, 4)
  assert.equal(passedScope, scope, '第一参必须是 scopeOf 的返回值')
  assert.deepEqual(location, { path: win32.resolve('E:\\ws\\proj', 'out/report.txt') })
  assert.ok(!('hostId' in location), '本地授权根不带 hostId')
  assert.deepEqual(options, {}, '新线整文件读：不得把 20MiB 塞进受 maxBytes 限制的 range')
  assert.ok(signal instanceof AbortSignal, '第四参必须是 signal')
  assert.deepEqual(warnings, [])
  assert.equal(compat.status().status, 'passed')
})

test('rc.1：已绝对路径原样传入；exec-host 根带 hostId；无本地根时用首个授权根', async () => {
  const seen = []
  const make = (scope) => ({
    scopeOf: async () => scope,
    readBytes: async (...args) => {
      seen.push(args)
      return { data: new Uint8Array([7]) }
    },
  })
  const localScope = { sessionId: 's', roots: [{ host: { kind: 'local' }, rootDir: 'C:\\work' }] }
  const local = createDeliverablesCompat(fakeCtx([]), { workspaceFiles: make(localScope) })
  await local.read('s', { path: 'C:\\elsewhere\\abs.bin', name: 'abs.bin' })
  assert.deepEqual(seen.at(-1)[1], { path: 'C:\\elsewhere\\abs.bin' })

  const remoteScope = { sessionId: 's', roots: [{ host: { kind: 'exec-host', id: 'ssh-box' }, rootDir: '/srv/app' }] }
  const remote = createDeliverablesCompat(fakeCtx([]), { workspaceFiles: make(remoteScope) })
  await remote.read('s', { path: 'dist/a.bin', name: 'a.bin' })
  assert.deepEqual(seen.at(-1)[1], { path: '/srv/app/dist/a.bin', hostId: 'ssh-box' })
  await remote.read('s', { path: '/abs/elsewhere.bin', name: 'elsewhere.bin' })
  assert.deepEqual(seen.at(-1)[1], { path: '/abs/elsewhere.bin' })

  // 本地绑定优先于 exec-host 绑定。
  const mixedScope = { sessionId: 's', roots: [{ host: { kind: 'exec-host', id: 'h1' }, rootDir: '/remote' }, { host: { kind: 'local' }, rootDir: 'D:\\m' }] }
  await createDeliverablesCompat(fakeCtx([]), { workspaceFiles: make(mixedScope) }).read('s', { path: 'x.bin', name: 'x.bin' })
  assert.deepEqual(seen.at(-1)[1], { path: win32.resolve('D:\\m', 'x.bin') })
})

test('rc.1：scopeOf 返回 undefined → 不调 readBytes、记日志、诊断 unverified', async () => {
  const warnings = []
  let called = 0
  const service = {
    scopeOf: async () => undefined,
    readBytes: async () => { called += 1; return { data: [1] } },
  }
  const compat = createDeliverablesCompat(fakeCtx(warnings), { workspaceFiles: service })
  assert.equal(await compat.read('missing', { path: 'a.txt', name: 'a.txt' }), undefined)
  assert.equal(called, 0)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /scopeOf/)
  assert.equal(compat.status().status, 'unverified')
  assert.match(compat.status().hint, /missing/)
})

test('rc.1：readBytes 抛错或数据不可解码 → undefined、不重试、诊断 unverified；下一次成功恢复 passed', async () => {
  const warnings = []
  let mode = 'throw'
  const service = {
    scopeOf: async () => ({ sessionId: 's', roots: [{ host: { kind: 'local' }, rootDir: '/ws' }] }),
    readBytes: async () => {
      if (mode === 'throw') throw new Error('workspace-file/outside-workspace')
      if (mode === 'garbage') return { offset: 0 }
      return { offset: 0, data: Buffer.from('ok') }
    },
  }
  const compat = createDeliverablesCompat(fakeCtx(warnings), { workspaceFiles: service })
  assert.equal(await compat.read('s', { path: 'a.bin', name: 'a.bin' }), undefined)
  assert.ok(warnings.some((line) => line.includes('outside-workspace')))
  assert.equal(compat.status().status, 'unverified')
  assert.match(compat.status().hint, /outside-workspace/)

  mode = 'garbage'
  assert.equal(await compat.read('s', { path: 'a.bin', name: 'a.bin' }), undefined)
  assert.equal(compat.status().status, 'unverified')

  mode = 'ok'
  const ok = await compat.read('s', { path: 'a.bin', name: 'a.bin' })
  assert.equal(Buffer.from(ok.data).toString(), 'ok')
  assert.equal(compat.status().status, 'passed')
})

test('旧线（无 scopeOf）：沿用 {sessionId[, workspaceRoot]} scope 与三参位置 path，第四参仍传 signal', async () => {
  const calls = []
  const service = {
    readBytes: async (...args) => {
      calls.push(args)
      return { data: [104, 105] }
    },
  }
  const compat = createDeliverablesCompat(fakeCtx([]), { workspaceFiles: service })
  assert.equal(compat.mode, 'workspace')
  const first = await compat.read('s1', { path: 'a.txt', name: 'a.txt' })
  assert.deepEqual(Array.from(first.data), [104, 105])
  assert.deepEqual(calls[0][0], { sessionId: 's1' })
  assert.equal(calls[0][1], 'a.txt', '旧线第二参是字符串 path')
  assert.deepEqual(calls[0][2], { offset: 0, length: SIZE_CAP })
  assert.ok(calls[0][3] instanceof AbortSignal)

  await compat.read('s1', { path: 'b.txt', name: 'b.txt' }, 'D:\\other-root')
  assert.deepEqual(calls[1][0], { sessionId: 's1', workspaceRoot: 'D:\\other-root' })
  assert.equal(calls[1][1], 'b.txt')
})

test('旧线（有 scopeOf 返回 workspaceRoot 形状）：复用解析结果，override 仅旧线覆盖', async () => {
  const scopeCalls = []
  const readCalls = []
  const service = {
    scopeOf: async (...args) => { scopeCalls.push(args); return { sessionId: 's1', workspaceRoot: 'E:\\ws' } },
    readBytes: async (...args) => { readCalls.push(args); return { data: [9, 8] } },
  }
  const compat = createDeliverablesCompat(fakeCtx([]), { workspaceFiles: service })
  const got = await compat.read('s1', { path: 'rel/file.bin', name: 'file.bin' })
  assert.deepEqual(Array.from(got.data), [9, 8])
  assert.equal(scopeCalls.length, 1)
  assert.deepEqual(readCalls[0][0], { sessionId: 's1', workspaceRoot: 'E:\\ws' })
  assert.equal(readCalls[0][1], 'rel/file.bin')

  await compat.read('s1', { path: 'rel/file.bin', name: 'file.bin' }, 'F:\\override')
  assert.deepEqual(readCalls[1][0], { sessionId: 's1', workspaceRoot: 'F:\\override' })
})

test('旧线：readBytes 抛错 → undefined 且诊断 unverified（不再虚报 passed）', async () => {
  const warnings = []
  const compat = createDeliverablesCompat(fakeCtx(warnings), {
    workspaceFiles: { readBytes: async () => { throw new Error('boom') } },
  })
  assert.equal(await compat.read('s', { path: 'c.bin', name: 'c.bin' }), undefined)
  assert.equal(warnings.length, 1)
  assert.equal(compat.status().status, 'unverified')
  assert.match(compat.status().hint, /boom/)
})

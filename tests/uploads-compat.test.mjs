// 文件上传窄腰：filePromptPart 形、缺面 mode=none 回文字、stream 优先于 http、
// 两条路各自成功/失败分型（失败永不抛，只回 message），宿主回包 origin 走共享 fetch 处理器。
// 回归口径：把 stream 成功分支删掉、或 http 路径常量改错，任一断言必红。
import test from 'node:test'
import assert from 'node:assert/strict'
import { FILE_UPLOAD_PATH, createUploadsCompat, filePromptPart } from '../lib/host-compat/uploads-compat.js'

function fakeCtx(warnings) {
  return { logger: () => ({ warn: (line) => warnings.push(String(line)) }) }
}

test('filePromptPart：prompt 文件引用就是 {type:file, receiptId}', () => {
  assert.deepEqual(filePromptPart('r-1'), { type: 'file', receiptId: 'r-1' })
  assert.equal(FILE_UPLOAD_PATH, '/api/session/uploadFileBinary')
})

test('createUploadsCompat：stream 与 http 面都缺时 mode=none，upload 只回我的缺面文案', async () => {
  const compat = createUploadsCompat(fakeCtx([]), {})
  assert.equal(compat.mode, 'none')
  const result = await compat.upload('s1', { name: 'a.txt', data: new Uint8Array([1]) })
  assert.equal(result.receiptId, undefined)
  assert.match(result.message, /宿主无文件上传面/)
})

test('createUploadsCompat：stream 在位即优先，透传 name 与字节并回 receiptId；异常收敛成文字', async () => {
  const seen = []
  const uploads = {
    uploadStream: async (request) => {
      const chunks = []
      for await (const chunk of request.data) chunks.push(...chunk)
      seen.push({ sessionId: request.sessionId, name: request.name, chunks })
      return { receiptId: 'R-9' }
    },
  }
  const compat = createUploadsCompat(fakeCtx([]), { fileUploads: uploads })
  assert.equal(compat.mode, 'stream')
  const ok = await compat.upload('s7', { name: 'pic.png', data: new Uint8Array([1, 2, 3]) })
  assert.equal(ok.receiptId, 'R-9')
  assert.deepEqual(seen[0], { sessionId: 's7', name: 'pic.png', chunks: [1, 2, 3] })

  const missing = await createUploadsCompat(fakeCtx([]), { fileUploads: { uploadStream: async () => ({}) } }).upload('s', { name: 'n', data: new Uint8Array([]) })
  assert.equal(missing.receiptId, undefined)
  assert.match(missing.message, /未返回文件引用/)

  const warnings = []
  const thrown = await createUploadsCompat(fakeCtx(warnings), { fileUploads: { uploadStream: async () => { throw new Error('io down') } } }).upload('s', { name: 'n', data: new Uint8Array([1]) })
  assert.match(thrown.message, /文件上传失败/)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /io down/)
})

test('createUploadsCompat：无 stream 但有共享 fetch 时走 http 路由，回包 ok=false 判拒绝', async () => {
  const requests = []
  const makeHandler = (payload) => ({
    createSharedFetchHandler: () => ({
      fetch: async (request) => {
        requests.push(request)
        return { status: 200, json: async () => payload }
      },
    }),
  })
  const ok = createUploadsCompat(fakeCtx([]), { connection: makeHandler({ ok: true, value: { receiptId: 'H-1' } }) })
  assert.equal(ok.mode, 'http')
  const first = await ok.upload('s3', { name: 'x y.txt', data: new Uint8Array([5]) })
  assert.equal(first.receiptId, 'H-1')
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].headers.get('content-type'), 'application/octet-stream')
  assert.match(requests[0].url, /uploadFileBinary/)
  assert.match(requests[0].url, /sessionId=s3/)
  assert.match(requests[0].url, /name=x%20y.txt/)

  const denied = createUploadsCompat(fakeCtx([]), { connection: makeHandler({ ok: false }) }).upload('s', { name: 'n', data: new Uint8Array([]) })
  const deniedResult = await denied
  assert.equal(deniedResult.receiptId, undefined)
  assert.match(deniedResult.message, /拒绝/)
})

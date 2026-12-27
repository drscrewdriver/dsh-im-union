import test from 'node:test'
import assert from 'node:assert/strict'
import { registerAdminApi, BASE_PATH, CLIENT_HEADER } from '../lib/admin/api.js'

const routeTable = () => ({
  '/ping': ({ respond }) => respond(200, { ok: true }),
  '/callback': ({ respond, rawBody }) => respond(200, { ok: true, rawBody }),
})

const mount = (connection) => {
  let route
  const logger = { debug() {}, info() {}, warn() {}, error() {} }
  const ctx = {
    logger: () => logger,
    get: (name) => {
      if (name === 'webServer') {
        return {
          register(def) {
            route = def
            return () => {}
          },
        }
      }
      return name === 'connection' ? connection : undefined
    },
  }
  registerAdminApi(ctx, routeTable(), { rawRoutes: [{ path: '/callback', plainText: true }] })
  return route
}

const call = (route, { method = 'GET', path = '/ping', headers = {}, body } = {}) =>
  new Promise((resolve) => {
    const req = {
      method,
      url: BASE_PATH + path,
      headers,
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(body)
      },
    }
    const responseHeaders = {}
    const res = {
      statusCode: 200,
      setHeader(key, value) {
        responseHeaders[key] = value
      },
      end(payload = '') {
        resolve({ status: res.statusCode, headers: responseHeaders, body: String(payload) })
      },
    }
    route.handler(req, res)
  })

test('新宿主（admit 无 requestRejection）：管理面不再自返 503', async () => {
  const route = mount({ admit() {} })
  const res = await call(route)
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: true })
})

test('新宿主路由 auth 策略：管理面 required，第三方回调 anonymous', () => {
  const route = mount({ admit() {} })
  assert.equal(typeof route.auth, 'function')
  assert.equal(route.auth({ url: new URL(`http://x${BASE_PATH}/ping`) }), 'required')
  assert.equal(route.auth({ url: new URL(`http://x${BASE_PATH}/callback`) }), 'anonymous')
  assert.equal(route.auth({ url: new URL(`http://x${BASE_PATH}/unknown`) }), 'required')
})

test('新宿主回调 rawRoute 仍放行且绕过 JSON 闸', async () => {
  const route = mount({ admit() {} })
  const res = await call(route, {
    method: 'POST',
    path: '/callback',
    headers: { 'content-type': 'text/plain' },
    body: '<xml/>',
  })
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: true, rawBody: '<xml/>' })
})

test('新宿主写请求闸门仍生效：非 JSON → 415，缺客户端标识 → 400', async () => {
  const route = mount({ admit() {} })
  const notJson = await call(route, { method: 'POST', headers: { 'content-type': 'text/plain' } })
  assert.equal(notJson.status, 415)
  const noClientHeader = await call(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(noClientHeader.status, 400)
  const ok = await call(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [CLIENT_HEADER]: '1' },
    body: '{}',
  })
  assert.equal(ok.status, 200)
})

test('老宿主（requestRejection）：无判决放行，401/403 原样回包', async () => {
  let seen = 0
  const allow = mount({
    requestRejection: () => {
      seen += 1
      return undefined
    },
  })
  assert.equal((await call(allow)).status, 200)
  assert.equal(seen, 1)
  for (const status of [401, 403]) {
    const route = mount({ requestRejection: () => status })
    const res = await call(route)
    assert.equal(res.status, status)
    assert.equal(JSON.parse(res.body).ok, false)
  }
})

test('老宿主上同时存在 admit 也不能绕过 requestRejection 判决', async () => {
  const route = mount({ requestRejection: () => 401, admit() {} })
  const res = await call(route)
  assert.equal(res.status, 401)
})

test('两代认证能力都没有：fail-closed 503，不降级匿名', async () => {
  const route = mount({})
  const res = await call(route)
  assert.equal(res.status, 503)
  assert.match(JSON.parse(res.body).error, /认证服务未就绪/)
})

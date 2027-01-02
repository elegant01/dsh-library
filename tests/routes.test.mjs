import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = await mkdtemp(join(tmpdir(), 'dsh-library-routes-'))
process.env.DSH_LIBRARY_ROOT = root
const { registerRoutes } = await import('../.test-build/routes.js')

after(async () => { await rm(root, { recursive: true, force: true }) })

function captureHandler(connection) {
  let handler
  const ctx = {
    webServer: {
      register(options) { handler = options.handler },
    },
    effect(fn) { fn() },
    inject(deps, fn) {
      assert.deepEqual(deps, ['connection'])
      fn({ connection })
    },
  }
  registerRoutes(ctx)
  assert.equal(typeof handler, 'function')
  return handler
}

function makeResponse() {
  return {
    statusCode: 200,
    headers: undefined,
    body: '',
    ended: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
      return this
    },
    end(body = '') {
      this.body += body
      this.ended = true
      return this
    },
  }
}

async function invoke(handler, req) {
  const res = makeResponse()
  await handler(req, res)
  return res
}

test('admit 返回 rejection 时按状态拒绝，并收到宿主形状的绝对 URL 请求', async () => {
  let received
  const handler = captureHandler({
    admit(request) {
      received = request
      return { rejection: 401 }
    },
  })
  const headers = { host: '127.0.0.1:3210', origin: 'http://127.0.0.1:3210' }
  const socket = { encrypted: false }
  const req = { method: 'GET', headers, socket, url: '/dsh-library/version?from=test' }
  const res = await invoke(handler, req)

  assert.equal(res.statusCode, 401)
  assert.equal(res.ended, true)
  assert.equal(res.body, '')
  assert.deepEqual(Object.keys(received).sort(), ['headers', 'method', 'socket', 'url'])
  assert.equal(received.method, 'GET')
  assert.equal(received.headers, headers)
  assert.equal(received.socket, socket)
  assert.equal(received.url, 'http://127.0.0.1:3210/dsh-library/version?from=test')
})

test('admit 返回 peer 时放行，加密 socket 对应 https 绝对 URL', async () => {
  let received
  const handler = captureHandler({
    admit(request) {
      received = request
      return { peer: { id: 'browser-session' } }
    },
  })
  const headers = { host: 'library.test' }
  const socket = { encrypted: true }
  const res = await invoke(handler, {
    method: 'GET', headers, socket, url: '/dsh-library/version',
  })

  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), { version: '0.10.1' })
  assert.equal(received.method, 'GET')
  assert.equal(received.headers, headers)
  assert.equal(received.socket, socket)
  assert.equal(received.url, 'https://library.test/dsh-library/version')
})

test('admit 返回 undefined 时按 403 拒绝', async () => {
  const handler = captureHandler({ admit() { return undefined } })
  const res = await invoke(handler, {
    method: 'GET',
    headers: { host: 'library.test' },
    socket: { encrypted: false },
    url: '/dsh-library/version',
  })

  assert.equal(res.statusCode, 403)
  assert.equal(res.ended, true)
  assert.equal(res.body, '')
})

test('admit 缺少 Host 时按 localhost 构造绝对 URL', async () => {
  let received
  const handler = captureHandler({
    admit(request) {
      received = request
      return { peer: { id: 'browser-session' } }
    },
  })
  const res = await invoke(handler, {
    method: 'GET', headers: {}, socket: { encrypted: false }, url: '/dsh-library/version',
  })

  assert.equal(res.statusCode, 200)
  assert.equal(received.url, 'http://localhost/dsh-library/version')
})

test('旧 requestRejection 的拒绝与放行路径保持兼容', async () => {
  const decisions = [403, undefined]
  const received = []
  const handler = captureHandler({
    requestRejection(request) {
      received.push(request)
      return decisions.shift()
    },
  })
  const makeRequest = () => ({
    method: 'GET',
    headers: { host: 'library.test' },
    socket: { encrypted: false },
    url: '/dsh-library/version',
  })
  const first = makeRequest()
  const rejectedRes = await invoke(handler, first)
  const second = makeRequest()
  const allowedRes = await invoke(handler, second)

  assert.equal(rejectedRes.statusCode, 403)
  assert.equal(rejectedRes.body, '')
  assert.equal(allowedRes.statusCode, 200)
  assert.deepEqual(JSON.parse(allowedRes.body), { version: '0.10.1' })
  assert.deepEqual(received, [first, second])
})

test('connection 缺失时保留 sameOrigin 跨站拒绝与同源放行', async () => {
  const handler = captureHandler(undefined)
  const makeRequest = origin => ({
    method: 'GET',
    headers: { host: 'library.test', origin },
    socket: { encrypted: false },
    url: '/dsh-library/version',
  })

  const rejectedRes = await invoke(handler, makeRequest('https://evil.test'))
  const allowedRes = await invoke(handler, makeRequest('http://library.test'))

  assert.equal(rejectedRes.statusCode, 403)
  assert.deepEqual(JSON.parse(rejectedRes.body), { error: '跨站请求已拒绝' })
  assert.equal(allowedRes.statusCode, 200)
  assert.deepEqual(JSON.parse(allowedRes.body), { version: '0.10.1' })
})

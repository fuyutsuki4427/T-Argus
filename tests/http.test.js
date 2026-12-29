import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { openStore } from '../src/store.js'

test('隔离服务验证认证、跨站保护、人工复核、原始快照与后台任务', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-web-'))
  const s = openStore(dir)
  s.exec('UPDATE feed SET enabled=0')
  const input = {
    ref: 'test',
    title: 'Sample',
    key: 'demo',
    url: 'https://example.org',
    kind: '测试',
    ext: 'html',
    text: 'line one',
    bytes: Buffer.from('original'),
  }
  s.save('EU', input, true)
  s.db.close()
  const port = 48000 + Math.floor(Math.random() * 10000),
    pw = 'isolated-test-only'
  const server = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dir,
      ARGUS_PASSWORD: pw,
      AI_API_KEY: '',
      WEBHOOK_URL: '',
    },
  })
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill()
      await once(server, 'exit')
    }
    rmSync(dir, { recursive: true, force: true })
  })
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(8000) })
  const url = 'http://127.0.0.1:' + port + '/api/'
  const headers = {
    Authorization: 'Basic ' + Buffer.from('argus:' + pw).toString('base64'),
    'Content-Type': 'application/json',
    'X-Argus': '1',
  }
  const post = (body, h = headers) =>
    fetch(url + 'action', { method: 'POST', headers: h, body: JSON.stringify(body) })
  assert.equal((await fetch(url + 'state')).status, 401)
  const first = await fetch(url + 'state', { headers })
  const cached = { ...headers, 'If-None-Match': first.headers.get('etag') }
  assert.equal((await fetch(url + 'state', { headers: cached })).status, 304)
  assert.equal(
    (await post({ type: 'decide', host: 'arbitrary.example.org', decision: 'follow' })).status,
    404,
  )
  const review = { type: 'review', id: 1, enabled: true, memo: '已核对' }
  assert.equal((await post(review, { ...headers, Origin: 'https://example.org' })).status, 403)
  assert.equal((await post(review)).status, 200)
  assert.equal((await fetch(url + 'state', { headers: cached })).status, 200)
  const v = await (await fetch(url + 'version/1', { headers })).json()
  assert.equal(v.memo, '已核对')
  assert.equal(v.reviewed, 1)
  assert.equal(await (await fetch(url + 'raw/1', { headers })).text(), 'original')
  assert.equal((await post({ type: 'analyze', id: 1 })).status, 400)
  assert.equal((await post({ type: 'toggle', source: 'EU', enabled: true })).status, 200)
  const state = await (await fetch(url + 'state', { headers })).json()
  assert.equal(state.feeds.find((f) => f.source === 'EU').enabled, 1)
  assert.ok(!JSON.stringify(state).includes(pw))
})

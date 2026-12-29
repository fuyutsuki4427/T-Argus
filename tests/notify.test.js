import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.js'
import { createRunner } from '../src/runner.js'

test('通知失败重试沿用同一去重键，基线和重复采集不投递', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-notify-'))
  const s = openStore(dir),
    runner = createRunner(s)
  t.after(() => {
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  process.env.WEBHOOK_URL = 'https://example.invalid/hook'
  process.env.AI_API_KEY = ''
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    requests.push(opts)
    return new Response('ok', { status: requests.length === 1 ? 503 : 200 })
  })
  const input = {
    ref: 'Q',
    key: 'Q',
    title: 'Doc',
    kind: 'test',
    url: 'https://example.org',
    text: 'baseline',
    bytes: Buffer.from('baseline'),
    ext: 'html',
  }
  s.save('EU', input, true)
  await runner.work()
  assert.equal(requests.length, 0)
  const next = { ...input, text: 'brake proposal', bytes: Buffer.from('brake proposal') }
  s.save('EU', next)
  s.save('EU', next)
  await runner.work()
  assert.equal(s.one('select status from job').status, '等待')
  s.exec('update job set due=0')
  await runner.work()
  await runner.work()
  assert.equal(s.one('select status from job').status, '完成')
  assert.equal(requests.length, 2)
  assert.ok(requests[0].headers['Idempotency-Key'])
  assert.equal(requests[0].headers['Idempotency-Key'], requests[1].headers['Idempotency-Key'])
  assert.equal(JSON.parse(requests[1].body).event, '变更')
  assert.ok(!requests[1].body.includes('brake proposal'))
})

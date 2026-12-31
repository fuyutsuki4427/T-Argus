import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { openStore } from '../src/store.js'
import { notification } from '../src/eping.js'
import { saveEvidence } from '../src/tracking.js'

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
  const file = 'https://members.wto.org/crnattachments/2026/TBT/TZA/test.pdf'
  const today = new Date().toISOString().slice(0, 10)
  const notice = {
    id: '1',
    documentSymbol: 'G/TBT/N/TZA/1',
    title: 'Tractor oil',
    distributionDate: today,
    commentDeadlineDate: today,
    notifiedDocumentLink: file,
  }
  const before = s.save('WTO', notification(notice, 'https://eping.wto.org'), true)
  const current = s.save(
    'WTO',
    notification({ ...notice, title: 'Tractor oils' }, 'https://eping.wto.org'),
    true,
  )
  for (const body of ['first', 'updated']) {
    saveEvidence(s, current, {
      url: file,
      file,
      name: 'test.pdf',
      role: '附件',
      ext: 'pdf',
      body,
      bytes: Buffer.from(body),
    })
  }
  const machinery = s.save('EU', {
    ...input,
    key: 'machinery',
    title: 'Machinery Regulation',
    date: '2026-03',
    ref: '32023R1230',
    text: 'Machinery Regulation',
  }, true)
  const historical = s.save('WTO', notification({
    id: '2',
    documentSymbol: 'G/TBT/N/TZA/2',
    title: 'Tractor oil',
    distributionDate: '1996-06-12',
  }, 'https://eping.wto.org'))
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
      ARGUS_PASSWORD_FILE: '',
      HTTPS_HOST: 'app.example.org',
      HTTPS_PROXY_IP: '127.0.0.1',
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
    Authorization: 'Basic ' + Buffer.from('argus:' + pw + '1').toString('base64'),
    'Content-Type': 'application/json',
    'X-Argus': '1',
  }
  const post = (body, h = headers) =>
    fetch(url + 'action', { method: 'POST', headers: h, body: JSON.stringify(body) })
  const external = (extra) =>
    new Promise((resolve, reject) => {
      const req = request(url + 'action', {
        method: 'POST',
        headers: { ...headers, Host: 'app.example.org', ...extra },
      }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error', reject)
      req.end(JSON.stringify({ type: 'toggle', source: 'EU', enabled: false }))
    })
  const client = { 'X-Argus-Client': '192.0.2.1' }
  assert.equal(await external({ Origin: 'https://app.example.org' }), 403)
  assert.equal(await external(client), 403)
  assert.equal(await external({ ...client, Origin: 'http://app.example.org' }), 403)
  assert.equal(await external({ ...client, Origin: 'https://app.example.org' }), 200)
  assert.equal((await fetch(url + 'state')).status, 401)
  assert.equal((await fetch(url + 'health')).status, 401)
  const oldCredentials = await fetch(url + 'health', {
    headers: { Authorization: 'Basic ' + Buffer.from('argus:' + pw).toString('base64') },
  })
  assert.equal(oldCredentials.status, 401)
  assert.equal(oldCredentials.headers.has('www-authenticate'), false)
  assert.deepEqual(await (await fetch(url + 'health', { headers })).json(), { ok: true })
  assert.equal((await fetch(url + 'evidence-raw/1')).status, 401)
  const first = await fetch(url + 'state', { headers })
  const firstBody = await first.json()
  assert.deepEqual(firstBody.sortModes, {
    docs: ['date_desc', 'date_asc', 'captured_desc', 'todo_first', 'due_asc', 'source_ref'],
    intel: ['score_desc', 'date_desc', 'date_asc', 'captured_desc', 'todo_first'],
  })
  const baseline = firstBody.docs.find((doc) => doc.id === machinery)
  const imported = firstBody.docs.find((doc) => doc.id === historical)
  assert.equal(baseline.event, '建档')
  assert.equal(baseline.date, '2026-03')
  assert.equal(baseline.sortDate, '2026-03-00')
  assert.equal(baseline.datePrecision, 'month')
  assert.equal(imported.event, '新增')
  assert.equal(imported.sortDate, '1996-06-12')
  assert.equal(imported.datePrecision, 'day')
  assert.ok(firstBody.docs.indexOf(baseline) < firstBody.docs.indexOf(imported))
  const undated = firstBody.docs.find((doc) => doc.ref === 'test')
  assert.equal(undated.sortDate, '')
  assert.equal(undated.datePrecision, 'none')
  assert.deepEqual(firstBody.equipmentDomains, [
    { id: 'tractor', label: '拖拉机' },
    { id: 'harvester', label: '收获机' },
    { id: 'implement', label: '农机具' },
  ])
  assert.deepEqual(firstBody.feeds.find((f) => f.source === 'OECD').domains, ['tractor'])
  assert.deepEqual(firstBody.feeds.find((f) => f.source === 'EAEU').domains, ['tractor', 'implement'])
  assert.deepEqual(firstBody.feeds.find((f) => f.source === 'PROFI').domains, ['tractor', 'harvester', 'implement'])
  assert.ok(firstBody.patrol)
  assert.equal(firstBody.patrol.active, null)
  assert.equal(firstBody.patrol.schedule.enabledCount, 0)
  assert.equal(firstBody.patrol.schedule.nextRunAt, null)
  const cached = { ...headers, 'If-None-Match': first.headers.get('etag') }
  assert.equal((await fetch(url + 'state', { headers: cached })).status, 304)
  assert.equal((await post({ type: 'scan', source: 'all' })).status, 400)
  assert.equal((await post({ type: 'scan', source: 'EU' })).status, 400)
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
  assert.deepEqual(v.domains, [])
  assert.equal(await (await fetch(url + 'raw/1', { headers })).text(), 'original')
  assert.equal((await post({ type: 'analyze', id: 1 })).status, 400)
  assert.equal((await post({ type: 'toggle', source: 'EU', enabled: true })).status, 200)
  const state = await (await fetch(url + 'state', { headers })).json()
  assert.equal(state.docs.find((d) => d.id === before).priority, undefined)
  const noticeCard = state.docs.find((d) => d.id === current)
  assert.equal(noticeCard.priority, '紧急')
  assert.equal(noticeCard.fileCount, 1)
  assert.deepEqual(noticeCard.domains, ['tractor'])
  assert.equal(noticeCard.revised, 1)
  const detail = await (await fetch(url + 'version/' + current, { headers })).json()
  assert.deepEqual(detail.domains, noticeCard.domains)
  const machineryCard = state.docs.find((d) => d.id === machinery)
  assert.deepEqual(machineryCard.domains, ['harvester', 'implement'])
  const machineryDetail = await (await fetch(url + 'version/' + machinery, { headers })).json()
  assert.deepEqual(machineryDetail.domains, machineryCard.domains)
  const latest = await (await fetch(url + 'evidence/' + detail.files[0].id, { headers })).json()
  assert.equal(latest.body, 'updated')
  assert.equal(latest.vid, current)
  assert.equal(await (await fetch(url + 'evidence-raw/' + latest.prev, { headers })).text(), 'first')
  assert.equal((await fetch(url + 'evidence/999', { headers })).status, 404)
  assert.equal(state.feeds.find((f) => f.source === 'EU').enabled, 1)
  assert.ok(!JSON.stringify(state).includes(pw))
})

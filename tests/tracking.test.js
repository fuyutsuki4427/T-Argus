import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/store.js'
import { notification } from '../src/eping.js'
import { hash, hints } from '../src/content.js'
import { createRunner } from '../src/runner.js'
import { applicationDates, notificationDates, timing } from '../src/timeline.js'
import { celexIds, collectFiles, targets } from '../src/references.js'
import { readLines } from '../src/reading.js'
import { verify } from '../src/agent.js'

const url = 'https://members.wto.org/crnattachments/2026/TBT/TZA/26_04725_00_e.pdf'
const notice = {
  id: '55',
  documentSymbol: 'G/TBT/N/TZA/55',
  title: 'Tractor Transmission Oil (UTTO)',
  distributionDate: '2026-09-14',
  commentDeadlineDate: '2026-11-13',
  descriptionPlain: 'Shared fluid reservoir, wet brakes',
  notifiedDocumentLink: url,
  proposedAdoptionDateToBeDetermined: true,
  proposedEntryIntoForceDate: '2028-01-01',
  proposedEntryIntoForceDateText: 'Phase 1\nTrailer exemption',
}
function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'argus-wto-'))
  const s = openStore(dir)
  t.after(() => {
    if (s.db.isOpen) s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { s, dir }
}

test('旧 WTO 档案补入条件和待定日期，原引文、复核和版本链保留，重采去重', (t) => {
  const { s, dir } = database(t)
  const doc = notification(notice, 'https://eping.wto.org')
  const before = doc.text.split('\nProposed adoption ·')[0]
  const id = s.save('WTO', { ...doc, text: before }, true)
  s.exec('DELETE FROM tracking')
  s.exec('UPDATE version SET reviewed=1, memo=?', '保留')
  s.db.close()
  const upgraded = openStore(dir)
  try {
    const d = upgraded.detail(id)
    assert.ok(d.body.startsWith(before + '\n'))
    assert.match(d.body, /Phase 1\nTrailer exemption/)
    assert.equal(d.digest, hash(d.body))
    assert.equal(d.memo, '保留')
    assert.equal(d.reviewed, 1)
    assert.equal(d.timing.events.at(-1).date, '2028-01-01')
    assert.equal(d.timing.events.at(-1).note, notice.proposedEntryIntoForceDateText)
    assert.equal(upgraded.save('WTO', doc), undefined)
    assert.equal(upgraded.all('SELECT * FROM job').length, 0)
    assert.deepEqual(
      hints(d.body).map((h) => h.name),
      ['油液与湿式制动'],
    )
  } finally {
    upgraded.db.close()
  }
})

test('评议、拟通过和拟生效按 UTC 日动态变化，拟议日期到期仍需核实', () => {
  const events = notificationDates(notice)
  const at = (day) => timing(events, day)
  assert.equal(at('2026-10-01').priority, '优先')
  assert.equal(at('2026-11-13').priority, '紧急')
  assert.match(at('2026-11-13').stage, /今天/)
  assert.match(at('2026-11-14').stage, /评议已截止/)
  assert.equal(at('2027-12-20').priority, '紧急')
  assert.match(at('2028-01-02').stage, /拟生效已到.*待核实/)
  const empty = notificationDates({ distributionDate: '2026-11-13', commentDeadlineDate: '2026-02-30' })
  assert.equal(timing(empty, '2026-11-15').next, undefined)
  const overlapping = notificationDates({ ...notice, proposedEntryIntoForceDate: '2026-10-05' })
  assert.equal(timing(overlapping, '2026-10-01').next, '2026-10-05')
  assert.deepEqual(applicationDates('Heading\nIt shall apply from 1 January 2028.'), [
    { name: '文本适用日', date: '2028-01-01', key: 'application', line: 2 },
  ])
})

test('超长行支持关键词定位与连续偏移续读，保留快照行号', () => {
  const line = 'a'.repeat(9600) + 'technical requirement'
  const rows = [line, 'last']
  let offset = 0,
    result = ''
  while (offset < line.length) {
    const output = readLines(rows, { keyword: '', start: 1, offset })
    assert.ok(output.length <= 3000)
    const part = output.split('\n')[0].slice(5)
    assert.ok(part.length)
    result += part
    offset += part.length
    if (offset < line.length) assert.ok(output.includes('offset=' + offset))
  }
  assert.equal(result, line)
  assert.match(readLines(rows, { keyword: 'requirement', start: 1 }), /technical requirement/)
  assert.match(readLines(rows, { keyword: 'requirement', start: 1, offset: 0 }), /technical requirement/)
  assert.equal(readLines(rows, { keyword: '', start: 1, offset: line.length }), 'L2 | last')
  assert.match(readLines(rows, { keyword: '', start: 2 }), /^L2 \| last/)
})

test('完整描述末尾的农机关键词和法规编号参与筛选及官方跟踪', () => {
  const row = {
    ...notice,
    title: 'Vehicle safety',
    descriptionPlain: 'Scope...',
    description: '<p>Scope ' + 'a'.repeat(5000) + ' agricultural tractors. Regulation (EU) No 167/2013</p>',
  }
  const doc = notification(row, 'https://eping.wto.org')
  assert.equal(doc.kind, '农林相关通报')
  assert.match(doc.text, /agricultural tractors/)
  assert.equal(targets(row).at(-1).id, '32013R0167')
  assert.deepEqual(celexIds('Regulation (EC) No 2025/2004 and Regulation (EU) 2025/111748'), ['32004R2025'])
})

test('多附件、HTML 链接与 EU 引文去重，拒绝非官方域名和不安全路径', () => {
  const second = url.replace('00_e', '01_e')
  const row = {
    ...notice,
    notifiedDocumentLink: [
      url,
      second,
      url,
      url.replace('org', 'org.evil.com'),
      'https://localhost/x.pdf',
      url + '?x',
      url.replace('TZA/', '../'),
      url.replace('https:', 'http:'),
    ].join(','),
    relevantDocumentTitle:
      '<a href="http://data.europa.eu/eli/reg_del/2024/2220/oj">Regulation (EU) 2024/2220</a>',
  }
  const plan = targets(row)
  assert.deepEqual(
    plan.map((f) => f.id || f.url),
    [url, second, '32024R2220'],
  )
})

test('EU 引文跟踪精确编号，CELLAR 非官方响应地址被忽略，失败可恢复且旧引文不漂移', async (t) => {
  const { s } = database(t)
  const row = { ...notice, notifiedDocumentLink: '', relevantDocumentTitle: 'Regulation (EU) 2024/1257' }
  const id = s.save('WTO', notification(row, 'https://eping.wto.org'), true)
  const endpoint = 'https://publications.europa.eu/resource/cellar/abc.01'
  let revision = 1,
    valid = false
  const get = async (uri) => {
    if (uri.includes('/webapi/rdf/')) {
      assert.match(decodeURIComponent(uri), /VALUES \?id.*32024R1257/)
      return Buffer.from(
        JSON.stringify({
          results: {
            bindings: [
              {
                id: { value: '32024R1257' },
                format: { value: 'xhtml' },
                item: { value: valid ? endpoint : 'https://example.org/test' },
              },
            ],
          },
        }),
      )
    }
    assert.equal(uri, endpoint + '/DOC_1')
    return Buffer.from('<p>Regulation text ' + revision + ' ' + 'x'.repeat(220) + '</p>')
  }
  const runner = createRunner(s, get)
  await runner.track()
  assert.equal(s.detail(id).tracking.status, '获取失败')
  valid = true
  const task = runner.track(id, true)
  assert.equal(task, runner.track(id))
  await task
  const first = s.detail(id).files[0]
  assert.equal(s.detail(id).tracking.status, '已归档')
  await runner.track(id, true)
  assert.equal(s.detail(id).files[0].id, first.id)
  revision++
  await runner.track(id, true)
  assert.equal(s.detail(id).files[0].prev, first.id)
  assert.match(s.one('SELECT body FROM evidence WHERE id=?', first.id).body, /text 1/)
  assert.equal(s.all('SELECT * FROM job').length, 0)
})

test('失效 PDF 仍保留通报，归档失败可见；附件引文校验绑定实际页码和文件版本', async () => {
  const errors = await collectFiles(
    targets(notice),
    notice.distributionDate,
    async () => Buffer.from('not a pdf'),
    () => assert.fail('unexpected save'),
  )
  assert.match(errors[0], /PDF/)
  const d = { source: 'WTO', body: 'Record of tractors', files: [{ role: '附件', id: 7 }] }
  const report = {
    summary: '变化',
    impact: '影响',
    applicability: '机型',
    requirements: '参数',
    timing: '时间',
    action: '行动',
    uncertainty: '待核',
    evidence: [{ version: 'current', line: 1, quote: d.body }],
  }
  const files = { file1: { fileId: 7, name: 'test.pdf', body: '〔PDF 2〕\nTechnical rules' } }
  assert.throws(() => verify(report, d, files), /缺少通报附件/)
  report.evidence.push({ version: 'file1', line: 2, quote: 'Technical rules' })
  assert.equal(verify(report, d, files).evidence[1].page, 2)
  assert.equal(verify(report, d, files).evidence[1].fileId, 7)
  assert.throws(() => verify(report, d, {}), /引用与快照不符/)
})

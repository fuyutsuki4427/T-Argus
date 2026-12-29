import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogue, scanCatalogues } from '../src/catalogue.js'
import { scanNotifications } from '../src/eping.js'
import { codeEdition } from '../src/oecd.js'

test('OECD 拒绝错号、缺年份和非规则 PDF', () => {
  assert.equal(codeEdition('10', 'Code 10 – February 2026'), '2026')
  assert.equal(codeEdition('amendments', 'NEW AMENDMENTS IN THE 2026 EDITION OF THE OECD TRACTOR CODES'), '2026')
  assert.throws(() => codeEdition('2', 'CODE 20 – February 2026'))
  assert.throws(() => codeEdition('general', 'Tractors catalogue 2026'))
  assert.throws(() => codeEdition('3', 'CODE 3'))
})

function page(stage) {
  const rows = Array.from({length: 10}, (_, i) =>
    '<tr><td><a href="/standard/' + i + '.html?browse=ics"><span class="entry-name">ISO/DIS ' + i +
    '</span></a><div class="entry-description">Tractors &amp; tests</div></td>' +
    '<td data-title="Stage"><a>' + stage + '</a></td></tr>')
  return Buffer.from('<table>' + rows.join('\n') + '</table>')
}
test('ISO 去重并保留原始目录行，阶段变化可追踪，冲突时不写入', async () => {
  const docs = []
  await scanCatalogues({get: () => page('40.20'), save: d => docs.push(d)})
  assert.equal(docs.length, 10)
  assert.match(docs[0].bytes.toString(), /^<tr>.*&amp;.*<\/tr>$/)
  assert.match(docs[0].text, /Tractors & tests\nStage 40.20/)
  const next = catalogue(page('60.60'), 'test')[0]
  assert.equal(next.key, docs[0].key)
  assert.notEqual(next.text, docs[0].text)
  await assert.rejects(scanCatalogues({
    get: u => page(u.includes('/ics/') ? '40.20' : '60.60'), save: d => docs.push(d),
  }), /不一致/)
  assert.equal(docs.length, 10)
  assert.throws(() => catalogue(page(''), 'test'), /缺少/)
})

function result(page, lastId = 101) {
  const items = Array.from({ length: page === 1 ? 100 : 1 }, (_, n) => ({
    id: String(page === 1 ? n + 1 : lastId), documentSymbol: ' G/TBT/N/TEST/1 ',
    title: '<p>Agricultural tractors</p>', notifyingMember: 'Member ' + n,
    distributionDate: '2026-02-01T00:00:00Z', commentDeadlineDate: '2026-04-01',
  }))
  return Buffer.from(JSON.stringify({items, currentPage:page, pageSize:100, totalCount:101}))
}
test('WTO 公开检索分页，联合通报不串档，保留评议日期', async () => {
  const docs = []
  await scanNotifications({save:d=>docs.push(d),get:(url,headers)=>{
    assert.equal(headers, undefined)
    assert.equal(new URL(url).hostname, 'eping.wto.org')
    return result(Number(new URL(url).searchParams.get('page')))
  }})
  assert.equal(docs.length, 101)
  assert.equal(docs[0].ref, docs[100].ref)
  assert.notEqual(docs[0].key, docs[100].key)
  assert.match(docs[0].text,/Comment deadline 2026-04-01/)
  assert.equal(docs[0].title,'Member 0 · Agricultural tractors')
})
test('WTO 重页或缺页均不写入半批结果', async () => {
  const docs = []
  for (const second of [result(1),result(2,1),Buffer.from('{}')]) {
    let calls = 0
    await assert.rejects(scanNotifications({
      save:d=>docs.push(d), get:()=>calls++ === 0 ? result(1) : second,
    }), /ePing/)
  }
  assert.equal(docs.length, 0)
})

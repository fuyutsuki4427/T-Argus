import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogue, scanCatalogues } from '../src/catalogue.js'
import { scanNotifications } from '../src/eping.js'
import { codeEdition } from '../src/oecd.js'
import { promisify } from 'node:util'
import { download } from '../src/sources.js'
import { fetchSource, publicLookup } from '../src/source-network.js'

test('云端采集在连接时拦截内网、回环和云元数据，拒绝直接 IP 地址', async (t) => {
  const lookup = promisify(publicLookup)
  for (const host of ['127.0.0.1', '10.0.0.1', '172.29.43.1', '169.254.169.254', '100.100.100.200'])
    await assert.rejects(lookup(host, { all: true }), /公网/)
  const old = process.env.PUBLIC_SOURCES_ONLY
  t.after(() => {
    if (old === undefined) delete process.env.PUBLIC_SOURCES_ONLY
    else process.env.PUBLIC_SOURCES_ONLY = old
  })
  process.env.PUBLIC_SOURCES_ONLY = '1'
  t.mock.method(globalThis, 'fetch', (_, options) => options)
  for (const url of ['https://[::1]/', 'https://127.1/', 'https://8.8.8.8/', 'http://example.org/'])
    assert.throws(() => fetchSource(url), /公开 HTTPS/)
  const options = fetchSource('https://example.org/')
  assert.ok(options.dispatcher)
  assert.equal(options.redirect, 'error')
})

test('官方文件长超时覆盖完整正文，中途断流时丢弃残片后整份重试', async (t) => {
  const times = []
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    times.push(ms)
    return new AbortController().signal
  })
  t.mock.method(globalThis, 'fetch', async () => {
    const partial = times.length === 1
    async function* body() {
      yield Buffer.from(partial ? 'partial' : 'full')
      if (partial) throw Error('stream interrupted')
    }
    return { status: 200, body: body() }
  })
  assert.equal((await download('https://example.org/notice.PDF')).toString(), 'full')
  await download('https://example.org/a/DOC_1')
  await download('https://example.org/index')
  assert.deepEqual(times, [180000, 180000, 180000, 45000])
})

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

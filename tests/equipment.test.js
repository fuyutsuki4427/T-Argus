import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { classifyEquipment, EQUIPMENT_DOMAINS, parseDomains, sourceDomains } from '../src/equipment.js'
import { assess, checks, focus, watchTerms } from '../src/insight.js'
import { fileIndex } from '../src/reading.js'
import { roots } from '../src/eu.js'

const allDomains = ['tractor', 'harvester', 'implement']

test('domain lists accept stored and array values in canonical order', () => {
  assert.deepEqual(EQUIPMENT_DOMAINS, [
    { id: 'tractor', label: '拖拉机' },
    { id: 'harvester', label: '收获机' },
    { id: 'implement', label: '农机具' },
  ])
  assert.deepEqual(parseDomains('["implement","tractor","unknown","tractor","harvester"]'), allDomains)
  assert.deepEqual(parseDomains(['implement', 'tractor']), ['tractor', 'implement'])
  for (const raw of [null, false, '', '[', '{}', 'tractor']) assert.deepEqual(parseDomains(raw), [])
  assert.deepEqual(sourceDomains('OECD'), ['tractor'])
  assert.deepEqual(sourceDomains('EAEU'), ['tractor', 'implement'])
  for (const source of ['EU', 'ISO', 'WTO', 'SC19', 'CEMA', 'AGCO', 'AMN', 'FUTURE', 'GOVUK',
    'RESEARCH', 'PROFI', 'FUTURE_MACH', 'FARM_PROGRESS', 'OEM_OFF_HWY', 'NEWS', 'WEB', 'RSS_custom', 'custom'])
    assert.deepEqual(sourceDomains(source), allDomains)
})

test('equipment classifier follows the regulatory source and catalogue scope', () => {
  const examples = [
    [{ source: 'OECD', title: 'Harvesters and balers in the introduction' }, ['tractor']],
    [{ source: 'EAEU', ref: 'ТР ТС 031/2012' }, ['tractor', 'implement']],
    [{ source: 'EAEU', title: 'General trade release' }, []],
    [{ source: 'EU', ref: '02013R0167-20241127' }, ['tractor', 'implement']],
    [{ source: 'EU', bases: '32015R0068 · 32015R0208' }, ['tractor', 'implement']],
    [{ source: 'EU', ref: '32014R1322' }, ['tractor']],
    [{ source: 'EU', ref: '32015R0504', body: 'Vehicles in Category R' }, ['tractor', 'implement']],
    [{ source: 'EU', ref: '32018R0985' }, ['tractor']],
    [{ source: 'EU', ref: '32023R1230' }, ['harvester', 'implement']],
    [{ source: 'EU', ref: '2023/1230' }, ['harvester', 'implement']],
    [{ source: 'EU', bases: '32025R0014' }, ['harvester', 'implement']],
    [{ source: 'EU', ref: '02016R1628-20220101' }, ['harvester', 'implement']],
    [{ source: 'EU', ref: '32016R1628', body: 'Refer to Regulation (EU) No 167/2013.' }, allDomains],
    [{ source: 'EU', ref: '32025R0014', title: 'Tractors and non-road mobile machinery' }, allDomains],
    [{ source: 'ISO', file: 'https://committee.iso.org/ics/65.060.10/x/' }, ['tractor']],
    [{ source: 'ISO', file: 'https://committee.iso.org/committee/47032/x/catalogue/' }, ['tractor']],
    [{ source: 'ISO', bases: 'TC 23/SC 4' }, ['tractor']],
    [{ source: 'ISO', file: 'https://committee.iso.org/ics/65.060.50/x/' }, ['harvester']],
    [{ source: 'ISO', bases: 'ICS 65.060.20' }, ['implement']],
    [{ source: 'ISO', body: 'ICS 65.060.30' }, ['implement']],
    [{ source: 'ISO', bases: 'ICS 65.060.40' }, ['implement']],
    [{ source: 'ISO', bases: 'ICS 65.060.50 · TC 23/SC 4' }, ['tractor', 'harvester']],
    [{ source: 'ISO', bases: 'ICS 65.060.01', title: 'Agricultural equipment — general safety' }, allDomains],
    [{ source: 'ISO', file: 'https://committee.iso.org/committee/47012/x/catalogue/', title: 'Forestry machinery — safety' }, allDomains],
    [{ source: 'ISO', file: 'https://committee.iso.org/committee/47022/x/catalogue/', title: 'General agricultural machinery' }, allDomains],
    [{ source: 'ISO', bases: 'ICS 65.060.01 · ICS 65.060.30', title: 'Agricultural machinery' }, ['implement']],
    [{ source: 'ISO', bases: 'ICS 65.060.01', title: 'General noise measurement' }, []],
    [{ source: 'SC19', title: 'Equipment interfaces' }, ['tractor', 'implement']],
    [{ source: 'SC19', title: 'ISO 11783 — Serial control' }, allDomains],
    [{ source: 'SC19', title: 'Agricultural machinery and autonomous operation' }, allDomains],
    [{ source: 'WTO', body: 'HS 8701' }, ['tractor']],
    [{ source: 'WTO', body: 'HS 8433.51' }, ['harvester']],
    [{ source: 'WTO', body: 'HS 8432' }, ['implement']],
    [{ source: 'WTO', body: 'HS 8424.82' }, ['implement']],
    [{ source: 'WTO', body: 'HS 8433.20' }, ['implement']],
    [{ source: 'WTO', body: 'HS 8433.30' }, ['implement']],
    [{ source: 'WTO', body: 'HS 8433.40' }, ['implement']],
    [{ source: 'WTO', body: 'HS 8701; 8433.51, 8424.82' }, allDomains],
  ]
  for (const [input, expected] of examples) assert.deepEqual(classifyEquipment(input), expected, JSON.stringify(input))
  assert.equal(roots.length, 9)
  assert.deepEqual(roots.slice(-3), [
    '32023R1230',
    '32025R0014',
    '32016R1628',
  ])
})

test('news classification keeps specific multilingual mentions and rejects unrelated senses', () => {
  const examples = [
    ['New CLAAS combine harvester, tractor and seed drill debut', allDomains],
    ['Трактор, комбайн и Feldspritze', allDomains],
    ['新款拖拉机、联合收获机与喷雾机亮相', allDomains],
    ['Tractor Zoom reviews a cotton picker', ['harvester']],
    ['Tractor Zoom reviews tractors and a plough', ['tractor', 'implement']],
    ['Tractor Zoom reports on the used equipment market', []],
    ['Orders for agricultural machinery remain unchanged', []],
    ['How to combine your farm data and update the HTML header', []],
    ['A website redesign for a lawn tractor and garden rake retailer', []],
    ['Semi-tractors, semi-trailers, tractor-trailers and truck tractors', []],
    ['An energy harvester for industrial paint sprayers', []],
    ['Our data harvester monitors recycling balers', []],
    ['A precision planter and boom sprayer', ['implement']],
    ['A hay rake, precision drill and PTO drive shaft', ['implement']],
    ['Combine maintenance includes replacing the grain header', ['harvester']],
  ]
  for (const [title, expected] of examples)
    assert.deepEqual(classifyEquipment({ source: 'NEWS', title }), expected, title)
  assert.deepEqual(classifyEquipment({ tags: ['seed drill'], body: 'Новый комбайн' }), ['harvester', 'implement'])
  assert.deepEqual(classifyEquipment({ tags: '["农机具"]' }), ['implement'])
})

const notice = (id, title, extra = {}) => ({
  id: String(id),
  documentSymbol: 'G/TBT/N/TEST/' + id,
  notifyingMember: 'Member',
  notificationType: 'TBT',
  distributionDate: '2026-06-05T00:00:00Z',
  titlePlain: title,
  ...extra,
})

test('WTO scope requires relevant machinery and preserves citation lines', async () => {
  const { notification } = await import('../src/eping.js')
  const file = 'https://eping.wto.org'
  const row = notice(1, 'Safety of combine harvesters', {
    productsFreeTextPlain: 'Harvesting machinery',
    hsCodeText: '8433.51',
    icsCodeText: '65.060.50',
    descriptionPlain: 'Safety requirements for threshing equipment.',
    commentDeadlineDate: '2026-08-03',
  })
  const doc = notification(row, file)
  assert.deepEqual(doc.text.split('\n'), [
    'G/TBT/N/TEST/1',
    'Member',
    'TBT',
    'Distributed 2026-06-05',
    'Safety of combine harvesters',
    'Harvesting machinery',
    'HS 8433.51',
    'ICS 65.060.50',
    'Safety requirements for threshing equipment.',
    'Comment deadline 2026-08-03',
  ])
  assert.deepEqual(classifyEquipment({ source: 'WTO', body: doc.text }), ['harvester'])
  for (const row of [
    notice(2, 'Agricultural machinery: air-assisted sprayers', { hsCodeText: '8424.82' }),
    notice(3, 'Planting machinery requirements', { icsCodeText: '65.060.30' }),
    notice(4, 'Equipment for harvesting', { hsCodeText: '8433.5' }),
    notice(5, 'Agricultural machinery: general safety', { icsCodeText: '65.060.01' }),
    notice(6, 'Tractor oil'),
    notice(7, 'Farm equipment', { productsFreeTextPlain: 'Agricultural seeders and balers' }),
  ]) assert.ok(notification(row, file), row.titlePlain)
  for (const row of [
    notice(8, 'Safety of lawn mowers and garden trimmers', {
      icsCodeText: '65.060.01',
      descriptionPlain: 'Agricultural machinery safety requirements.',
    }),
    notice(9, 'Agricultural standard for cassava seed variety and grain quality'),
    notice(10, 'Steel quality control order', { icsCodeText: '77.140.10' }),
    notice(11, 'Industrial paint sprayers', { descriptionPlain: 'General machinery safety' }),
    notice(12, 'Technical requirements for semi-trailers and truck tractors'),
    notice(13, 'How to combine agricultural quality labels'),
  ]) {
    assert.equal(notification(row, file), undefined, row.titlePlain)
    assert.deepEqual(classifyEquipment({ source: 'WTO', title: row.titlePlain }), [], row.titlePlain)
  }
})

const page = (items, currentPage = 1, totalCount = items.length) =>
  JSON.stringify({ items, currentPage, totalCount, pageSize: 100 })

function wtoQuery(t, value) {
  const before = process.env.WTO_QUERY
  t.after(() => {
    if (before === undefined) delete process.env.WTO_QUERY
    else process.env.WTO_QUERY = before
  })
  if (value === undefined) delete process.env.WTO_QUERY
  else process.env.WTO_QUERY = value
}

test('WTO scans defaults in order and deduplicates overlapping terms', async (t) => {
  const { defaultTerms, scanNotifications } = await import('../src/eping.js')
  wtoQuery(t, undefined)
  assert.deepEqual(defaultTerms, [
    'tractor',
    'harvester',
    'sprayer',
    'plough',
    'seeder',
    'planter',
    'baler',
    'mower',
    'cultivator',
    'thresher',
  ])
  const terms = []
  const saved = []
  const tractor = notice(1, 'Tractors')
  const harvester = notice(2, 'Forage harvesters')
  const sprayer = notice(3, 'Agricultural sprayers')
  await scanNotifications({
    get(url) {
      const term = new URL(url).searchParams.get('freeText')
      terms.push(term)
      assert.equal(saved.length, 0)
      if (term === 'tractor') return page([tractor])
      if (term === 'harvester') return page([tractor, harvester])
      if (term === 'sprayer') return page([harvester, sprayer])
      return page([])
    },
    save: (doc) => saved.push(doc),
  })
  assert.deepEqual(terms, defaultTerms)
  assert.deepEqual(saved.map(({ key }) => key), ['1', '2', '3'])
})

test('WTO comma-separated override is atomic if a later term repeats an ID', async (t) => {
  const { scanNotifications } = await import('../src/eping.js')
  wtoQuery(t, 'freeText=harvester%2C+sprayer%2C+harvester')
  const calls = []
  const saved = []
  const first = notice(1, 'Forage harvesters')
  await assert.rejects(scanNotifications({
    get(url) {
      const query = new URL(url).searchParams
      const term = query.get('freeText')
      const n = Number(query.get('page'))
      calls.push([term, n])
      if (term === 'harvester') return page([first])
      if (n === 1)
        return page(Array.from({ length: 100 }, (_, id) => notice(id + 1, 'Agricultural sprayers')), 1, 101)
      return page([first], 2, 101)
    },
    save: (doc) => saved.push(doc),
  }), { message: 'ePing 分页重复，稍后重新采集' })
  assert.deepEqual(calls, [['harvester', 1], ['sprayer', 1], ['sprayer', 2]])
  assert.deepEqual(saved, [])
})

function cataloguePage(stage) {
  const rows = Array.from({ length: 10 }, (_, i) =>
    '<tr><td><a href="/standard/' + (i + 1) + '.html"><span class="entry-name">ISO ' + (i + 1) +
    '</span></a><div class="entry-description">Tools &amp; machinery</div></td>' +
    '<td data-title="Stage">' + stage + '</td></tr>',
  )
  return Buffer.from('<table>' + rows.join('\n') + '</table>')
}

test('ISO catalogue coverage accumulates metadata while keeping the original text and bytes', async () => {
  const { catalogue, catalogues, scanCatalogues } = await import('../src/catalogue.js')
  const bytes = cataloguePage('60.60')
  const [legacy] = catalogue(bytes, catalogues[0])
  const saved = []
  const fetched = []
  await scanCatalogues({
    get: (file) => (fetched.push(new URL(file).pathname), bytes),
    save: (doc) => saved.push(doc),
  })
  assert.deepEqual(fetched, [
    '/ics/65.060.10/x/',
    '/ics/65.060.50/x/',
    '/ics/65.060.20/x/',
    '/ics/65.060.30/x/',
    '/ics/65.060.40/x/',
    '/ics/65.060.01/x/',
    '/committee/47012/x/catalogue/',
    '/committee/47022/x/catalogue/',
    '/committee/47032/x/catalogue/',
  ])
  assert.equal(saved.length, 10)
  assert.equal(saved[0].bases, [
    'ICS 65.060.10',
    'ICS 65.060.50',
    'ICS 65.060.20',
    'ICS 65.060.30',
    'ICS 65.060.40',
    'ICS 65.060.01',
    'TC 23/SC 2',
    'TC 23/SC 3',
    'TC 23/SC 4',
  ].join(' · '))
  assert.equal(saved[0].text, 'ISO 1\nTools & machinery\nStage 60.60')
  assert.equal(saved[0].text, legacy.text)
  assert.deepEqual(saved[0].bytes, legacy.bytes)
  await assert.rejects(scanCatalogues({
    get: (file) => file.includes('65.060.50') ? cataloguePage('40.20') : bytes,
    save: () => assert.fail('Catalogue saved before cross-catalogue validation'),
  }), /不一致/)

  const { standard } = await import('../src/sources.js')
  const dataset = standard(JSON.stringify({
    id: 10, reference: 'ISO 10', title: { en: 'Test limits' }, currentStage: 6060, icsCode: ['65.060.50'],
  }))
  assert.equal(dataset.bases, 'ICS 65.060.50')
  assert.deepEqual(classifyEquipment({ source: 'ISO', ...dataset, body: dataset.text }), ['harvester'])
  assert.doesNotMatch(dataset.text, /65\.060\.50/)
})

const record = (key, title, extra = {}) => ({
  key,
  title,
  ref: key,
  kind: '测试',
  ext: 'html',
  url: 'https://example.org/' + key,
  text: title,
  bytes: Buffer.from(title),
  ...extra,
})

test('legacy SQLite migration backfills only domain metadata with intact archives and reports', async (t) => {
  const { openStore } = await import('../src/store.js')
  const dir = mkdtempSync(join(tmpdir(), 'argus-equipment-'))
  let s
  t.after(() => {
    s?.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  s = openStore(dir)
  const law = s.save('EU', record('32025R0014', 'Non-road mobile machinery'), true)
  const story = s.save('PROFI', record('story', 'Product launch'), true)
  const macro = s.save('PROFI', record('macro', 'Orders have fallen'), true)
  const iso = s.save('ISO', record('iso', 'Test procedure'), true)
  s.exec('UPDATE intel SET tags=? WHERE vid=?', '["seed drill"]', story)
  s.exec('INSERT INTO analysis VALUES (?,?,?,?)', law, '2026-06-05', 'test', '{"summary":"Archive"}')
  const archives = [
    'SELECT id,digest,sha,body FROM version ORDER BY id',
    'SELECT * FROM blob ORDER BY hash',
    'SELECT * FROM analysis ORDER BY vid',
    'SELECT * FROM tracking ORDER BY vid',
    'SELECT * FROM intel ORDER BY vid',
  ]
  const before = archives.map((sql) => s.all(sql))
  s.db.exec('ALTER TABLE version DROP COLUMN domains')
  s.db.close()
  s = undefined
  s = openStore(dir)
  assert.equal(s.all('PRAGMA table_info(version)').find((col) => col.name === 'domains').type, 'TEXT')
  assert.deepEqual(archives.map((sql) => s.all(sql)), before)
  assert.deepEqual(s.detail(law).domains, ['harvester', 'implement'])
  assert.deepEqual(s.detail(story).domains, ['implement'])
  assert.deepEqual(s.detail(macro).domains, [])
  assert.equal(s.one('SELECT domains FROM version WHERE id=?', macro).domains, '[]')
  assert.equal(s.save('ISO', record('iso', 'Test procedure', { bases: 'ICS 65.060.50' })), undefined)
  assert.deepEqual(s.detail(iso).domains, ['harvester'])
  assert.equal(s.detail(iso).digest, before[0].find((row) => row.id === iso).digest)
  s.exec('UPDATE version SET domains=NULL WHERE id=?', story)
  assert.deepEqual(s.detail(story).domains, ['implement'])
  s.db.close()
  s = undefined
  s = openStore(dir)
  assert.equal(s.one('SELECT domains FROM version WHERE id=?', story).domains, '["implement"]')
})

function rss(items) {
  return Buffer.from('<rss version="2.0"><channel><title>Equipment</title>' + items
    .map((title, i) => '<item><title>' + title + '</title><link>https://example.org/' + i + '</link></item>')
    .join('') + '</channel></rss>')
}

test('new news channels use the designated feeds and filter general-purpose results', async () => {
  const { channels } = await import('../src/channels.js')
  const items = [
    'A combine harvester and agricultural sprayer',
    'Farm equipment emissions rules',
    'An ag-OEM invests in engines',
    'Industrial paint sprayers',
    'Construction cranes and generators',
    'Cassava seed variety trials',
    'Tractor Zoom wage report',
  ]
  for (const [source, url, count] of [
    ['PROFI', 'https://www.profi.co.uk/feed/', 7],
    ['FUTURE_MACH', 'https://www.futurefarming.com/machinery/feed/', 7],
    ['FARM_PROGRESS', 'https://www.farmprogress.com/rss.xml', 3],
    ['OEM_OFF_HWY', 'https://www.oemoffhighway.com/rss', 3],
  ]) {
    const docs = []
    await channels[source].scan({
      get: (file) => {
        assert.equal(file, url)
        return rss(items)
      },
      save: (doc) => docs.push(doc),
    })
    assert.deepEqual(docs.map((doc) => doc.title), items.slice(0, count), source)
  }
})

test('GOV.UK finds new equipment in both queries and Crossref changes the query scope', async () => {
  const { channels } = await import('../src/channels.js')
  const calls = []
  const policies = []
  const shared = { link: '/policy/machinery', title: 'Agricultural machinery and safety' }
  await channels.GOVUK.scan({
    get(url) {
      const term = new URL(url).searchParams.get('q')
      calls.push(term)
      const results = term === 'agricultural tractors'
        ? [shared, { link: '/tractor-tests', title: 'Tractor driving test' }]
        : [shared, { link: '/harvesters', title: 'Combining harvester safety' }, { link: '/tillage', title: 'Tillage planters' }]
      return JSON.stringify({ results })
    },
    save: (doc) => policies.push(doc),
  })
  assert.deepEqual(calls, ['agricultural tractors', 'agricultural machinery harvester'])
  assert.deepEqual(policies.map(({ title }) => title), [
    'Agricultural machinery and safety',
    'Combining harvester safety',
    'Tillage planters',
  ])

  const titles = [
    'Field losses in combine harvesters',
    'Agricultural implement depth control',
    'Historical semi-trailer tractor test',
    'Atmospheric monitoring',
  ]
  for (const [term, prefix] of [
    ['tractor', 'agricultural tractor'],
    ['harvester', 'combine harvester'],
    ['sprayer', 'agricultural implement'],
  ]) {
    const papers = []
    await channels.RESEARCH.scan({
      plan: (mode) => (assert.equal(mode, 'research'), term),
      get(url) {
        assert.equal(new URL(url).searchParams.get('query.title'), prefix + ' ' + term)
        return JSON.stringify({ message: { items: titles.map((title, i) => ({ title: [title], DOI: '10.1234/' + i })) } })
      },
      save: (doc) => papers.push(doc),
    })
    assert.deepEqual(papers.map(({ title }) => title), titles.slice(0, 2))
  }
})

test('industry assessments cap the equipment boost and link the new disciplines', () => {
  const date = new Date().toISOString().slice(0, 10)
  const harvest = assess('PROFI', record('harvest', 'CLAAS combine harvester with grain header', { date }))
  const implement = assess('PROFI', record('implement', 'Kuhn sprayer and seed drill', { date }))
  const mixed = assess('PROFI', record('mixed', 'Krone baler, tractor and combine harvester', { date }))
  assert.ok(harvest.reasons.includes('收获机 +24'))
  assert.ok(harvest.reasons.includes('标题直指整机 +8'))
  assert.ok(harvest.tags.includes('收获与脱粒'))
  assert.ok(implement.reasons.includes('农机具 +24'))
  assert.ok(implement.tags.includes('植保与打捆'))
  assert.ok(implement.tags.includes('耕整与播植'))
  assert.ok(implement.tags.includes('KUHN'))
  assert.deepEqual(mixed.reasons.filter((r) => r.endsWith('+24')), ['拖拉机 +24'])
  assert.deepEqual(mixed.reasons.filter((r) => r === '标题直指整机 +8'), ['标题直指整机 +8'])
  assert.ok(mixed.tags.includes('KRONE'))
  assert.ok(watchTerms('ISO 4254-7', '').includes('harvester'))
  assert.ok(watchTerms('ISO 16119-3', '').includes('sprayer'))
  for (const ref of ['02023R1230', '02025R0014', '02016R1628', '32025R0014'])
    assert.ok(watchTerms(ref, '').includes('implement'))
  assert.equal(focus[0], 'tractor')
  assert.ok(['harvester', 'implement', 'sprayer'].every((item) => focus.includes(item)))

  const hints = checks('Harvester with 10 m header and 15 t/h capacity\nSprayer rates 11 ha/h, 30 L/min and 50 L/ha\nBaler 50 bushels')
  for (const unit of ['10 m', '15 t/h', '11 ha/h', '30 L/min', '50 L/ha', '50 bushels'])
    assert.ok(hints.some(({ action }) => action.includes(unit)), unit)
  assert.ok(hints.some(({ name, n }) => name === '植保与打捆' && n === 2))
  assert.match(fileIndex(['〔PDF 3〕', 'Harvester requirements under NRMM'])[0], /^p3 L2 /)
})

test('EU scan upgrades a legacy json index record when promoted to a base act', async () => {
  const { sources } = await import('../src/sources.js')
  const { roots } = await import('../src/eu.js')
  const bindings = roots.map((id, i) => ({
    base: { value: id },
    id: { value: id === '32016R1628' ? '32016R1628' : '32026R000' + i },
    ...(id === '32016R1628'
      ? {}
      : { rel: { value: 'http://publications.europa.eu/ontology/cdm#resource_legal_amends_resource_legal' } }),
    date: { value: '2016-09-14' },
    title: { value: 'Regulation (EU) 2016/1628 on non-road mobile machinery emissions' },
    item: { value: 'https://publications.europa.eu/resource/cellar/11111111-1111-1111-1111-11111111111' + i },
    format: { value: 'html' },
  }))
  const htmlDoc = Buffer.from('<html><body><p>Regulation (EU) 2016/1628 Article 1 governs gaseous and particulate pollutant emission limits for non-road mobile machinery engines including combine harvesters and self-propelled agricultural equipment.</p></body></html>')
  const saved = []
  await sources.EU.scan({
    baseline: false,
    latest: (key) =>
      key === '32016R1628'
        ? { id: 30, ref: '32016R1628', date: '2016-09-14', ext: 'json', pending: 0, file: 'legacy' }
        : { id: 1, ref: key, date: '2026-12-30', ext: 'html', pending: 0, file: 'existing' },
    get: async (url) =>
      url.includes('/sparql') ? Buffer.from(JSON.stringify({ results: { bindings } })) : htmlDoc,
    save: (doc) => saved.push(doc),
  })
  const upgraded = saved.find((d) => d.key === '32016R1628')
  assert.ok(upgraded)
  assert.equal(upgraded.kind, '基础法规')
  assert.equal(upgraded.ext, 'html')
  assert.match(upgraded.text, /Regulation \(EU\) 2016\/1628/)
})


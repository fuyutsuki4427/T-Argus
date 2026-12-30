import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { stats } from '../src/agent.js'
import { createRunner } from '../src/runner.js'
import { saveAiSettings } from '../src/settings.js'
import { now, openStore } from '../src/store.js'
import {
  describeTitleContext,
  needsTranslation,
  normalizeTitle,
  pendingTitles,
  titleHash,
  translateBatch,
  translateVersionTitle,
  translationCounts,
} from '../src/translate.js'

function makeStore(t, init) {
  const dir = mkdtempSync(join(tmpdir(), 'argus-translate-'))
  let store
  t.after(() => {
    store?.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  init?.(dir)
  store = openStore(dir)
  return {
    get store() { return store },
    reopen() {
      store.db.close()
      store = undefined
      store = openStore(dir)
      return store
    },
  }
}

const makeDoc = (key, title, text = title, extra = {}) => ({
  key, ref: key, title, text, bytes: Buffer.from(text), kind: '档案', ext: 'html',
  url: 'https://example.org/' + key, date: now().slice(0, 10), ...extra,
})

function withEnv(t, env) {
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key]
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

function configure(t, store, baseUrl, api = 'openai-completions') {
  withEnv(t, { AI_AUTO_TRANSLATE: undefined, AI_CALLS_PER_DAY: '0', PUBLIC_SOURCES_ONLY: undefined })
  saveAiSettings(store, {
    mode: 'direct', api, baseUrl, apiKey: 'title-translation-mock-key',
    model: 'title-mock', reasoning: 'high', autoAnalyze: false,
  })
}

const data = (payload) => `data: ${JSON.stringify(payload)}\n\n`
const event = (type, payload) => `event: ${type}\n` + data({ type, ...payload })

function completionSse(text, model) {
  const chunk = (delta, finish_reason) => data({
    id: 'c1', object: 'chat.completion.chunk', created: 1, model,
    choices: [{ index: 0, delta, finish_reason }],
    usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
  })
  return chunk({ role: 'assistant', content: text }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n'
}

function responsesSse(text) {
  const item = { id: 'm1', type: 'message', role: 'assistant', status: 'in_progress', content: [] }
  const completed = { ...item, status: 'completed', content: [{ type: 'output_text', text }] }
  return event('response.created', { response: { id: 'r1', status: 'in_progress' } }) +
    event('response.output_item.added', { output_index: 0, item }) +
    event('response.output_text.delta', { output_index: 0, content_index: 0, delta: text }) +
    event('response.output_item.done', { output_index: 0, item: completed }) +
    event('response.completed', {
      response: {
        id: 'r1', status: 'completed', output: [completed],
        usage: { input_tokens: 21, output_tokens: 9, total_tokens: 30 },
      },
    })
}

const messageText = (message) =>
  typeof message?.content === 'string' ? message.content : message?.content?.map((part) => part.text).join('')

async function mockAi(t, reply) {
  const calls = []
  const server = createServer(async (req, res) => {
    try {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const body = JSON.parse(raw)
      const messages = body.messages || body.input
      const system = body.instructions || messageText(messages.find((m) => ['system', 'developer'].includes(m.role)))
      const items = JSON.parse(messageText(messages.find((m) => m.role === 'user')))
      calls.push({ path: req.url, auth: req.headers.authorization, body, system, items })
      const result = await reply(items, calls.length)
      if (result && typeof result === 'object' && result.status) {
        res.writeHead(result.status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: result.error || 'upstream error' } }))
        return
      }
      const text = result
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(req.url === '/v1/responses' ? responsesSse(text) : completionSse(text, body.model))
    } catch {
      res.writeHead(500).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return { calls, baseUrl: `http://127.0.0.1:${server.address().port}/v1` }
}

async function waitFor(predicate) {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'translation did not reach the expected state')
    await sleep(10)
  }
}

test('title normalization and translation eligibility', () => {
  assert.equal(normalizeTitle(' ISO\t11783\nTractors '), 'ISO 11783 Tractors')
  assert.equal(titleHash(' ISO\t11783 '), titleHash('ISO 11783'))
  for (const title of ['Agricultural tractors', 'Безопасность тракторов', 'ISO 11783 农机', 'New tractors 农机标准'])
    assert.equal(needsTranslation(title), true, title)
  for (const title of ['', ' \n ', null, '11783-2:2025', '农用拖拉机安全', 'ISO 11783 农机数据通信标准'])
    assert.equal(needsTranslation(title), false, String(title))
})

test('title context distinguishes genre and includes available metadata', () => {
  for (const source of ['EU', 'EAEU', 'OECD'])
    assert.match(describeTitleContext({ source }), /^政府\/国际组织农机技术法规与测试规范标题/)
  assert.match(describeTitleContext({ source: 'WTO' }), /TBT\/SPS.*法规通报标题/)
  for (const source of ['ISO', 'SC19'])
    assert.match(describeTitleContext({ source }), /^国际标准（ISO）目录标题/)
  for (const source of ['AMN', 'FUTURE', 'AGCO'])
    assert.match(describeTitleContext({ source, category: '市场信息' }), /行业新闻\/市场资讯标题.*市场信息/)
  assert.match(describeTitleContext({ source: 'RESEARCH' }), /^学术论文标题/)
  assert.match(describeTitleContext({ source: 'ISO', kind: '标准', ref: 'ISO 11783', domains: '["tractor"]' }),
    /类型：标准.*编号：ISO 11783.*设备：拖拉机/)
  assert.match(describeTitleContext({ source: 'unknown' }), /^农机法规或标准标题/)
})

for (const api of ['openai-completions', 'openai-responses']) {
  test(`title translation persistence and context injection through ${api}`, async (t) => {
    const fixture = makeStore(t)
    const { store } = fixture
    const lawTitle = '(EU) 2023/1230 machinery safety'
    const newsTitle = 'New non-road mobile machinery reaches market'
    const paperTitle = 'Grain loss in combine harvesters'
    const chinese = {
      [lawTitle]: '(EU) 2023/1230 机械安全',
      [newsTitle]: '新款非道路移动机械上市',
      [paperTitle]: '联合收获机谷物损失研究',
    }
    const { calls, baseUrl } = await mockAi(t, (items) => {
      const translations = Object.fromEntries(items.map(({ key, title }) => [key, ` ${chinese[title]} `]))
      return '<think>内部推理</think>\n```json\n' + JSON.stringify(translations) + '\n```'
    })
    configure(t, store, baseUrl, api)

    const older = store.save('EU', makeDoc('32023R1230', lawTitle), true)
    const law = store.save('EU', makeDoc('32023R1230', '  (EU) 2023/1230\t machinery safety ',
      'Revised machinery safety provisions under (EU) 2023/1230.'), true)
    const news = store.save('AMN', makeDoc('industry', newsTitle, 'Machinery safety for non-road mobile machinery.'), true)
    const peer = store.save('FUTURE', makeDoc('industry', newsTitle, 'Non-road mobile machinery and machinery safety.'), true)
    const paper = store.save('RESEARCH', makeDoc('paper', paperTitle), true)
    store.save('ISO', makeDoc('local', '联合收获机试验方法'), true)

    const pending = pendingTitles(store)
    assert.deepEqual(pending.map(({ vid }) => vid), [paper, peer, law])
    assert.equal(pendingTitles(store, 1, new Set([titleHash(paperTitle)]))[0].vid, peer)
    assert.deepEqual(translationCounts(store), { total: 3, translated: 0, pending: 3 })
    const result = await translateBatch(store, pending)
    assert.deepEqual(result, { translated: 3, failedHashes: [], model: 'title-mock',
      usage: { total: 30, input: 21, output: 9 } })
    assert.equal(calls.length, 1)
    const [{ path, auth, body, system, items }] = calls
    assert.equal(path, api === 'openai-responses' ? '/v1/responses' : '/v1/chat/completions')
    assert.equal(auth, 'Bearer title-translation-mock-key')
    assert.equal(body.model, 'title-mock')
    assert.equal(body.reasoning_effort, undefined)
    assert.equal(body.reasoning, undefined)
    assert.match(system, /非道路移动机械.*法规\/标准.*行业新闻\/资讯.*学术论文/)
    assert.match(system, /ISO 11783.*ISOBUS.*ROPS.*FOPS.*PTO/)
    assert.match(system, /不可信数据/)
    assert.deepEqual(items.map(({ title }) => title), [paperTitle, newsTitle, lawTitle])
    assert.match(items[0].context, /^学术论文标题/)
    assert.match(items[1].context, /^行业新闻\/市场资讯标题.*分类：/)
    assert.match(items[2].context, /^政府\/国际组织农机技术法规与测试规范标题/)
    assert.deepEqual(pendingTitles(store), [])
    assert.deepEqual(translationCounts(store), { total: 3, translated: 3, pending: 0 })

    assert.deepEqual({ ...store.one('SELECT vid,kind,tokens,input,output FROM usage') },
      { vid: null, kind: 'translate', tokens: 30, input: 21, output: 9 })
    const ai = stats(store)
    assert.equal(ai.limit, 0)
    assert.equal(ai.calls, 0)
    assert.equal(ai.translateCalls, 1)
    assert.equal(ai.translateTokens, 30)
    assert.equal(ai.recent[0].kind, 'translate')
    assert.equal(ai.history[0].calls, 1)
    assert.equal(store.one('SELECT count(*) n FROM title_translation').n, 3)
    assert.match(store.one('SELECT context_kind FROM title_translation WHERE hash=?', titleHash(paperTitle)).context_kind,
      /^学术论文标题/)

    const reopened = fixture.reopen()
    assert.equal(reopened.titleMap().size, 3)
    assert.equal(reopened.titleFor(lawTitle), chinese[lawTitle])
    assert.equal(reopened.titleFor('Uncached title'), '')
    assert.equal(reopened.detail(older).titleZh, chinese[lawTitle])
    assert.equal(reopened.detail(law).title, '  (EU) 2023/1230\t machinery safety ')
    assert.equal(reopened.detail(law).coverage.find(({ id }) => id === news).titleZh, chinese[newsTitle])
    assert.equal(reopened.detail(news).intel.peers.find(({ id }) => id === peer).titleZh, chinese[newsTitle])
    assert.equal(reopened.detail(news).related.find(({ id }) => id === law).titleZh, chinese[lawTitle])
  })
}

test('usage migration preserves legacy analysis rows across reopen', (t) => {
  const { reopen } = makeStore(t, (dir) => {
    const legacy = new DatabaseSync(join(dir, 'argus.db'))
    try {
      legacy.exec(`CREATE TABLE usage(id INTEGER PRIMARY KEY,created TEXT,vid INTEGER,tokens INTEGER DEFAULT 0,input INTEGER,output INTEGER)`)
      legacy.prepare('INSERT INTO usage(created,vid,tokens,input,output) VALUES (?,?,?,?,?)').run(now(), 1, 20, 15, 5)
    } finally {
      legacy.close()
    }
  })
  const migrated = reopen()
  const ai = stats(migrated)
  assert.equal(ai.calls, 1)
  assert.equal(ai.tokens, 20)
  assert.equal(ai.translateCalls, 0)
  assert.equal(ai.recent[0].kind, 'analysis')
})

test('manual title translation replaces cached results and rejects invalid replies', async (t) => {
  const { store } = makeStore(t)
  configure(t, store, 'http://127.0.0.1:1/v1')
  const vid = store.save('EU', makeDoc('law', 'Tractor test'), true)
  const cn = store.save('EU', makeDoc('cn', '拖拉机试验'), true)
  const streamImpl = (text, stopReason = 'stop') => (model, context, options) => {
    assert.equal(model.reasoning, false)
    assert.deepEqual(context.messages.map(({ role }) => role), ['system', 'user'])
    assert.equal(options.reasoning, undefined)
    assert.equal(options.maxTokens, 1200)
    assert.equal(options.maxRetries, 0)
    return { result: async () => ({ stopReason, content: [{ type: 'text', text }],
      usage: { totalTokens: 4, input: 3, output: 1 } }) }
  }
  for (const titleZh of ['拖拉机试验', '农用拖拉机测试']) {
    assert.deepEqual(await translateVersionTitle(store, vid, { streamImpl: streamImpl(JSON.stringify({ 1: titleZh })) }),
      { titleZh, skipped: false, model: 'title-mock' })
  }
  assert.deepEqual(await translateVersionTitle(store, cn), { titleZh: '', skipped: true, model: '' })
  const items = [{ hash: titleHash('Tractor test'), vid, title: 'Tractor test' }]
  await assert.rejects(translateBatch(store, items, { streamImpl: streamImpl('[]') }), /JSON 对象/)
  await assert.rejects(translateBatch(store, items, { streamImpl: streamImpl('{"1":"有效"}', 'length') }), /被截断/)
  const failed = await translateBatch(store, items, { streamImpl: streamImpl(JSON.stringify({ 1: '过'.repeat(241) })) })
  assert.deepEqual(failed.failedHashes, [items[0].hash])
  assert.equal(failed.translated, 0)
  assert.equal(store.detail(vid).titleZh, '农用拖拉机测试')
  assert.equal(stats(store).translateCalls, 5)
  assert.equal(stats(store).translateTokens, 20)
})

test('translation reuses the configured Magpie model and lease transport', async (t) => {
  const { store } = makeStore(t)
  const token = 'a'.repeat(64)
  withEnv(t, { AI_RELAY_DIR: store.dir, AI_MODEL: 'magpie-title-mock', AI_CALLS_PER_DAY: '0' })
  writeFileSync(join(store.dir, 'session.json'), JSON.stringify({
    id: 'b'.repeat(32), token, expires: Date.now() + 60000, model: 'magpie-title-mock',
  }))
  const vid = store.save('EU', makeDoc('law', 'Agricultural tractor safety'), true)
  const result = await translateVersionTitle(store, vid, { streamImpl(model, context, options) {
    assert.equal(model.id, 'magpie-title-mock')
    assert.equal(model.api, 'openai-responses')
    assert.equal(model.baseUrl, 'http://127.0.0.1/v1')
    assert.deepEqual(context.messages[0].toolsAdded?.map((t) => t.name), ['read'])
    assert.equal(options.apiKey, token)
    assert.equal(typeof options.fetch, 'function')
    return { result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text: '{"1":"农用拖拉机安全"}' }] }) }
  } })
  assert.equal(result.model, 'magpie-title-mock')
  assert.equal(result.titleZh, '农用拖拉机安全')
})

test('patrol completion translates titles in the background only when enabled', async (t) => {
  const { store } = makeStore(t)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  t.after(() => release())
  const { calls, baseUrl } = await mockAi(t, async () => {
    await gate
    return '{"1":"新款农用拖拉机"}'
  })
  configure(t, store, baseUrl)
  let scan = 0
  const runner = createRunner(store, undefined, { EU: {
    name: 'EU',
    async scan({ save }) {
      scan++
      save(makeDoc('law-' + scan, 'Agricultural tractor ' + scan))
    },
  } })
  assert.equal(runner.translationStatus().autoTranslateTitles, true)
  await runner.tick('EU')
  assert.equal(runner.busy, '')
  assert.equal(runner.patrolStatus().active, null)
  assert.equal(runner.translationStatus().running, true)
  release()
  await waitFor(() => !runner.translationStatus().running)
  assert.equal(calls.length, 1)
  assert.equal(runner.translationStatus().translated, 1)
  assert.equal(runner.translationStatus().lastBatchCount, 1)
  assert.ok(runner.translationStatus().lastRunAt)

  saveAiSettings(store, { autoTranslateTitles: false })
  await runner.tick('EU')
  assert.equal(runner.translationStatus().running, false)
  assert.equal(runner.translationStatus().pending, 1)
  assert.equal(calls.length, 1)
})

test('missing batch items cool down, and force or a manual title can retry', async (t) => {
  const { store } = makeStore(t)
  const { calls, baseUrl } = await mockAi(t, (items, n) =>
    n <= 2 ? '{}' : JSON.stringify(Object.fromEntries(items.map(({ key }) => [key, '农机译文']))))
  configure(t, store, baseUrl)
  const oldest = store.save('EU', makeDoc('old', 'Tractor safety'), true)
  store.save('EU', makeDoc('new', 'Combine safety'), true)
  const runner = createRunner(store)
  const startVersion = runner.version
  await runner.translateTitles({ batchSize: 1 })
  assert.deepEqual(calls.map(({ items }) => items[0].title), ['Combine safety', 'Tractor safety'])
  assert.equal(runner.translationStatus().pending, 2)
  assert.match(runner.translationStatus().lastError, /缺失或无效/)
  assert.ok(runner.version >= startVersion + 4)
  await runner.translateTitles()
  assert.equal(calls.length, 2)

  assert.deepEqual(await runner.translateOne(oldest), { titleZh: '农机译文', skipped: false, model: 'title-mock' })
  assert.equal(runner.translationStatus().pending, 1)
  saveAiSettings(store, { autoTranslateTitles: false })
  await runner.translateTitles({ force: true, drain: false })
  assert.equal(calls.length, 4)
  assert.equal(runner.translationStatus().pending, 0)
})

test('batch content errors cool down failing batch without blocking later titles', async (t) => {
  const { store } = makeStore(t)
  const { calls, baseUrl } = await mockAi(t, (items, n) =>
    n === 1 ? '未返回 JSON' : JSON.stringify(Object.fromEntries(items.map(({ key }) => [key, '农机安全']))),
  )
  configure(t, store, baseUrl)
  const oldest = store.save('EU', makeDoc('old-law', 'Older tractor lighting rule'), true)
  const newest = store.save('EU', makeDoc('new-law', 'Tractor safety provisions'), true)
  const runner = createRunner(store)
  await runner.translateTitles({ batchSize: 1 })
  assert.equal(calls.length, 2)
  assert.equal(runner.translationStatus().running, false)
  assert.equal(store.detail(oldest).titleZh, '农机安全')
  assert.equal(store.detail(newest).titleZh, '')
  assert.equal(runner.translationStatus().pending, 1)
  // Failing title is cooled down on immediate next tick
  await runner.translateTitles({ batchSize: 1 })
  assert.equal(calls.length, 2)
  // Force clears cooldown and retries the previously failed title
  await runner.translateTitles({ force: true, drain: false, batchSize: 1 })
  assert.equal(calls.length, 3)
  assert.equal(store.detail(newest).titleZh, '农机安全')
  assert.equal(runner.translationStatus().pending, 0)
  assert.equal(runner.translationStatus().lastError, '')
})

test('batch errors stop the drain and force clears backoff', async (t) => {
  const { store } = makeStore(t)
  const { calls, baseUrl } = await mockAi(t, (_, n) =>
    n === 1 ? { status: 503, error: 'upstream 503' } : '{"1":"农机安全"}',
  )
  configure(t, store, baseUrl)
  store.save('EU', makeDoc('law', 'Tractor safety provisions'), true)
  const runner = createRunner(store)
  await runner.translateTitles()
  assert.equal(runner.translationStatus().running, false)
  assert.equal(runner.translationStatus().pending, 1)
  assert.match(runner.translationStatus().lastError, /503|失败/)
  await runner.translateTitles()
  assert.equal(calls.length, 1)
  await runner.translateTitles({ force: true, drain: false })
  assert.equal(calls.length, 2)
  assert.equal(runner.translationStatus().pending, 0)
  assert.equal(runner.translationStatus().lastError, '')
})

test('manual and batch title translations serialize without overlapping model calls', async (t) => {
  const { store } = makeStore(t)
  let inflight = 0
  let maxInflight = 0
  const { baseUrl } = await mockAi(t, async (items) => {
    inflight++
    maxInflight = Math.max(maxInflight, inflight)
    await new Promise((r) => setTimeout(r, 60))
    inflight--
    return JSON.stringify(Object.fromEntries(items.map(({ key }) => [key, '串行译文'])))
  })
  configure(t, store, baseUrl)
  const first = store.save('EU', makeDoc('s1', 'Tractor braking standard'), true)
  const second = store.save('EU', makeDoc('s2', 'Harvester safety rule'), true)
  const runner = createRunner(store)
  await Promise.all([runner.translateTitles({ batchSize: 1 }), runner.translateOne(first)])
  assert.equal(maxInflight, 1)
  assert.equal(store.detail(first).titleZh, '串行译文')
  assert.equal(store.detail(second).titleZh, '串行译文')
})

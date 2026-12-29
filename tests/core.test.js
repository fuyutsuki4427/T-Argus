import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { openStore } from '../src/store.js'
import { compare, html, hash } from '../src/content.js'
import { analyze, stats, verify } from '../src/agent.js'
import { sources, standard, euDocuments } from '../src/sources.js'
import { createRunner } from '../src/runner.js'

function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'argus-test-'))
  const s = openStore(dir)
  t.after(() => {
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return s
}
const sample = (text) => ({
  ref: 'abc',
  key: 'abc',
  title: 'test',
  url: 'https://example.org',
  kind: '测试',
  text,
  bytes: Buffer.from(text),
  ext: 'html',
})
const report = {
  summary: '新文本',
  impact: '待核查',
  action: '核对',
  uncertainty: '未确认',
  evidence: [{ version: 'current', line: 1, quote: 'Tractor test' }],
}

test('历史链保留内容回退，完全相同的快照去重，基线不推送', (t) => {
  const s = database(t)
  const a = sample('Tractor test'),
    b = sample('Tractor test changed')
  assert.equal(s.save('EU', a, true), 1)
  assert.equal(s.save('EU', a), undefined)
  assert.equal(s.all('select * from job').length, 0)
  s.save('EU', b)
  const d = s.detail(s.save('EU', a))
  assert.equal(d.history.length, 3)
  assert.equal(d.prior.body, b.text)
  assert.equal(d.sha, hash(a.bytes))
  assert.equal(s.all('select * from blob').length, 2)
  assert.equal(d.event, '变更')
})
test('OECD 修订说明不进入自动分析，也不能手动外发', async (t) => {
  const s = database(t)
  for (const key of ['AI_API_KEY', 'AI_MODEL']) {
    const previous = process.env[key]
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
    process.env[key] = 'test-only'
  }
  const id = s.save('OECD', { ...sample('Restricted Use'), key: 'amendments' })
  assert.equal(s.detail(id).localOnly, true)
  assert.equal(s.all("select * from job where kind='AI'").length, 0)
  await assert.rejects(analyze(s, s.detail(id)), /本地复核/)
})
test('Magpie 离线和心跳过期时保留队列与次数，状态仅显示连接情况', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-relay-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const s = database(t)
  for (const key of ['AI_RELAY_DIR', 'AI_MODEL', 'AI_API_KEY', 'WEBHOOK_URL']) {
    const previous = process.env[key]
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  Object.assign(process.env, { AI_RELAY_DIR: dir, AI_MODEL: 'test', AI_API_KEY: '', WEBHOOK_URL: '' })
  s.save('EU', sample('Tractor test'))
  const runner = createRunner(s)
  assert.equal(stats(s).relayOnline, false)
  await runner.work()
  const session = { id: 'e'.repeat(32), token: 'a'.repeat(64), model: 'test' }
  function heartbeat(expires) {
    writeFileSync(join(dir, 'session.json'), JSON.stringify({ ...session, expires }))
  }
  heartbeat(Date.now() + 40000)
  assert.equal(stats(s).relayOnline, true)
  assert.ok(!JSON.stringify(stats(s)).includes(session.token))
  heartbeat(Date.now() - 1)
  await runner.work()
  assert.equal(stats(s).relayOnline, false)
  const job = s.one("SELECT * FROM job WHERE kind='AI'")
  assert.equal(job.status, '等待')
  assert.equal(job.tries, 0)
  assert.equal(stats(s).calls, 0)
})
test('脚注重排保留差异，数字限值不被隐藏', () => {
  const changes = compare('Article 7\nSpeed 40 ( 2 )\nLimit 9', 'Article 7\nSpeed 40 ( 3 )\nLimit 8')
  assert.equal(changes.length, 4)
  assert.deepEqual(
    changes.filter((r) => !r.editorial).map((r) => r.text),
    ['Limit 9', 'Limit 8'],
  )
  assert.equal(changes.at(-1).section, 'Article 7')
})
test('目录正文净化与空白折叠', () => {
  assert.equal(
    html(Buffer.from('<nav>ignore</nav><p>A&nbsp; B</p><script>bad</script><p>C</p>')).text,
    'A B\nC',
  )
})
test('ISO 过滤且保留阶段', () => {
  assert.equal(standard(JSON.stringify({ title: { en: 'Clothes' } })), undefined)
  assert.match(
    standard(
      JSON.stringify({ id: 10, reference: 'ISO 10', title: { en: 'Tractors' }, currentStage: 6060 }),
    ).text,
    /6060/,
  )
})
test('互相关联的合并文本不能串版，非官方链接不下载', () => {
  const row = (id, base) => ({
    id: { value: id },
    base: { value: base },
    date: { value: id.slice(-8) },
    title: { value: 'Regulation' },
    rel: { value: 'x#act_consolidated_consolidates_resource_legal' },
    item: { value: 'https://example.org/DOC_1' },
  })
  const docs = euDocuments([
    row('02013R0167-20260802', '32013R0167'),
    row('02013R0167-20241127', '32014R1322'),
    row('02013R0167-20190418', '32013R0167'),
  ])
  assert.deepEqual(
    docs.map((x) => x.date),
    ['20190418', '20260802'],
  )
  assert.equal(docs[0].file, undefined)
})
test('单轮互斥，异常不推进成功时间，后续正常扫描恢复', async (t) => {
  const s = database(t),
    runner = createRunner(s)
  const before = sources.EU.scan
  t.after(() => (sources.EU.scan = before))
  sources.EU.scan = async () => {
    throw Error('模拟失败')
  }
  const active = runner.tick('EU')
  assert.equal(await runner.tick('EU'), false)
  await active
  assert.equal(s.one("select success from feed where source='EU'").success, null)
  sources.EU.scan = async ({ save }) => save(sample('abc'))
  await runner.tick('EU')
  assert.equal(s.one("select status from feed where source='EU'").status, '正常')
  assert.equal(s.detail(1).event, '建档')
})
test('伪造引用、行号不匹配和无证据报告被拦截', () => {
  assert.throws(() => verify(report, sample('other text')))
  assert.throws(() => verify({ ...report, evidence: [] }, { body: 'text' }))
  assert.throws(() => verify(report, { body: 'prefix\nTractor test' }))
})
test('真实 Pi Loop 对接本地 SSE 服务，调用 read、校验报告并限制日用量', async (t) => {
  const s = database(t),
    vid = s.save('EU', sample('Tractor test standard'), true)
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const { messages, tools } = JSON.parse(raw)
    assert.equal(tools[0].function.name, 'read')
    const second = messages.some((m) => m.role === 'tool' && m.content.includes('Tractor test'))
    const delta = second
      ? { content: JSON.stringify(report) }
      : {
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: {
                name: 'read',
                arguments: JSON.stringify({ version: 'current', start: 1, keyword: '' }),
              },
            },
          ],
        }
    const chunk = (delta, finish_reason) =>
      'data: ' +
      JSON.stringify({
        id: 'chunk1',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fake',
        choices: [{ index: 0, delta, finish_reason }],
        usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
      }) +
      '\n\n'
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      chunk({ role: 'assistant', ...delta }, null) +
        chunk({}, second ? 'stop' : 'tool_calls') +
        'data: [DONE]\n\n',
    )
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const keys = ['AI_API', 'AI_REASONING', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_CALLS_PER_DAY']
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  t.after(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
  })
  delete process.env.AI_API
  delete process.env.AI_REASONING
  Object.assign(process.env, {
    AI_API_KEY: 'local',
    AI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
    AI_MODEL: 'fake',
    AI_CALLS_PER_DAY: '2',
  })
  assert.deepEqual(await analyze(s, s.detail(vid)), report)
  assert.equal(stats(s).tokens, 100)
  await assert.rejects(analyze(s, s.detail(vid)))
  assert.equal(stats(s).calls, 2)
})
test('Pi Loop 支持 OpenAI Responses 协议（/v1/responses）工具调用与引文校验', async (t) => {
  const s = database(t),
    vid = s.save('EU', sample('Tractor test standard'), true)
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/responses')
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    assert.equal(body.tools[0].name, 'read')
    const second = body.input.some(
      (m) => m.type === 'function_call_output' && String(m.output).includes('Tractor test'),
    )
    const ev = (type, payload) => 'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n'
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (!second) {
      const args = JSON.stringify({ version: 'current', start: 1, keyword: '' })
      const item = { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'read', arguments: '' }
      res.end(
        ev('response.created', { response: { id: 'resp_1', status: 'in_progress' } }) +
          ev('response.output_item.added', { output_index: 0, item }) +
          ev('response.function_call_arguments.delta', { output_index: 0, delta: args }) +
          ev('response.output_item.done', { output_index: 0, item: { ...item, arguments: args } }) +
          ev('response.completed', {
            response: {
              id: 'resp_1',
              status: 'completed',
              output: [{ ...item, arguments: args }],
              usage: { input_tokens: 45, output_tokens: 15, total_tokens: 60 },
            },
          }),
      )
    } else {
      const text = JSON.stringify(report)
      const item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [] }
      res.end(
        ev('response.created', { response: { id: 'resp_2', status: 'in_progress' } }) +
          ev('response.output_item.added', { output_index: 0, item }) +
          ev('response.output_text.delta', { output_index: 0, delta: text }) +
          ev('response.output_item.done', {
            output_index: 0,
            item: { ...item, content: [{ type: 'output_text', text }] },
          }) +
          ev('response.completed', {
            response: {
              id: 'resp_2',
              status: 'completed',
              output: [{ ...item, content: [{ type: 'output_text', text }] }],
              usage: { input_tokens: 60, output_tokens: 20, total_tokens: 80 },
            },
          }),
      )
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const keys = ['AI_API', 'AI_REASONING', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_CALLS_PER_DAY']
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  t.after(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
  })
  delete process.env.AI_REASONING
  Object.assign(process.env, {
    AI_API: 'openai-responses',
    AI_API_KEY: 'local',
    AI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
    AI_MODEL: 'gpt-5.4',
    AI_CALLS_PER_DAY: '5',
  })
  assert.deepEqual(await analyze(s, s.detail(vid)), report)
  assert.equal(stats(s).tokens, 140)
  assert.equal(stats(s).calls, 2)
})
test('Responses 支持 AI_REASONING 参数并在引文失配时执行会话内自纠', async (t) => {
  const s = database(t),
    vid = s.save('EU', sample('Tractor test standard'), true)
  let turn = 0
  const server = createServer(async (req, res) => {
    turn++
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    assert.equal(body.reasoning?.effort, 'medium')
    const ev = (type, payload) =>
      'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n'
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (turn === 1) {
      const args = JSON.stringify({ version: 'current', start: 1, keyword: '' })
      const item = { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'read', arguments: '' }
      res.end(
        ev('response.created', { response: { id: 'resp_1', status: 'in_progress' } }) +
          ev('response.output_item.added', { output_index: 0, item }) +
          ev('response.function_call_arguments.delta', { output_index: 0, delta: args }) +
          ev('response.output_item.done', { output_index: 0, item: { ...item, arguments: args } }) +
          ev('response.completed', {
            response: {
              id: 'resp_1',
              status: 'completed',
              output: [{ ...item, arguments: args }],
              usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 },
            },
          }),
      )
    } else {
      if (turn === 3) {
        assert.ok(
          body.input.some(
            (m) => m.role === 'user' && JSON.stringify(m.content).includes('引用与快照不符'),
          ),
        )
      }
      const payload =
        turn === 2
          ? { ...report, evidence: [{ version: 'current', line: 1, quote: 'Tractor  test' }] }
          : report
      const text = JSON.stringify(payload)
      const item = { id: 'msg_' + turn, type: 'message', role: 'assistant', status: 'completed', content: [] }
      res.end(
        ev('response.created', { response: { id: 'resp_' + turn, status: 'in_progress' } }) +
          ev('response.output_item.added', { output_index: 0, item }) +
          ev('response.output_text.delta', { output_index: 0, delta: text }) +
          ev('response.output_item.done', {
            output_index: 0,
            item: { ...item, content: [{ type: 'output_text', text }] },
          }) +
          ev('response.completed', {
            response: {
              id: 'resp_' + turn,
              status: 'completed',
              output: [{ ...item, content: [{ type: 'output_text', text }] }],
              usage: { input_tokens: 40, output_tokens: 20, total_tokens: 60 },
            },
          }),
      )
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const keys = ['AI_API', 'AI_REASONING', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_CALLS_PER_DAY']
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  t.after(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k]
      else process.env[k] = prev[k]
    }
  })
  Object.assign(process.env, {
    AI_API: 'openai-responses',
    AI_REASONING: 'medium',
    AI_API_KEY: 'local',
    AI_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
    AI_MODEL: 'gpt-6.1-terra',
    AI_CALLS_PER_DAY: '5',
  })
  assert.deepEqual(await analyze(s, s.detail(vid)), report)
  assert.equal(turn, 3)
  assert.equal(stats(s).calls, 3)
})

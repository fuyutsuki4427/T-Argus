import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.js'
import {
  loadAiConfig,
  maskSecret,
  publicAiSettings,
  resetAiSettings,
  saveAiSettings,
  validateAiBaseUrl,
} from '../src/settings.js'
import { analyze, fetchModels, stats, testAiConnection } from '../src/agent.js'
import { relayOnline } from '../src/relay.js'

function withEnv(t, overrides) {
  const prev = Object.fromEntries(Object.keys(overrides).map((k) => [k, process.env[k]]))
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

function makeStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'argus-settings-'))
  const s = openStore(dir)
  t.after(() => {
    s.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, store: s }
}

const sampleDoc = (text) => ({
  ref: 'demo-1',
  key: 'demo-1',
  title: 'Tractor demo',
  url: 'https://example.org',
  kind: '测试',
  text,
  bytes: Buffer.from(text),
  ext: 'html',
})

test('autoTranslateTitles defaults to true and honors environment, save, and reset', (t) => {
  withEnv(t, { AI_AUTO_TRANSLATE: undefined, AI_RELAY_DIR: undefined, AI_BASE_URL: 'https://api.openai.com/v1' })
  const { store } = makeStore(t)
  assert.equal(loadAiConfig(store).autoTranslateTitles, true)
  assert.equal(publicAiSettings(store).autoTranslateTitles, true)

  process.env.AI_AUTO_TRANSLATE = '0'
  assert.equal(loadAiConfig(store).autoTranslateTitles, false)
  assert.equal(saveAiSettings(store, { autoTranslateTitles: true }).autoTranslateTitles, true)
  assert.equal(saveAiSettings(store, {}).autoTranslateTitles, true)
  assert.throws(() => saveAiSettings(store, { autoTranslateTitles: 'false' }), /布尔值/)
  assert.equal(publicAiSettings(store).autoTranslateTitles, true)
  assert.equal(resetAiSettings(store).autoTranslateTitles, false)

  delete process.env.AI_AUTO_TRANSLATE
  assert.equal(saveAiSettings(store, { autoTranslateTitles: false }).autoTranslateTitles, false)
  assert.equal(publicAiSettings(store).autoTranslateTitles, false)
  assert.equal(resetAiSettings(store).autoTranslateTitles, true)
})

test('API Key AES-256-GCM 加密存储、脱敏展示、密钥缺失容错与恢复默认', (t) => {
  withEnv(t, {
    AI_RELAY_DIR: undefined,
    AI_API_KEY: 'env-secret-12345678',
    AI_MODEL: 'env-model',
    AI_BASE_URL: 'https://api.openai.com/v1',
    AI_API: 'openai-completions',
    AI_REASONING: 'low',
    AI_MAX_TOKENS: '2048',
    AI_CALLS_PER_DAY: '15',
    AI_AUTO_ANALYZE: undefined,
    PUBLIC_SOURCES_ONLY: undefined,
  })
  const { dir, store } = makeStore(t)

  const initial = loadAiConfig(store)
  assert.equal(initial.mode, 'direct')
  assert.equal(initial.apiKeySource, 'env')
  assert.equal(initial.apiKey, 'env-secret-12345678')
  assert.equal(initial.model, 'env-model')
  assert.equal(initial.autoAnalyze, true)
  assert.equal(initial.customized, false)

  const secret = 'sk-proj-secret-abcdef9876'
  saveAiSettings(store, {
    mode: 'direct',
    api: 'openai-responses',
    baseUrl: 'https://gateway.example.com/v1/',
    apiKey: secret,
    model: 'gpt-5.4',
    reasoning: 'high',
    maxTokens: 4096,
    callsPerDay: 30,
    autoAnalyze: false,
  })

  // Ciphertext stored in SQLite, never plaintext; master key written separately.
  assert.ok(existsSync(join(dir, '.settings-key')))
  const rawRow = store.one("SELECT value FROM setting WHERE key='ai'").value
  assert.ok(!rawRow.includes(secret))
  assert.ok(rawRow.includes('enc:v1:'))

  // Public settings never expose plaintext or ciphertext.
  const pub = publicAiSettings(store)
  const pubJson = JSON.stringify(pub)
  assert.ok(!pubJson.includes(secret))
  assert.ok(!pubJson.includes('enc:v1:'))
  assert.equal(pub.hasApiKey, true)
  assert.equal(pub.apiKeySource, 'saved')
  assert.equal(pub.apiKeyMask, maskSecret(secret))
  assert.equal(pub.baseUrl, 'https://gateway.example.com/v1')
  assert.equal(pub.autoAnalyze, false)
  assert.equal(pub.callsPerDay, 30)
  assert.equal(pub.customized, true)

  // Updating other fields with empty apiKey preserves encrypted key.
  saveAiSettings(store, {
    mode: 'direct',
    api: 'openai-responses',
    baseUrl: 'https://gateway.example.com/v1',
    apiKey: '',
    model: 'gpt-5.4-mini',
    reasoning: 'medium',
    maxTokens: null,
    callsPerDay: 12,
    autoAnalyze: true,
  })
  const afterEdit = loadAiConfig(store)
  assert.equal(afterEdit.apiKey, secret)
  assert.equal(afterEdit.model, 'gpt-5.4-mini')
  assert.equal(afterEdit.maxTokens, null)

  // Missing .settings-key degrades gracefully without crashing.
  unlinkSync(join(dir, '.settings-key'))
  const broken = loadAiConfig(store)
  assert.equal(broken.apiKeySource, 'unreadable')
  assert.equal(broken.apiKey, '')
  assert.equal(broken.hasApiKey, false)

  // Reset restores env defaults cleanly.
  resetAiSettings(store)
  const restored = loadAiConfig(store)
  assert.equal(restored.customized, false)
  assert.equal(restored.apiKeySource, 'env')
  assert.equal(restored.model, 'env-model')
})

test('云端 PUBLIC_SOURCES_ONLY=1 拦截非 HTTPS、内网 IP 与元数据地址', (t) => {
  withEnv(t, { PUBLIC_SOURCES_ONLY: '1' })
  assert.equal(validateAiBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1')
  assert.throws(() => validateAiBaseUrl('http://api.example.com/v1'), /HTTPS/)
  assert.throws(() => validateAiBaseUrl('http://127.0.0.1:3425/v1'), /HTTPS/)
  assert.throws(() => validateAiBaseUrl('https://127.0.0.1/v1'), /内网|保留/)
  assert.throws(() => validateAiBaseUrl('https://169.254.169.254/v1'), /内网|保留/)
  assert.throws(() => validateAiBaseUrl('https://172.29.43.2/v1'), /内网|保留/)
  assert.throws(() => validateAiBaseUrl('https://user:pass@api.example.com/v1'), /凭据/)
})

test('autoAnalyze 开关实时控制自动入队，relay 与 direct 模式无缝切换', (t) => {
  const relayDir = mkdtempSync(join(tmpdir(), 'argus-relay-switch-'))
  t.after(() => rmSync(relayDir, { recursive: true, force: true }))
  withEnv(t, {
    AI_RELAY_DIR: relayDir,
    AI_MODEL: 'relay-model',
    AI_API_KEY: '',
    AI_CALLS_PER_DAY: '10',
    PUBLIC_SOURCES_ONLY: undefined,
  })
  const { store } = makeStore(t)

  // Default relay mode with autoAnalyze=true enqueues new docs.
  assert.equal(loadAiConfig(store).mode, 'relay')
  assert.equal(relayOnline(store), false)
  store.save('EU', sampleDoc('Tractor doc 1'))
  assert.equal(store.all("SELECT * FROM job WHERE kind='AI'").length, 1)

  // Disable autoAnalyze: new doc should NOT auto-enqueue.
  saveAiSettings(store, { mode: 'relay', callsPerDay: 10, autoAnalyze: false })
  store.save('EU', { ...sampleDoc('Tractor doc 2'), key: 'demo-2', ref: 'demo-2' })
  assert.equal(store.all("SELECT * FROM job WHERE kind='AI'").length, 1)

  // Switch from relay to direct API: relayOnline becomes undefined, model comes from direct settings.
  saveAiSettings(store, {
    mode: 'direct',
    api: 'openai-completions',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-direct-1234567890',
    model: 'custom-model',
    callsPerDay: 25,
    autoAnalyze: true,
  })
  assert.equal(relayOnline(store), undefined)
  assert.equal(stats(store).model, 'custom-model')
  assert.equal(stats(store).limit, 25)
  assert.equal(stats(store).mode, 'direct')
})

test('fetchModels、testAiConnection（Completions & Responses 流式工具调用）与 7 日用量统计', async (t) => {
  withEnv(t, {
    AI_RELAY_DIR: undefined,
    AI_API_KEY: '',
    AI_MODEL: '',
    PUBLIC_SOURCES_ONLY: undefined,
  })
  const { store } = makeStore(t)

  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      assert.equal(req.headers.authorization, 'Bearer sk-mock-123456')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(
        JSON.stringify({
          data: [{ id: 'gpt-5.4' }, { id: 'deepseek-reasoner' }, { id: 'gpt-5.4' }],
        }),
      )
    }
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (req.url === '/v1/chat/completions') {
      assert.equal(body.tools[0].function.name, 'read')
      const second = body.messages.some((m) => m.role === 'tool' && m.content.includes('connectivity probe'))
      const chunk = (delta, finish_reason) =>
        'data: ' +
        JSON.stringify({
          id: 'c1',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason }],
          usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
        }) +
        '\n\n'
      const delta = second
        ? { content: 'OK' }
        : {
            tool_calls: [
              {
                index: 0,
                id: 'tc_1',
                type: 'function',
                function: { name: 'read', arguments: '{"version":"current","start":1,"keyword":""}' },
              },
            ],
          }
      return res.end(
        chunk({ role: 'assistant', ...delta }, null) +
          chunk({}, second ? 'stop' : 'tool_calls') +
          'data: [DONE]\n\n',
      )
    }
    if (req.url === '/v1/responses') {
      assert.equal(body.tools[0].name, 'read')
      const second = body.input.some(
        (m) => m.type === 'function_call_output' && String(m.output).includes('connectivity probe'),
      )
      const ev = (type, payload) =>
        'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n'
      if (!second) {
        const args = '{"version":"current","start":1,"keyword":""}'
        const item = { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'read', arguments: '' }
        return res.end(
          ev('response.created', { response: { id: 'r1', status: 'in_progress' } }) +
            ev('response.output_item.added', { output_index: 0, item }) +
            ev('response.function_call_arguments.delta', { output_index: 0, delta: args }) +
            ev('response.output_item.done', { output_index: 0, item: { ...item, arguments: args } }) +
            ev('response.completed', {
              response: {
                id: 'r1',
                status: 'completed',
                output: [{ ...item, arguments: args }],
                usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 },
              },
            }),
        )
      }
      const item = { id: 'm1', type: 'message', role: 'assistant', status: 'completed', content: [] }
      return res.end(
        ev('response.created', { response: { id: 'r2', status: 'in_progress' } }) +
          ev('response.output_item.added', { output_index: 0, item }) +
          ev('response.output_text.delta', { output_index: 0, delta: 'OK' }) +
          ev('response.output_item.done', {
            output_index: 0,
            item: { ...item, content: [{ type: 'output_text', text: 'OK' }] },
          }) +
          ev('response.completed', {
            response: {
              id: 'r2',
              status: 'completed',
              output: [{ ...item, content: [{ type: 'output_text', text: 'OK' }] }],
              usage: { input_tokens: 35, output_tokens: 5, total_tokens: 40 },
            },
          }),
      )
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'

  const listed = await fetchModels(store, { mode: 'direct', baseUrl, apiKey: 'sk-mock-123456' })
  assert.deepEqual(listed.models, ['deepseek-reasoner', 'gpt-5.4'])

  const compRes = await testAiConnection(store, {
    mode: 'direct',
    api: 'openai-completions',
    baseUrl,
    apiKey: 'sk-mock-123456',
    model: 'deepseek-reasoner',
  })
  assert.equal(compRes.ok, true)
  assert.equal(compRes.toolCallOk, true)
  assert.equal(compRes.reply, 'OK')

  const respRes = await testAiConnection(store, {
    mode: 'direct',
    api: 'openai-responses',
    baseUrl,
    apiKey: 'sk-mock-123456',
    model: 'gpt-5.4',
    reasoning: 'medium',
  })
  assert.equal(respRes.ok, true)
  assert.equal(respRes.toolCallOk, true)
  assert.equal(respRes.usage.total, 80)
  // Connectivity test should not pollute usage table.
  assert.equal(stats(store).calls, 0)

  // Verify 7-day history and recent usage reporting.
  const vid = store.save('EU', sampleDoc('Tractor doc'), true)
  const today = new Date().toISOString()
  const yesterday = new Date(Date.now() - 86400000).toISOString()
  store.exec('INSERT INTO usage(created,vid,tokens,input,output) VALUES (?,?,?,?,?)', yesterday, vid, 500, 350, 150)
  store.exec('INSERT INTO usage(created,vid,tokens,input,output) VALUES (?,?,?,?,?)', today, vid, 1200, 900, 300)
  const s = stats(store)
  assert.equal(s.calls, 1)
  assert.equal(s.tokens, 1200)
  assert.equal(s.inputTokens, 900)
  assert.equal(s.outputTokens, 300)
  assert.equal(s.history.length, 2)
  assert.equal(s.recent[0].ref, 'demo-1')
  assert.equal(s.recent[0].tokens, 1200)
})

test('HTTP /api/settings 完整闭环：鉴权、CSRF、保存/拉取/测试/重置与不泄露密钥', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-http-settings-'))
  const s = openStore(dir)
  s.exec('UPDATE feed SET enabled=0')
  s.db.close()

  const mockAi = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ data: [{ id: 'mock-model-a' }] }))
    }
    let raw = ''
    for await (const c of req) raw += c
    const body = JSON.parse(raw)
    const ev = (type, payload) =>
      'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n'
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const item = { id: 'm1', type: 'message', role: 'assistant', status: 'completed', content: [] }
    res.end(
      ev('response.created', { response: { id: 'r1', status: 'in_progress' } }) +
        ev('response.output_text.delta', { output_index: 0, delta: 'OK ' + body.model }) +
        ev('response.output_item.done', {
          output_index: 0,
          item: { ...item, content: [{ type: 'output_text', text: 'OK ' + body.model }] },
        }) +
        ev('response.completed', {
          response: {
            id: 'r1',
            status: 'completed',
            output: [{ ...item, content: [{ type: 'output_text', text: 'OK ' + body.model }] }],
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        }),
    )
  })
  await new Promise((resolve) => mockAi.listen(0, '127.0.0.1', resolve))
  t.after(() => mockAi.close())
  const mockBase = 'http://127.0.0.1:' + mockAi.address().port + '/v1'

  const port = 49000 + Math.floor(Math.random() * 9000)
  const pw = 'settings-http-test-pw'
  const server = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dir,
      ARGUS_PASSWORD: pw,
      AI_RELAY_DIR: '',
      AI_API_KEY: '',
      AI_MODEL: '',
      PUBLIC_SOURCES_ONLY: '',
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

  const base = 'http://127.0.0.1:' + port + '/api/'
  const headers = {
    Authorization: 'Basic ' + Buffer.from('argus:' + pw).toString('base64'),
    'Content-Type': 'application/json',
    'X-Argus': '1',
  }
  const secret = 'sk-http-top-secret-998877'

  // Unauthenticated / CSRF blocked
  assert.equal((await fetch(base + 'settings', { method: 'POST', body: '{}' })).status, 401)
  assert.equal(
    (
      await fetch(base + 'settings', {
        method: 'POST',
        headers: { ...headers, Origin: 'https://evil.example.org' },
        body: '{}',
      })
    ).status,
    403,
  )

  const st1 = await fetch(base + 'state', { headers })
  const etag1 = st1.headers.get('etag')
  assert.equal((await st1.json()).settings.hasApiKey, false)

  // Save settings
  const saveRes = await fetch(base + 'settings', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      mode: 'direct',
      api: 'openai-responses',
      baseUrl: mockBase,
      apiKey: secret,
      model: 'mock-model-a',
      reasoning: 'medium',
      maxTokens: 2048,
      callsPerDay: 18,
      autoAnalyze: false,
    }),
  })
  assert.equal(saveRes.status, 200)
  const savedBody = await saveRes.json()
  assert.equal(savedBody.settings.model, 'mock-model-a')
  assert.equal(savedBody.settings.autoAnalyze, false)
  assert.equal(savedBody.ai.limit, 18)
  assert.ok(!JSON.stringify(savedBody).includes(secret))

  // State ETag invalidated and secret never leaked
  const st2 = await fetch(base + 'state', { headers: { ...headers, 'If-None-Match': etag1 } })
  assert.equal(st2.status, 200)
  const st2Text = await st2.text()
  assert.ok(!st2Text.includes(secret))

  // Fetch models using saved encrypted key
  const modelsRes = await fetch(base + 'settings/models', {
    method: 'POST',
    headers,
    body: JSON.stringify({ mode: 'direct', baseUrl: mockBase }),
  })
  assert.equal(modelsRes.status, 200)
  assert.deepEqual((await modelsRes.json()).models, ['mock-model-a'])

  // Test connection using saved encrypted key
  const testRes = await fetch(base + 'settings/test', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  })
  assert.equal(testRes.status, 200)
  const testBody = await testRes.json()
  assert.equal(testBody.ok, true)
  assert.equal(testBody.model, 'mock-model-a')

  // Reset restores defaults
  const resetRes = await fetch(base + 'settings/reset', {
    method: 'POST',
    headers,
    body: '{}',
  })
  assert.equal(resetRes.status, 200)
  assert.equal((await resetRes.json()).settings.customized, false)
})

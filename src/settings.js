import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { isReservedIp } from './source-network.js'

const KEY_FILE = '.settings-key'
const REASONING_LEVELS = new Set(['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
const API_MODES = new Set(['openai-completions', 'openai-responses'])

function readMasterKey(dir, create = false) {
  if (!dir) return null
  const file = join(dir, KEY_FILE)
  try {
    const raw = readFileSync(file)
    return raw.length === 32 ? raw : null
  } catch (e) {
    if (e.code !== 'ENOENT' || !create) return null
  }
  const fresh = randomBytes(32)
  try {
    writeFileSync(file, fresh, { flag: 'wx', mode: 0o600 })
    return fresh
  } catch (e) {
    if (e.code === 'EEXIST') {
      const raw = readFileSync(file)
      return raw.length === 32 ? raw : null
    }
    throw e
  }
}

export function encryptSecret(dir, plaintext) {
  const key = readMasterKey(dir, true)
  if (!key) throw Error('无法初始化设置加密密钥')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return 'enc:v1:' + iv.toString('hex') + ':' + tag.toString('hex') + ':' + encrypted.toString('hex')
}

export function decryptSecret(dir, payload) {
  if (typeof payload !== 'string' || !payload.startsWith('enc:v1:')) return { ok: false, value: '' }
  const parts = payload.split(':')
  if (parts.length !== 5) return { ok: false, value: '' }
  const key = readMasterKey(dir, false)
  if (!key) return { ok: false, value: '' }
  try {
    const iv = Buffer.from(parts[2], 'hex')
    const tag = Buffer.from(parts[3], 'hex')
    const data = Buffer.from(parts[4], 'hex')
    if (iv.length !== 12 || tag.length !== 16) return { ok: false, value: '' }
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const value = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    return { ok: true, value }
  } catch {
    return { ok: false, value: '' }
  }
}

export function maskSecret(key) {
  const s = String(key || '')
  if (!s) return ''
  if (s.length >= 10) return s.slice(0, 4) + '••••' + s.slice(-4)
  if (s.length >= 4) return '••••' + s.slice(-4)
  return '••••'
}

export function normalizeApi(raw, fallback = 'openai-completions', strict = false) {
  const v = String(raw ?? '').trim().toLowerCase()
  if (!v) return fallback
  if (v === 'openai-completions' || v === 'completions') return 'openai-completions'
  if (v === 'openai-responses' || v === 'responses') return 'openai-responses'
  if (strict) throw Error('API 协议仅支持 openai-responses 或 openai-completions')
  return fallback
}

export function normalizeReasoning(raw, strict = false) {
  const v = String(raw ?? '').trim().toLowerCase()
  if (!v) return ''
  if (v === 'none') return 'off'
  if (REASONING_LEVELS.has(v)) return v
  if (strict) throw Error('思考强度仅支持 off/minimal/low/medium/high/xhigh')
  return ''
}

export function validateAiBaseUrl(rawUrl) {
  const text = String(rawUrl ?? '').trim()
  if (!text) throw Error('请填写 API 地址')
  let url
  try {
    url = new URL(text)
  } catch {
    throw Error('API 地址格式无效')
  }
  if (!['https:', 'http:'].includes(url.protocol)) throw Error('API 地址仅支持 HTTPS/HTTP')
  if (url.username || url.password || url.search || url.hash)
    throw Error('API 地址不可包含凭据、查询参数或片段')
  const host = url.hostname.toLowerCase()
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  const ipKind = isIP(bare)
  if (process.env.PUBLIC_SOURCES_ONLY === '1') {
    if (url.protocol !== 'https:') throw Error('云端直连 API 必须使用 HTTPS')
    if (ipKind === 6) throw Error('云端直连 API 不支持 IPv6 地址')
    if (ipKind === 4) {
      if (isReservedIp(bare)) throw Error('云端直连 API 禁止访问内网或保留 IP')
    } else if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(bare)) {
      throw Error('云端直连 API 需要有效的公网域名')
    }
  } else if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    throw Error('非本机 API 服务必须使用 HTTPS')
  }
  return url.href.replace(/\/+$/, '')
}

function parseIntOpt(raw, min, max, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback
}

function parseCallsPerDayOpt(raw, fallback) {
  if (raw === undefined || raw === null) return fallback
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : raw
  if (text === '' || text === 'unlimited' || text === 'none') return null
  if (typeof text !== 'number' && typeof text !== 'string') return fallback
  const n = Number(text)
  return Number.isSafeInteger(n) && n >= 0 && n <= 10000 ? n : fallback
}

function readRow(store) {
  if (!store?.one) return null
  try {
    const row = store.one("SELECT value,updated FROM setting WHERE key='ai'")
    if (!row) return null
    return { data: JSON.parse(row.value), updated: row.updated || '' }
  } catch {
    return null
  }
}

export function loadAiConfig(store) {
  const relayAvailable = !!process.env.AI_RELAY_DIR
  const relayModel = relayAvailable ? (process.env.AI_MODEL || '').trim() : ''
  const envApi = normalizeApi(process.env.AI_API, 'openai-completions', false)
  const envBaseUrl = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/+$/, '')
  const envModel = (process.env.AI_MODEL || '').trim()
  const envReasoning = normalizeReasoning(process.env.AI_REASONING, false)
  const envMaxTokens = parseIntOpt(process.env.AI_MAX_TOKENS?.trim(), 256, 32768, null)
  const envCallsPerDay = parseCallsPerDayOpt(process.env.AI_CALLS_PER_DAY, null)
  const envAutoAnalyze = process.env.AI_AUTO_ANALYZE !== '0'
  const envAutoTranslate = process.env.AI_AUTO_TRANSLATE !== '0'
  const envApiKey = process.env.AI_API_KEY || ''

  const saved = readRow(store)
  const d = saved?.data || {}

  const requestedMode = d.mode === 'relay' || d.mode === 'direct' ? d.mode : relayAvailable ? 'relay' : 'direct'
  const mode = requestedMode === 'relay' && relayAvailable ? 'relay' : 'direct'
  const api = mode === 'relay' ? 'openai-responses' : normalizeApi(d.api, envApi, false)
  const baseUrl = typeof d.baseUrl === 'string' && d.baseUrl.trim() ? d.baseUrl.trim().replace(/\/+$/, '') : envBaseUrl
  const model = mode === 'relay' ? relayModel : typeof d.model === 'string' ? d.model.trim() : envModel
  const reasoning = typeof d.reasoning === 'string' ? normalizeReasoning(d.reasoning, false) : envReasoning
  const maxTokens =
    Object.hasOwn(d, 'maxTokens')
      ? d.maxTokens === null
        ? null
        : parseIntOpt(d.maxTokens, 256, 32768, envMaxTokens)
      : envMaxTokens
  const callsPerDay = Object.hasOwn(d, 'callsPerDay')
    ? d.callsPerDay === null
      ? null
      : parseCallsPerDayOpt(d.callsPerDay, envCallsPerDay)
    : envCallsPerDay
  const autoAnalyze = typeof d.autoAnalyze === 'boolean' ? d.autoAnalyze : envAutoAnalyze
  const autoTranslateTitles = typeof d.autoTranslateTitles === 'boolean' ? d.autoTranslateTitles : envAutoTranslate

  let apiKey = ''
  let apiKeySource = 'none'
  if (typeof d.apiKeyEnc === 'string' && d.apiKeyEnc) {
    const dec = decryptSecret(store?.dir, d.apiKeyEnc)
    if (dec.ok && dec.value) {
      apiKey = dec.value
      apiKeySource = 'saved'
    } else {
      apiKey = ''
      apiKeySource = 'unreadable'
    }
  } else if (!d.apiKeyCleared && envApiKey) {
    apiKey = envApiKey
    apiKeySource = 'env'
  }

  return {
    mode,
    relayAvailable,
    relayModel,
    api,
    baseUrl,
    apiKey,
    apiKeySource,
    apiKeyMask: maskSecret(apiKey),
    hasApiKey: !!apiKey,
    model,
    reasoning,
    maxTokens,
    callsPerDay,
    autoAnalyze,
    autoTranslateTitles,
    customized: !!saved,
    updated: saved?.updated || '',
    publicOnly: process.env.PUBLIC_SOURCES_ONLY === '1',
  }
}

export function publicAiSettings(store, relayStatus) {
  const cfg = loadAiConfig(store)
  return {
    mode: cfg.mode,
    relayAvailable: cfg.relayAvailable,
    relayModel: cfg.relayModel,
    relayOnline: relayStatus,
    api: cfg.api,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    reasoning: cfg.reasoning,
    maxTokens: cfg.maxTokens,
    callsPerDay: cfg.callsPerDay,
    autoAnalyze: cfg.autoAnalyze,
    autoTranslateTitles: cfg.autoTranslateTitles,
    hasApiKey: cfg.hasApiKey,
    apiKeyMask: cfg.apiKeyMask,
    apiKeySource: cfg.apiKeySource,
    customized: cfg.customized,
    updated: cfg.updated,
    publicOnly: cfg.publicOnly,
  }
}

function validateModelName(raw) {
  const model = String(raw ?? '').trim()
  if (model.length > 200 || /[\r\n\0]/.test(model)) throw Error('模型名称格式无效')
  return model
}

export function resolveDraftConfig(store, draft = {}) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw Error('参数格式错误')
  const base = loadAiConfig(store)
  const mode = draft.mode ?? base.mode
  if (mode !== 'relay' && mode !== 'direct') throw Error('连接模式无效')
  if (mode === 'relay' && !base.relayAvailable) throw Error('当前环境未配置本机 Magpie 中继')

  const api =
    mode === 'relay'
      ? 'openai-responses'
      : Object.hasOwn(draft, 'api')
        ? normalizeApi(draft.api, base.api, true)
        : base.api
  if (!API_MODES.has(api)) throw Error('API 协议无效')

  const baseUrl =
    mode === 'relay'
      ? 'http://127.0.0.1/v1'
      : validateAiBaseUrl(Object.hasOwn(draft, 'baseUrl') ? draft.baseUrl : base.baseUrl)

  const model =
    mode === 'relay'
      ? base.relayModel
      : validateModelName(Object.hasOwn(draft, 'model') ? draft.model : base.model)

  const reasoning = Object.hasOwn(draft, 'reasoning')
    ? normalizeReasoning(draft.reasoning, true)
    : base.reasoning

  let maxTokens = base.maxTokens
  if (Object.hasOwn(draft, 'maxTokens')) {
    const raw = typeof draft.maxTokens === 'string' ? draft.maxTokens.trim() : draft.maxTokens
    if (raw === null || raw === '') {
      maxTokens = null
    } else {
      const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN
      if (!Number.isSafeInteger(n) || n < 256 || n > 32768)
        throw Error('最大输出 Tokens 需为 256–32768 的整数')
      maxTokens = n
    }
  }

  let callsPerDay = base.callsPerDay
  if (Object.hasOwn(draft, 'callsPerDay')) {
    const raw = typeof draft.callsPerDay === 'string' ? draft.callsPerDay.trim().toLowerCase() : draft.callsPerDay
    if (raw === null || raw === '' || raw === 'unlimited' || raw === 'none') {
      callsPerDay = null
    } else {
      const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN
      if (!Number.isSafeInteger(n) || n < 0 || n > 10000)
        throw Error('每日请求上限需为 0–10000 的整数，或留空表示无限制')
      callsPerDay = n
    }
  }

  const autoAnalyze = Object.hasOwn(draft, 'autoAnalyze') ? Boolean(draft.autoAnalyze) : base.autoAnalyze
  const autoTranslateTitles = Object.hasOwn(draft, 'autoTranslateTitles')
    ? draft.autoTranslateTitles
    : base.autoTranslateTitles
  if (typeof autoTranslateTitles !== 'boolean') throw Error('自动翻译标题设置须为布尔值')

  let apiKey = base.apiKey
  if (typeof draft.apiKey === 'string' && draft.apiKey.trim()) {
    const k = draft.apiKey.trim()
    if (k.length > 500 || /[\r\n\0]/.test(k)) throw Error('API Key 格式无效')
    apiKey = k
  } else if (draft.clearApiKey === true) {
    apiKey = ''
  }

  return {
    ...base,
    mode,
    api,
    baseUrl,
    model,
    reasoning,
    maxTokens,
    callsPerDay,
    autoAnalyze,
    autoTranslateTitles,
    apiKey,
    hasApiKey: !!apiKey,
  }
}

export function saveAiSettings(store, input = {}) {
  const prev = readRow(store)?.data || {}
  const resolved = resolveDraftConfig(store, input)

  let apiKeyEnc = typeof prev.apiKeyEnc === 'string' ? prev.apiKeyEnc : ''
  let apiKeyCleared = !!prev.apiKeyCleared

  if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    apiKeyEnc = encryptSecret(store.dir, input.apiKey.trim())
    apiKeyCleared = false
  } else if (input.clearApiKey === true) {
    apiKeyEnc = ''
    apiKeyCleared = true
  }

  const record = {
    mode: resolved.mode,
    api: resolved.api,
    baseUrl: resolved.mode === 'direct' ? resolved.baseUrl : prev.baseUrl || loadAiConfig(store).baseUrl,
    model: resolved.mode === 'direct' ? resolved.model : prev.model ?? resolved.model,
    reasoning: resolved.reasoning,
    maxTokens: resolved.maxTokens,
    callsPerDay: resolved.callsPerDay,
    autoAnalyze: resolved.autoAnalyze,
    autoTranslateTitles: resolved.autoTranslateTitles,
    apiKeyEnc,
    apiKeyCleared,
  }

  const updated = new Date().toISOString()
  store.exec(
    "INSERT INTO setting(key,value,updated) VALUES ('ai',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated=excluded.updated",
    JSON.stringify(record),
    updated,
  )
  return loadAiConfig(store)
}

export function resetAiSettings(store) {
  store.exec("DELETE FROM setting WHERE key='ai'")
  return loadAiConfig(store)
}

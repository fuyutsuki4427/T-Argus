import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Agent } from 'undici'
import { loadAiConfig } from './settings.js'
import { publicDispatcher } from './source-network.js'

export function configuredModel(store) {
  const cfg = loadAiConfig(store)
  if (cfg.mode === 'relay') return cfg.relayAvailable ? cfg.model : ''
  return cfg.hasApiKey && cfg.model ? cfg.model : ''
}

// The SSH session publishes a short lease only while the selected model is available.
function session(expectedModel) {
  const dir = process.env.AI_RELAY_DIR
  if (!dir) return
  try {
    const { id, token, expires, model } = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))
    if (
      model === expectedModel &&
      Number.isSafeInteger(expires) &&
      Date.now() < expires &&
      /^[a-f0-9]{32}$/.test(id) &&
      /^[a-f0-9]{64}$/.test(token)
    ) {
      return { token, socketPath: join(dir, id + '.sock') }
    }
  } catch {
    // The lease is absent while offline. Never fall back to another API.
  }
}

export function relayHeartbeat() {
  if (!process.env.AI_RELAY_DIR) return undefined
  return !!session((process.env.AI_MODEL || '').trim())
}

export function relayOnline(store) {
  const cfg = loadAiConfig(store)
  if (cfg.mode !== 'relay' || !cfg.relayAvailable) return undefined
  return !!session(cfg.model)
}

export function directAiFetch(url, init = {}) {
  const request = { ...init, redirect: 'error' }
  if (process.env.PUBLIC_SOURCES_ONLY === '1') request.dispatcher = publicDispatcher
  return fetch(url, request)
}

export function modelTransport(store, override) {
  const cfg = override || loadAiConfig(store)
  if (cfg.mode !== 'relay') {
    return {
      apiKey: cfg.apiKey,
      fetch: directAiFetch,
    }
  }
  const relay = session(cfg.model)
  if (!relay) throw Error('模型连接已断开')
  return {
    apiKey: relay.token,
    async fetch(url, init) {
      const dispatcher = new Agent({ connect: { socketPath: relay.socketPath } })
      try {
        return await fetch(url, { ...init, dispatcher, redirect: 'error' })
      } finally {
        // Drain the streaming response before releasing this session's socket.
        void dispatcher.close().catch(() => {})
      }
    },
  }
}

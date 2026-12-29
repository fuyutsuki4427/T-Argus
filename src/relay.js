import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Agent } from 'undici'

export function configuredModel() {
  return ((process.env.AI_RELAY_DIR || process.env.AI_API_KEY) && process.env.AI_MODEL) || ''
}

// The SSH session publishes a short lease only while the selected model is available.
function session() {
  const dir = process.env.AI_RELAY_DIR
  if (!dir) return
  try {
    const { id, token, expires, model } = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))
    if (
      model === configuredModel() &&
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

export function relayOnline() {
  return process.env.AI_RELAY_DIR ? !!session() : undefined
}

export function modelTransport() {
  if (!process.env.AI_RELAY_DIR) return { apiKey: process.env.AI_API_KEY }
  const relay = session()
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

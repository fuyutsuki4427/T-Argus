import { discovery } from './intel.js'
import { EQUIPMENT_DOMAINS, parseDomains, sourceDomains } from './equipment.js'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { openStore } from './store.js'
import { sources } from './sources.js'
import { inferDocDate, compareDocs, REG_SORT_MODES, INTEL_SORT_MODES } from './sorting.js'
import { stats, fetchModels, sanitizeError, testAiConnection } from './agent.js'
import { createRunner } from './runner.js'
import { hash } from './content.js'
import { timing } from './timeline.js'
import { password } from './password.js'
import { configuredModel, relayHeartbeat, relayOnline } from './relay.js'
import { loadAiConfig, publicAiSettings, resetAiSettings, saveAiSettings } from './settings.js'
import { titleHash } from './translate.js'
import {
  USER_ROLES, authenticateBasic, changeOwnPassword, clearSessionCookieHeader, createSession, ensureAuthBootstrap,
  getAuthPolicy, listAdminUsers, loginUser, publicUser, registerUser, resolveSession, revokeSession,
  saveRegistrationSettings, sessionCookieHeader, updateAdminUser,
} from './auth.js'
import {
  addWatch, buildWorkspace, canonicalSubject, getRegulationHistory, getVersionDiff, isDocWatched,
  markInboxRead, matchingWatches, regulationFamilyCount, removeWatch, saveUserReview, updateUserProfile,
  userReviewMap, userWatchList,
} from './workspace.js'

const host = process.env.HOST || '127.0.0.1',
  port = Number(process.env.PORT || 4317)
const httpsHost = process.env.HTTPS_HOST
if ((host !== '127.0.0.1' || process.env.ARGUS_PASSWORD_FILE || httpsHost) && (!password || password.length < 16))
  throw Error('非本机监听必须设置至少 16 位 ARGUS_PASSWORD')
if (httpsHost && !process.env.HTTPS_PROXY_IP) throw Error('HTTPS_HOST 需要指定受信任的 HTTPS_PROXY_IP')
const hosts = new Set(
  ['localhost:' + port, '127.0.0.1:' + port, process.env.PUBLIC_HOST].filter(Boolean),
)
const failures = new Map()
function rateLimited(client, invalid) {
  const now = Date.now()
  const current = failures.get(client)
  if (current?.until > now && current.count >= 6) return true
  if (!invalid) return false
  if (current?.until > now) {
    current.count++
  } else {
    if (failures.size >= 4096) failures.delete(failures.keys().next().value)
    failures.set(client, { count: 1, until: now + 600000 })
  }
  return false
}
const assets = new Map(
  [
    ['/', 'index.html', 'text/html'],
    ['/app.js', 'app.js', 'text/javascript'],
    ['/auth-ui.js', 'auth-ui.js', 'text/javascript'],
    ['/home-ui.js', 'home-ui.js', 'text/javascript'],
    ['/history-ui.js', 'history-ui.js', 'text/javascript'],
    ['/admin-ui.js', 'admin-ui.js', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
  ].map(([url, path, type]) => [
    url,
    {
      data: readFileSync(new URL('../web/' + path, import.meta.url)),
      type,
    },
  ]),
)
const store = openStore(process.env.DATA_DIR || 'data')
const { all, one, exec } = store
ensureAuthBootstrap(store, password)
const runner = createRunner(store)
const started = Date.now()
let testingAi = false

const publicPosts = new Set(['/api/auth/login', '/api/auth/register', '/api/auth/logout'])
const adminPosts = new Set([
  '/api/settings', '/api/settings/reset', '/api/settings/models', '/api/settings/test',
  '/api/admin/users', '/api/admin/registration',
])
const userPosts = new Set([
  '/api/action', '/api/auth/password', '/api/watchlist', '/api/watchlist/remove', '/api/inbox/read', '/api/profile',
])
const loginLimited = '登录尝试过多，请稍后重试'
const adminOnly = '仅管理员可执行此操作'

function state(user) {
  const isAdmin = user.system_role === 'admin'
  const watches = userWatchList(store, user.id)
  const reviews = userReviewMap(store, user.id)
  const tMap = store.titleMap()
  const withTitle = (row) => ({ ...row, titleZh: tMap.get(titleHash(row.title)) || '' })
  const patrol = runner.patrolStatus()
  const feeds = all('SELECT * FROM feed')
    .filter((feed) => Object.hasOwn(sources, feed.source))
    .map(({ note, ...feed }) => {
      const { scan, ...source } = sources[feed.source]
      return { ...feed, ...source, domains: sourceDomains(feed.source), ...(isAdmin ? { note } : {}) }
    })
  const shared = {
    user: publicUser(user),
    isAdmin,
    equipmentDomains: EQUIPMENT_DOMAINS,
    sortModes: { docs: REG_SORT_MODES, intel: INTEL_SORT_MODES },
    feeds,
    docs: all(`SELECT id,source,doc,ref,title,kind,date,captured,ext,prev,event,bases,pending,version.domains,
      i.score,i.category,i.cluster,i.tags,t.status AS trackingStatus,t.checked,
      CASE WHEN t.dates IS NOT NULL AND NOT EXISTS(SELECT 1 FROM version newer
        WHERE newer.source=version.source AND newer.doc=version.doc AND newer.id>version.id)
        THEN t.dates END AS dates,
      (SELECT count(DISTINCT url) FROM evidence WHERE vid=version.id) AS fileCount,
      EXISTS(SELECT 1 FROM evidence WHERE vid=version.id AND prev IS NOT NULL) AS revised,
      EXISTS(SELECT 1 FROM analysis WHERE vid=version.id) AS analyzed
      FROM version LEFT JOIN intel i ON i.vid=version.id LEFT JOIN tracking t ON t.vid=version.id
      ORDER BY id DESC`).map(
      ({ dates, domains, ...row }) => {
        const review = reviews.get(row.id)
        const d = {
          ...withTitle(row),
          domains: parseDomains(domains),
          ...inferDocDate(row),
          subjectKey: canonicalSubject(row),
          watched: isDocWatched(row, watches),
          reviewed: review?.reviewed ?? 0,
          memo: review?.memo ?? '',
        }
        if (!dates) return d
        const clock = timing(JSON.parse(dates))
        return {
          ...d,
          priority: clock?.priority,
          stage: clock?.stage,
          nextDate: clock?.next,
          day: clock?.today,
        }
      },
    ).sort((a, b) => compareDocs(a, b, 'date_desc')),
    busy: runner.busy,
    interval: runner.interval,
    translation: runner.translationStatus(tMap),
  }
  if (!isAdmin) {
    const { schedule, active, last } = patrol
    const summarize = (record) => record && ({
      status: record.status, startedAt: record.startedAt, endedAt: record.endedAt,
      total: record.total, completed: record.completed,
    })
    return {
      ...shared,
      patrol: {
        active: summarize(active),
        last: summarize(last),
        schedule: {
          enabledCount: schedule.enabledCount,
          nextRunAt: schedule.nextRunAt,
          lastCompletedAt: schedule.lastCompletedAt,
        },
      },
    }
  }
  for (const record of [patrol.active, patrol.last]) {
    if (Array.isArray(record?.findings)) record.findings = record.findings.map(withTitle)
  }
  return {
    ...shared,
    explore: discovery(store),
    runs: all('SELECT * FROM run ORDER BY id DESC LIMIT 100'),
    jobs: all(
      'SELECT job.*,ref FROM job JOIN version ON version.id=job.vid ORDER BY job.id DESC LIMIT 100',
    ),
    patrol,
    ai: stats(store),
    settings: publicAiSettings(store, relayHeartbeat()),
    webhook: !!process.env.WEBHOOK_URL,
  }
}
function background(promise) {
  promise.catch((e) => console.error('后台任务出错', e.name))
}
async function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
  )
  function send(status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8' })
    res.end(JSON.stringify(data))
  }
  const external = httpsHost && (req.headers.host === httpsHost || req.headers.host === httpsHost + ':443')
  const proxied = httpsHost && req.socket.remoteAddress === process.env.HTTPS_PROXY_IP && req.headers['x-argus-client']
  if (external ? !proxied : proxied || !hosts.has(req.headers.host)) return send(403, '访问入口不符')
  const { pathname: url, searchParams } = new URL(req.url, 'http://localhost')
  const client = proxied ? req.headers['x-argus-client'] : req.socket.remoteAddress
  const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
  const localDevBypass = !password && !external && isLoopback
  const secure = Boolean(external || req.socket.encrypted)
  const tooManyFailures = () => rateLimited(client, false)
  function result(data, status = 200) {
    if (data.ok === false) return send(data.status, data.error)
    return send(status, data)
  }
  async function readBody() {
    if (
      req.headers['x-argus'] !== '1' ||
      req.headers['content-type'] !== 'application/json' ||
      (external
        ? req.headers.origin !== 'https://' + httpsHost
        : req.headers.origin &&
          !['http://' + req.headers.host, 'https://' + req.headers.host].includes(req.headers.origin))
    ) {
      send(403, '请求来源不符')
      return
    }
    const chunks = []
    let length = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length
      if (length > 16384) {
        req.resume()
        send(413, '请求过长')
        return
      }
      chunks.push(chunk)
    }
    try {
      const body = length ? JSON.parse(Buffer.concat(chunks, length).toString('utf8')) : {}
      if (body && typeof body === 'object' && !Array.isArray(body)) return body
    } catch {
      // Malformed JSON has the same response as a JSON value that is not an object.
    }
    send(400, '格式错误')
  }
  if (req.method === 'GET') {
    if (url === '/favicon.ico') {
      res.writeHead(204)
      return res.end()
    }
    if (assets.has(url)) {
      const { type, data } = assets.get(url)
      res.writeHead(200, { 'Content-Type': type + ';charset=utf-8' })
      return res.end(data)
    }
  }
  if (req.method === 'POST' && publicPosts.has(url)) {
    const body = await readBody()
    if (!body) return
    if (url === '/api/auth/logout') {
      revokeSession(store, req)
      res.setHeader('Set-Cookie', clearSessionCookieHeader(secure))
      return send(200, { ok: true })
    }
    if (tooManyFailures()) return send(429, loginLimited)
    const registering = url === '/api/auth/register'
    const auth = registering ? await registerUser(store, password, body) : await loginUser(store, body)
    if (!auth.ok) {
      if (!registering || auth.error === '注册邀请码不正确') {
        if (rateLimited(client, true)) return send(429, loginLimited)
      }
      return result(auth)
    }
    failures.delete(client)
    const { token } = createSession(store, auth.user.id, req.headers['user-agent'] || '')
    res.setHeader('Set-Cookie', sessionCookieHeader(token, secure))
    return send(registering ? 201 : 200, {
      ok: true,
      user: publicUser(one('SELECT * FROM user WHERE id=?', auth.user.id)),
    })
  }

  let user = resolveSession(store, req)
  let limited = false
  if (!user && req.headers.authorization) {
    limited = Boolean(external && tooManyFailures())
    if (!limited) {
      user = await authenticateBasic(store, req.headers.authorization)
      if (user) failures.delete(client)
      else if (external) limited = rateLimited(client, true)
    }
  }
  if (!user && localDevBypass) user = one("SELECT * FROM user WHERE username='argus' AND active=1")
  if (req.method === 'GET' && url === '/api/auth/me') {
    const { registrationOpen, hasCustomInviteCode } = getAuthPolicy(store, password)
    return send(200, {
      authenticated: Boolean(user), user: user ? publicUser(user) : null, roles: USER_ROLES,
      registrationOpen, hasCustomInviteCode, localDevBypass,
    })
  }
  if (!user && req.method === 'GET' && url === '/api/health' && isLoopback && !external && password && req.headers.authorization) {
    const expected = hash('Basic ' + Buffer.from('argus:' + password + '1').toString('base64'))
    const actual = hash(req.headers.authorization)
    if (timingSafeEqual(Buffer.from(actual), Buffer.from(expected))) {
      const ok = !!one('SELECT 1 FROM feed LIMIT 1')
      return send(ok ? 200 : 503, { ok })
    }
  }
  if (!user) return limited ? send(429, loginLimited) : send(401, '需要登录')

  const isAdmin = user.system_role === 'admin'
  if (req.method === 'GET') {
    if (url === '/api/health') {
      const ok = !!one('SELECT 1 FROM feed LIMIT 1')
      return send(ok ? 200 : 503, { ok })
    }
    if (url === '/api/state' || url === '/api/workspace') {
      const parts = [started, new Date().toISOString().slice(0, 10), one('SELECT total_changes() n').n,
        user.id, user.system_role, runner.version]
      if (url === '/api/state' && isAdmin) parts.push(String(relayOnline(store)), String(relayHeartbeat()))
      const tag = '"' + parts.join('-') + '"'
      res.setHeader('ETag', tag)
      if (req.headers['if-none-match'] === tag) {
        res.writeHead(304)
        return res.end()
      }
      return send(200, url === '/api/workspace' ? buildWorkspace(store, user, runner) : state(user))
    }
    if (url === '/api/history') return result(getRegulationHistory(store, user.id, Object.fromEntries(searchParams)))
    if (url === '/api/diff') return result(getVersionDiff(store, Object.fromEntries(searchParams)))
    if (url === '/api/admin/users') {
      if (!isAdmin) return send(403, adminOnly)
      return send(200, { users: listAdminUsers(store), ...getAuthPolicy(store, password), roles: USER_ROLES })
    }
    const match = url.match(/^\/api\/(version|raw|evidence|evidence-raw)\/(\d+)$/)
    if (match) {
      const id = Number(match[2])
      if (!Number.isSafeInteger(id) || id < 1) return send(404, '无此路径')
      if (match[1] === 'version') {
        const doc = store.detail(id)
        if (!doc) return send(404, '无此版本')
        const review = one('SELECT reviewed,memo FROM user_review WHERE user_id=? AND vid=?', user.id, id)
        const matched = matchingWatches(doc, userWatchList(store, user.id))
        return send(200, {
          ...doc,
          reviewed: review?.reviewed ?? 0,
          memo: review?.memo ?? '',
          subjectKey: canonicalSubject(doc),
          watched: matched.length > 0,
          matchedWatches: matched,
          historyCount: regulationFamilyCount(store, doc),
        })
      }
      if (match[1] === 'evidence') {
        const file = one('SELECT * FROM evidence WHERE id=?', id)
        return send(file ? 200 : 404, file || '无此附件')
      }
      const table = match[1] === 'raw' ? 'version' : 'evidence'
      const row = one(`SELECT bytes,sha,ext FROM ${table} JOIN blob ON blob.hash=${table}.sha WHERE id=?`, id)
      if (!row) return send(404, '快照不存在')
      if (hash(row.bytes) !== row.sha) return send(500, '快照校验失败')
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition':
          'attachment; filename="argus-' + (table === 'evidence' ? 'file-' : '') + id + '.' + row.ext + '"',
      })
      return res.end(row.bytes)
    }
  }
  if (req.method === 'POST' && (userPosts.has(url) || adminPosts.has(url))) {
    if (!isAdmin && adminPosts.has(url)) return send(403, adminOnly)
    const body = await readBody()
    if (!body) return
    user = one('SELECT * FROM user WHERE id=? AND active=1', user.id)
    if (!user) return send(401, '需要登录')
    if (url === '/api/watchlist') return result(addWatch(store, user.id, body))
    if (url === '/api/watchlist/remove') return result(removeWatch(store, user.id, body))
    if (url === '/api/inbox/read') return result(markInboxRead(store, user.id, body))
    if (url === '/api/profile') return result(updateUserProfile(store, user, body))
    if (url === '/api/auth/password')
      return result(await changeOwnPassword(store, user.id, body.currentPassword, body.newPassword))
    if (url === '/api/admin/users') return result(updateAdminUser(store, user, body.id, body))
    if (url === '/api/admin/registration') return result(saveRegistrationSettings(store, password, body))
    if (url === '/api/settings') {
      try {
        saveAiSettings(store, body)
      } catch (e) {
        return send(400, e.message || '参数无效')
      }
      const ai = stats(store)
      if (ai.model && (ai.limit === null || ai.calls < ai.limit) && ai.relayOnline !== false) background(runner.work())
      if (loadAiConfig(store).autoTranslateTitles && ai.model && ai.relayOnline !== false)
        background(runner.translateTitles({ force: false, drain: true }))
      return send(200, { ok: true, settings: publicAiSettings(store, relayHeartbeat()), ai })
    }
    if (url === '/api/settings/reset') {
      resetAiSettings(store)
      const ai = stats(store)
      if (ai.model && (ai.limit === null || ai.calls < ai.limit) && ai.relayOnline !== false) background(runner.work())
      if (loadAiConfig(store).autoTranslateTitles && ai.model && ai.relayOnline !== false)
        background(runner.translateTitles({ force: false, drain: true }))
      return send(200, { ok: true, settings: publicAiSettings(store, relayHeartbeat()), ai })
    }
    if (url === '/api/settings/models') {
      try {
        const result = await fetchModels(store, body)
        return send(200, { ok: true, ...result })
      } catch (e) {
        return send(e.statusCode || 400, e.message || '获取模型列表失败')
      }
    }
    if (url === '/api/settings/test') {
      if (testingAi) return send(409, '已有连通性测试正在进行，请稍候')
      testingAi = true
      try {
        const result = await testAiConnection(store, body)
        return send(200, result)
      } catch (e) {
        return send(e.statusCode || 400, e.message || '连通性测试失败')
      } finally {
        testingAi = false
      }
    }
    const action = body
    const { type, source, id, memo, enabled } = action || {}
    if (type !== 'review' && !isAdmin) return send(403, adminOnly)
    if (type === 'translate-titles') {
      if (!configuredModel(store)) return send(400, '请先在系统设置中配置可用 AI 模型')
      if (relayOnline(store) === false) return send(503, '本机 Magpie 中继当前离线，请确认在线后再试')
      background(runner.translateTitles({ force: true, drain: true }))
    } else if (
      type === 'decide' &&
      typeof action.host === 'string' &&
      ['follow', 'ignore', ''].includes(action.decision)
    ) {
      if (!exec('UPDATE candidate SET decision=? WHERE host=?', action.decision, action.host).changes)
        return send(404, '未知来源')
    } else if (type === 'scan' && (source === 'all' || Object.hasOwn(sources, source))) {
      if (runner.busy) return send(409, '已有采集任务执行中')
      if (source === 'all') {
        const hasEnabled = all('SELECT source FROM feed WHERE enabled=1').some((f) =>
          Object.hasOwn(sources, f.source),
        )
        if (!hasEnabled) return send(400, '当前没有已启用的信息源，请先启用后再巡检')
      } else if (!one('SELECT enabled FROM feed WHERE source=?', source)?.enabled) {
        return send(400, '该信息源已暂停，请先启用后再采集')
      }
      background(runner.tick(source, source === 'all' ? 'manual' : 'single'))
    } else if (type === 'toggle' && Object.hasOwn(sources, source) && typeof enabled === 'boolean') {
      exec('UPDATE feed SET enabled=? WHERE source=?', Number(enabled), source)
    } else if (Number.isSafeInteger(id) && one('SELECT id FROM version WHERE id=?', id)) {
      if (type === 'translate-title') {
        if (!configuredModel(store)) return send(400, '请先在系统设置中配置可用 AI 模型')
        if (relayOnline(store) === false) return send(503, '本机 Magpie 中继当前离线，请确认在线后再试')
        try {
          const { titleZh, skipped } = await runner.translateOne(id)
          return send(200, { ok: true, titleZh, skipped })
        } catch (e) {
          return send(e.statusCode || 502, sanitizeError(e.message || '标题翻译失败', loadAiConfig(store).apiKey))
        }
      } else if (type === 'review' && typeof memo === 'string' && typeof enabled === 'boolean') {
        saveUserReview(store, user.id, id, enabled, memo)
      } else if (type === 'track') {
        const task = runner.track(id, true)
        if (!task) return send(400, '没有可自动跟踪的官方文件')
        background(task)
      } else if (type === 'analyze' && stats(store).model) {
        if (store.detail(id).localOnly) return send(403, '该资料仅供本地复核')
        store.queue(id, 'AI')
        background(runner.work())
      } else if (
        type === 'retry' &&
        one("SELECT id FROM job WHERE vid=? AND kind='通知' AND status='失败'", id)
      ) {
        store.queue(id, '通知')
      } else return send(400, '操作不可用')
    } else return send(400, '参数无效')
    return send(200, { ok: true })
  }
  send(404, '无此路径')
}
const server = createServer((req, res) =>
  handle(req, res).catch(() => {
    res.writeHead(500)
    res.end()
  }),
)
server.listen(port, host, () => {
  console.log('T-Argus http://' + host + ':' + port)
  const scan = () => background(runner.tick())
  const track = () => {
    const task = runner.track()
    if (task) background(task)
  }
  scan()
  track()
  background(runner.translateTitles({ force: false, drain: true }))
  setInterval(scan, 60000)
  setInterval(track, 10000)
  setInterval(() => background(runner.work()), 5000)
  setInterval(() => background(runner.translateTitles({ force: false, drain: true })), 15000)
})

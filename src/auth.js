import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { parseDomains } from './equipment.js'

export const USER_ROLES = [
  {
    id: 'compliance',
    label: '合规认证',
    description: '法规变动追踪、评议与生效节点倒计时、官方附件更新',
    enabled: true,
    badge: '当前开放',
  },
  {
    id: 'rd',
    label: '研发技术',
    description: '条文红绿差异、技术参数与标准专题（机械安全 / 排放 / 农业电子）',
    enabled: false,
    badge: '筹备中',
  },
  {
    id: 'market',
    label: '产品与市场',
    description: '市场准入雷达、竞品与高分行业情报简报',
    enabled: false,
    badge: '筹备中',
  },
]
export const REG_SOURCE_IDS = ['EU', 'EAEU', 'OECD', 'ISO', 'WTO', 'SC19']

export const authSchema = `
  CREATE TABLE IF NOT EXISTS user(
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    real_name TEXT NOT NULL,
    department TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    system_role TEXT NOT NULL DEFAULT 'member',
    focus_role TEXT NOT NULL DEFAULT 'compliance',
    domains TEXT NOT NULL DEFAULT '["tractor","harvester","implement"]',
    sources TEXT NOT NULL DEFAULT '["EU","EAEU","OECD","ISO","WTO","SC19"]',
    onboarding_done INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );
  CREATE TABLE IF NOT EXISTS user_session(
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS user_session_user ON user_session(user_id);
`

const derive = promisify(scrypt)
const scryptOptions = { N: 16384, r: 8, p: 1 }
const hashPrefix = 'scrypt$16384$8$1$'
const hashFormat = /^scrypt\$16384\$8\$1\$([0-9a-f]{32})\$([0-9a-f]{128})$/
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex')
const now = () => new Date().toISOString()
const failure = (status, error) => ({ ok: false, status, error })
const text = (value) => typeof value === 'string' ? value.trim() : ''
const validPassword = (value) => typeof value === 'string' && value.length >= 8 && value.length <= 128
const passwordError = '密码长度需在 8–128 位之间'
export const realNameError = '请填写真实姓名（2–40 个字符）'
export const cleanDepartment = (value) => text(value).slice(0, 60)

export function validRealName(value) {
  const name = text(value)
  return name.length >= 2 && name.length <= 40 && /[\p{Script=Han}A-Za-z]/u.test(name)
}

export function parseRegSources(raw) {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  return Array.isArray(raw) ? REG_SOURCE_IDS.filter((id) => raw.includes(id)) : []
}

export async function hashPassword(secret) {
  const salt = randomBytes(16)
  const key = await derive(secret, salt, 64, scryptOptions)
  return hashPrefix + salt.toString('hex') + '$' + key.toString('hex')
}

export function hashPasswordSync(secret) {
  const salt = randomBytes(16)
  const key = scryptSync(secret, salt, 64, scryptOptions)
  return hashPrefix + salt.toString('hex') + '$' + key.toString('hex')
}

export async function verifyPassword(secret, stored) {
  const match = typeof stored === 'string' && hashFormat.exec(stored)
  const key = await derive(
    typeof secret === 'string' ? secret : '',
    match ? Buffer.from(match[1], 'hex') : Buffer.alloc(16),
    64,
    scryptOptions,
  )
  const verified = timingSafeEqual(key, match ? Buffer.from(match[2], 'hex') : Buffer.alloc(64))
  return Boolean(match && typeof secret === 'string' && verified)
}

const localStores = new WeakSet()
const findUser = (store, username) => store.one('SELECT * FROM user WHERE username=?', username)

export function ensureAuthBootstrap(store, basePassword) {
  if (basePassword) localStores.delete(store)
  else localStores.add(store)
  if (findUser(store, 'argus')) return
  store.exec(
    `INSERT INTO user(username,real_name,password_hash,system_role,focus_role,onboarding_done,active,created_at)
     VALUES ('argus',?,?,'admin','compliance',1,1,?) ON CONFLICT(username) DO NOTHING`,
    basePassword ? '系统管理员' : '本地管理员',
    hashPasswordSync(basePassword ? basePassword + '1' : randomBytes(32)),
    now(),
  )
}

function authSettings(store) {
  const row = store.one("SELECT value FROM setting WHERE key='auth'")
  return row ? JSON.parse(row.value) : {}
}

export function getAuthPolicy(store, basePassword) {
  const saved = authSettings(store)
  const hasCustomInviteCode = Boolean(saved.inviteCodeHash)
  const hasInviteCode = hasCustomInviteCode || Boolean(basePassword)
  return {
    registrationOpen: hasInviteCode && (saved.registrationOpen ?? true),
    hasCustomInviteCode,
    hasInviteCode,
  }
}

export function verifyInviteCode(store, basePassword, candidate) {
  if (!candidate || typeof candidate !== 'string') return false
  const expected = authSettings(store).inviteCodeHash || (basePassword ? sha256Hex(basePassword) : null)
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) return false
  return timingSafeEqual(Buffer.from(sha256Hex(candidate)), Buffer.from(expected))
}

export function saveRegistrationSettings(store, basePassword, body) {
  const saved = authSettings(store)
  if (body.registrationOpen !== undefined && typeof body.registrationOpen !== 'boolean')
    return failure(400, '注册状态无效')
  if (body.newInviteCode !== undefined) {
    const code = text(body.newInviteCode)
    if (code.length < 8 || code.length > 128) return failure(400, '邀请码长度需在 8–128 位之间')
    saved.inviteCodeHash = sha256Hex(code)
  }
  if (body.resetInviteCode === true) saved.inviteCodeHash = null
  if (body.registrationOpen !== undefined) saved.registrationOpen = body.registrationOpen
  store.exec(
    `INSERT INTO setting(key,value,updated) VALUES ('auth',?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated=excluded.updated`,
    JSON.stringify({ registrationOpen: saved.registrationOpen ?? null, inviteCodeHash: saved.inviteCodeHash ?? null }),
    now(),
  )
  return getAuthPolicy(store, basePassword)
}

const maxSessionAge = 2592000
const cookieName = 'argus_session'
const sessionToken = (req) => {
  const token = parseCookies(req)[cookieName]
  return /^[A-Za-z0-9_-]{43}$/.test(token || '') ? token : null
}

export function parseCookies(req) {
  const cookies = Object.create(null)
  for (const entry of (req.headers.cookie || '').split(';')) {
    const end = entry.indexOf('=')
    if (end < 1) continue
    const name = entry.slice(0, end).trim()
    if (!Object.hasOwn(cookies, name)) cookies[name] = entry.slice(end + 1).trim()
  }
  return cookies
}

export function sessionCookieHeader(token, secure, maxAge = maxSessionAge) {
  return cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '')
}

export function clearSessionCookieHeader(secure) {
  return sessionCookieHeader('', secure, 0)
}

export function createSession(store, userId, userAgent = '') {
  const token = randomBytes(32).toString('base64url')
  const time = Date.now()
  const createdAt = new Date(time).toISOString()
  const expiresAt = new Date(time + maxSessionAge * 1000).toISOString()
  store.db.exec('BEGIN IMMEDIATE')
  try {
    store.exec('DELETE FROM user_session WHERE user_id=? AND expires_at<=?', userId, createdAt)
    store.exec(
      `INSERT INTO user_session(token_hash,user_id,created_at,expires_at,last_seen_at,user_agent)
       VALUES (?,?,?,?,?,?)`,
      sha256Hex(token), userId, createdAt, expiresAt, createdAt, userAgent,
    )
    store.exec('UPDATE user SET last_login_at=? WHERE id=?', createdAt, userId)
    store.db.exec('COMMIT')
  } catch (error) {
    store.db.exec('ROLLBACK')
    throw error
  }
  return { token, expiresAt }
}

export function resolveSession(store, req) {
  const token = sessionToken(req)
  if (!token) return null
  const tokenHash = sha256Hex(token)
  const current = now()
  const row = store.one(
    `SELECT u.*,s.last_seen_at FROM user_session s JOIN user u ON u.id=s.user_id
     WHERE s.token_hash=? AND s.expires_at>? AND u.active=1`,
    tokenHash, current,
  )
  if (!row) return null
  const { last_seen_at: lastSeenAt, ...user } = row
  if (Date.parse(current) - Date.parse(lastSeenAt) > 300000)
    store.exec('UPDATE user_session SET last_seen_at=? WHERE token_hash=?', current, tokenHash)
  return user
}

export function revokeSession(store, req) {
  const token = sessionToken(req)
  if (token) store.exec('DELETE FROM user_session WHERE token_hash=?', sha256Hex(token))
}

export function revokeUserSessions(store, userId) {
  store.exec('DELETE FROM user_session WHERE user_id=?', userId)
}

export function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    realName: row.real_name,
    department: row.department || '',
    systemRole: row.system_role,
    focusRole: row.focus_role,
    domains: parseDomains(row.domains),
    sources: parseRegSources(row.sources),
    onboardingDone: Boolean(row.onboarding_done),
    active: Boolean(row.active),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at || null,
  }
}

export async function loginUser(store, { username, password }) {
  const row = typeof username === 'string' ? findUser(store, username.trim()) : null
  const valid = await verifyPassword(password, row?.password_hash)
  if (!valid) return failure(401, '用户名或密码不正确')
  const user = store.one('SELECT * FROM user WHERE id=? AND password_hash=?', row.id, row.password_hash)
  if (!user) return failure(401, '用户名或密码不正确')
  if (user.active !== 1) return failure(403, '该账号已停用')
  return { ok: true, user }
}

export async function authenticateBasic(store, authHeader) {
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(authHeader)
  if (!match) return null
  const credentials = Buffer.from(match[1], 'base64').toString('utf8')
  const split = credentials.indexOf(':')
  if (split < 0) return null
  const result = await loginUser(store, {
    username: credentials.slice(0, split),
    password: credentials.slice(split + 1),
  })
  return result.ok ? result.user : null
}

function registrationError(store, basePassword, inviteCode) {
  if (!getAuthPolicy(store, basePassword).registrationOpen) return failure(403, '当前未开放新用户注册')
  if (!verifyInviteCode(store, basePassword, inviteCode)) return failure(403, '注册邀请码不正确')
}

export async function registerUser(store, basePassword, body) {
  const denied = registrationError(store, basePassword, body?.inviteCode)
  if (denied) return denied
  const username = text(body.username).toLowerCase()
  if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(username))
    return failure(400, '用户名需为 2–32 位字母、数字、点、下划线或连字符')
  if (!validRealName(body.realName)) return failure(400, realNameError)
  if (!validPassword(body.password)) return failure(400, passwordError)
  const role = USER_ROLES.find((item) => item.id === (body.focusRole ?? 'compliance'))
  if (!role) return failure(400, '岗位方向无效')
  if (!role.enabled) return failure(400, '该岗位方向正在筹备中，目前仅开放合规认证方向注册')
  if (findUser(store, username)) return failure(409, '该用户名已被注册')
  const passwordHash = await hashPassword(body.password)
  const changed = registrationError(store, basePassword, body.inviteCode)
  if (changed) return changed
  const time = now()
  const insert = store.exec(
    `INSERT INTO user(username,real_name,department,password_hash,focus_role,created_at,last_login_at)
     VALUES (?,?,?,?,?,?,?) ON CONFLICT(username) DO NOTHING`,
    username, body.realName.trim(), cleanDepartment(body.department), passwordHash, role.id, time, time,
  )
  if (!insert.changes) return failure(409, '该用户名已被注册')
  return { ok: true, user: findUser(store, username) }
}

const adminCounts = `SELECT u.*,
    (SELECT count(*) FROM user_watch w WHERE w.user_id=u.id) AS watchlistCount,
    (SELECT count(*) FROM user_review r WHERE r.user_id=u.id) AS reviewCount,
    (SELECT count(*) FROM user_session s WHERE s.user_id=u.id AND s.expires_at>?) AS sessionCount
  FROM user u`

function adminUser(row) {
  const { watchlistCount, reviewCount, sessionCount } = row
  return { ...publicUser(row), watchlistCount, reviewCount, sessionCount }
}

export function listAdminUsers(store) {
  return store.all(adminCounts + " ORDER BY (system_role='admin') DESC,id ASC", now()).map(adminUser)
}

export function updateAdminUser(store, actor, targetId, patch) {
  if (!Number.isSafeInteger(targetId) || targetId < 1) return failure(404, '用户不存在')
  const target = store.one('SELECT * FROM user WHERE id=?', targetId)
  if (!target) return failure(404, '用户不存在')
  if (patch.active === false && (target.id === actor.id || target.username.toLowerCase() === 'argus'))
    return failure(400, '不能停用当前账号或首个管理员')
  if (patch.focusRole !== undefined && !USER_ROLES.some((role) => role.id === patch.focusRole))
    return failure(400, '岗位方向无效')
  if (patch.realName !== undefined && !validRealName(patch.realName)) return failure(400, realNameError)

  store.db.exec('BEGIN IMMEDIATE')
  try {
    store.exec(
      'UPDATE user SET active=?,focus_role=?,real_name=?,department=? WHERE id=?',
      typeof patch.active === 'boolean' ? Number(patch.active) : target.active,
      patch.focusRole ?? target.focus_role,
      patch.realName?.trim() ?? target.real_name,
      patch.department === undefined ? target.department : cleanDepartment(patch.department),
      targetId,
    )
    if (patch.active === false) revokeUserSessions(store, targetId)
    store.db.exec('COMMIT')
  } catch (error) {
    store.db.exec('ROLLBACK')
    throw error
  }
  return adminUser(store.one(adminCounts + ' WHERE u.id=?', now(), targetId))
}

export async function changeOwnPassword(store, userId, currentPassword, newPassword) {
  if (!validPassword(newPassword)) return failure(400, passwordError)
  const user = store.one('SELECT * FROM user WHERE id=? AND active=1', userId)
  const localAdmin = localStores.has(store) && user?.username.toLowerCase() === 'argus'
  if (!localAdmin && !(await verifyPassword(currentPassword, user?.password_hash)))
    return failure(401, '当前密码不正确')
  const updated = await hashPassword(newPassword)
  const result = store.exec(
    'UPDATE user SET password_hash=? WHERE id=? AND active=1 AND password_hash=?',
    updated, userId, user.password_hash,
  )
  return result.changes ? { ok: true } : failure(401, '当前密码不正确')
}

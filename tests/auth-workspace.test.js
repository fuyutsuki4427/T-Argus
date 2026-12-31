import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store.js'
import { notification } from '../src/eping.js'
import { saveEvidence } from '../src/tracking.js'

const pw = 'workspace-fixture-password'
const memberPassword = 'workspace-member-password'
const postHeaders = { 'Content-Type': 'application/json', 'X-Argus': '1' }
const member = { username: 'compliance-a', password: memberPassword, realName: '张合规', department: '法规认证部', inviteCode: pw }
const day = 86400000
const offsetDate = (days) => new Date(Date.now() + days * day).toISOString().slice(0, 10)

async function startServer(t, seed) {
  const dir = mkdtempSync(join(tmpdir(), 'argus-auth-workspace-'))
  let server
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null && server.pid) {
      const exited = once(server, 'exit')
      server.kill()
      await exited
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const store = openStore(dir)
  try {
    store.exec('UPDATE feed SET enabled=0')
    seed?.(store)
  } finally {
    store.db.close()
  }
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const { port } = reservation.address()
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()))
  server = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dir,
      ARGUS_PASSWORD: pw,
      ARGUS_PASSWORD_FILE: '',
      HTTPS_HOST: '',
      HTTPS_PROXY_IP: '',
      AI_API_KEY: '',
      AI_MODEL: '',
      AI_RELAY_DIR: '',
      WEBHOOK_URL: '',
    },
  })
  let stderr = ''
  server.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  const signal = AbortSignal.timeout(8000)
  await Promise.race([
    once(server.stdout, 'data', { signal }),
    once(server, 'exit', { signal }).then(([code]) => assert.fail('Server exited with ' + code + '\n' + stderr)),
  ])

  const request = (path, { method = 'GET', cookie, headers, body } = {}) => fetch(
    'http://127.0.0.1:' + port + '/api/' + path,
    {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  )
  return {
    get: (path, cookie, headers) => request(path, { cookie, headers }),
    post: (path, body, cookie, headers) => request(path, { method: 'POST', cookie, body, headers: { ...postHeaders, ...headers } }),
  }
}

function sessionCookie(response) {
  const header = response.headers.get('set-cookie')
  assert.match(header, /^argus_session=[A-Za-z0-9_-]{43};/)
  assert.match(header, /;\s*HttpOnly\b/i)
  assert.match(header, /;\s*Max-Age=2592000\b/i)
  return header.split(';')[0]
}

async function json(response, status = 200) {
  const body = await response.json()
  assert.equal(response.status, status, JSON.stringify(body))
  return body
}

test('multi-user auth and workspace registration, sessions, and administrator boundaries', async (t) => {
  const { get, post } = await startServer(t)
  const me = await json(await get('auth/me'))
  assert.equal(me.authenticated, false)
  assert.equal(me.user, null)
  assert.equal(me.registrationOpen, true)
  assert.equal(me.hasCustomInviteCode, false)
  assert.equal(me.localDevBypass, false)
  assert.equal(me.roles.find((role) => role.id === 'rd').enabled, false)

  assert.equal((await post('auth/login', { username: 'argus', password: pw + '1' }, null, { 'X-Argus': '0' })).status, 403)
  assert.equal((await post('auth/login', { username: 'argus', password: pw })).status, 401)
  const login = await post('auth/login', { username: 'argus', password: pw + '1' })
  const admin = sessionCookie(login)
  const adminUser = (await json(login)).user
  assert.equal(adminUser.systemRole, 'admin')
  assert.equal(adminUser.onboardingDone, true)
  assert.equal((await json(await get('auth/me', admin))).authenticated, true)
  assert.deepEqual(await json(await get('health', null, {
    Authorization: 'Basic ' + Buffer.from('argus:' + pw + '1').toString('base64'),
  })), { ok: true })

  assert.equal((await post('auth/register', { ...member, inviteCode: 'incorrect' })).status, 403)
  for (const realName of [undefined, ' ', '12345']) {
    assert.equal((await post('auth/register', { ...member, realName })).status, 400)
  }
  assert.equal((await post('auth/register', { ...member, focusRole: 'rd' })).status, 400)
  const registration = await post('auth/register', member)
  const cookie = sessionCookie(registration)
  const user = (await json(registration, 201)).user
  assert.equal(user.systemRole, 'member')
  assert.equal(user.focusRole, 'compliance')
  assert.equal(user.onboardingDone, false)
  assert.equal((await post('auth/register', { ...member, username: member.username.toUpperCase() })).status, 409)
  assert.equal((await get('admin/users', cookie)).status, 403)
  for (const path of ['admin/registration', 'admin/users', 'settings', 'settings/reset', 'settings/models', 'settings/test']) {
    assert.equal((await post(path, {}, cookie)).status, 403, path)
  }
  for (const type of ['scan', 'toggle', 'decide']) {
    assert.equal((await post('action', { type }, cookie)).status, 403, type)
  }

  const state = await json(await get('state', cookie))
  assert.equal(state.isAdmin, false)
  for (const key of ['settings', 'runs', 'jobs', 'explore', 'ai', 'webhook']) assert.equal(Object.hasOwn(state, key), false)
  assert.ok(!JSON.stringify(state).includes(pw))

  const viewer = await json(await get('admin/users', admin))
  assert.equal(viewer.users[0].username, 'argus')
  const listed = viewer.users.find((row) => row.id === user.id)
  assert.equal(listed.realName, '张合规')
  assert.equal(listed.department, '法规认证部')
  assert.equal(listed.watchlistCount, 0)
  assert.equal(listed.reviewCount, 0)
  assert.equal(listed.sessionCount, 1)
  assert.ok(Date.parse(listed.createdAt))
  assert.ok(Date.parse(listed.lastLoginAt))
  assert.ok(!JSON.stringify(viewer).includes(pw))
  assert.equal(Object.hasOwn(viewer, 'inviteCodeHash'), false)

  assert.equal((await post('profile', { department: '合'.repeat(6000) }, cookie)).status, 413)
  assert.equal((await post('profile', { focusRole: 'rd' }, cookie)).status, 400)
  const updated = await json(await post('admin/users', { id: user.id, focusRole: 'rd' }, admin))
  assert.equal(updated.focusRole, 'rd')
  const profile = await json(await post('profile', {
    domains: ['invalid', 'tractor'], sources: ['EU', 'PROFI'], onboardingDone: true,
  }, cookie))
  assert.deepEqual(profile.domains, ['tractor'])
  assert.deepEqual(profile.sources, ['EU'])
  assert.equal(profile.focusRole, 'rd')
  assert.equal(profile.onboardingDone, true)

  const custom = 'workspace-rotated-invite'
  const paused = await json(await post('admin/registration', { registrationOpen: false, newInviteCode: ' ' + custom + ' ' }, admin))
  assert.deepEqual(paused, { registrationOpen: false, hasCustomInviteCode: true, hasInviteCode: true })
  const second = { ...member, username: 'compliance-b', realName: '李合规' }
  assert.equal((await post('auth/register', { ...second, inviteCode: custom })).status, 403)
  assert.equal((await json(await post('admin/registration', { registrationOpen: true }, admin))).registrationOpen, true)
  assert.equal((await post('auth/register', second)).status, 403)
  assert.equal((await post('auth/register', { ...second, inviteCode: custom })).status, 201)
  assert.equal((await json(await post('admin/registration', { resetInviteCode: true }, admin))).hasCustomInviteCode, false)

  const passwordChange = { currentPassword: memberPassword, newPassword: 'updated-member-password' }
  assert.equal((await post('auth/password', { ...passwordChange, currentPassword: 'incorrect' }, cookie)).status, 401)
  assert.equal((await post('auth/password', passwordChange, cookie)).status, 200)
  assert.equal((await post('auth/login', { username: user.username, password: memberPassword })).status, 401)
  const memberLogin = await post('auth/login', { username: user.username, password: passwordChange.newPassword })
  const secondSession = sessionCookie(memberLogin)
  await json(memberLogin)
  const logout = await post('auth/logout', {}, secondSession)
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/)
  await json(logout)
  assert.equal((await json(await get('auth/me', secondSession))).authenticated, false)
  assert.equal((await json(await get('auth/me', cookie))).authenticated, true)

  assert.equal((await post('admin/users', { id: adminUser.id, active: false }, admin)).status, 400)
  const disabled = await json(await post('admin/users', { id: user.id, active: false }, admin))
  assert.equal(disabled.active, false)
  assert.equal(disabled.sessionCount, 0)
  assert.equal((await get('workspace', cookie)).status, 401)
  assert.equal((await post('auth/login', { username: user.username, password: passwordChange.newPassword })).status, 403)
})

test('login and invite failures are throttled together and successful login clears partial failures', async (t) => {
  const { post } = await startServer(t)
  const auth = { username: 'argus', password: pw + '1' }
  for (let i = 0; i < 5; i++)
    assert.equal((await post('auth/login', { ...auth, password: pw })).status, 401)
  assert.equal((await post('auth/login', auth)).status, 200)
  for (let i = 0; i < 6; i++)
    assert.equal((await post('auth/register', { ...member, inviteCode: 'incorrect' })).status, 403)
  assert.equal((await post('auth/login', auth)).status, 429)
})

test('watched families, attachment revisions, personal reviews, countdowns, history and diffs', async (t) => {
  const ids = {}
  const dates = { recent: offsetDate(-5), old: '2023-05-10', middle: '2025-02-01' }
  const root = '32013R0167'
  const { get, post } = await startServer(t, (store) => {
    const url = 'https://example.org/doc'
    const version = (key, ref, kind, date, body, baseline = false, bases = '') =>
      store.save('EU', { key, ref, title: 'Tractor requirement', kind, date, text: body, bytes: Buffer.from(body), url, ext: 'html', bases }, baseline)
    ids.baseline = version(root, root, '基础法规', dates.old, 'Article 1\nBase wording', true)
    ids.old = version(root, root, '基础法规', dates.old, 'Article 1\nOld wording')
    ids.middle = version(root, root, '基础法规', dates.middle, 'Article 1\nMiddle wording')
    ids.recent = version(root, root, '基础法规', dates.recent, 'Article 1\nNew wording\nTest limit')
    ids.consolidated = version('02013R0167', '02013R0167-' + dates.recent, '合并文本', dates.recent, 'Article 1\nConsolidated wording', false, root)
    ids.amendment = version('32026R0001', '32026R0001', '修订法案', dates.recent, 'Article 1\nAmended wording', false, '32023R1230 · ' + root)
    ids.oldAct = version('32023R0011', '32023R0011', '勘误', dates.old, 'Article 1\nCorrected wording', true, root)
    ids.proposal = version('52026PC0001', '52026PC0001', '修订提案', dates.recent, 'Article 1\nProposed wording', false, root)
    for (const [id, date] of [[ids.baseline, dates.old], [ids.old, dates.old], [ids.oldAct, dates.old], [ids.middle, dates.middle]])
      store.exec('UPDATE version SET captured=? WHERE id=?', date + 'T08:00:00.000Z', id)
    store.exec('INSERT INTO analysis(vid,created,model,report) VALUES (?,?,?,?)',
      ids.amendment, new Date().toISOString(), 'fixture', JSON.stringify({ overview: '修订认证要求' }))

    function notice(id, deadline) {
      return store.save('WTO', notification({
        id, title: 'Tractor rules', distributionDate: dates.recent, commentDeadlineDate: deadline,
        documentSymbol: 'G/TBT/N/TEST/' + id,
      }, 'https://eping.wto.org'), true)
    }
    ids.wto = notice('11', offsetDate(5))
    ids.later = notice('12', offsetDate(65))
    const file = 'https://members.wto.org/instrument.pdf'
    for (const text of ['Specification\nOld value', 'Specification\nNew value'])
      saveEvidence(store, ids.wto, {
        url: file, file, name: 'instrument.pdf', role: '附件', ext: 'pdf', body: text, bytes: Buffer.from(text),
      })
    const attachments = store.all('SELECT id FROM evidence WHERE vid=? ORDER BY id', ids.wto)
    ids.evidenceOld = attachments[0].id
    ids.evidenceNew = attachments[1].id
  })

  const registrationA = await post('auth/register', member)
  const a = sessionCookie(registrationA)
  await json(registrationA, 201)
  const registrationB = await post('auth/register', { ...member, username: 'compliance-b', realName: '李合规' })
  const b = sessionCookie(registrationB)
  await json(registrationB, 201)
  const added = await json(await post('watchlist', { items: [{ vid: ids.consolidated }, { vid: ids.wto }] }, a))
  assert.deepEqual(added, {
    ok: true, added: 2, watched: [{ source: 'EU', subjectKey: root }, { source: 'WTO', subjectKey: '11' }],
  })
  const repeated = await json(await post('watchlist', { source: 'EU', subjectKey: root, note: '型式认证' }, a))
  assert.equal(repeated.added, 0)
  assert.equal((await post('watchlist', { items: [{ vid: ids.later }, { vid: 999999 }] }, a)).status, 404)
  const workspaceResponse = await get('workspace', a)
  const aWorkspaceTag = workspaceResponse.headers.get('etag')
  const workspace = await json(workspaceResponse)
  assert.equal(workspace.watchlist.length, 2)
  assert.equal(workspace.watchlist.find((row) => row.source === 'EU').note, '型式认证')
  const amendment = workspace.inbox.find((event) => event.vid === ids.amendment)
  assert.equal(amendment.changeType, 'linked_act')
  assert.equal(amendment.summary, '修订认证要求')
  assert.equal(workspace.inbox.find((event) => event.vid === ids.consolidated).changeLabel, '合并文本更新')
  const attachment = workspace.inbox.find((event) => event.evidenceId === ids.evidenceNew)
  assert.equal(attachment.changeType, 'attachment_revision')
  assert.equal(attachment.eventKey, 'e:' + ids.evidenceNew)
  assert.equal(attachment.comparable, true)
  for (const vid of [ids.baseline, ids.old, ids.oldAct, ids.proposal])
    assert.equal(workspace.inbox.some((event) => event.vid === vid), false)
  assert.equal(workspace.unreadCount, 4)
  assert.deepEqual(workspace.deadlines.map(({ vid, urgency, watched }) => ({ vid, urgency, watched })), [
    { vid: ids.wto, urgency: 'urgent', watched: true },
    { vid: ids.later, urgency: 'upcoming', watched: false },
  ])
  assert.ok(workspace.deadlines[0].daysLeft < workspace.deadlines[1].daysLeft)
  assert.ok(workspace.otherUpdates.some((row) => row.vid === ids.later && row.isBaseline))

  const otherWorkspace = await get('workspace', b, { 'If-None-Match': aWorkspaceTag })
  assert.notEqual(otherWorkspace.headers.get('etag'), aWorkspaceTag)
  const other = await json(otherWorkspace)
  assert.deepEqual(other.watchlist, [])
  assert.deepEqual(other.inbox, [])
  assert.equal(other.unreadCount, 0)

  assert.equal((await json(await post('inbox/read', { eventKey: amendment.eventKey }, a))).count, 1)
  let activity = await json(await get('workspace', a))
  assert.equal(activity.inbox.find((event) => event.eventKey === amendment.eventKey).read, true)
  assert.equal(activity.unreadCount, 3)
  assert.equal((await json(await post('inbox/read', { eventKeys: [amendment.eventKey], read: false }, a))).count, 1)
  assert.equal((await json(await post('inbox/read', { all: true }, a))).count, 4)
  activity = await json(await get('workspace', a))
  assert.equal(activity.unreadCount, 0)
  assert.ok(activity.inbox.every((event) => event.read))

  const review = { type: 'review', id: ids.recent, enabled: true, memo: '已核对新版' }
  assert.equal((await post('action', review, a)).status, 200)
  const aStateResponse = await get('state', a)
  const aTag = aStateResponse.headers.get('etag')
  const aState = await json(aStateResponse)
  const bResponse = await get('state', b, { 'If-None-Match': aTag })
  assert.notEqual(bResponse.headers.get('etag'), aTag)
  const bState = await json(bResponse)
  const aDoc = aState.docs.find((row) => row.id === ids.recent)
  const bDoc = bState.docs.find((row) => row.id === ids.recent)
  assert.equal(aDoc.doc, root)
  assert.equal(aDoc.subjectKey, root)
  assert.equal(aDoc.watched, true)
  assert.equal(aDoc.reviewed, 1)
  assert.equal(aDoc.memo, review.memo)
  assert.equal(bDoc.watched, false)
  assert.equal(bDoc.reviewed, 0)
  assert.equal(bDoc.memo, '')
  const detail = await json(await get('version/' + ids.consolidated, a))
  assert.equal(detail.subjectKey, root)
  assert.equal(detail.watched, true)
  assert.equal(detail.historyCount, 8)
  assert.equal((await json(await get('version/' + ids.recent, b))).memo, '')

  const history = 'history?source=EU&subjectKey=' + root
  const recent = await json(await get(history, a))
  assert.equal(recent.window, '1y')
  assert.equal(recent.watched, true)
  assert.equal(recent.oldestDate, dates.old)
  assert.equal(recent.newestDate, dates.recent)
  assert.ok(recent.events.some((event) => event.vid === ids.recent))
  assert.ok(recent.events.every((event) => event.effectiveDate === dates.recent))
  assert.equal(recent.totalInRange, 4)
  assert.equal(recent.totalAllTime, 7)
  assert.equal(recent.versions.length, 8)
  assert.ok(recent.versions.some((version) => version.id === ids.baseline))
  const all = await json(await get('history?vid=' + ids.consolidated + '&window=all', a))
  assert.equal(all.subjectKey, root)
  assert.equal(all.from, null)
  assert.equal(all.to, null)
  assert.ok(all.events.some((event) => event.vid === ids.old))
  assert.ok(!all.events.some((event) => event.vid === ids.baseline))
  const custom = await json(await get(history + '&from=2023-01-01&to=2024-12-31&includeBaseline=1', b))
  assert.equal(custom.window, 'custom')
  assert.equal(custom.watched, false)
  assert.equal(custom.totalInRange, 3)
  assert.equal(custom.versions.length, 8)
  assert.ok(custom.events.some((event) => event.vid === ids.old))
  assert.ok(custom.events.some((event) => event.changeType === 'baseline'))

  const diff = await json(await get('diff?from=' + ids.old + '&to=' + ids.recent, a))
  assert.equal(diff.mode, 'version')
  assert.equal(diff.from.id, ids.old)
  assert.equal(diff.to.id, ids.recent)
  assert.deepEqual(diff.stats, { added: 2, removed: 1 })
  assert.ok(diff.changes.some((line) => line.type === '+' && line.text === 'New wording'))
  assert.ok(diff.changes.some((line) => line.type === '-' && line.text === 'Old wording'))
  const evidence = await json(await get('diff?evidenceFrom=' + ids.evidenceOld + '&evidenceTo=' + ids.evidenceNew, a))
  assert.equal(evidence.mode, 'evidence')
  assert.equal(evidence.to.vid, ids.wto)
  assert.deepEqual(evidence.stats, { added: 1, removed: 1 })
  assert.ok(evidence.changes.some((line) => line.type === '+' && line.text === 'New value'))
  assert.equal((await get('diff?from=0&to=1', a)).status, 400)
  assert.equal((await get('diff?from=1&to=999999', a)).status, 404)
  const noProposals = await json(await get(history + '&includeProposals=0', a))
  assert.ok(!noProposals.events.some((event) => event.changeType === 'proposal'))

  const amendDetail = await json(await get('version/' + ids.amendment, a))
  assert.equal(amendDetail.watched, true)
  assert.deepEqual(amendDetail.matchedWatches, [{ source: 'EU', subjectKey: root }])
  assert.equal((await json(await post('watchlist/remove', { vid: ids.consolidated }, b))).removed, 0)
  // Unwatching via linked amendment vid removes the watched parent EU root family.
  const removedByAmend = await json(await post('watchlist/remove', { vid: ids.amendment }, a))
  assert.equal(removedByAmend.removed, 1)
  assert.deepEqual(removedByAmend.removedSubjects, [{ source: 'EU', subjectKey: root }])
  assert.equal((await json(await get('version/' + ids.amendment, a))).watched, false)
})

test('regression: admin-assigned upcoming role preserves profile saves and loopback health survives admin password change', async (t) => {
  const { get, post } = await startServer(t)
  const admin = sessionCookie(await post('auth/login', { username: 'argus', password: pw + '1' }))
  const reg = await post('auth/register', member)
  const userCookie = sessionCookie(reg)
  const { user } = await json(reg, 201)

  await json(await post('admin/users', { id: user.id, focusRole: 'rd' }, admin))
  const savedProfile = await json(await post('profile', { department: '整机研发部', focusRole: 'rd' }, userCookie))
  assert.equal(savedProfile.department, '整机研发部')
  assert.equal(savedProfile.focusRole, 'rd')

  await json(await post('auth/password', { currentPassword: pw + '1', newPassword: 'NewAdminPassword#2026' }, admin))
  assert.equal((await post('auth/login', { username: 'argus', password: pw + '1' })).status, 401)
  assert.equal((await post('auth/login', { username: 'argus', password: 'NewAdminPassword#2026' })).status, 200)
  const health = await get('health', null, {
    Authorization: 'Basic ' + Buffer.from('argus:' + pw + '1').toString('base64'),
  })
  assert.deepEqual(await json(health), { ok: true })
})

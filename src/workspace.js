import { USER_ROLES, cleanDepartment, parseRegSources, publicUser, realNameError, validRealName } from './auth.js'
import { compare, hints } from './content.js'
import { parseDomains } from './equipment.js'
import { compareDocs, inferDocDate } from './sorting.js'
import { sources } from './sources.js'
import { timing } from './timeline.js'

export const workspaceSchema = `
  CREATE TABLE IF NOT EXISTS user_watch(
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    subject_key TEXT NOT NULL,
    title_override TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    baseline_at TEXT NOT NULL,
    UNIQUE(user_id, source, subject_key)
  );
  CREATE INDEX IF NOT EXISTS user_watch_user ON user_watch(user_id);
  CREATE TABLE IF NOT EXISTS user_read_event(
    user_id INTEGER NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL,
    read_at TEXT NOT NULL,
    PRIMARY KEY(user_id, event_key)
  );
  CREATE TABLE IF NOT EXISTS user_review(
    user_id INTEGER NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    vid INTEGER NOT NULL,
    reviewed INTEGER NOT NULL DEFAULT 0,
    memo TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY(user_id, vid)
  );
`

const day = 86400000
const baseCelex = /^3\d{4}[RLD]\d{4}$/
const consolidatedCelex = /^0\d{4}[RLD]\d{4}$/
const linkedKinds = ['修订法案', '勘误', '补充法案', '废止法案']
const recommendedRoots = [
  '32013R0167', '32023R1230', '32016R1628', '32025R0014',
  '32014R1322', '32015R0068', '32015R0208', '32018R0985',
]
const isoDate = (time) => new Date(time).toISOString().slice(0, 10)
const now = () => new Date().toISOString()
const failure = (status, error) => ({ ok: false, status, error })
const isRegulatory = (source) => typeof source === 'string' && Object.hasOwn(sources, source) && !sources[source].intel
const baseTokens = (bases) => (bases || '').split(/[\s,;]+/)
const subjectIdentity = (source, key) => JSON.stringify([source, key])

export function canonicalSubject(row) {
  if (row.source === 'EU') {
    if (row.kind === '合并文本') {
      const base = baseTokens(row.bases).find((key) => baseCelex.test(key))
      if (base) return base
    }
    if (consolidatedCelex.test(row.doc || '')) return '3' + row.doc.slice(1)
  }
  return row.doc || row.ref || ''
}

export function matchesFamily(row, source, subjectKey) {
  if (row.source !== source) return false
  if (row.doc === subjectKey) return true
  if (source !== 'EU') return false
  if (baseCelex.test(subjectKey) && row.doc === '0' + subjectKey.slice(1)) return true
  return baseTokens(row.bases).includes(subjectKey)
}

export function userReviewMap(store, userId) {
  return new Map(store.all('SELECT vid,reviewed,memo FROM user_review WHERE user_id=?', userId)
    .map(({ vid, reviewed, memo }) => [vid, { reviewed, memo }]))
}

export function saveUserReview(store, userId, vid, reviewed, memo) {
  store.exec(
    `INSERT INTO user_review(user_id,vid,reviewed,memo,updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(user_id,vid) DO UPDATE SET reviewed=excluded.reviewed,memo=excluded.memo,updated_at=excluded.updated_at`,
    userId, vid, Number(reviewed), memo.slice(0, 1500), now(),
  )
}

export function userWatchList(store, userId) {
  return store.all('SELECT * FROM user_watch WHERE user_id=? ORDER BY id', userId)
}

export function matchingWatches(row, watches) {
  return watches
    .filter((watch) => matchesFamily(row, watch.source, watch.subject_key))
    .map((watch) => ({ source: watch.source, subjectKey: watch.subject_key }))
}

export function isDocWatched(row, watches) {
  return matchingWatches(row, watches).length > 0
}

function positiveId(value) {
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

function resolveSubject(store, input) {
  let { source, subjectKey } = input || {}
  if (input?.vid !== undefined) {
    const id = positiveId(input.vid)
    if (!id) return failure(400, '版本编号无效')
    const row = store.one('SELECT source,doc,ref,kind,bases FROM version WHERE id=?', id)
    if (!row) return failure(404, '无此版本')
    source = row.source
    subjectKey = canonicalSubject(row)
  }
  if (typeof subjectKey !== 'string' || !subjectKey.trim() || subjectKey.length > 160 || !isRegulatory(source))
    return failure(400, '法规来源或主题编号无效')
  return { source, subjectKey: subjectKey.trim() }
}

export function addWatch(store, userId, body) {
  const items = body.items === undefined ? [body] : body.items
  if (!Array.isArray(items) || items.length > 30) return failure(400, '每次最多订阅 30 个法规主题')
  const subjects = new Map()
  for (const item of items) {
    const subject = resolveSubject(store, item)
    if (subject.ok === false) return subject
    const key = subjectIdentity(subject.source, subject.subjectKey)
    const note = typeof item?.note === 'string' ? item.note.trim() : ''
    subjects.set(key, { ...subject, note: note || subjects.get(key)?.note || '' })
  }
  const createdAt = now()
  const baselineAt = new Date(Date.parse(createdAt) - 14 * day).toISOString()
  const exists = store.db.prepare('SELECT 1 FROM user_watch WHERE user_id=? AND source=? AND subject_key=?')
  const upsert = store.db.prepare(
    `INSERT INTO user_watch(user_id,source,subject_key,note,created_at,baseline_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(user_id,source,subject_key) DO UPDATE SET
       note=CASE WHEN excluded.note<>'' THEN excluded.note ELSE user_watch.note END`,
  )
  let added = 0
  store.db.exec('BEGIN IMMEDIATE')
  try {
    for (const { source, subjectKey, note } of subjects.values()) {
      if (!exists.get(userId, source, subjectKey)) added++
      upsert.run(userId, source, subjectKey, note, createdAt, baselineAt)
    }
    store.db.exec('COMMIT')
  } catch (error) {
    store.db.exec('ROLLBACK')
    throw error
  }
  const watched = Array.from(subjects.values(), ({ source, subjectKey }) => ({ source, subjectKey }))
  return { ok: true, added, watched }
}

export function removeWatch(store, userId, body) {
  if (body?.vid !== undefined && !body?.subjectKey) {
    const id = positiveId(body.vid)
    if (!id) return failure(400, '版本编号无效')
    const row = store.one('SELECT source,doc,ref,kind,bases FROM version WHERE id=?', id)
    if (!row) return failure(404, '无此版本')
    const matched = matchingWatches(row, userWatchList(store, userId))
    if (!matched.length) return { ok: true, removed: 0, removedSubjects: [] }
    let removed = 0
    store.db.exec('BEGIN IMMEDIATE')
    try {
      for (const m of matched) {
        removed += store.exec(
          'DELETE FROM user_watch WHERE user_id=? AND source=? AND subject_key=?',
          userId, m.source, m.subjectKey,
        ).changes
      }
      store.db.exec('COMMIT')
    } catch (error) {
      store.db.exec('ROLLBACK')
      throw error
    }
    return { ok: true, removed, removedSubjects: matched }
  }
  const subject = resolveSubject(store, body)
  if (subject.ok === false) return subject
  const { changes } = store.exec(
    'DELETE FROM user_watch WHERE user_id=? AND source=? AND subject_key=?',
    userId, subject.source, subject.subjectKey,
  )
  return { ok: true, removed: changes, removedSubjects: changes ? [subject] : [] }
}

export function updateUserProfile(store, user, patch) {
  if (patch.realName !== undefined && !validRealName(patch.realName)) return failure(400, realNameError)
  if (patch.focusRole !== undefined) {
    const role = USER_ROLES.find(({ id }) => id === patch.focusRole)
    if (!role) return failure(400, '岗位方向无效')
    if (!role.enabled && user.system_role !== 'admin' && patch.focusRole !== user.focus_role)
      return failure(400, '该岗位方向正在筹备中')
  }
  store.exec(
    'UPDATE user SET real_name=?,department=?,domains=?,sources=?,onboarding_done=?,focus_role=? WHERE id=?',
    patch.realName?.trim() ?? user.real_name,
    patch.department === undefined ? user.department : cleanDepartment(patch.department),
    patch.domains === undefined ? user.domains : JSON.stringify(parseDomains(patch.domains)),
    patch.sources === undefined ? user.sources : JSON.stringify(parseRegSources(patch.sources)),
    patch.onboardingDone === undefined ? user.onboarding_done : Number(Boolean(patch.onboardingDone)),
    patch.focusRole ?? user.focus_role,
    user.id,
  )
  return publicUser(store.one('SELECT * FROM user WHERE id=?', user.id))
}

function versionMetadata(store, source, today) {
  return store.all(
    `SELECT v.id,v.source,v.doc,v.ref,v.title,v.kind,v.date,v.bases,v.captured,v.ext,v.prev,v.event,v.domains,t.dates,
       EXISTS(SELECT 1 FROM analysis a WHERE a.vid=v.id) AS analyzed
     FROM version v LEFT JOIN tracking t ON t.vid=v.id WHERE ` + (source ? 'v.source=?' : '1') + ' ORDER BY v.id DESC',
    ...(source ? [source] : []),
  ).filter((row) => isRegulatory(row.source)).map(({ dates, domains, ...row }) => ({
    ...row,
    ...inferDocDate(row),
    domains: parseDomains(domains),
    clock: dates ? timing(JSON.parse(dates), today) : undefined,
  }))
}

function titleLookup(store) {
  const titles = new Map()
  return (title) => {
    if (!titles.has(title)) titles.set(title, store.titleFor(title))
    return titles.get(title)
  }
}

function captureOrder(a, b) {
  return (b.captured || '').localeCompare(a.captured || '') || b.id - a.id
}

function effectiveDate(row) {
  return (row.sortDate || '').replace(/-00/g, '-01') || (row.captured || '').slice(0, 10)
}

function versionChange(row, subjectKey, baselineAt) {
  if (row.event === '变更')
    return ['version_change', row.kind === '合并文本' ? '合并文本更新' : '正文变更', true]
  if (row.source === 'EU') {
    if (linkedKinds.includes(row.kind) && row.doc !== subjectKey)
      return ['linked_act', row.kind, row.event !== '建档' || row.captured >= baselineAt]
    if (row.kind === '合并文本' && row.event === '新增')
      return ['version_change', '合并文本更新', true]
    if (row.kind === '修订提案') return ['proposal', '修订提案', false]
  }
  if (row.event === '新增' && (row.source !== 'EU' || row.doc === subjectKey))
    return ['new_version', '新增法规/版本', row.prev != null]
  if (row.event === '补全原文') return ['enriched', '补全原文', false]
  if (row.event === '建档') return ['baseline', '初始建档', false]
  return ['new_version', '新增法规/版本', false]
}

function attachmentRevisions(store, source, userId) {
  const revisions = new Map()
  const condition = source
    ? 'v.source=?'
    : 'EXISTS(SELECT 1 FROM user_watch w WHERE w.user_id=? AND w.source=v.source)'
  for (const row of store.all(
    `SELECT e.id,e.vid,e.name,e.ext,e.captured,e.prev FROM evidence e JOIN version v ON v.id=e.vid
     WHERE e.prev IS NOT NULL AND ` + condition,
    source || userId,
  )) {
    if (!revisions.has(row.vid)) revisions.set(row.vid, [])
    revisions.get(row.vid).push(row)
  }
  return revisions
}

function familyEvents(versions, revisions, subjectKey, baselineAt = '') {
  return versions.flatMap((row) => {
    const [changeType, changeLabel, inboxWorthy] = versionChange(row, subjectKey, baselineAt)
    const parent = { row, subjectKey, vid: row.id }
    const version = {
      ...parent,
      eventKey: 'v:' + row.id,
      changeType, changeLabel, inboxWorthy,
      effectiveDate: effectiveDate(row),
      captured: row.captured,
      prev: row.prev,
    }
    const attachments = (revisions.get(row.id) || []).map((ev) => ({
      ...parent,
      eventKey: 'e:' + ev.id,
      changeType: 'attachment_revision',
      changeLabel: '官方附件更新',
      inboxWorthy: true,
      effectiveDate: (ev.captured || '').slice(0, 10),
      captured: ev.captured,
      evidenceId: ev.id,
      evidenceName: ev.name,
      evidenceExt: ev.ext,
      prev: ev.prev,
    }))
    return [version, ...attachments]
  })
}

function eventDateOrder(a, b) {
  return b.effectiveDate.localeCompare(a.effectiveDate) ||
    (b.captured || '').localeCompare(a.captured || '') || b.vid - a.vid ||
    (b.evidenceId || 0) - (a.evidenceId || 0)
}

function lineStats(changes) {
  let added = 0
  let removed = 0
  for (const line of changes || []) {
    if (line.type === '+') added++
    if (line.type === '-') removed++
  }
  return { added, removed }
}

function analysisSummary(store, vid) {
  const record = store.one('SELECT report FROM analysis WHERE vid=?', vid)
  if (!record?.report) return ''
  try {
    const report = JSON.parse(record.report)
    return [report?.summary, report?.overview, report?.conclusion, report?.impact,
      report?.changes?.[0], report?.keyChanges?.[0]]
      .find((value) => typeof value === 'string' && value.trim())?.trim().slice(0, 140) || ''
  } catch {
    return ''
  }
}

function eventPresenter(store, titleFor) {
  const summaries = new Map()
  const reports = new Map()
  let diffBudget = 12
  return (event) => {
    const { row, prev, ...data } = event
    if (row.analyzed && !reports.has(row.id)) reports.set(row.id, analysisSummary(store, row.id))
    let summary = reports.get(row.id) || ''
    if (!summary && prev != null) {
      if (diffBudget && !summaries.has(event.eventKey)) {
        diffBudget--
        const table = data.evidenceId ? 'evidence' : 'version'
        const pair = store.one(
          'SELECT a.body AS before,b.body AS after FROM ' + table + ' a JOIN ' + table + ' b ON b.id=? WHERE a.id=?',
          data.evidenceId || data.vid, prev,
        )
        const { added, removed } = lineStats(pair && compare(pair.before, pair.after))
        summaries.set(event.eventKey, added || removed ? '正文新增 ' + added + ' 行、删减 ' + removed + ' 行' : '内容已更新')
      }
      summary = summaries.get(event.eventKey) || '内容已更新'
    }
    return {
      ...data,
      prev,
      comparable: prev != null,
      source: row.source,
      doc: row.doc,
      ref: row.ref,
      title: row.title,
      titleZh: titleFor(row.title),
      kind: row.kind,
      event: row.event,
      date: data.evidenceId ? data.effectiveDate : row.date,
      ext: data.evidenceExt || row.ext,
      analyzed: Boolean(row.analyzed),
      nextDate: row.clock?.next ?? null,
      stage: row.clock?.stage ?? null,
      priority: row.clock?.priority ?? null,
      summary: summary || [row.kind, row.ref].filter(Boolean).join(' · '),
    }
  }
}

function watchedActivity(store, userId, versions, watches) {
  const reads = new Set(store.all('SELECT event_key FROM user_read_event WHERE user_id=?', userId).map((row) => row.event_key))
  const revisions = watches.length ? attachmentRevisions(store, null, userId) : new Map()
  const inbox = new Map()
  const families = watches.map((watch) => {
    const rows = versions.filter((row) => matchesFamily(row, watch.source, watch.subject_key))
    const events = familyEvents(rows, revisions, watch.subject_key, watch.baseline_at)
      .map((event) => ({ ...event, read: reads.has(event.eventKey) }))
    let unreadCount = 0
    for (const event of events) {
      if (!event.inboxWorthy || !event.captured || event.captured < watch.baseline_at) continue
      if (!inbox.has(event.eventKey)) inbox.set(event.eventKey, event)
      if (!event.read) unreadCount++
    }
    return { watch, rows, events, unreadCount }
  })
  return { families, inbox: [...inbox.values()] }
}

export function markInboxRead(store, userId, body) {
  let keys
  if (body.all === true) {
    const watches = userWatchList(store, userId)
    if (!watches.length) return { ok: true, count: 0 }
    const { inbox } = watchedActivity(store, userId, versionMetadata(store, null, isoDate(Date.now())), watches)
    keys = inbox.filter((event) => !event.read).map((event) => event.eventKey)
  } else {
    keys = Array.isArray(body.eventKeys) ? body.eventKeys : [body.eventKey]
  }
  const read = body.all === true || body.read !== false
  const sql = read
    ? 'INSERT OR IGNORE INTO user_read_event(user_id,event_key,read_at) VALUES (?,?,?)'
    : 'DELETE FROM user_read_event WHERE user_id=? AND event_key=?'
  const change = store.db.prepare(sql)
  const readAt = now()
  let count = 0
  store.db.exec('BEGIN IMMEDIATE')
  try {
    for (const key of new Set(keys)) {
      if (typeof key !== 'string' || !key) continue
      count += (read ? change.run(userId, key, readAt) : change.run(userId, key)).changes
    }
    store.db.exec('COMMIT')
  } catch (error) {
    store.db.exec('ROLLBACK')
    throw error
  }
  return { ok: true, count }
}

function familyTitle(rows, subjectKey) {
  return rows.find((row) => row.doc === subjectKey) || rows.find((row) => canonicalSubject(row) === subjectKey) || rows[0]
}

function deadlineUrgency(daysLeft) {
  if (daysLeft < 0) return 'overdue'
  if (daysLeft <= 14) return 'urgent'
  if (daysLeft <= 60) return 'soon'
  if (daysLeft <= 90) return 'upcoming'
  return 'later'
}

function recommendations(latest, watches, titleFor) {
  const subjects = new Map()
  for (const row of latest) {
    const key = canonicalSubject(row)
    const id = subjectIdentity(row.source, key)
    if (key && (!subjects.has(id) || row.doc === key)) subjects.set(id, row)
  }
  const roots = recommendedRoots.map((root) => subjects.get(subjectIdentity('EU', root))).filter(Boolean)
  const others = ['EAEU', 'OECD', 'SC19', 'WTO'].map((source) => latest.find((row) => row.source === source)).filter(Boolean)
  return [...new Set([...roots, ...others, ...subjects.values()])].slice(0, 8).map((row) => ({
    source: row.source,
    subjectKey: canonicalSubject(row),
    ref: row.ref,
    title: row.title,
    titleZh: titleFor(row.title),
    domains: row.domains,
    watched: isDocWatched(row, watches),
  }))
}

export function buildWorkspace(store, user, runner) {
  const profile = publicUser(user)
  const today = isoDate(Date.now())
  const pastYear = isoDate(Date.parse(today) - 365 * day)
  const titleFor = titleLookup(store)
  const present = eventPresenter(store, titleFor)
  const versions = versionMetadata(store, null, today)
  const watches = userWatchList(store, user.id)
  const { families, inbox } = watchedActivity(store, user.id, versions, watches)
  const inboxCards = inbox.sort((a, b) => Number(a.read) - Number(b.read) ||
    (b.captured || '').localeCompare(a.captured || '') || b.vid - a.vid).slice(0, 80).map(present)
  const watchlist = families.map(({ watch, rows, events, unreadCount }) => {
    rows.sort(compareDocs)
    const latest = rows[0]
    const title = familyTitle(rows, watch.subject_key)?.title || ''
    const changes = events.filter((event) => event.changeType !== 'baseline').sort(eventDateOrder)
    return {
      id: watch.id,
      source: watch.source,
      subjectKey: watch.subject_key,
      title: watch.title_override || title || watch.subject_key,
      titleZh: titleFor(title),
      latestVid: latest?.id ?? null,
      latestRef: latest?.ref ?? null,
      latestDate: latest?.date ?? null,
      latestCaptured: latest?.captured ?? null,
      domains: latest?.domains || [],
      unreadCount,
      totalChanges1y: changes.filter((event) => event.effectiveDate >= pastYear && event.effectiveDate <= today).length,
      latestChange: changes.length ? present(changes[0]) : null,
      nextDate: latest?.clock?.next ?? null,
      stage: latest?.clock?.stage ?? null,
      priority: latest?.clock?.priority ?? null,
      note: watch.note,
      createdAt: watch.created_at,
    }
  })
  const uniqueDocs = new Map()
  for (const row of versions) {
    const key = subjectIdentity(row.source, row.doc)
    if (!uniqueDocs.has(key)) uniqueDocs.set(key, row)
  }
  const latest = [...uniqueDocs.values()].sort(captureOrder)
  const matchesFocus = (row) =>
    (!profile.sources.length || profile.sources.includes(row.source)) &&
    (!profile.domains.length || row.domains.some((domain) => profile.domains.includes(domain)))
  const updates = latest.filter((row) => !isDocWatched(row, watches))
    .sort((a, b) => Number(matchesFocus(b)) - Number(matchesFocus(a)) || captureOrder(a, b))
  const other = updates.filter((row) => row.event !== '建档').slice(0, 40)
  if (other.length < 12) other.push(...updates.filter((row) => row.event === '建档').slice(0, 20 - other.length))
  const otherUpdates = other.map((row) => ({
    vid: row.id, source: row.source, doc: row.doc, subjectKey: canonicalSubject(row),
    ref: row.ref, title: row.title, titleZh: titleFor(row.title), kind: row.kind, event: row.event,
    date: row.date, sortDate: row.sortDate, captured: row.captured, domains: row.domains,
    nextDate: row.clock?.next ?? null, stage: row.clock?.stage ?? null, priority: row.clock?.priority ?? null,
    matchesFocus: matchesFocus(row), isBaseline: row.event === '建档',
  }))
  const deadlines = latest.filter((row) => row.clock?.next || row.clock?.stage.includes('已到')).map((row) => {
    const { next, stage, priority, action, events } = row.clock
    const daysLeft = next ? Math.round((Date.parse(next) - Date.parse(today)) / day) : -1
    return {
      daysLeft, urgency: deadlineUrgency(daysLeft), watched: isDocWatched(row, watches), matchesFocus: matchesFocus(row),
      subjectKey: canonicalSubject(row), vid: row.id, source: row.source, ref: row.ref,
      title: row.title, titleZh: titleFor(row.title), nextDate: next ?? null, stage, priority, action, events,
    }
  }).sort((a, b) => a.daysLeft - b.daysLeft || Number(b.watched) - Number(a.watched))

  const { schedule } = runner.patrolStatus()
  const sourceHealth = {
    totalEnabled: schedule.enabledCount,
    failedSources: store.all('SELECT source FROM feed WHERE enabled=1 AND failures>0 ORDER BY source').map((row) => row.source),
    lastPatrolAt: schedule.lastCompletedAt,
    nextRunAt: schedule.nextRunAt,
    busy: runner.busy,
  }
  return {
    user: profile,
    roles: USER_ROLES,
    watchlist,
    inbox: inboxCards,
    unreadCount: inbox.filter((event) => !event.read).length,
    otherUpdates,
    deadlines,
    recommendedSubjects: recommendations(latest, watches, titleFor),
    sourceHealth,
  }
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) && isoDate(ms) === value ? value : null
}

export function regulationFamilyCount(store, row) {
  const key = canonicalSubject(row)
  if (row.source !== 'EU')
    return store.one('SELECT count(*) AS n FROM version WHERE source=? AND doc=?', row.source, key).n
  return store.all('SELECT source,doc,bases FROM version WHERE source=?', row.source)
    .filter((member) => matchesFamily(member, row.source, key)).length
}

export function getRegulationHistory(store, userId, query) {
  const subject = resolveSubject(store, query)
  if (subject.ok === false) return subject
  const { source, subjectKey } = subject
  const today = isoDate(Date.now())
  const rows = versionMetadata(store, source, today)
    .filter((row) => matchesFamily(row, source, subjectKey)).sort(compareDocs)
  if (!rows.length) return failure(404, '无此法规主题')
  const watches = userWatchList(store, userId)
  const watch = watches.find((row) => row.source === source && row.subject_key === subjectKey)
  const representative = familyTitle(rows, subjectKey)
  const watched = Boolean(watch) || isDocWatched(representative, watches)
  let from = validDate(query.from)
  let to = validDate(query.to)
  let window = ['3m', '1y', '3y', 'all'].includes(query.window) ? query.window : '1y'
  if (from || to) window = 'custom'
  else if (window !== 'all') {
    const days = window === '3m' ? 90 : window === '3y' ? 1095 : 365
    to = today
    from = isoDate(Date.parse(today) - days * day)
  }
  const includeBaseline = query.includeBaseline === '1' || query.includeBaseline === true
  const includeProposals = query.includeProposals !== '0' && query.includeProposals !== false
  const allEvents = familyEvents(rows, attachmentRevisions(store, source), subjectKey, watch?.baseline_at).sort(eventDateOrder)
  const dated = allEvents.filter((event) => event.effectiveDate)
  const included = allEvents.filter(
    (event) =>
      (includeBaseline || event.changeType !== 'baseline') &&
      (includeProposals || event.changeType !== 'proposal'),
  )
  const range = included.filter(({ effectiveDate }) => (!from || effectiveDate >= from) && (!to || effectiveDate <= to))
  const titleFor = titleLookup(store)
  const present = eventPresenter(store, titleFor)
  const title = representative.title
  return {
    source, subjectKey, title, titleZh: titleFor(title), watched, window, from, to,
    totalInRange: range.length,
    totalAllTime: included.length,
    oldestDate: dated.at(-1)?.effectiveDate ?? null,
    newestDate: dated[0]?.effectiveDate ?? null,
    events: range.map(present),
    versions: rows.map(({ id, ref, doc, kind, date, sortDate, captured, event, ext, title }) => ({
      id, ref, doc, kind, date, sortDate, captured, event, ext, title, titleZh: titleFor(title),
    })),
  }
}

export function getVersionDiff(store, query) {
  const evidence = query.evidenceFrom !== undefined || query.evidenceTo !== undefined
  const from = positiveId(evidence ? query.evidenceFrom : query.from)
  const to = positiveId(evidence ? query.evidenceTo : query.to)
  if (!from || !to) return failure(400, '请选择有效的对比版本')
  const sql = evidence
    ? `SELECT e.id,e.vid,e.name,e.role,e.url,e.ext,e.captured,e.prev,e.body,v.source,v.doc,v.ref,v.title
       FROM evidence e JOIN version v ON v.id=e.vid WHERE e.id=?`
    : 'SELECT id,source,doc,ref,title,kind,date,captured,event,ext,prev,body FROM version WHERE id=?'
  const left = store.one(sql, from)
  const right = store.one(sql, to)
  if (!left || !right) return failure(404, evidence ? '无此附件' : '无此版本')
  const { body: before, ...metaLeft } = left
  const { body: after, ...metaRight } = right
  const changes = compare(before, after)
  return {
    mode: evidence ? 'evidence' : 'version',
    from: metaLeft, to: metaRight, changes,
    hints: hints(after, changes),
    stats: lineStats(changes),
  }
}

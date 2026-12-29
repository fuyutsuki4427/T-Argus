import { hash } from './content.js'
import { notification } from './eping.js'
import { celexIds, targets } from './references.js'
import { applicationDates, notificationDates, timing } from './timeline.js'

export const trackingSchema = `
  CREATE TABLE IF NOT EXISTS tracking(
    vid INTEGER PRIMARY KEY, dates TEXT NOT NULL, plan TEXT NOT NULL, due INTEGER,
    checked TEXT, status TEXT, note TEXT DEFAULT '', failures INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS evidence(
    id INTEGER PRIMARY KEY, vid INTEGER NOT NULL, url TEXT NOT NULL, name TEXT, role TEXT,
    origin TEXT, file TEXT NOT NULL, ext TEXT, captured TEXT, sha TEXT NOT NULL, body TEXT NOT NULL,
    prev INTEGER);
  CREATE INDEX IF NOT EXISTS evidence_chain ON evidence(vid,url,id DESC);
  UPDATE tracking SET status='等待' WHERE status='处理中';
`

export function registerTracking(store, vid, source, doc) {
  if (source === 'EU' && doc.ext !== 'json') {
    store.exec(
      "INSERT INTO tracking(vid,dates,plan) VALUES(?,?,'[]')",
      vid,
      JSON.stringify(applicationDates(doc.text)),
    )
    return
  }
  if (source !== 'WTO' || doc.ext !== 'json') return
  const row = JSON.parse(Buffer.from(doc.bytes))
  const plan = targets(row)
  store.exec(
    'INSERT INTO tracking(vid,dates,plan,due,status) VALUES(?,?,?,?,?)',
    vid,
    JSON.stringify(notificationDates(row)),
    JSON.stringify(plan),
    plan.length ? 0 : null,
    plan.length ? '等待' : '无可自动获取的附件',
  )
  return row
}

export function backfill(store) {
  const older = store.all(`SELECT v.id,v.source,v.ext,v.body AS text,v.file,b.bytes FROM version v
    LEFT JOIN blob b ON v.source='WTO' AND v.sha=b.hash
    LEFT JOIN tracking t ON t.vid=v.id WHERE t.vid IS NULL AND
      ((v.source='WTO' AND v.ext='json') OR (v.source='EU' AND v.ext!='json'))`)
  if (!older.length) return
  store.db.exec('BEGIN IMMEDIATE')
  try {
    for (const v of older) {
      const row = registerTracking(store, v.id, v.source, v)
      if (!row) continue
      const text = notification(row, v.file)?.text
      if (text?.startsWith(v.text + '\n'))
        store.exec('UPDATE version SET body=?,digest=? WHERE id=?', text, hash(text), v.id)
    }
    store.db.exec('COMMIT')
  } catch (e) {
    store.db.exec('ROLLBACK')
    throw e
  }
}

export function saveEvidence(store, vid, doc) {
  const sha = hash(doc.bytes)
  const prior = store.one(
    'SELECT id,sha FROM evidence WHERE vid=? AND url=? ORDER BY id DESC LIMIT 1',
    vid,
    doc.url,
  )
  if (prior?.sha === sha) return
  store.db.exec('BEGIN IMMEDIATE')
  try {
    store.exec('INSERT OR IGNORE INTO blob VALUES (?,?)', sha, doc.bytes)
    store.exec(
      `INSERT INTO evidence(vid,url,name,role,origin,file,ext,captured,sha,body,prev)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      vid,
      doc.url,
      doc.name,
      doc.role,
      doc.origin || doc.url,
      doc.file,
      doc.ext,
      new Date().toISOString(),
      sha,
      doc.body,
      prior?.id ?? null,
    )
    store.db.exec('COMMIT')
  } catch (e) {
    store.db.exec('ROLLBACK')
    throw e
  }
}

export function regulationInfo(store, v) {
  const record = store.one('SELECT * FROM tracking WHERE vid=?', v.id)
  const tracking = v.source === 'WTO' ? record : undefined
  const files = tracking
    ? store.all(
        `SELECT id,name,role,url,origin,file,captured,prev,sha,ext FROM evidence
    WHERE id IN (SELECT max(id) FROM evidence WHERE vid=? GROUP BY url)
    ORDER BY role='附件' DESC,role='说明' DESC,id`,
        v.id,
      )
    : []
  const events = record ? JSON.parse(record.dates) : []
  const references = new Set(celexIds(v.body))
  for (const f of files.filter((f) => f.role === '附件')) {
    const { body } = store.one('SELECT body FROM evidence WHERE id=?', f.id)
    for (const id of celexIds(body)) references.add(id)
  }
  const related = []
  for (const id of references) {
    if (id === v.ref || v.ref.startsWith('0' + id.slice(1) + '-')) continue
    const local = store.one(
      `SELECT id,source,ref,kind,title FROM version WHERE source='EU'
      AND doc IN (?,?) AND ext!='json' ORDER BY date DESC,id DESC LIMIT 1`,
      id,
      '0' + id.slice(1),
    )
    if (local) related.push({ ...local, why: '文内引用 ' + id })
    if (related.length >= 7) break
  }
  return {
    timing: timing(events),
    files,
    related,
    tracking: tracking && {
      status: tracking.status,
      note: tracking.note,
      checked: tracking.checked,
      targets: JSON.parse(tracking.plan),
    },
  }
}

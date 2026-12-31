import { schema, indexStory, story } from './intel.js'
import { checks, related, coverage } from './insight.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { sources } from './sources.js'
import { hash, compare, hints } from './content.js'
import { trackingSchema, registerTracking, backfill, regulationInfo } from './tracking.js'
import { configuredModel } from './relay.js'
import { loadAiConfig } from './settings.js'
import { classifyEquipment, parseDomains } from './equipment.js'
import { authSchema } from './auth.js'
import { workspaceSchema } from './workspace.js'

export const now = () => new Date().toISOString()
export const normalizeTitle = (title) => String(title || '').replace(/\s+/g, ' ').trim()
export const titleHash = (title) => hash(normalizeTitle(title))
const localOnly = (source, key) => source === 'OECD' && key === 'amendments'
function backfillDomains({ db, all, exec }) {
  db.exec('BEGIN IMMEDIATE')
  try {
    if (!all('PRAGMA table_info(version)').some(({ name }) => name === 'domains'))
      db.exec("ALTER TABLE version ADD COLUMN domains TEXT DEFAULT ''")
    for (;;) {
      const rows = all(`SELECT v.id,v.source,v.ref,v.title,v.kind,v.bases,v.file,v.body,i.tags
        FROM version v LEFT JOIN intel i ON i.vid=v.id
        WHERE v.domains IS NULL OR v.domains='' ORDER BY v.id LIMIT 50`)
      if (!rows.length) break
      for (const row of rows)
        exec('UPDATE version SET domains=? WHERE id=?', JSON.stringify(classifyEquipment(row)), row.id)
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
export function openStore(dir) {
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, 'argus.db'))
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS feed(
      source TEXT PRIMARY KEY,enabled INTEGER DEFAULT 1, success TEXT, due INTEGER DEFAULT 0,
      failures INTEGER DEFAULT 0, status TEXT DEFAULT '等待采集', note TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS run(
      id INTEGER PRIMARY KEY,source TEXT,started TEXT,ended TEXT,n INTEGER DEFAULT 0,error TEXT);
    CREATE TABLE IF NOT EXISTS blob(hash TEXT PRIMARY KEY,bytes BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS version(
      id INTEGER PRIMARY KEY,source TEXT,doc TEXT,ref TEXT,title TEXT,kind TEXT,date TEXT,bases TEXT,
      captured TEXT,url TEXT,file TEXT,ext TEXT,sha TEXT,body TEXT,digest TEXT,prev INTEGER,
      event TEXT,reviewed INTEGER DEFAULT 0,memo TEXT DEFAULT '',pending INTEGER DEFAULT 0,
      domains TEXT DEFAULT '');
    CREATE INDEX IF NOT EXISTS chain ON version(source,doc,id DESC);
    CREATE TABLE IF NOT EXISTS job(
      id INTEGER PRIMARY KEY,vid INTEGER,kind TEXT,status TEXT DEFAULT '等待',tries INTEGER DEFAULT 0,
      due INTEGER DEFAULT 0,detail TEXT DEFAULT '',UNIQUE(vid,kind));
    CREATE TABLE IF NOT EXISTS analysis(
      vid INTEGER PRIMARY KEY,created TEXT,model TEXT,report TEXT);
    CREATE TABLE IF NOT EXISTS usage(
      id INTEGER PRIMARY KEY,created TEXT,vid INTEGER,tokens INTEGER DEFAULT 0,input INTEGER,output INTEGER,
      kind TEXT NOT NULL DEFAULT 'analysis');
    CREATE TABLE IF NOT EXISTS title_translation(
      hash TEXT PRIMARY KEY,
      source_title TEXT NOT NULL,
      title_zh TEXT NOT NULL,
      context_kind TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      updated TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS setting(
      key TEXT PRIMARY KEY,value TEXT NOT NULL,updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS patrol(
      id INTEGER PRIMARY KEY,trigger TEXT NOT NULL,target TEXT NOT NULL,started TEXT NOT NULL,
      ended TEXT,status TEXT NOT NULL DEFAULT 'running',total INTEGER DEFAULT 0,completed INTEGER DEFAULT 0,
      added INTEGER DEFAULT 0,changed INTEGER DEFAULT 0,enriched INTEGER DEFAULT 0,baseline INTEGER DEFAULT 0,
      succeeded INTEGER DEFAULT 0,failed INTEGER DEFAULT 0,skipped INTEGER DEFAULT 0,summary TEXT DEFAULT '{}');
    UPDATE run SET ended=datetime('now'),error='进程中断' WHERE ended IS NULL;
    UPDATE feed SET status='运行中断',due=0 WHERE status='采集中';
    UPDATE job SET status='等待' WHERE status='处理中';
    UPDATE patrol SET ended=datetime('now'),status='interrupted' WHERE ended IS NULL;
  `)
  db.exec(schema)
  db.exec(trackingSchema)
  db.exec(authSchema)
  db.exec(workspaceSchema)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const one = (sql, ...args) => db.prepare(sql).get(...args)
  const exec = (sql, ...args) => db.prepare(sql).run(...args)
  if (!all('PRAGMA table_info(usage)').some(({ name }) => name === 'kind'))
    db.exec("ALTER TABLE usage ADD COLUMN kind TEXT NOT NULL DEFAULT 'analysis'")
  backfill({ db, all, one, exec })
  backfillDomains({ db, all, exec })
  for (const s of Object.keys(sources)) exec('INSERT OR IGNORE INTO feed(source) VALUES (?)', s)
  const latest = (source, key) =>
    one(
      'SELECT id,ref,date,digest,ext,pending,file FROM version WHERE source=? AND doc=? ORDER BY id DESC LIMIT 1',
      source,
      key,
    )
  function save(source, d, baseline = false) {
    if (!d.text?.trim() || !d.bytes?.length) throw Error('空文本不可建档')
    const old = latest(source, d.key),
      digest = hash(d.text),
      sha = hash(d.bytes)
    const domains = JSON.stringify(classifyEquipment({
      source,
      ref: d.ref,
      title: d.title,
      kind: d.kind,
      bases: d.bases,
      file: d.file || d.url,
      body: d.text,
    }))
    if (old?.digest === digest && old.ref === d.ref) {
      if (source === 'ISO' && d.bases)
        exec(
          "UPDATE version SET bases=?,domains=? WHERE id=? AND coalesce(bases,'')<>?",
          d.bases, domains, old.id, d.bases,
        )
      return
    }
    const enrich = old?.pending && old.ref === d.ref && d.ext !== 'json'
    const event = enrich ? '补全原文' : baseline ? '建档' : old ? '变更' : '新增'
    db.exec('BEGIN IMMEDIATE')
    try {
      exec('INSERT OR IGNORE INTO blob VALUES (?,?)', sha, d.bytes)
      const id = exec(
        `INSERT INTO version
        (source,doc,ref,title,kind,date,bases,captured,url,file,ext,sha,body,digest,prev,event,pending,domains)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        source,
        d.key,
        d.ref,
        d.title,
        d.kind,
        d.date || '',
        d.bases || '',
        now(),
        d.url,
        d.file || d.url,
        d.ext,
        sha,
        d.text,
        digest,
        old?.id ?? null,
        event,
        d.pending || 0,
        domains,
      ).lastInsertRowid
      registerTracking({ exec }, id, source, d)
      const intel = sources[source]?.intel
      const eligible = !intel || indexStory({ all, one, exec }, id, source, d)
      if (!baseline && eligible) {
        const aiCfg = loadAiConfig(storeRef)
        if (aiCfg.autoAnalyze && configuredModel(storeRef) && !d.pending && !localOnly(source, d.key))
          queue(id, 'AI')
        if (process.env.WEBHOOK_URL) queue(id, '通知')
      }
      db.exec('COMMIT')
      return id
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function queue(vid, kind) {
    exec(
      `INSERT INTO job(vid,kind) VALUES (?,?) ON CONFLICT(vid,kind)
      DO UPDATE SET status='等待',due=0,tries=0,detail='' WHERE status IN ('失败','完成')`,
      vid,
      kind,
    )
  }
  function titleMap() {
    return new Map(all('SELECT hash,title_zh FROM title_translation').map((row) => [row.hash, row.title_zh]))
  }
  function titleFor(title) {
    return one('SELECT title_zh FROM title_translation WHERE hash=?', titleHash(title))?.title_zh || ''
  }
  const withTitles = (items) =>
    Array.isArray(items) ? items.map((item) => ({ ...item, titleZh: titleFor(item.title) })) : items
  function detail(id) {
    const v = one('SELECT * FROM version WHERE id=?', id)
    if (!v) return
    const prior = v.prev ? one('SELECT id,body,ref,ext FROM version WHERE id=?', v.prev) : null
    const changes = prior && v.ext !== prior.ext ? null : compare(prior?.body, v.body)
    const history = all(
      'SELECT id,ref,captured,event FROM version WHERE doc=? AND source=? ORDER BY id DESC',
      v.doc,
      v.source,
    )
    const report = one('SELECT * FROM analysis WHERE vid=?', id)
    const intel = story({ all, one }, id)
    const links = intel ? { related: related({ all }, { ...v, intel }) } : regulationInfo({ all, one }, v)
    const domains = parseDomains(v.domains)
    return {
      ...v,
      titleZh: titleFor(v.title),
      domains: domains.length ? domains : classifyEquipment({ ...v, tags: intel?.tags }),
      intel: Array.isArray(intel?.peers) ? { ...intel, peers: withTitles(intel.peers) } : intel,
      coverage: intel ? [] : withTitles(coverage({ all }, v)),
      ...links,
      related: withTitles(links.related),
      localOnly: localOnly(v.source, v.doc),
      notificationLink:
        v.source === 'WTO'
          ? v.body
              .split('\n')
              .find((line) => /^https:\/\/docs\.wto\.org\/imrd\/directdoc\.asp\?[^\s]+$/i.test(line))
          : undefined,
      changes,
      history,
      prior,
      hints: intel ? checks(v.body) : hints(v.body, changes),
      report: report && { ...report, report: JSON.parse(report.report) },
      jobs: all('SELECT kind,status,detail FROM job WHERE vid=?', id),
    }
  }
  const storeRef = { dir, db, all, one, exec, latest, save, detail, queue, titleMap, titleFor }
  return storeRef
}

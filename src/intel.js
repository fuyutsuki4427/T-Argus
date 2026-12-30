import { assess, canonical, domain, similar, focus, watchTerms } from './insight.js'

export const schema = [
  'CREATE TABLE IF NOT EXISTS intel(vid INTEGER PRIMARY KEY,cluster INTEGER,score INTEGER,category TEXT,tags TEXT,reasons TEXT,terms TEXT)',
  'CREATE INDEX IF NOT EXISTS grouped ON intel(cluster)',
  'CREATE INDEX IF NOT EXISTS byurl ON version(url)',
  "CREATE TABLE IF NOT EXISTS candidate(host TEXT PRIMARY KEY,decision TEXT DEFAULT '')",
  'CREATE TABLE IF NOT EXISTS mention(host TEXT,origin TEXT,vid INTEGER,link TEXT,PRIMARY KEY(host,origin))',
  'CREATE TABLE IF NOT EXISTS query(id INTEGER PRIMARY KEY,created TEXT,mode TEXT,term TEXT)',
].join(';')
const today = () => new Date().toISOString().slice(0, 10)
export const budget = () =>
  Math.min(12, /^\d+$/.test(process.env.SEARCH_PER_DAY) ? Number(process.env.SEARCH_PER_DAY) : 2)
export function equipmentPrefix(term = '') {
  if (/\b(?:harvesters?|combine|threshers?)\b/i.test(term)) return 'combine harvester'
  if (/\b(?:implements?|sprayers?|balers?|seeders?|planters?|tillage)\b/i.test(term)) return 'agricultural implement'
  return 'agricultural tractor'
}
export function plan(store, mode) {
  const { all, one, exec } = store
  const wide = ['news', 'web'].includes(mode)
  if (
    wide &&
    one("SELECT count(*) n FROM query WHERE created>=? AND mode IN ('web','news')", today()).n >=
      budget()
  )
    return
  const turns = one('SELECT count(*) n FROM query WHERE mode=?', mode).n
  const tracked = all(
    'SELECT c.host FROM candidate c JOIN mention m ON m.host=c.host JOIN intel i ON i.vid=m.vid ' +
      "WHERE decision!='ignore' GROUP BY c.host HAVING decision='follow' OR (count(*)>=2 AND max(i.score)>=40) " +
      "ORDER BY (decision='follow') DESC,count(*) DESC,max(i.score) DESC LIMIT 20",
  )
  const recent = all('SELECT terms FROM intel ORDER BY vid DESC LIMIT 80').flatMap((i) =>
    JSON.parse(i.terms),
  )
  const rotation =
    mode === 'press'
      ? [
          'tractor',
          'electric',
          'ISOBUS',
          'autonomous',
          'tractor',
          'safety',
          'harvester',
          'implement',
          'sprayer',
          'baler',
          'seeder',
        ]
      : focus.slice(1)
  let term = rotation[turns % rotation.length]
  if (turns % 3 === 1 && recent.length) {
    const prior = all('SELECT term FROM query WHERE mode=? ORDER BY id DESC LIMIT 4', mode)
    const trending = [...new Set(recent)].filter(
      (t) => rotation.includes(t) && !prior.some((p) => p.term.includes(t)),
    )
    const count = (t) => recent.filter((v) => v === t).length
    term = trending.sort((a, b) => count(b) - count(a))[0] || term
  }
  // Recent regulatory changes can redirect one query. Only fixed vocabulary leaves the server.
  const last = one('SELECT created FROM query WHERE mode=? ORDER BY id DESC LIMIT 1', mode)
  const updates = all(
    "SELECT ref,title FROM version WHERE event!='建档' AND source IN ('SC19','EU','WTO','ISO','OECD','EAEU') AND captured>? ORDER BY id DESC LIMIT 30",
    last?.created || today(),
  )
  const trigger = updates.flatMap((r) => watchTerms(r.ref, r.title)).find((t) => rotation.includes(t))
  if (trigger) term = trigger
  if (wide) {
    term = equipmentPrefix(term) + ' ' + term
    if (!trigger && mode === 'web' && turns % 2 && tracked.length)
      term = 'site:' + tracked[Math.floor(turns / 2) % tracked.length].host + ' agricultural tractor'
  }
  exec('INSERT INTO query(created,mode,term) VALUES (?,?,?)', new Date().toISOString(), mode, term)
  return term
}
export function discovery(store) {
  const { all, one } = store
  return {
    candidates: all(
      'SELECT c.host,c.decision,count(*) hits,count(distinct v.source) channels,max(i.score) peak,max(v.captured) last,' +
        'max(m.vid) sample FROM candidate c JOIN mention m ON c.host=m.host JOIN version v ON v.id=m.vid JOIN intel i ON i.vid=v.id ' +
        "GROUP BY c.host ORDER BY (decision='follow') DESC,(decision='ignore'),channels DESC,hits DESC,peak DESC,last DESC LIMIT 150",
    ),
    queries: all('SELECT * FROM query ORDER BY id DESC LIMIT 12'),
    searches: one("SELECT count(*) n FROM query WHERE created>=? AND mode IN ('web','news')", today()).n,
    limit: budget(),
  }
}
export function indexStory(store, vid, source, d) {
  const { one, all, exec } = store
  const exact = one(
    'SELECT i.cluster FROM version v JOIN intel i ON i.vid=v.id WHERE v.url=? LIMIT 1',
    d.url,
  )
  const near =
    !exact &&
    d.date &&
    all(
      "SELECT v.title,v.date,i.cluster FROM intel i JOIN version v ON i.vid=v.id WHERE v.date BETWEEN date(?,'-14 days') AND date(?,'+14 days') ORDER BY i.vid DESC LIMIT 600",
      d.date,
      d.date,
    ).find((r) => similar(r, d))
  const cluster = exact?.cluster || near?.cluster || vid
  const { category, score, tags, reasons, terms } = assess(source, d)
  exec(
    'INSERT INTO intel VALUES (?,?,?,?,?,?,?)',
    vid,
    cluster,
    score,
    category,
    JSON.stringify(tags),
    JSON.stringify(reasons),
    JSON.stringify(terms),
  )
  for (const raw of d.links || []) {
    const link = canonical(raw)
    if (!link) continue
    const host = domain(link)
    if (
      /(^|\.)(facebook\.com|instagram\.com|youtube\.com|linkedin\.com|twitter\.com|x\.com|outlook\.com|google\.com|doi\.org|youtu\.be|bit\.ly|t\.co|wp\.com|amazonaws\.com|cloudfront\.net|futurefarming\.com|agrimachinerynews\.com|agcocorp\.com|cema-agri\.org|gov\.uk|profi\.co\.uk|farmprogress\.com|oemoffhighway\.com)$/.test(
        host,
      )
    )
      continue
    exec('INSERT OR IGNORE INTO candidate(host) VALUES (?)', host)
    exec('INSERT OR IGNORE INTO mention VALUES (?,?,?,?)', host, d.url, vid, link)
  }
  return (
    cluster === vid &&
    score >= 65 &&
    process.env.INTEL_AUTOMATION === '1' &&
    !!d.date &&
    Date.parse(d.date) <= Date.now() &&
    Date.now() - Date.parse(d.date) <= 45 * 86400000
  )
}
export function story(store, id) {
  const row = store.one('SELECT * FROM intel WHERE vid=?', id)
  if (!row) return
  return {
    ...row,
    tags: JSON.parse(row.tags),
    reasons: JSON.parse(row.reasons),
    mentions: store.all('SELECT host,link FROM mention WHERE vid=?', id),
    peers: store.all(
      'SELECT v.id,v.title,v.source,v.ref FROM intel i JOIN version v ON v.id=i.vid WHERE i.cluster=? AND v.id!=? AND v.id=(SELECT max(x.id) FROM version x WHERE x.source=v.source AND x.doc=v.doc) ORDER BY v.id DESC LIMIT 10',
      row.cluster,
      id,
    ),
  }
}

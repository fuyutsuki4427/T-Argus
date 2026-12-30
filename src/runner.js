import { plan } from './intel.js'
import { sources, download } from './sources.js'
import { collectFiles } from './references.js'
import { saveEvidence } from './tracking.js'
import { analyze, stats } from './agent.js'
import { now } from './store.js'
import { relayOnline } from './relay.js'

const minute = 60000
export function createRunner(store, get = download) {
  const { one, all, exec } = store
  let busy = '',
    working = false
  const interval = Number(process.env.INTERVAL_HOURS || 24)
  if (!Number.isFinite(interval) || interval < 1 || interval > 720)
    throw Error('INTERVAL_HOURS 应在 1–720 之间')
  const collecting = new Map()
  async function collect(task) {
    const { vid, plan, date, failures } = task
    exec("UPDATE tracking SET status='处理中' WHERE vid=?", vid)
    try {
      const errors = await collectFiles(JSON.parse(plan), date, get, (file) => saveEvidence(store, vid, file))
      const count = one('SELECT count(*) n FROM evidence WHERE vid=?', vid).n
      const status = errors.length ? (count ? '部分未更新' : '获取失败') : '已归档'
      const wait = errors.length ? Math.min(15 * 2 ** failures, 1440) : interval * 60
      exec(
        'UPDATE tracking SET status=?,note=?,checked=?,due=?,failures=? WHERE vid=?',
        status,
        errors.join(' / ').slice(0, 450),
        now(),
        Date.now() + wait * minute,
        errors.length ? failures + 1 : 0,
        vid,
      )
    } catch (e) {
      exec(
        "UPDATE tracking SET status='获取失败',note=?,due=? WHERE vid=?",
        e.message.slice(0, 180),
        Date.now() + 15 * minute,
        vid,
      )
      throw e
    } finally {
      collecting.delete(vid)
    }
  }
  function track(vid, force = false) {
    if (collecting.has(vid)) return collecting.get(vid)
    if (!vid && collecting.size) return
    const task = one(
      `SELECT t.*,v.date FROM tracking t JOIN version v ON t.vid=v.id
      WHERE t.due IS NOT NULL AND (t.due<=? OR ?) AND
      ${
        vid
          ? 't.vid=?'
          : `EXISTS(SELECT 1 FROM feed WHERE source='WTO' AND enabled=1)
        AND NOT EXISTS(SELECT 1 FROM version newer WHERE newer.source=v.source AND newer.doc=v.doc AND newer.id>v.id)`
      }
      ORDER BY EXISTS(SELECT 1 FROM analysis WHERE vid=t.vid) DESC,
        t.due, v.date DESC LIMIT 1`,
      Date.now(),
      Number(force),
      ...(vid ? [vid] : []),
    )
    if (!task) return
    const promise = collect(task)
    collecting.set(task.vid, promise)
    return promise
  }
  async function scan(source) {
    const feed = one('SELECT * FROM feed WHERE source=?', source)
    const run = exec('INSERT INTO run(source,started) VALUES (?,?)', source, now()).lastInsertRowid
    exec("UPDATE feed SET status='采集中' WHERE source=?", source)
    let n = 0,
      error = ''
    try {
      const result = await sources[source].scan({
        plan: (mode) => plan(store, mode),
        baseline: !feed.success,
        latest: (key) => store.latest(source, key),
        save: (d) => {
          if (store.save(source, d, !feed.success)) n++
        },
      })
      if (result?.skipped) {
        const next = new Date(now().slice(0, 10)).getTime() + 86400000
        exec(
          'UPDATE feed SET status=?,note=?,due=? WHERE source=?',
          '已跳过',
          result.skipped,
          next,
          source,
        )
        exec('UPDATE run SET ended=?,error=? WHERE id=?', now(), result.skipped, run)
        return
      }
    } catch (e) {
      error = e.message.slice(0, 300)
    }
    const due = Date.now() + (error ? Math.min(15 * 2 ** feed.failures, 360) : interval * 60) * minute
    exec('UPDATE run SET ended=?,n=?,error=? WHERE id=?', now(), n, error, run)
    exec(
      `UPDATE feed SET status=?,note=?,failures=?,due=?,success=? WHERE source=?`,
      error ? '采集异常' : '正常',
      error,
      error ? feed.failures + 1 : 0,
      due,
      error ? feed.success : now(),
      source,
    )
    console.log(now(), source, n, error || 'OK')
  }
  async function tick(source) {
    if (busy) return false
    const list = all('SELECT source,due FROM feed WHERE enabled=1')
      .filter((r) => Object.hasOwn(sources, r.source))
      .filter((r) => (source ? source === 'all' || source === r.source : r.due <= Date.now()))
    for (const row of list) {
      busy = row.source
      try {
        if (one('SELECT enabled FROM feed WHERE source=?', busy).enabled) await scan(busy)
      } finally {
        busy = ''
      }
    }
    return true
  }
  async function work() {
    if (working) return
    const ai = stats(store)
    const job = one(
      `SELECT * FROM job WHERE status='等待' AND due<=? AND (kind='通知' OR ?)
      ORDER BY kind='通知' DESC, EXISTS(SELECT 1 FROM intel WHERE vid=job.vid),id LIMIT 1`,
      Date.now(),
      Number(ai.calls < ai.limit && !!ai.model && ai.relayOnline !== false),
    )
    if (!job) return
    working = true
    try {
      exec("UPDATE job SET status='处理中',tries=tries+1 WHERE id=?", job.id)
      if (job.kind === 'AI') await track(job.vid)
      const doc = store.detail(job.vid)
      if (job.kind === 'AI') {
        const report = await analyze(store, doc)
        exec(
          'INSERT OR REPLACE INTO analysis VALUES (?,?,?,?)',
          doc.id,
          now(),
          ai.model,
          JSON.stringify(doc.tracking ? { ...report, fileIds: doc.files.map((f) => f.id) } : report),
        )
      } else {
        const url = new URL(process.env.WEBHOOK_URL)
        if (url.protocol !== 'https:') throw Error('需要 HTTPS')
        const { id, source, ref, kind, title, event, sha } = doc
        const res = await fetch(url, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'argus-' + id + '-' + sha },
          signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            id,
            source,
            ref,
            kind,
            title,
            event,
            sha,
            url: doc.url,
            category: doc.intel?.category,
            priority: doc.intel?.score,
            topics: doc.hints.map((h) => h.name),
          }),
        })
        await res.body?.cancel()
        if (!res.ok) throw Error('HTTP ' + res.status)
      }
      exec("UPDATE job SET status='完成',detail='' WHERE id=?", job.id)
    } catch (e) {
      if (job.kind === 'AI' && relayOnline(store) === false) {
        exec("UPDATE job SET status='等待',tries=?,due=0,detail='' WHERE id=?", job.tries, job.id)
        return
      }
      const exhausted = job.kind === 'AI' && stats(store).calls >= stats(store).limit && job.tries < 2
      const failed = !exhausted && job.tries >= 2
      const message =
        job.kind === 'AI' && /^(引用|缺少|模型|今日|达到)/.test(e.message)
          ? e.message
          : '执行失败，请检查服务及配置'
      exec(
        'UPDATE job SET status=?,due=?,detail=? WHERE id=?',
        failed ? '失败' : '等待',
        Date.now() + minute * 5 ** job.tries,
        message,
        job.id,
      )
    } finally {
      working = false
    }
  }
  return {
    tick,
    work,
    track,
    interval,
    get busy() {
      return busy
    },
  }
}

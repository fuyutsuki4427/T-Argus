import { plan } from './intel.js'
import { sources } from './sources.js'
import { analyze, stats } from './agent.js'
import { now } from './store.js'

const minute = 60000
export function createRunner(store) {
  const { one, all, exec } = store
  let busy = '',
    working = false
  const interval = Number(process.env.INTERVAL_HOURS || 24)
  if (!Number.isFinite(interval) || interval < 1 || interval > 720)
    throw Error('INTERVAL_HOURS 应在 1–720 之间')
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
      Number(ai.calls < ai.limit && !!ai.model),
    )
    if (!job) return
    working = true
    try {
      exec("UPDATE job SET status='处理中',tries=tries+1 WHERE id=?", job.id)
      const doc = store.detail(job.vid)
      if (job.kind === 'AI') {
        const report = await analyze(store, doc)
        exec(
          'INSERT OR REPLACE INTO analysis VALUES (?,?,?,?)',
          doc.id,
          now(),
          ai.model,
          JSON.stringify(report),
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
    interval,
    get busy() {
      return busy
    },
  }
}

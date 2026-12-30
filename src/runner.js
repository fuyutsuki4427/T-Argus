import { plan } from './intel.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseDomains } from './equipment.js'
import { sources, download } from './sources.js'
import { collectFiles } from './references.js'
import { saveEvidence } from './tracking.js'
import { analyze, stats } from './agent.js'
import { now } from './store.js'
import { configuredModel, relayOnline } from './relay.js'
import { loadAiConfig } from './settings.js'
import { pendingTitles, titleHash, translateBatch, translateVersionTitle, translationCounts } from './translate.js'

const minute = 60000
const MAX_STORED_FINDINGS = 60
const MAX_MEMORY_FINDINGS = 200

function parseTs(ts) {
  if (!ts) return NaN
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(ts) ? ts.replace(' ', 'T') + 'Z' : ts
  return Date.parse(normalized)
}

function durationBetween(started, ended) {
  const s = parseTs(started)
  const e = parseTs(ended)
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null
  return Math.max(0, e - s)
}

function sortFindings(items) {
  return [...items].sort((a, b) => {
    const aBase = a.event === '建档' ? 1 : 0
    const bBase = b.event === '建档' ? 1 : 0
    if (aBase !== bBase) return aBase - bBase
    const aScore = typeof a.score === 'number' ? a.score : -1
    const bScore = typeof b.score === 'number' ? b.score : -1
    if (aScore !== bScore) return bScore - aScore
    return (b.id || 0) - (a.id || 0)
  })
}

function formatPatrolRow(row, includeDetails = true) {
  if (!row) return null
  let parsed = {}
  if (includeDetails) {
    try {
      parsed = JSON.parse(row.summary || '{}') || {}
    } catch {
      parsed = {}
    }
  }
  const total = Number(row.total || 0)
  const completed = Number(row.completed || 0)
  const added = Number(row.added || 0)
  const changed = Number(row.changed || 0)
  const enriched = Number(row.enriched || 0)
  const baseline = Number(row.baseline || 0)
  return {
    id: row.id,
    trigger: row.trigger,
    target: row.target,
    status: row.status,
    startedAt: row.started,
    endedAt: row.ended,
    durationMs: row.ended ? durationBetween(row.started, row.ended) : null,
    total,
    completed,
    percent: row.ended ? 100 : total > 0 ? Math.round((completed / total) * 100) : 100,
    totals: {
      added,
      changed,
      enriched,
      baseline,
      totalSaved: added + changed + enriched + baseline,
      succeeded: Number(row.succeeded || 0),
      failed: Number(row.failed || 0),
      skipped: Number(row.skipped || 0),
    },
    ...(includeDetails
      ? {
          sources: Array.isArray(parsed.sources) ? parsed.sources : [],
          findings: Array.isArray(parsed.findings) ? parsed.findings : [],
        }
      : {}),
  }
}

export function createRunner(store, get = download, sourceMap = sources) {
  const { one, all, exec } = store
  let busy = '',
    working = false,
    version = 0,
    activePatrol = null
  const bump = () => {
    version++
  }
  let translating = false,
    backoffUntil = 0,
    failures = 0,
    lastError = '',
    lastRunAt = null,
    lastBatchCount = 0
  let aiChain = Promise.resolve()
  function withAiSlot(fn) {
    const run = aiChain.then(fn, fn)
    aiChain = run.then(
      () => {},
      () => {},
    )
    return run
  }
  const failedCooldown = new Map()

  function translationStatus(titles = undefined) {
    return {
      running: translating,
      ...translationCounts(store, titles),
      lastError,
      lastRunAt,
      lastBatchCount,
      autoTranslateTitles: loadAiConfig(store).autoTranslateTitles,
    }
  }
  function canTranslate(force) {
    return configuredModel(store) && relayOnline(store) !== false &&
      (force || (loadAiConfig(store).autoTranslateTitles && Date.now() >= backoffUntil))
  }
  async function translateTitles({ force = false, drain = true, batchSize = 20 } = {}) {
    if (!canTranslate(force)) return
    if (force) {
      backoffUntil = 0
      failures = 0
      failedCooldown.clear()
    }
    if (translating) return
    const attempted = new Set()
    try {
      while (canTranslate(force)) {
        const time = Date.now()
        for (const [hash, expires] of failedCooldown) if (expires <= time) failedCooldown.delete(hash)
        const exclude = new Set([...failedCooldown.keys(), ...attempted])
        const items = pendingTitles(store, batchSize, exclude)
        if (!items.length) break
        for (const item of items) attempted.add(item.hash)
        translating = true
        lastRunAt = now()
        lastBatchCount = 0
        bump()
        let result
        try {
          result = await withAiSlot(async () => {
            if (relayOnline(store) === false) return null
            return translateBatch(store, items)
          })
          if (!result) break
        } catch (e) {
          if (e.batchContentError) {
            const until = Date.now() + 30 * minute
            for (const item of items) failedCooldown.set(item.hash, until)
            lastError = e.message
            bump()
            if (!drain) break
            await sleep(250)
            continue
          }
          throw e
        }
        lastBatchCount = result.translated
        for (const hash of result.failedHashes) failedCooldown.set(hash, Date.now() + 30 * minute)
        if (result.translated > 0) {
          failures = 0
          backoffUntil = 0
        }
        lastError = result.failedHashes.length ? `${result.failedHashes.length} 个标题翻译缺失或无效` : ''
        bump()
        if (!drain) break
        await sleep(250)
      }
    } catch (e) {
      if (relayOnline(store) !== false) {
        lastError = e.message
        failures++
        backoffUntil = Date.now() + Math.min(minute * 2 ** (failures - 1), 15 * minute)
      }
      bump()
    } finally {
      if (translating) {
        translating = false
        bump()
      }
    }
  }
  async function translateOne(id) {
    const row = one('SELECT title FROM version WHERE id=?', id)
    try {
      return await withAiSlot(() => translateVersionTitle(store, id))
    } finally {
      if (row) failedCooldown.delete(titleHash(row.title))
      bump()
    }
  }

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
  async function scan(source, hooks = {}) {
    const feed = one('SELECT * FROM feed WHERE source=?', source)
    const run = exec('INSERT INTO run(source,started) VALUES (?,?)', source, now()).lastInsertRowid
    exec("UPDATE feed SET status='采集中' WHERE source=?", source)
    let n = 0,
      error = ''
    try {
      const result = await sourceMap[source].scan({
        plan: (mode) => plan(store, mode),
        baseline: !feed.success,
        latest: (key) => store.latest(source, key),
        save: (d) => {
          const id = store.save(source, d, !feed.success)
          if (id) {
            n++
            hooks.onSaved?.(id)
          }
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
        return { status: 'skipped', n, error: result.skipped }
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
    return { status: error ? 'error' : 'done', n, error }
  }
  function persistPatrol(p, ended = null, status = 'running') {
    const summary = JSON.stringify({
      sources: p.sources,
      findings: sortFindings(p.findings).slice(0, MAX_STORED_FINDINGS),
    })
    exec(
      `UPDATE patrol SET ended=?,status=?,completed=?,added=?,changed=?,enriched=?,baseline=?,
      succeeded=?,failed=?,skipped=?,summary=? WHERE id=?`,
      ended,
      status,
      p.completed,
      p.totals.added,
      p.totals.changed,
      p.totals.enriched,
      p.totals.baseline,
      p.totals.succeeded,
      p.totals.failed,
      p.totals.skipped,
      summary,
      p.id,
    )
  }
  function recordFinding(p, entry, id) {
    const item = one(
      `SELECT v.id,v.source,v.ref,v.title,v.kind,v.date,v.captured,v.event,v.domains,
      i.cluster,i.score,i.category
      FROM version v LEFT JOIN intel i ON i.vid=v.id WHERE v.id=?`,
      id,
    )
    if (!item) return
    item.domains = parseDomains(item.domains)
    const field =
      item.event === '新增'
        ? 'added'
        : item.event === '变更'
          ? 'changed'
          : item.event === '补全原文'
            ? 'enriched'
            : 'baseline'
    entry.n++
    entry[field]++
    p.totals[field]++
    p.totals.totalSaved++
    if (p.findings.length < MAX_MEMORY_FINDINGS) {
      p.findings.push(item)
    } else if (item.event !== '建档') {
      const idx = p.findings.findIndex((f) => f.event === '建档')
      if (idx >= 0) p.findings[idx] = item
    }
    p.updatedAt = now()
    persistPatrol(p, null, 'running')
    bump()
  }
  async function tick(source, trigger) {
    if (busy) return false
    const mode = trigger || (source ? (source === 'all' ? 'manual' : 'single') : 'scheduled')
    const target = source || 'all'
    const list = all('SELECT source,due FROM feed WHERE enabled=1')
      .filter((r) => Object.hasOwn(sourceMap, r.source))
      .filter((r) => (source ? source === 'all' || source === r.source : r.due <= Date.now()))
    if (!list.length) return true
    const startedAt = now()
    const patrolSources = list.map((r) => ({
      source: r.source,
      name: sourceMap[r.source]?.name || r.source,
      intel: !!sourceMap[r.source]?.intel,
      status: 'pending',
      startedAt: null,
      endedAt: null,
      durationMs: null,
      n: 0,
      added: 0,
      changed: 0,
      enriched: 0,
      baseline: 0,
      error: '',
    }))
    const patrolId = Number(
      exec(
        'INSERT INTO patrol(trigger,target,started,status,total,completed,summary) VALUES (?,?,?,?,?,?,?)',
        mode,
        target,
        startedAt,
        'running',
        list.length,
        0,
        JSON.stringify({ sources: patrolSources, findings: [] }),
      ).lastInsertRowid,
    )
    activePatrol = {
      id: patrolId,
      trigger: mode,
      target,
      status: 'running',
      startedAt,
      updatedAt: startedAt,
      total: list.length,
      completed: 0,
      currentSource: '',
      currentSourceName: '',
      currentIndex: 0,
      totals: {
        added: 0,
        changed: 0,
        enriched: 0,
        baseline: 0,
        totalSaved: 0,
        succeeded: 0,
        failed: 0,
        skipped: 0,
      },
      sources: patrolSources,
      findings: [],
    }
    bump()
    try {
      for (let i = 0; i < list.length; i++) {
        const row = list[i]
        const entry = activePatrol.sources[i]
        busy = row.source
        activePatrol.currentSource = row.source
        activePatrol.currentSourceName = entry.name
        activePatrol.currentIndex = i + 1
        activePatrol.updatedAt = now()
        const enabled = one('SELECT enabled FROM feed WHERE source=?', row.source)?.enabled
        if (!enabled) {
          entry.status = 'skipped'
          entry.error = '巡检期间已暂停'
          entry.endedAt = now()
          entry.durationMs = 0
          activePatrol.totals.skipped++
          activePatrol.completed++
          persistPatrol(activePatrol, null, 'running')
          bump()
          continue
        }
        entry.status = 'running'
        entry.startedAt = now()
        bump()
        const outcome = await scan(row.source, {
          onSaved: (id) => recordFinding(activePatrol, entry, id),
        })
        entry.endedAt = now()
        entry.durationMs = durationBetween(entry.startedAt, entry.endedAt)
        entry.status = outcome.status
        entry.error = outcome.error || ''
        if (outcome.status === 'done') activePatrol.totals.succeeded++
        else if (outcome.status === 'skipped') activePatrol.totals.skipped++
        else activePatrol.totals.failed++
        activePatrol.completed++
        activePatrol.updatedAt = entry.endedAt
        persistPatrol(activePatrol, null, 'running')
        bump()
      }
    } finally {
      const endedAt = now()
      const { failed, succeeded, skipped } = activePatrol.totals
      const finalStatus =
        failed === 0
          ? succeeded === 0 && skipped > 0
            ? 'skipped'
            : 'done'
          : succeeded > 0 || skipped > 0
            ? 'partial'
            : 'failed'
      try {
        persistPatrol(activePatrol, endedAt, finalStatus)
      } catch (e) {
        console.error('巡检结果持久化失败', e.message)
      } finally {
        activePatrol = null
        busy = ''
        bump()
        if (loadAiConfig(store).autoTranslateTitles)
          void translateTitles({ force: false, drain: true }).catch(() => {})
      }
    }
    return true
  }
  function patrolStatus() {
    const active = activePatrol
      ? {
          id: activePatrol.id,
          trigger: activePatrol.trigger,
          target: activePatrol.target,
          status: 'running',
          startedAt: activePatrol.startedAt,
          updatedAt: activePatrol.updatedAt,
          elapsedMs: Math.max(0, Date.now() - parseTs(activePatrol.startedAt)),
          total: activePatrol.total,
          completed: activePatrol.completed,
          percent:
            activePatrol.total > 0 ? Math.round((activePatrol.completed / activePatrol.total) * 100) : 100,
          currentSource: activePatrol.currentSource,
          currentSourceName: activePatrol.currentSourceName,
          currentIndex: activePatrol.currentIndex,
          totals: { ...activePatrol.totals },
          sources: activePatrol.sources.map((s) => ({ ...s })),
          findings: sortFindings(activePatrol.findings).slice(0, MAX_STORED_FINDINGS),
        }
      : null
    const lastRow = one('SELECT * FROM patrol WHERE ended IS NOT NULL ORDER BY id DESC LIMIT 1')
    const last = formatPatrolRow(lastRow, true)
    const recent = all('SELECT * FROM patrol ORDER BY id DESC LIMIT 10').map((r) => formatPatrolRow(r, false))
    const feeds = all('SELECT source,enabled,success,due,status FROM feed').filter((f) =>
      Object.hasOwn(sourceMap, f.source),
    )
    const enabledFeeds = feeds.filter((f) => f.enabled)
    const nowMs = Date.now()
    const dueNowCount = enabledFeeds.filter((f) => Number(f.due || 0) <= nowMs).length
    let nextRunAt = null
    let nextSource = null
    let nextSourceName = null
    let nextSources = []
    if (enabledFeeds.length) {
      const sorted = [...enabledFeeds].sort((a, b) => Number(a.due || 0) - Number(b.due || 0))
      nextRunAt = Number(sorted[0].due || 0)
      nextSource = sorted[0].source
      nextSourceName = sourceMap[nextSource]?.name || nextSource
      nextSources = sorted
        .filter((f) => Number(f.due || 0) <= nextRunAt + 60000)
        .map((f) => ({ source: f.source, name: sourceMap[f.source]?.name || f.source }))
    }
    let lastStartedAt = last?.startedAt ?? null
    let lastCompletedAt = last?.endedAt ?? null
    let lastDurationMs = last?.durationMs ?? null
    let lastStatus = last?.status ?? null
    if (!lastCompletedAt) {
      const lastRun = one(
        'SELECT started,ended,error FROM run WHERE ended IS NOT NULL ORDER BY id DESC LIMIT 1',
      )
      if (lastRun?.ended) {
        lastStartedAt = lastRun.started
        lastCompletedAt = lastRun.ended
        lastDurationMs = durationBetween(lastRun.started, lastRun.ended)
        lastStatus = lastRun.error ? 'failed' : 'done'
      } else {
        const latestSuccess = feeds
          .map((f) => f.success)
          .filter(Boolean)
          .sort()
          .at(-1)
        if (latestSuccess) {
          lastCompletedAt = latestSuccess
          lastStatus = 'done'
        }
      }
    }
    return {
      active,
      last,
      recent,
      schedule: {
        intervalHours: interval,
        enabledCount: enabledFeeds.length,
        totalCount: feeds.length,
        dueNowCount,
        nextRunAt,
        nextSource,
        nextSourceName,
        nextSources,
        lastStartedAt,
        lastCompletedAt,
        lastDurationMs,
        lastStatus,
      },
    }
  }
  async function work() {
    if (working) return
    const ai = stats(store)
    const job = one(
      `SELECT * FROM job WHERE status='等待' AND due<=? AND (kind='通知' OR ?)
      ORDER BY kind='通知' DESC, EXISTS(SELECT 1 FROM intel WHERE vid=job.vid),id LIMIT 1`,
      Date.now(),
      Number((ai.limit === null || ai.calls < ai.limit) && !!ai.model && ai.relayOnline !== false),
    )
    if (!job) return
    working = true
    try {
      exec("UPDATE job SET status='处理中',tries=tries+1 WHERE id=?", job.id)
      if (job.kind === 'AI') await track(job.vid)
      const doc = store.detail(job.vid)
      if (job.kind === 'AI') {
        const report = await withAiSlot(() => analyze(store, doc))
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
            domains: doc.domains,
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
      const cur = stats(store)
      const exhausted = job.kind === 'AI' && cur.limit !== null && cur.calls >= cur.limit && job.tries < 2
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
    patrolStatus,
    translationStatus,
    translateTitles,
    translateOne,
    interval,
    get busy() {
      return busy
    },
    get version() {
      return version
    },
  }
}

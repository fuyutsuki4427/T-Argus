import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { openStore } from '../src/store.js'
import { createRunner } from '../src/runner.js'

function makeDoc(key, ref, title, text, extra = {}) {
  return {
    key,
    ref,
    title,
    kind: '法规',
    date: '2026-12-30',
    url: 'https://example.org/' + key,
    ext: 'html',
    text,
    bytes: Buffer.from(text),
    ...extra,
  }
}

test('巡检进度条、事件分类统计、发现排序与持久化恢复', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-patrol-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  store.exec('UPDATE feed SET enabled=0')
  store.exec("UPDATE feed SET enabled=1, due=0, success='2026-12-29T00:00:00.000Z' WHERE source IN ('EU','WTO','OECD')")
  // Pre-seed one existing pending doc on EU so we can test 变更 and 补全原文
  store.save('EU', makeDoc('eu-1', 'EU-1', '旧标题', 'old body'), true)
  store.save('EU', makeDoc('eu-pending', 'EU-P', '元数据', '{"meta":1}', { ext: 'json', pending: 1 }), true)

  let releaseEu
  const euGate = new Promise((r) => (releaseEu = r))
  const seenDuringRun = []
  const mockSources = {
    EU: {
      name: '欧盟 · CELLAR',
      async scan({ save }) {
        save(makeDoc('eu-new', 'EU-NEW', '新增法规', 'brand new text'))
        save(makeDoc('eu-1', 'EU-1', '修订法规', 'updated body text'))
        save(makeDoc('eu-pending', 'EU-P', '补全原文法规', 'full html text', { ext: 'html', pending: 0 }))
        seenDuringRun.push(runner.patrolStatus())
        await euGate
      },
    },
    WTO: {
      name: 'WTO · ePing',
      async scan() {
        return { skipped: '预算暂停' }
      },
    },
    OECD: {
      name: 'OECD · Tractor Codes',
      async scan() {
        throw Error('连接超时')
      },
    },
  }
  const runner = createRunner(store, async () => Buffer.from(''), mockSources)
  const v0 = runner.version
  const tickPromise = runner.tick('all', 'manual')
  // Wait briefly until EU scan reaches the gate
  while (!seenDuringRun.length) await new Promise((r) => setTimeout(r, 10))
  const live = seenDuringRun[0]
  assert.ok(live.active)
  assert.equal(live.active.trigger, 'manual')
  assert.equal(live.active.total, 3)
  assert.equal(live.active.completed, 0)
  assert.equal(live.active.currentSource, 'EU')
  assert.equal(live.active.currentIndex, 1)
  assert.equal(live.active.totals.added, 1)
  assert.equal(live.active.totals.changed, 1)
  assert.equal(live.active.totals.enriched, 1)
  assert.equal(live.active.totals.totalSaved, 3)
  assert.equal(live.active.findings.length, 3)
  assert.ok(runner.version > v0)
  // Verify findings are already persisted to SQLite mid-source so an abrupt interruption preserves them
  const midRow = store.one('SELECT added,changed,enriched,summary FROM patrol WHERE id=?', live.active.id)
  assert.equal(midRow.added, 1)
  assert.equal(midRow.changed, 1)
  assert.equal(midRow.enriched, 1)
  assert.equal(JSON.parse(midRow.summary).findings.length, 3)

  releaseEu()
  assert.equal(await tickPromise, true)

  const after = runner.patrolStatus()
  assert.equal(after.active, null)
  assert.ok(after.last)
  assert.equal(after.last.status, 'partial')
  assert.equal(after.last.total, 3)
  assert.equal(after.last.completed, 3)
  assert.equal(after.last.percent, 100)
  assert.equal(after.last.totals.succeeded, 1)
  assert.equal(after.last.totals.skipped, 1)
  assert.equal(after.last.totals.failed, 1)
  assert.equal(after.last.totals.added, 1)
  assert.equal(after.last.totals.changed, 1)
  assert.equal(after.last.totals.enriched, 1)
  assert.equal(after.last.findings.length, 3)
  assert.equal(after.last.sources.find((s) => s.source === 'OECD').error, '连接超时')
  assert.equal(after.last.sources.find((s) => s.source === 'WTO').status, 'skipped')
  assert.equal(after.recent.length, 1)
  assert.equal(after.schedule.enabledCount, 3)
  assert.ok(after.schedule.nextRunAt > Date.now())
  assert.equal(after.schedule.lastStatus, 'partial')
  assert.ok(after.schedule.lastCompletedAt)

  // Verify persistence across store reopen + interrupted patrol recovery
  store.exec(
    "INSERT INTO patrol(trigger,target,started,status,total,completed) VALUES ('manual','all','2026-12-30T00:00:00.000Z','running',2,1)",
  )
  store.db.close()
  const reopened = openStore(dir)
  const runner2 = createRunner(reopened, async () => Buffer.from(''), mockSources)
  const status2 = runner2.patrolStatus()
  assert.equal(status2.last.status, 'interrupted')
  assert.ok(status2.last.endedAt)
  assert.equal(status2.recent.length, 2)
  reopened.db.close()
})

test('调度元数据兼容旧 run 记录并在全暂停时返回空 nextRunAt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-sched-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  store.exec('UPDATE feed SET enabled=0')
  store.exec(
    "INSERT INTO run(source,started,ended,n,error) VALUES ('EU','2026-12-29T10:00:00.000Z','2026-12-29T10:00:12.000Z',2,'')",
  )
  const runner = createRunner(store)
  const st = runner.patrolStatus()
  assert.equal(st.last, null)
  assert.equal(st.schedule.enabledCount, 0)
  assert.equal(st.schedule.nextRunAt, null)
  assert.equal(st.schedule.lastCompletedAt, '2026-12-29T10:00:12.000Z')
  assert.equal(st.schedule.lastDurationMs, 12000)
  assert.equal(st.schedule.lastStatus, 'done')

  // Enable two feeds with same earliest due window
  const targetDue = Date.now() + 3600000
  store.exec("UPDATE feed SET enabled=1, due=? WHERE source IN ('EU','WTO')", targetDue)
  const st2 = runner.patrolStatus()
  assert.equal(st2.schedule.enabledCount, 2)
  assert.equal(st2.schedule.dueNowCount, 0)
  assert.equal(st2.schedule.nextRunAt, targetDue)
  assert.equal(st2.schedule.nextSources.length, 2)
  store.db.close()
})

test('全部来源跳过标记为 skipped，且最终持久化失败不会卡死运行锁', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'argus-skip-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  store.exec('UPDATE feed SET enabled=0')
  store.exec("UPDATE feed SET enabled=1, due=0 WHERE source='WTO'")
  const mockSources = {
    WTO: {
      name: 'WTO · ePing',
      async scan() {
        return { skipped: '配额已用完' }
      },
    },
  }
  const runner = createRunner(store, async () => Buffer.from(''), mockSources)
  assert.equal(await runner.tick('WTO', 'single'), true)
  const st = runner.patrolStatus()
  assert.equal(st.last.status, 'skipped')
  assert.equal(st.last.totals.skipped, 1)
  assert.equal(st.last.totals.succeeded, 0)

  // Inject failure on final UPDATE patrol to verify busy lock is still released
  const origExec = store.exec
  let failFinal = true
  store.exec = (sql, ...args) => {
    if (failFinal && sql.startsWith('UPDATE patrol SET ended=?') && args[0] !== null) {
      failFinal = false
      throw Error('模拟磁盘已满')
    }
    return origExec(sql, ...args)
  }
  const runner2 = createRunner(store, async () => Buffer.from(''), mockSources)
  assert.equal(await runner2.tick('WTO', 'single'), true)
  assert.equal(runner2.busy, '')
  assert.equal(runner2.patrolStatus().active, null)
  // Subsequent patrol succeeds normally once storage recovers
  assert.equal(await runner2.tick('WTO', 'single'), true)
  assert.equal(runner2.busy, '')
  store.db.close()
})

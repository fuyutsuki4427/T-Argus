import { renderAuthShell } from './auth-ui.js'
import { renderHomeView, renderDeadlinesView } from './home-ui.js'
import { createHistoryController } from './history-ui.js'
import { renderAdminUsersView, renderProfileView } from './admin-ui.js'

const $ = (s) => document.querySelector(s)
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const parseTs = (s) => {
  if (typeof s === 'number') return s
  if (!s) return NaN
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(' ', 'T') + 'Z' : s
  return Date.parse(normalized)
}
const date = (s) => {
  const t = parseTs(s)
  return Number.isFinite(t) ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '—'
}
const shortDate = (s) => {
  const t = parseTs(s)
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t)
  const now = new Date()
  const hhmm = d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return '今天 ' + hhmm
  const tomorrow = new Date(now.getTime() + 86400000)
  if (d.toDateString() === tomorrow.toDateString()) return '明天 ' + hhmm
  return (
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0') +
    ' ' +
    hhmm
  )
}
const fmtDuration = (ms) => {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  const sec = Math.round(ms / 1000)
  if (sec < 1) return '<1 秒'
  if (sec < 60) return sec + ' 秒'
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return rem ? min + ' 分 ' + rem + ' 秒' : min + ' 分钟'
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return remMin ? hr + ' 小时 ' + remMin + ' 分' : hr + ' 小时'
}
const relPast = (s) => {
  const t = parseTs(s)
  if (!Number.isFinite(t)) return '从未'
  const diff = Math.max(0, Date.now() - t)
  const min = Math.floor(diff / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return min + ' 分钟前'
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  if (hr < 24) return remMin ? hr + ' 小时 ' + remMin + ' 分前' : hr + ' 小时前'
  const day = Math.floor(hr / 24)
  return day + ' 天前'
}
const relFuture = (s) => {
  const t = parseTs(s)
  if (!Number.isFinite(t)) return '未排期'
  const diff = t - Date.now()
  if (diff <= 60000) return '即将开始'
  const min = Math.ceil(diff / 60000)
  if (min < 60) return min + ' 分钟后'
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  if (hr < 24) return remMin ? hr + ' 小时 ' + remMin + ' 分后' : hr + ' 小时后'
  const day = Math.floor(hr / 24)
  const remHr = hr % 24
  return remHr ? day + ' 天 ' + remHr + ' 小时后' : day + ' 天后'
}
const isMobile = () => window.matchMedia('(max-width: 860px)').matches
const DISMISSED_KEY = 'argus_dismissed_patrol_id'
const getDismissedPatrolId = () => {
  try {
    return Number(localStorage.getItem(DISMISSED_KEY) || 0)
  } catch {
    return 0
  }
}
const setDismissedPatrolId = (id) => {
  try {
    localStorage.setItem(DISMISSED_KEY, String(id || 0))
  } catch {}
}
let page = 'home',
  authMeta = null,
  currentUser = null,
  isAdmin = false,
  workspace = null,
  adminUsersData = null,
  uiState = {
    homeTab: 'unread',
    homeShowAllOther: false,
    deadlineFilter: 'all',
    deadlineSource: '',
  },
  state,
  doc,
  attachment,
  selected,
  tab,
  returnTab = null,
  toastTimer,
  pollTimer,
  clockTimer,
  request = 0,
  settingsDirty = false,
  settingsMode = '',
  fetchedModels = [],
  modelsNote = '',
  probeState = null,
  settingsBusy = false,
  reviewDirty = false,
  reviewDraft = null,
  otherFingerprint = '',
  mobileDetailOpen = false,
  mobileListScroll = 0,
  patrolFindingsOpen = null,
  patrolShowAll = false,
  wasPatrolActive = false,
  lastPatrolNoticeId = 0,
  feedsFilter = 'all'
const ADMIN_PAGES = new Set(['users', 'feeds', 'explore', 'log', 'settings'])
const HOME_PAGES = new Set(['home', 'deadlines'])
const DEFAULT_SORT = { docs: 'date_desc', intel: 'score_desc' }
const SORT_OPTIONS = {
  docs: {
    date_desc: '最新发布优先',
    date_asc: '最早发布优先',
    captured_desc: '最近入库 / 变更',
    todo_first: '待复核 / 变更优先',
    due_asc: '到期节点优先',
    source_ref: '按来源与编号',
  },
  intel: {
    score_desc: '综合评分优先',
    date_desc: '最新发布优先',
    date_asc: '最早发布优先',
    captured_desc: '最近入库优先',
    todo_first: '待复核优先',
  },
}
const SORT_KEY_PREFIX = 'argus_sort_'
const getSavedSort = (p) => {
  const opts = SORT_OPTIONS[p]
  const fallback = DEFAULT_SORT[p] || 'date_desc'
  if (!opts) return fallback
  try {
    const val = localStorage.getItem(SORT_KEY_PREFIX + p)
    return val && Object.hasOwn(opts, val) ? val : fallback
  } catch {
    return fallback
  }
}
const setSavedSort = (p, val) => {
  try {
    if (!val || val === DEFAULT_SORT[p]) localStorage.removeItem(SORT_KEY_PREFIX + p)
    else localStorage.setItem(SORT_KEY_PREFIX + p, val)
  } catch {}
}
const viewState = {
  docs: {
    query: '',
    source: '',
    scope: '',
    domain: '',
    sort: getSavedSort('docs'),
    autoDueSort: false,
    selected: undefined,
    scroll: 0,
  },
  intel: {
    query: '',
    source: '',
    scope: '',
    domain: '',
    sort: getSavedSort('intel'),
    autoDueSort: false,
    selected: undefined,
    scroll: 0,
  },
}
const PRECISION_RANK = { day: 3, month: 2, year: 1, none: 0 }
function docSortDate(d) {
  return typeof d?.sortDate === 'string' ? d.sortDate : d?.date || ''
}
function docDatePrecision(d) {
  if (d?.datePrecision) return d.datePrecision
  if (!d?.date) return 'none'
  if (/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return 'day'
  if (/^\d{4}-\d{2}$/.test(d.date)) return 'month'
  if (/^\d{4}$/.test(d.date)) return 'year'
  return 'none'
}
function compareDateDesc(a, b) {
  const ad = docSortDate(a),
    bd = docSortDate(b)
  if (!!ad !== !!bd) return ad ? -1 : 1
  if (ad && bd) {
    const cmp = bd.localeCompare(ad)
    if (cmp) return cmp
  }
  return (PRECISION_RANK[docDatePrecision(b)] || 0) - (PRECISION_RANK[docDatePrecision(a)] || 0)
}
function compareDateAsc(a, b) {
  const ad = docSortDate(a),
    bd = docSortDate(b)
  if (!!ad !== !!bd) return ad ? -1 : 1
  if (ad && bd) {
    const cmp = ad.localeCompare(bd)
    if (cmp) return cmp
  }
  return (PRECISION_RANK[docDatePrecision(a)] || 0) - (PRECISION_RANK[docDatePrecision(b)] || 0)
}
function compareDocsClient(a, b, mode = 'date_desc') {
  const ac = a.captured || '',
    bc = b.captured || ''
  const aRev = a.event === '变更' ? 1 : 0,
    bRev = b.event === '变更' ? 1 : 0
  if (mode === 'date_asc') {
    return compareDateAsc(a, b) || ac.localeCompare(bc) || a.id - b.id
  }
  if (mode === 'captured_desc') {
    return (
      bc.slice(0, 10).localeCompare(ac.slice(0, 10)) ||
      bRev - aRev ||
      compareDateDesc(a, b) ||
      bc.localeCompare(ac) ||
      b.id - a.id
    )
  }
  if (mode === 'todo_first') {
    return (
      (pending(b) ? 1 : 0) - (pending(a) ? 1 : 0) ||
      bRev - aRev ||
      (b.score || 0) - (a.score || 0) ||
      compareDateDesc(a, b) ||
      bc.localeCompare(ac) ||
      b.id - a.id
    )
  }
  if (mode === 'due_asc') {
    const aDue = a.nextDate || '',
      bDue = b.nextDate || ''
    if (!!aDue !== !!bDue) return aDue ? -1 : 1
    if (aDue && bDue) {
      const cmp = aDue.localeCompare(bDue)
      if (cmp) return cmp
    }
    return compareDateDesc(a, b) || bc.localeCompare(ac) || b.id - a.id
  }
  if (mode === 'source_ref') {
    return (
      (a.source || '').localeCompare(b.source || '') ||
      (a.ref || '').localeCompare(b.ref || '', undefined, { numeric: true, sensitivity: 'base' }) ||
      compareDateDesc(a, b) ||
      b.id - a.id
    )
  }
  if (mode === 'score_desc') {
    return (b.score ?? -1) - (a.score ?? -1) || compareDateDesc(a, b) || bc.localeCompare(ac) || b.id - a.id
  }
  return compareDateDesc(a, b) || bc.localeCompare(ac) || b.id - a.id
}
function docDateDisplay(d, sortMode) {
  const pub = d.date
    ? d.date
    : d.sortDate && docDatePrecision(d) === 'year'
      ? d.sortDate.slice(0, 4) + ' 年'
      : /^标准目录 · [1-5]\d\./.test(d.kind)
        ? '在研草案'
        : '日期待核'
  const cap = (d.captured || '').slice(0, 10)
  if (sortMode === 'captured_desc' && cap) {
    const text = pub !== '日期待核' ? `${pub} · 入库 ${cap.slice(5)}` : `入库 ${cap}`
    return { text, title: `发布时间：${pub} / 入库日期：${cap}` }
  }
  const title =
    d.datePrecision === 'year' && !d.date
      ? `由编号或标题识别的年份：${pub}（入库 ${cap}）`
      : `发布时间：${pub}${cap ? '（入库 ' + cap + '）' : ''}`
  return { text: pub, title }
}
const DOMAIN_META = {
  tractor: { label: '拖拉机', cls: 'domain-tractor' },
  harvester: { label: '收获机', cls: 'domain-harvester' },
  implement: { label: '农机具', cls: 'domain-implement' },
  general: { label: '综合农机', cls: 'domain-general' },
}
const DOMAIN_ORDER = ['tractor', 'harvester', 'implement']
function domainList(d) {
  const raw = Array.isArray(d?.domains) ? d.domains : []
  return DOMAIN_ORDER.filter((id) => raw.includes(id))
}
function domainLabels(d) {
  const list = domainList(d)
  return list.length ? list.map((id) => DOMAIN_META[id].label) : [DOMAIN_META.general.label]
}
function domainBadgesHtml(d, clickable = false) {
  const list = domainList(d)
  const items = list.length ? list : ['general']
  return (
    '<span class="domain-badges">' +
    items
      .map((id) => {
        const meta = DOMAIN_META[id] || DOMAIN_META.general
        if (clickable) {
          return (
            '<button type="button" class="domain-badge ' +
            meta.cls +
            '" data-domain-pick="' +
            id +
            '" title="按「' +
            meta.label +
            '」筛选">' +
            esc(meta.label) +
            '</button>'
          )
        }
        return '<span class="domain-badge ' + meta.cls + '">' + esc(meta.label) + '</span>'
      })
      .join('') +
    '</span>'
  )
}
function matchesDomain(d, selectedDomain) {
  if (!selectedDomain) return true
  const list = domainList(d)
  if (selectedDomain === 'general') return list.length === 0
  return list.includes(selectedDomain)
}
const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN')
const titles = {
  '02013R0167': '农林车辆型式批准与市场监管 · (EU) 167/2013',
  '02015R0208': '车辆功能安全要求 · (EU) 2015/208',
  '02015R0068': '车辆制动要求 · (EU) 2015/68',
  '02018R0985': '发动机排放与动力性能 · (EU) 2018/985',
  '02015R0504': '型式批准行政要求 · (EU) 2015/504',
  '02014R1322': '车辆结构与一般要求 · (EU) 1322/2014',
  '02023R1230': '欧盟机械法规（涵盖收获机与农机具）· (EU) 2023/1230',
  '32023R1230': '欧盟机械法规（涵盖收获机与农机具）· (EU) 2023/1230',
  '02025R0014': '非道路移动机械道路通行法规 · (EU) 2025/14',
  '32025R0014': '非道路移动机械道路通行法规 · (EU) 2025/14',
  '02016R1628': '非道路移动机械第五阶段排放法规 · (EU) 2016/1628',
  '32016R1628': '非道路移动机械第五阶段排放法规 · (EU) 2016/1628',
}
function name(d) {
  const base = String(d?.ref || '').split('-')[0]
  return titles[base] || d?.titleZh || d?.title || ''
}
function docTitle(r) {
  const live = r?.id ? state?.docs?.find((x) => x.id === r.id) : null
  return name(live || r)
}
const canTranslateTitle = (d) =>
  !!d?.title && /[A-Za-z\u0400-\u04FF]/.test(d.title) && !titles[String(d.ref || '').split('-')[0]]
const pending = (d) => d.event !== '建档' && !d.reviewed
const badge = (v, c = '') => '<span class="badge ' + c + '">' + esc(v) + '</span>'
const link = (url, label) =>
  '<a target="_blank" rel="noopener noreferrer" href="' + esc(url) + '">' + esc(label) + ' ↗</a>'
function toast(msg, kind = 'info') {
  const el = $('#toast')
  el.hidden = false
  el.className = kind === 'error' ? 'toast-error' : kind === 'ok' ? 'toast-ok' : ''
  el.textContent = msg
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (el.hidden = true), 3800)
}
function patrolTriggerLabel(p) {
  if (!p) return ''
  if (p.trigger === 'scheduled') return '定时巡检'
  if (p.trigger === 'single') return '单源采集 · ' + p.target
  return '手动全量'
}
function patrolStatusBadge(status) {
  if (status === 'running') return badge('巡检中', 'blue')
  if (status === 'done') return badge('全部成功', 'ok')
  if (status === 'skipped') return badge('已跳过', 'amber')
  if (status === 'partial') return badge('部分异常', 'amber')
  if (status === 'failed') return badge('巡检失败', 'red')
  if (status === 'interrupted') return badge('上次中断', 'amber')
  return badge('等待巡检')
}
function eventBadge(event) {
  if (event === '新增') return badge('新增', 'ok')
  if (event === '变更') return badge('变更', 'amber')
  if (event === '补全原文') return badge('补全原文', 'blue')
  return badge(event || '建档')
}
function summarizeTotals(t) {
  if (!t) return '暂无数据'
  const parts = []
  if (t.added) parts.push('新增 ' + t.added)
  if (t.changed) parts.push('变更 ' + t.changed)
  if (t.enriched) parts.push('补全 ' + t.enriched)
  if (t.baseline) parts.push('首次建档 ' + t.baseline)
  return parts.length ? parts.join(' · ') : '暂无新增或变更'
}
function renderFindingsCards(findings, showAll, status = '') {
  if (!findings?.length) {
    const emptyMsg =
      status === 'skipped'
        ? '本次巡检的来源均已跳过（如配额已满或暂停），未执行实际抓取。'
        : status === 'failed'
          ? '本次巡检未能成功采集任何来源，请检查上方异常提示。'
          : '本次巡检未发现新增法规、版本变更或新行业情报，一切平稳。'
    return '<p class="patrol-empty">' + emptyMsg + '</p>'
  }
  const limit = showAll ? findings.length : 6
  const slice = findings.slice(0, limit)
  const cards = slice
    .map((f) => {
      const liveDoc = state?.docs?.find((d) => d.id === f.id)
      const displayTitle = liveDoc ? name(liveDoc) : f.titleZh || f.title
      const scoreHtml = typeof f.score === 'number' ? badge(f.score + ' 分', f.score >= 65 ? 'ok' : '') : ''
      const domHtml = domainBadgesHtml(liveDoc || f)
      return `<button type="button" class="finding-item" data-jump="${f.id}">
        <div class="finding-item-top">${eventBadge(f.event)} ${badge(f.source, 'blue')} ${scoreHtml}<span>${esc(f.category || f.kind || '')}</span></div>
        <div class="finding-item-title">${esc(displayTitle)}</div>
        <div class="finding-item-foot">${domHtml}<code>${esc(f.ref)}</code><span>查看详情 →</span></div>
      </button>`
    })
    .join('')
  const more =
    findings.length > 6
      ? `<div class="patrol-more"><button type="button" class="patrol-toggle" data-patrol-more="1">${showAll ? '收起部分发现' : '展开全部 ' + findings.length + ' 条发现'}</button></div>`
      : ''
  return '<div class="finding-list">' + cards + '</div>' + more
}
function renderPatrolBar() {
  const bar = $('#patrol-bar')
  const health = $('#health')
  if (!state || !bar) return
  const showPatrol = isAdmin && ['feeds', 'explore', 'log', 'settings'].includes(page)
  bar.hidden = !showPatrol
  if (!showPatrol) return
  const patrol = state.patrol || {}
  const active = patrol.active
  const last = patrol.last
  const sched = patrol.schedule || { intervalHours: state.interval }
  const dotCls = active
    ? 'is-running'
    : sched.lastStatus === 'failed'
      ? 'is-err'
      : sched.lastStatus === 'partial' || sched.lastStatus === 'skipped' || sched.enabledCount === 0
        ? 'is-warn'
        : ''
  if (health) {
    if (active) {
      health.innerHTML =
        '<span class="health-dot is-running"></span><span>巡检中 ' +
        active.completed +
        '/' +
        active.total +
        ' · ' +
        esc(active.currentSource || '') +
        '</span>'
    } else if (sched.enabledCount === 0) {
      health.innerHTML = '<span class="health-dot is-warn"></span><span>信息源已全部暂停</span>'
    } else if (sched.nextRunAt) {
      health.innerHTML =
        '<span class="health-dot ' +
        dotCls +
        '"></span><span>下次 ' +
        esc(relFuture(sched.nextRunAt)) +
        ' · 每 ' +
        esc(sched.intervalHours) +
        'h</span>'
    } else {
      health.innerHTML = '<span class="health-dot"></span><span>每 ' + esc(sched.intervalHours) + ' 小时巡检</span>'
    }
  }
  bar.hidden = false
  const hasErrors = !active && (last?.totals?.failed > 0 || sched.lastStatus === 'failed')
  const hasFindings = !active && last && last.totals?.totalSaved > 0
  bar.className = active ? 'is-running' : hasErrors ? 'has-errors' : hasFindings ? 'has-findings' : ''

  const lastText = sched.lastCompletedAt
    ? `${relPast(sched.lastCompletedAt)}（${shortDate(sched.lastCompletedAt)}${sched.lastDurationMs != null ? ' · 用时 ' + fmtDuration(sched.lastDurationMs) : ''}）`
    : '尚未执行过巡检'
  let nextText = ''
  if (active) {
    nextText = '当前巡检执行中'
  } else if (sched.enabledCount === 0) {
    nextText = '所有信息源已暂停'
  } else if (sched.dueNowCount > 0) {
    nextText = `即将开始（${sched.dueNowCount} 个源待执行）`
  } else if (sched.nextRunAt) {
    const targetHint =
      sched.nextSources?.length > 1
        ? `${sched.nextSources[0].source} 等 ${sched.nextSources.length} 源`
        : sched.nextSource || ''
    nextText = `${relFuture(sched.nextRunAt)}（${shortDate(sched.nextRunAt)}${targetHint ? ' · ' + targetHint : ''}）`
  } else {
    nextText = `每 ${sched.intervalHours || state.interval} 小时`
  }

  let findingsOpen = false
  if (!active && last) {
    if (patrolFindingsOpen !== null) findingsOpen = patrolFindingsOpen
    else findingsOpen = last.id !== getDismissedPatrolId()
  }

  const headActions = active
    ? `<span class="badge blue">${active.completed} / ${active.total} · ${active.percent}%</span>`
    : last
      ? `<button type="button" class="patrol-toggle" data-patrol-toggle="1">${findingsOpen ? '收起本次发现' : last.totals?.totalSaved ? '查看上次发现 (' + last.totals.totalSaved + ')' : '查看上次巡检结果'}</button>`
      : ''

  let bodyHtml = ''
  if (active) {
    const liveElapsed = Math.max(active.elapsedMs || 0, Date.now() - parseTs(active.startedAt))
    const donePct = active.total > 0 ? Math.min(100, Math.round((active.completed / active.total) * 100)) : 0
    const displayPct =
      active.total > 0 ? Math.max(donePct, Math.min(96, Math.round(((active.completed + 0.35) / active.total) * 100))) : 100
    const sourcePills = (active.sources || [])
      .map((s) => {
        const icon =
          s.status === 'done'
            ? '✓'
            : s.status === 'running'
              ? '◌'
              : s.status === 'error'
                ? '!'
                : s.status === 'skipped'
                  ? '⊘'
                  : '·'
        return `<span class="source-pill ${esc(s.status)}" title="${esc(s.error || s.name)}">${icon} ${esc(s.source)}${s.n ? ' +' + s.n : ''}</span>`
      })
      .join('')
    bodyHtml = `<div class="patrol-progress-panel">
      <div class="patrol-progress-top">
        <div class="patrol-progress-title">
          <span class="health-dot is-running"></span>
          <b>正在巡检（${active.currentIndex || 1}/${active.total}）· ${esc(active.currentSourceName || active.currentSource || '准备中')}</b>
          ${badge(patrolTriggerLabel(active))}
        </div>
        <div class="patrol-progress-stats">
          <span>已耗时 <b id="patrol-elapsed">${fmtDuration(liveElapsed)}</b></span>
          <span>已发现 <b>${active.totals?.totalSaved || 0}</b></span>
          ${active.totals?.failed ? '<span class="error">异常 ' + active.totals.failed + '</span>' : ''}
        </div>
      </div>
      <div class="patrol-meter-wrap">
        <progress class="patrol-meter" max="100" value="${displayPct}" aria-label="巡检进度 ${donePct}%"></progress>
      </div>
      <div class="patrol-sources">${sourcePills}</div>
      ${
        active.findings?.length
          ? '<div class="mt-12">' + renderFindingsCards(active.findings, patrolShowAll, 'running') + '</div>'
          : ''
      }
    </div>`
  } else if (last && findingsOpen) {
    const failedSources = (last.sources || []).filter((s) => s.status === 'error')
    const errorHtml = failedSources.length
      ? `<div class="patrol-errors">${failedSources
          .map(
            (s) =>
              `<div class="patrol-error-row"><span><b>${esc(s.name || s.source)}</b>：${esc(s.error || '采集失败')}</span><button type="button" data-scan="${esc(s.source)}">重试采集</button></div>`,
          )
          .join('')}</div>`
      : ''
    bodyHtml = `<div class="patrol-findings">
      <div class="patrol-findings-head">
        <div class="patrol-findings-summary">
          <b>上次巡检发现</b>
          ${patrolStatusBadge(last.status)}
          ${badge(patrolTriggerLabel(last))}
          <span>${esc(summarizeTotals(last.totals))}</span>
          <span>· 成功 ${last.totals?.succeeded || 0}/${last.total}${last.totals?.skipped ? ' · 跳过 ' + last.totals.skipped : ''}${last.totals?.failed ? ' · 异常 ' + last.totals.failed : ''}</span>
        </div>
        <button type="button" class="patrol-dismiss" data-patrol-dismiss="${last.id}" title="关闭此提示直到下次巡检">不再提示 ×</button>
      </div>
      ${errorHtml}
      ${renderFindingsCards(last.findings, patrolShowAll, last.status)}
    </div>`
  }

  bar.innerHTML = `<div class="patrol-head">
    <div class="patrol-meta">
      <span class="patrol-meta-item"><span class="health-dot ${dotCls}"></span><span>上次巡检</span><strong>${esc(lastText)}</strong>${!active && sched.lastStatus ? patrolStatusBadge(sched.lastStatus) : ''}</span>
      <span class="patrol-meta-item"><span>下次巡检</span><strong>${esc(nextText)}</strong></span>
    </div>
    <div class="patrol-actions">${headActions}</div>
  </div>${bodyHtml}`
}
let stateTag, workspaceTag, pendingHistoryOpts = null
async function api(path, data, opts = {}) {
  const headers = data
    ? { 'Content-Type': 'application/json', 'X-Argus': '1' }
    : opts.etag
      ? { 'If-None-Match': opts.etag }
      : {}
  const res = await fetch('/api/' + path, data ? { method: 'POST', body: JSON.stringify(data), headers } : { headers })
  if (res.status === 304) return opts.returnMeta ? { data: opts.fallback, etag: opts.etag, notModified: true } : opts.fallback
  if (res.status === 401 && !opts.allowUnauthorized && !path.startsWith('auth/')) {
    handleAuthExpired(true, true)
    throw Error('登录状态已失效，请重新登录')
  }
  if (!res.ok) {
    const text = await res.text()
    let msg = text
    try {
      const parsed = JSON.parse(text)
      msg = typeof parsed === 'string' ? parsed : parsed?.error || parsed?.message || text
    } catch {}
    throw Error(msg || '服务异常')
  }
  const body = await res.json()
  return opts.returnMeta ? { data: body, etag: res.headers.get('etag'), notModified: false } : body
}
const historyCtrl = createHistoryController({
  api,
  esc,
  date,
  relPast,
  badge,
  toast,
  onOpenVersion: (vid) => openRegulation(vid, 'diff'),
})
async function act(data) {
  await api('action', data)
  await refresh()
}
const desk = () => page === 'docs' || page === 'intel'
const intelPage = () => page === 'intel'
const priority = (d) => d.score >= 65
function latestStories(docs) {
  const grouped = new Map()
  for (const d of docs) {
    const last = grouped.get(d.cluster)
    if (
      !last ||
      (d.source === last.source && d.id > last.id) ||
      (d.source !== last.source && d.score > last.score)
    )
      grouped.set(d.cluster, d)
  }
  return [...grouped.values()]
}
function currentSort() {
  const p = desk() ? page : 'docs'
  const opts = SORT_OPTIONS[p]
  const elVal = $('#sort')?.value
  if (elVal && Object.hasOwn(opts, elVal)) return elVal
  const vsVal = viewState[p]?.sort
  if (vsVal && Object.hasOwn(opts, vsVal)) return vsVal
  return DEFAULT_SORT[p]
}
function syncSortFlip() {
  const btn = $('#sort-flip')
  if (!btn) return
  const mode = currentSort()
  if (mode === 'date_desc' || mode === 'date_asc') {
    btn.hidden = false
    btn.textContent = mode === 'date_desc' ? '↓' : '↑'
    btn.title = mode === 'date_desc' ? '当前：最新发布优先，点击切换最早发布优先' : '当前：最早发布优先，点击切换最新发布优先'
    btn.setAttribute('aria-label', btn.title)
  } else {
    btn.hidden = true
  }
}
function saveViewState() {
  if (!desk()) return
  const vs = viewState[page]
  vs.query = $('#query')?.value || ''
  vs.source = $('#source')?.value || ''
  vs.scope = $('#scope')?.value || ''
  vs.sort = currentSort()
  vs.selected = selected
  vs.scroll = $('#list')?.scrollTop || 0
}
function syncQuickChips() {
  const wrap = $('#quick-chips')
  if (!wrap) return
  const current = $('#scope')?.value || ''
  const chips = intelPage()
    ? [
        ['', '全部'],
        ['high', '高分 ≥65'],
        ['todo', '待复核'],
        ['all', '展开全部'],
      ]
    : [
        ['', '全部'],
        ['watched', '我追踪的'],
        ['todo', '待复核'],
        ['due', '60天待办'],
        ['revised', '附件修订'],
        ['delta', '有历史版本'],
      ]
  wrap.innerHTML = chips
    .map(
      ([val, label]) =>
        '<button type="button" class="' +
        (current === val ? 'active' : '') +
        '" data-quick-scope="' +
        val +
        '">' +
        label +
        '</button>',
    )
    .join('')
}
function syncClearBtn() {
  const btn = $('#clear-query')
  if (btn) btn.hidden = !$('#query')?.value
}
function setMobileDetail(open, pushHistory = false) {
  const prev = mobileDetailOpen
  mobileDetailOpen = !!open
  $('#desk')?.classList.toggle('mobile-detail-open', mobileDetailOpen)
  if (!isMobile()) return
  if (mobileDetailOpen && !prev) {
    mobileListScroll = window.scrollY
    if (pushHistory) {
      try {
        history.pushState({ argusMobileDetail: true, page, id: selected }, '')
      } catch {}
    }
    window.scrollTo({ top: 0, behavior: 'instant' })
  } else if (!mobileDetailOpen && prev) {
    requestAnimationFrame(() => window.scrollTo({ top: mobileListScroll, behavior: 'instant' }))
  }
}
function controls(restore = true) {
  if (!state?.feeds || !state?.docs) return
  const intel = intelPage()
  const vs = viewState[page]
  const sources = [
    ...new Set([
      ...state.feeds.filter((f) => !!f.intel === intel).map((f) => f.source),
      ...state.docs.filter((d) => !!d.cluster === intel).map((d) => d.source),
    ]),
  ]
  $('#source').innerHTML =
    '<option value="">全部来源</option>' + sources.map((f) => '<option>' + esc(f) + '</option>').join('')
  const categories = ['政策动向', '标准进展', '竞品动态', '技术趋势', '市场信息', '行业新闻']
  const choices = intel
    ? {
        '': '全部情报',
        high: '优先关注 ≥65',
        ...Object.fromEntries(categories.map((c) => [c, c])),
        todo: '待复核更新',
        all: '全部证据（展开）',
      }
    : {
        '': '全部记录',
        watched: '我追踪的法规',
        draft: 'ISO 项目阶段 10–59',
        due: '60 天内有待办节点',
        revised: '附件或引用有修订',
        todo: '待复核更新',
        delta: '有历史版本',
        reviewed: '已复核',
      }
  $('#scope').innerHTML = Object.entries(choices)
    .map(([k, label]) => '<option value="' + k + '">' + label + '</option>')
    .join('')
  const sortChoices = SORT_OPTIONS[page]
  $('#sort').innerHTML = Object.entries(sortChoices)
    .map(([k, label]) => '<option value="' + k + '">' + label + '</option>')
    .join('')
  if (!restore && vs.autoDueSort) {
    vs.sort = DEFAULT_SORT[page]
    vs.autoDueSort = false
  }
  const validSort = Object.hasOwn(sortChoices, vs.sort) ? vs.sort : DEFAULT_SORT[page]
  $('#sort').value = validSort
  vs.sort = validSort
  if (restore) {
    $('#query').value = vs.query || ''
    $('#source').value = sources.includes(vs.source) ? vs.source : ''
    $('#scope').value = Object.hasOwn(choices, vs.scope) ? vs.scope : ''
  } else {
    $('#query').value = ''
    $('#source').value = ''
    $('#scope').value = ''
  }
  $('#query').placeholder = intel
    ? '搜索品牌、装备、标题或主题，如 收获机 / 自主作业（按 / 检索）'
    : '搜索法规编号、装备、标题或关联编号（按 / 检索）'
  $('#query').setAttribute('aria-label', $('#query').placeholder)
  syncClearBtn()
  syncQuickChips()
  syncSortFlip()
  renderDomainBar()
  renderActiveFilters()
}
function baseFilteredDocs(ignoreDomain = false) {
  if (!state?.docs) return []
  const q = $('#query').value.trim().toLowerCase(),
    src = $('#source').value,
    scope = $('#scope').value,
    sortMode = currentSort(),
    activeDomain = desk() ? viewState[page].domain || '' : ''
  const pool = state.docs.filter(
    (d) =>
      !!d.cluster === intelPage() &&
      (!src || d.source === src) &&
      (!scope ||
        d.category === scope ||
        {
          all: true,
          watched: d.watched,
          high: priority(d),
          draft: /^标准目录 · [1-5]\d\./.test(d.kind),
          due: ['紧急', '优先'].includes(d.priority),
          revised: d.revised,
          todo: pending(d),
          delta: d.prev,
          reviewed: d.reviewed,
        }[scope]) &&
      [d.ref, d.title, d.bases, d.kind, d.tags, d.category, name(d), ...domainLabels(d)]
        .join(' ')
        .toLowerCase()
        .includes(q),
  )
  const merged = intelPage() && scope !== 'all' ? latestStories(pool) : pool
  const filtered = ignoreDomain ? merged : merged.filter((d) => matchesDomain(d, activeDomain))
  return [...filtered].sort((a, b) => compareDocsClient(a, b, sortMode))
}
function visible() {
  return baseFilteredDocs(false)
}
function renderDomainBar() {
  const bar = $('#domain-bar')
  if (!bar || !state) return
  if (!desk()) {
    bar.hidden = true
    return
  }
  bar.hidden = false
  const pool = baseFilteredDocs(true)
  const current = viewState[page].domain || ''
  const counts = {
    '': pool.length,
    tractor: pool.filter((d) => matchesDomain(d, 'tractor')).length,
    harvester: pool.filter((d) => matchesDomain(d, 'harvester')).length,
    implement: pool.filter((d) => matchesDomain(d, 'implement')).length,
    general: pool.filter((d) => matchesDomain(d, 'general')).length,
  }
  const items = [
    ['', '全部装备', ''],
    ['tractor', '拖拉机', 'is-tractor'],
    ['harvester', '收获机', 'is-harvester'],
    ['implement', '农机具', 'is-implement'],
  ]
  if (counts.general > 0 || current === 'general') items.push(['general', '综合农机', 'is-general'])
  bar.innerHTML = `<div class="domain-pills" role="tablist" aria-label="按装备类型筛选">${items
    .map(
      ([id, label, cls]) =>
        `<button type="button" role="tab" aria-selected="${current === id}" class="domain-pill ${cls} ${current === id ? 'active' : ''}" data-domain-pick="${id}">${cls ? '<span class="pill-dot"></span>' : ''}<span>${label}</span><span class="pill-count">${counts[id]}</span></button>`,
    )
    .join('')}</div><div class="kbd-hint" aria-hidden="true"><kbd>/</kbd><span>搜索</span><kbd>↑</kbd><kbd>↓</kbd><span>切换条目</span></div>`
}
function renderActiveFilters() {
  const box = $('#active-filters')
  if (!box || !desk()) return
  const q = $('#query').value.trim(),
    src = $('#source').value,
    scope = $('#scope').value,
    dom = viewState[page].domain || '',
    sortMode = currentSort(),
    defaultSort = DEFAULT_SORT[page]
  const chips = []
  if (dom) {
    const label = DOMAIN_META[dom]?.label || dom
    chips.push(`<button type="button" class="active-filter-chip" data-clear-filter="domain">装备：${esc(label)} ×</button>`)
  }
  if (src) {
    chips.push(`<button type="button" class="active-filter-chip" data-clear-filter="source">来源：${esc(src)} ×</button>`)
  }
  if (scope) {
    const opt = $('#scope')?.selectedOptions?.[0]?.textContent || scope
    chips.push(`<button type="button" class="active-filter-chip" data-clear-filter="scope">筛选：${esc(opt)} ×</button>`)
  }
  if (sortMode && sortMode !== defaultSort) {
    const sortLabel = SORT_OPTIONS[page]?.[sortMode] || sortMode
    chips.push(`<button type="button" class="active-filter-chip" data-clear-filter="sort">排序：${esc(sortLabel)} ×</button>`)
  }
  if (q) {
    chips.push(`<button type="button" class="active-filter-chip" data-clear-filter="query">关键词：${esc(q.slice(0, 18))} ×</button>`)
  }
  if (!chips.length) {
    box.hidden = true
    box.innerHTML = ''
    return
  }
  box.hidden = false
  box.innerHTML =
    chips.join('') +
    '<button type="button" class="active-filter-reset" data-reset-filters="1">重置全部</button>'
}
function list() {
  const docs = visible()
  const dom = desk() ? viewState[page].domain || '' : ''
  const sortMode = currentSort()
  const sortLabel = SORT_OPTIONS[desk() ? page : 'docs']?.[sortMode] || ''
  const hasFilter = !!(
    $('#query').value.trim() ||
    $('#source').value ||
    $('#scope').value ||
    dom ||
    (desk() && sortMode !== DEFAULT_SORT[page])
  )
  const domNote = dom ? ' · ' + (DOMAIN_META[dom]?.label || dom) : ''
  const sortNote = sortLabel ? ' · ' + sortLabel : ''
  const countHtml =
    '<div class="count">' +
    docs.length +
    (intelPage() && $('#scope').value !== 'all'
      ? ' 条情报' + domNote + sortNote + ' · 已合并相似报道</div>'
      : ' 条版本记录' + domNote + sortNote + '</div>')
  if (!docs.length) {
    $('#list').innerHTML =
      countHtml +
      `<div class="empty-state"><p>${hasFilter ? '当前筛选条件下没有匹配记录。' : '暂无已归档记录，可点击上方「立即巡检」开始采集。'}</p>${hasFilter ? '<button type="button" data-reset-filters="1">清空筛选条件</button>' : ''}</div>`
    return
  }
  $('#list').innerHTML =
    countHtml +
    docs
      .map((d) => {
        const dt = docDateDisplay(d, sortMode)
        return `
    <button class="entry ${d.id === selected ? 'active' : ''}" data-id="${d.id}">
    <div class="row">${d.cluster ? badge(d.score + ' 分', priority(d) ? 'ok' : '') + ' ' + esc(d.category) : badge(d.source, 'blue') + ' ' + (d.watched ? '<span class="watched-chip mini">★ 已追踪</span> ' : '') + esc(d.kind)} <time title="${esc(dt.title)}">${esc(dt.text)}</time></div>
    <strong>${esc(name(d))}</strong>
    <div class="row"><code>${esc(d.ref)}</code><span>${d.reviewed ? '已复核' : pending(d) ? '● ' + esc(d.event) : d.cluster ? esc(d.kind) : d.fileCount ? d.fileCount + ' 份文件' : d.ext === 'json' ? '元数据' : d.prev ? '可对比' : '建档'}</span></div>
    ${domainBadgesHtml(d)}
    ${d.nextDate ? '<div class="due">' + priorityBadge(d.priority) + ' ' + esc(d.stage) + '</div>' : ''}
    </button>`
      })
      .join('')
}
function filter() {
  syncClearBtn()
  syncQuickChips()
  syncSortFlip()
  saveViewState()
  renderDomainBar()
  renderActiveFilters()
  const docs = visible()
  if (!docs.some((d) => d.id === selected)) {
    if (isMobile() && !mobileDetailOpen) {
      selected = docs[0]?.id
      if (desk()) viewState[page].selected = selected
      list()
      if (!selected) {
        doc = null
        $('#detail').innerHTML = '<div class="empty-state"><p>暂无匹配记录</p></div>'
      }
      return
    }
    choose(docs[0]?.id)
  } else {
    list()
  }
}
async function choose(id, keep = false, initialTab = null) {
  const sameDoc = doc?.id === id
  if (!sameDoc) {
    reviewDirty = false
    reviewDraft = null
    returnTab = null
  }
  selected = id
  if (desk()) viewState[page].selected = id
  const seq = ++request
  list()
  if (!id) {
    doc = null
    $('#detail').innerHTML = '<div class="empty-state"><p>暂无匹配记录</p></div>'
    return
  }
  if (!sameDoc) $('#detail').innerHTML = '<p>正在读取档案…</p>'
  const next = await api('version/' + id)
  if (seq !== request) return
  doc = next
  if (initialTab) tab = initialTab
  else if (!keep) tab = doc.prev ? 'diff' : 'impact'
  if (attachment?.vid !== id || !keep) attachment = null
  render(keep)
  if (!keep) $('#detail').scrollTop = 0
}
function excerpt(d) {
  const text =
    d.body
      .split('\n')
      .slice(d.date ? 2 : 1)
      .filter((t) => t !== 'Read the document')
      .join(' ') || d.title
  if (text.length <= 260) return text
  const end = text.slice(0, 260).lastIndexOf('. ')
  return end > 80 ? text.slice(0, end + 1) : text.slice(0, 255) + '…'
}
function priorityBadge(level) {
  return badge(level, level === '紧急' ? 'red' : level === '优先' ? 'amber' : 'blue')
}
function milestones(clock) {
  if (!clock) return ''
  const events = clock.events.map((e) => {
    const label =
      '<span>' + esc(e.name) + '</span><b>' + esc(e.date || (e.note === '待定' ? '待定' : '见条件')) + '</b>'
    return e.line ? '<button data-line="' + e.line + '">' + label + '</button>' : '<div>' + label + '</div>'
  })
  const notes = clock.events.filter((e) => e.note && e.note !== '待定')
  return `<div class="timeline">
    <div class="row">${priorityBadge(clock.priority)} <b>${esc(clock.stage)}</b> <span>${esc(clock.action)}</span></div>
    <div class="milestones">${events.join('')}</div>
    ${notes.length ? '<details><summary>日期条件与过渡安排</summary>' + notes.map((e) => '<p>' + esc(e.name) + '　' + esc(e.note) + '</p>').join('') + '</details>' : ''}
    </div>`
}
function fileLinks(d) {
  const t = d.tracking
  if (!t) return ''
  if (!t.targets.length) return '<p class="warn">通报元数据 · 暂无可自动获取的官方文件，请核对通报原件。</p>'
  const links = t.targets.map((target) => {
    const f = d.files.find((file) => file.url === target.url)
    const label = badge(target.role) + ' ' + esc(target.name)
    if (!f) return '<div>' + label + ' · ' + link(target.url, '查看来源') + '</div>'
    return `<div><button data-file="${f.id}">${label}</button>
      ${f.prev ? '<button data-file="' + f.prev + '">上一版</button>' : ''}
      <a href="/api/evidence-raw/${f.id}">下载 ${f.ext.toUpperCase()} ↓</a></div>`
  })
  return `<div class="tracking"><details>
    <summary>官方文件 ${d.files.length}/${t.targets.length} · ${esc(t.status)}</summary>
    ${links.join('')}
    <div class="row">上次检查　${date(t.checked)}${isAdmin ? ` <button id="track" ${t.status === '处理中' ? 'disabled' : ''}>更新官方文件</button>` : ''}</div>
    </details>${t.note ? '<p class="error">' + esc(t.note) + ' · 将自动重试</p>' : ''}</div>`
}
function analysisText(d, ai) {
  const fields = {
    summary: d.intel ? '情报摘要' : '变化摘要',
    applicability: '适用对象与边界',
    requirements: '条款与技术要求',
    impact: '潜在影响',
    action: '建议动作',
    timing: '验证与跟踪安排',
    uncertainty: '待核实',
  }
  const stale = d.files?.some((f) => !ai.fileIds?.includes(f.id))
  const legacy = d.tracking && !ai.timing
  return (
    (stale || legacy
      ? '<p class="warn">报告生成后证据或分析模板已更新。' +
        (isAdmin && state?.ai?.model ? '点击「分析本版」可重新核对。' : '请结合最新官方文件复核。') +
        '</p>'
      : '') +
    Object.entries(fields)
      .filter(([key]) => ai[key])
      .map(([key, label]) => '<b>' + label + '</b><p class="report">' + esc(ai[key]) + '</p>')
      .join('') +
    ai.evidence
      .map((e) => {
        const fileId = Number.isSafeInteger(e.fileId) ? e.fileId : ''
        const documentId = Number.isSafeInteger(e.documentId) ? e.documentId : ''
        const source = fileId
          ? e.name
          : documentId
            ? '关联 #' + documentId
            : e.version === 'previous'
              ? '前版'
              : '本版'
        return `<button class="cite" data-line="${esc(e.line)}" data-file="${fileId}" data-evidence="${documentId}" data-old="${Number(e.version === 'previous')}">
        <b>${esc(source)}${e.page ? ' · 第 ' + esc(e.page) + ' 页' : ''} L${esc(e.line)}</b>　${esc(e.quote)}</button>`
      })
      .join('')
  )
}
function highlightText(line, q) {
  if (!q) return esc(line)
  const lower = line.toLowerCase()
  const needle = q.toLowerCase()
  let out = '',
    pos = 0
  while (true) {
    const idx = lower.indexOf(needle, pos)
    if (idx === -1) {
      out += esc(line.slice(pos))
      break
    }
    out += esc(line.slice(pos, idx)) + '<mark>' + esc(line.slice(idx, idx + needle.length)) + '</mark>'
    pos = idx + needle.length
  }
  return out
}
function render(preserveState = false) {
  const d = doc
  if (!d) return
  const prevScroll = preserveState ? $('#detail').scrollTop : 0
  const prevFind = preserveState && tab === 'original' ? $('#find')?.value || '' : ''
  const prevEditorial = preserveState && tab === 'diff' ? !!$('#editorial')?.checked : false
  if (tab === 'review' && reviewDirty && $('#memo')) {
    reviewDraft = { memo: $('#memo').value, reviewed: !!$('#reviewed')?.checked }
  }
  const filesOpen = $('.tracking details')?.open
  const datesOpen = $('.timeline details')?.open
  const tabs = d.intel
    ? { impact: '情报解读', original: '原文证据', review: '个人复核' }
    : {
        diff: '版本对比',
        history: '历史变动' + (d.historyCount > 1 ? ' (' + d.historyCount + ')' : ''),
        impact: '合规影响',
        original: '原文证据',
        review: '个人复核',
      }
  if (!Object.hasOwn(tabs, tab)) tab = d.intel ? 'impact' : d.prev ? 'diff' : 'impact'
  const docs = visible()
  const curIdx = docs.findIndex((x) => x.id === d.id)
  const prevId = curIdx > 0 ? docs[curIdx - 1].id : ''
  const nextId = curIdx >= 0 && curIdx < docs.length - 1 ? docs[curIdx + 1].id : ''
  const mobileBar = `<div class="mobile-detail-bar">
    <button type="button" class="back-btn" data-mobile-back="1">← 返回列表</button>
    <div class="mobile-detail-nav">
      ${curIdx >= 0 ? '<span>' + (curIdx + 1) + ' / ' + docs.length + '</span>' : ''}
      <button type="button" data-mobile-nav="${prevId}" ${prevId ? '' : 'disabled'}>上一条</button>
      <button type="button" data-mobile-nav="${nextId}" ${nextId ? '' : 'disabled'}>下一条</button>
    </div>
  </div>`
  const watchBtn = !d.intel
    ? `<button type="button" class="detail-watch-btn ${d.watched ? 'is-watched' : ''}" data-detail-watch="1">${d.watched ? '★ 已追踪此法规' : '☆ 追踪此法规'}</button>`
    : ''
  $('#detail').innerHTML = `
    ${mobileBar}
    <div class="row">${badge(d.kind, 'blue')} ${badge(d.reviewed ? '已复核' : d.event, d.reviewed ? 'ok' : '')} ${domainBadgesHtml(d, true)}<time>${esc(d.source)}　${esc(d.ref)}</time></div>
    <h2>${esc(name(d))}</h2>
    ${name(d) !== d.title ? '<p class="subtitle">' + esc(d.title) + '</p>' : ''}
    <div class="actions">${watchBtn}${link(d.url, d.intel ? '查看来源' : '官方来源')}${d.notificationLink ? link(d.notificationLink, 'WTO 通报原件') : ''}<a href="/api/raw/${d.id}">下载快照 ↓</a>${
      isAdmin && canTranslateTitle(d)
        ? `<button type="button" id="translate-title" ${!state?.ai?.model || state?.ai?.relayOnline === false ? 'disabled title="' + (!state?.ai?.model ? '请先在系统设置中配置可用 AI 模型' : '本机 Magpie 中继当前离线') + '"' : ''}>${d.titleZh ? '重译标题' : '翻译标题'}</button>`
        : ''
    }
    <select aria-label="历史版本" id="version">${d.history.map((h) => '<option value="' + h.id + '" ' + (d.id === h.id ? 'selected' : '') + '>' + esc(h.ref) + ' · #' + h.id + '</option>').join('')}</select></div>
    ${d.tracking ? fileLinks(d) : !d.intel && (d.source === 'ISO' || d.source === 'SC19' || d.ext === 'json') ? '<p class="warn">仅有目录或通报数据，未取得规范全文。</p>' : ''}
    ${d.intel ? '<div class="score">' + badge(d.intel.category, 'blue') + ' ' + badge('收录时 ' + d.intel.score + ' 分', 'ok') + ' ' + esc(d.intel.tags.join(' · ')) + '<p>' + esc(d.intel.reasons.join('　')) + '</p></div>' : ''}
    ${d.localOnly ? '<p class="warn">修订说明仅供本地复核，已禁用模型分析。</p>' : ''}
    <div class="tabs">${Object.entries(tabs)
      .map(
        ([k, t]) =>
          '<button class="' + (k === tab ? 'active' : '') + '" data-tab="' + k + '">' + t + '</button>',
      )
      .join('')}</div>
    <div id="panel"></div>`
  const panel = $('#panel')
  if (tab === 'history') {
    const hOpts = pendingHistoryOpts || {}
    pendingHistoryOpts = null
    historyCtrl.load(panel, d, hOpts)
    return
  }
  if (tab === 'diff') {
    if (!d.prev) {
      panel.innerHTML = '<p>首次收录，尚无上一版可对比。</p>'
      return
    }
    if (!d.changes) {
      panel.innerHTML = '<p>格式不同或差异量超限，请下载两个版本人工比对。</p>'
      return
    }
    const core = d.changes.filter((c) => !c.editorial)
    const plus = d.changes.filter((c) => c.type === '+').length
    panel.innerHTML = `<div class="row"><b>差异行</b>${badge('+ ' + plus, 'ok')}${badge('− ' + (d.changes.length - plus), 'red')}<time>疑似编排变化 ${d.changes.length - core.length} 行</time></div>
      <p class="legend">${esc(d.prior.ref)}　→　${esc(d.ref)}</p>
      <label><input type="checkbox" id="editorial" ${prevEditorial ? 'checked' : ''}> 包含脚注编号、修订标记等疑似编排变化</label><div id="changes"></div>`
    const draw = () => {
      const rows = $('#editorial').checked
        ? d.changes
        : [...core.filter((c) => c.section), ...core.filter((c) => !c.section)]
      $('#changes').innerHTML =
        rows
          .map(
            (c) =>
              `<div class="change ${c.type === '+' ? 'add' : 'remove'}"><button data-line="${c.n}" data-old="${c.type === '-' ? 1 : 0}">${c.type}　${esc(c.section)}　L${c.n} ↗</button>${esc(c.text)}</div>`,
          )
          .join('') || '<p>未发现其他差异。</p>'
    }
    $('#editorial').onchange = draw
    draw()
  }
  if (tab === 'impact') {
    const ai = d.report?.report,
      job = d.jobs.find((j) => j.kind === 'AI')
    const linked = (r) =>
      '<button class="cite" data-jump="' +
      r.id +
      '">' +
      badge(r.source, 'blue') +
      ' ' +
      esc(r.ref) +
      ' · ' +
      esc(docTitle(r)) +
      (r.why ? '　' + esc(r.why) : '') +
      '</button>'
    panel.innerHTML =
      milestones(d.timing) +
      (d.intel
        ? `
    <div class="brief"><b>${esc(d.kind)} · ${esc(d.date || '日期待核')}</b>
    <p>${esc(excerpt(d))}</p>
    ${d.hints.length ? '<p class="advice"><b>研发关注</b>　' + esc((d.hints.find((h) => h.name !== '参数线索') || d.hints[0]).action) + '</p>' : ''}
    <small>仅作线索 · 不能据此判断合规或量产性能</small></div>
    ${d.intel.peers.length ? '<h3>相似报道 · 可能为转载</h3>' + d.intel.peers.map(linked).join('') : ''}`
        : '') +
      `${
        isAdmin
          ? `<div class="row"><b>AI 分析</b>${badge(job?.status || (ai ? '历史报告' : '未分析'))}<button class="primary" id="ai" ${d.localOnly || !state?.ai?.model || ['等待', '处理中'].includes(job?.status) ? 'disabled' : ''}>分析本版</button></div>
    <p>${!state?.ai?.model ? '未配置可用 AI 模型，可前往 <button data-page="settings">系统设置</button> 配置。' : esc(job?.detail)}</p>
    ${state?.ai?.relayOnline === false ? '<p>Magpie 离线。任务将在电脑恢复连接后自动执行。</p>' : ''}
    ${state?.ai?.model && state?.ai?.autoAnalyze === false ? '<p>当前已关闭新法规自动分析，点击「分析本版」可手动触发。</p>' : ''}`
          : `<div class="row"><b>AI 解读报告</b>${badge(ai ? '已生成' : job?.status === '处理中' ? '生成中' : '暂未生成', ai ? 'ok' : '')}</div>`
      }
    ${ai ? '<p>' + esc(d.report.model) + ' · ' + date(d.report.created) + '</p>' + analysisText(d, ai) : !isAdmin ? '<p class="muted-note">该版本暂未生成 AI 解读报告，可直接查看「版本对比」「历史变动」与「原文证据」。</p>' : ''}
    <h3>${d.intel ? '研发核查建议' : '关键词核查建议'} · ${!d.intel && d.changes?.length ? '差异行' : '当前文本'}</h3>
    ${d.hints.map((h) => '<button class="cite" data-line="' + h.n + '" data-old="' + Number(h.type === '-') + '"><b>' + esc(h.name) + '</b>　' + esc(h.action) + '　' + (h.type === '-' ? '前版' : '本版') + ' L' + h.n + ' ↗</button>').join('') || '<p>未命中预设关键词，请人工判断。</p>'}`
  }
  if (tab === 'impact' && d.coverage?.length) {
    panel.insertAdjacentHTML(
      'beforeend',
      '<h3>相关行业情报</h3><p>按主题匹配，仅作研发参考，不参与法规结论。</p>' +
        d.coverage
          .map(
            (r) =>
              '<button class="cite" data-jump="' +
              r.id +
              '">' +
              badge(r.source, 'blue') +
              ' ' +
              esc(r.why) +
              ' · ' +
              esc(docTitle(r)) +
              '</button>',
          )
          .join(''),
    )
  }
  if (tab === 'impact' && d.related.length) {
    panel.insertAdjacentHTML(
      'beforeend',
      (d.intel
        ? '<h3>关联法规、标准与报道</h3><p>按研发主题和企业匹配，适用性需独立复核。</p>'
        : '<h3>引用法规的本地版本</h3><p>按法规编号关联，需核对适用版本及修订关系。</p>') +
        d.related
          .map(
            (r) =>
              '<button class="cite" data-jump="' +
              r.id +
              '">' +
              badge(r.source, 'blue') +
              ' ' +
              esc(r.ref) +
              ' · ' +
              esc(r.kind ? r.kind + ' · ' + r.why : r.why) +
              '<br>' +
              esc(docTitle(r)) +
              '</button>',
          )
          .join(''),
    )
  }
  if (tab === 'original') {
    const source = attachment || d
    const returnBar = returnTab
      ? `<div class="cite-return-bar"><span>已从「${esc(tabs[returnTab] || returnTab)}」定位到原文引文</span><button type="button" data-return-tab="${esc(returnTab)}">← 返回${esc(tabs[returnTab] || '')}</button></div>`
      : ''
    panel.innerHTML =
      returnBar +
      (attachment
        ? `<div class="row"><b>${esc(source.role)} · ${esc(source.name)}</b>
      <button data-tab="original">返回通报</button>
      ${source.prev ? '<button data-file="' + source.prev + '">上一版</button>' : ''}
      ${source.origin !== source.file ? link(source.origin, '引用来源') : ''}
      <a href="/api/evidence-raw/${source.id}">下载此版 ↓</a></div>`
        : '') +
      `<p>采集于 ${date(source.captured)} · ${source.ext.toUpperCase()} · ${link(source.file, '采集地址')}</p><code class="hash">SHA-256　${source.sha}</code>
    ${d.intel ? '<p>' + (d.ext === 'json' ? '检索或订阅的结构化摘录，可能截断。' : '网页快照，正文提取可能截断。') + ' ' + d.intel.mentions.map((m) => link(m.link, m.host)).join('　') + '</p>' : ''}
    ${d.bases ? '<p>' + (d.source === 'EU' ? '关联 CELEX' : '覆盖目录') + '　' + esc(d.bases) + '</p>' : ''}
    ${d.source === 'ISO' && d.ext === 'json' ? '<p>基于 ' + link('https://www.iso.org/open-data.html', 'ISO Open Data') + ' iso_deliverables_metadata · ' + link('https://opendatacommons.org/licenses/by/1-0/', 'ODC-By 1.0') + '</p>' : ''}
    ${['ISO', 'SC19'].includes(d.source) && d.ext === 'html' ? '<p>ISO 官方目录原始表格行，仅记录编号、标题与项目阶段。</p>' : ''}
    <p>行号对应归档提取文本，图表和排版以下载快照为准。</p>
    <div class="find-bar"><input id="find" type="search" placeholder="在本版原文中检索" value="${esc(prevFind)}"><span class="find-count" id="find-count"></span></div><div id="text"></div>`
    const rows = source.body.split('\n')
    const draw = () => {
      const q = $('#find').value.trim()
      const ql = q.toLowerCase()
      let matched = 0
      $('#text').innerHTML =
        rows
          .map((s, i) => {
            if (ql && !s.toLowerCase().includes(ql)) return ''
            matched++
            return '<div id="l' + (i + 1) + '"><code>' + (i + 1) + '</code><span>' + highlightText(s, q) + '</span></div>'
          })
          .join('') || '<p>未找到匹配文字</p>'
      if ($('#find-count')) {
        $('#find-count').textContent = q ? `命中 ${matched} / ${rows.length} 行` : `共 ${rows.length} 行`
      }
    }
    $('#find').oninput = draw
    draw()
  }
  if (tab === 'review') {
    const memoVal = reviewDirty && reviewDraft ? reviewDraft.memo : d.memo
    const revVal = reviewDirty && reviewDraft ? reviewDraft.reviewed : !!d.reviewed
    panel.innerHTML = `<div class="row"><h3>本版复核记录</h3>${reviewDirty ? '<span class="review-dirty">● 有未保存更改</span>' : ''}</div>
    <textarea maxlength="1500" rows="7" id="memo" placeholder="记录适用机型、技术判断、待办及责任人">${esc(memoVal)}</textarea>
    <div class="row"><label><input type="checkbox" id="reviewed" ${revVal ? 'checked' : ''}> 已完成复核</label><button id="save" class="primary">保存记录</button></div>`
    const markDirty = () => {
      reviewDirty = true
      reviewDraft = { memo: $('#memo').value, reviewed: !!$('#reviewed').checked }
      if (!$('.review-dirty')) {
        $('#panel h3')?.insertAdjacentHTML('afterend', '<span class="review-dirty">● 有未保存更改</span>')
      }
    }
    $('#memo').oninput = markDirty
    $('#reviewed').onchange = markDirty
  }
  if (filesOpen) $('.tracking details')?.setAttribute('open', '')
  if (datesOpen) $('.timeline details')?.setAttribute('open', '')
  if (preserveState) $('#detail').scrollTop = prevScroll
}
function trends() {
  const groups = new Map()
  for (const d of latestStories(state.docs.filter((d) => d.cluster && d.date))) {
    const age = (Date.now() - Date.parse(d.date)) / 86400000
    if (age < 0 || age >= 60) continue
    for (const tag of JSON.parse(d.tags).filter((t) => /[\u4e00-\u9fff]/.test(t))) {
      if (!groups.has(tag)) groups.set(tag, { tag, count: 0, prev: 0, sources: new Set() })
      const g = groups.get(tag)
      if (age < 30) {
        g.count++
        g.sources.add(d.source)
      } else g.prev++
    }
  }
  return [...groups.values()]
    .filter((g) => g.count)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6)
    .map(
      (g) =>
        '<button data-theme="' +
        esc(g.tag) +
        '"><b>' +
        esc(g.tag) +
        ' · ' +
        g.count +
        '</b><span>前 30 天 ' +
        g.prev +
        ' 篇　近月 ' +
        g.sources.size +
        ' 渠道</span></button>',
    )
    .join('')
}
function renderHomeOrDeadlines() {
  const box = $('#home-view')
  if (!box || !workspace) return
  if (page === 'home') renderHomeView(box, workspace, uiState, { relPast })
  else if (page === 'deadlines') renderDeadlinesView(box, workspace, uiState)
}
async function loadAdminUsers(force = false) {
  if (!isAdmin) return
  if (!force && adminUsersData) return
  adminUsersData = await api('admin/users')
}
function other(force = false) {
  if (page === 'profile') {
    otherFingerprint = ''
    if (currentUser) {
      renderProfileView($('#other'), {
        user: workspace?.user || currentUser,
        roles: workspace?.roles || authMeta?.roles || [],
        localDevBypass: !!authMeta?.localDevBypass,
      })
    }
    return
  }
  if (page === 'users') {
    otherFingerprint = ''
    if (!isAdmin) return
    if (!adminUsersData) {
      $('#other').innerHTML = '<p class="muted-note">正在加载注册成员信息…</p>'
      loadAdminUsers(true).then(() => {
        if (page === 'users') renderAdminUsersView($('#other'), adminUsersData, { currentUser, date, relPast })
      })
      return
    }
    renderAdminUsersView($('#other'), adminUsersData, { currentUser, date, relPast })
    return
  }
  if (!isAdmin) return
  const { feeds, runs, jobs, ai, patrol } = state
  if (page === 'settings') {
    otherFingerprint = ''
    renderSettings(force)
    return
  }
  const fp =
    page +
    ':' +
    JSON.stringify(
      page === 'explore'
        ? state.explore
        : page === 'feeds'
          ? { feeds, busy: state.busy, feedsFilter }
          : { runs, jobs, aiCalls: ai?.calls, aiTokens: ai?.tokens, recent: patrol?.recent, webhook: state.webhook },
    )
  if (!force && fp === otherFingerprint) return
  otherFingerprint = fp
  if (page === 'explore') {
    const { candidates, queries, searches, limit } = state.explore
    const configured = feeds.some((f) => f.source === 'WEB')
    const mode = { press: '新闻专题', research: '论文题录', web: '全网', news: '新闻' }
    $('#other').innerHTML = `<h3>近 30 天研发主题</h3>
    <p>按来源日期统计去重后的样本，一篇可涉及多个主题。订阅窗口、选词和回填会改变数量，不能据此推断市场增速。点击查看该主题全部情报。</p>
    <div class="trends">${trends() || '暂无带日期的近期样本'}</div>
    <h3>主动检索</h3>
    <p>从近期情报提取研发主题，结合轮换词检索。今日全网与新闻 API 已用 ${searches} / ${limit} 次（UTC）。${configured ? '全网检索会轮流跟进重点域名。' : '全网服务未配置，当前使用直连渠道和站内检索。'}</p>
    <div class="queries">${queries.map((q) => badge(mode[q.mode] + ' · ' + q.term, 'blue')).join(' ') || '等待首次检索'}</div>
    <h3>候选来源 · ${candidates.length}</h3><p>按关注状态、命中渠道、不同文章数及最高优先级排序。发现链接不代表背书。关注会优先加入全网定向检索，不会直接抓取陌生网站。</p>
    ${candidates
      .map(
        (
          c,
        ) => `<div class="feed"><div><b>${esc(c.host)}</b>　${badge({ follow: '已关注', ignore: '已忽略' }[c.decision] || '待核实', c.decision === 'follow' ? 'ok' : '')}<p>${c.channels} 个渠道 · ${c.hits} 篇文章 · 最高 ${c.peak} 分</p></div>
      <div class="actions"><button data-jump="${c.sample}">查看线索</button><button data-domain="${esc(c.host)}" data-flag="${c.decision === 'follow' ? '' : 'follow'}">${c.decision === 'follow' ? '取消关注' : '关注'}</button><button data-domain="${esc(c.host)}" data-flag="${c.decision === 'ignore' ? '' : 'ignore'}">${c.decision === 'ignore' ? '恢复' : '忽略'}</button></div></div>`,
      )
      .join('') || '<p>暂无候选来源。</p>'}`
  }
  if (page === 'feeds') {
    const enabledCount = feeds.filter((f) => f.enabled).length
    const failedCount = feeds.filter((f) => f.enabled && f.status === '采集异常').length
    if (feedsFilter === 'failed' && !failedCount) feedsFilter = 'all'
    const regFeeds = feeds.filter((f) => !f.intel)
    const intelFeeds = feeds.filter((f) => !!f.intel)
    const renderFeedCard = (f) => {
      const lastDesc = f.success ? `${relPast(f.success)}（${shortDate(f.success)}）` : '尚未成功'
      const nextDesc = !f.enabled
        ? '已暂停'
        : f.due > Date.now()
          ? `${relFuture(f.due)}（${shortDate(f.due)}）`
          : '等待执行'
      const statusCls =
        !f.enabled ? '' : f.status === '采集异常' ? 'red' : f.status === '采集中' ? 'blue' : f.status === '正常' ? 'ok' : 'amber'
      return `<div class="feed"><div><div class="feed-title-row"><h3>${link(f.url, f.name)}</h3>${badge(f.enabled ? f.status : '已暂停', statusCls)}${domainBadgesHtml(f)}</div>
    <p>${esc(f.scope)}</p><p>上次成功：<b>${esc(lastDesc)}</b>　·　下次巡检：<b>${esc(nextDesc)}</b></p>
    ${f.note ? '<span class="error">' + esc(f.note) + '</span>' : ''}</div>
    <div class="actions"><button data-toggle="${f.source}">${f.enabled ? '暂停' : '启用'}</button><button data-scan="${f.source}" ${!f.enabled || state.busy ? 'disabled' : ''}>${state.busy === f.source ? '采集中…' : '立即采集'}</button></div></div>`
    }
    const filterTabs = [
      ['all', '全部 (' + feeds.length + ')'],
      ['reg', '法规与标准 (' + regFeeds.length + ')'],
      ['intel', '行业资讯 (' + intelFeeds.length + ')'],
      ...(failedCount ? [['failed', '异常 (' + failedCount + ')']] : []),
    ]
    const filterMatch = (f) =>
      feedsFilter === 'all'
        ? true
        : feedsFilter === 'reg'
          ? !f.intel
          : feedsFilter === 'intel'
            ? !!f.intel
            : f.enabled && f.status === '采集异常'
    const regShown = regFeeds.filter(filterMatch)
    const intelShown = intelFeeds.filter(filterMatch)
    $('#other').innerHTML =
      `<div class="feeds-toolbar"><div class="feeds-toolbar-stats"><b>信息源概览</b>${badge('已启用 ' + enabledCount + ' / ' + feeds.length, 'blue')}${failedCount ? badge('异常 ' + failedCount, 'red') : badge('全部正常', 'ok')}</div><div class="feeds-filter-pills" role="group" aria-label="信息源分类">${filterTabs
        .map(
          ([k, label]) =>
            `<button type="button" class="${feedsFilter === k ? 'active' : ''}" data-feeds-filter="${k}">${label}</button>`,
        )
        .join('')}</div></div>` +
      (regShown.length
        ? `<h4 class="feeds-group-title">官方与标准法规源 ${badge(regShown.length + ' 源', 'blue')}</h4>` +
          regShown.map(renderFeedCard).join('')
        : '') +
      (intelShown.length
        ? `<h4 class="feeds-group-title">行业媒体与资讯源 ${badge(intelShown.length + ' 源', 'ok')}</h4>` +
          intelShown.map(renderFeedCard).join('')
        : '') +
      (!regShown.length && !intelShown.length ? '<p class="empty-state">当前筛选下没有信息源。</p>' : '')
  }
  if (page === 'log') {
    const recentPatrols = patrol?.recent || []
    const patrolHistoryHtml = recentPatrols.length
      ? `<div class="patrol-history-list">${recentPatrols
          .map(
            (p) => `<div class="patrol-history-row">
              <div class="left">
                ${patrolStatusBadge(p.status)}
                ${badge(patrolTriggerLabel(p), 'blue')}
                <span>${esc(shortDate(p.startedAt))}</span>
                <span>耗时 ${esc(p.endedAt ? fmtDuration(p.durationMs) : '进行中')}</span>
              </div>
              <div class="right">
                <span>${esc(summarizeTotals(p.totals))}</span>
                <span>源 ${p.totals?.succeeded || 0}/${p.total}${p.totals?.failed ? ' · 异常 ' + p.totals.failed : ''}</span>
              </div>
            </div>`,
          )
          .join('')}</div>`
      : '<p>暂无完整巡检轮次记录。</p>'
    const jobsHtml = jobs.length
      ? jobs
          .map(
            (j) => `<div class="job-row">
              <div><button type="button" class="job-link" data-jump="${j.vid}">${esc(j.ref)}</button> · ${badge(j.kind, 'blue')} ${badge(j.status, j.status === '完成' ? 'ok' : j.status === '失败' ? 'red' : 'amber')} <span>${esc(j.detail)}</span></div>
              ${j.status === '失败' && j.kind === '通知' ? '<button data-retry="' + j.vid + '">重试通知</button>' : ''}
            </div>`,
          )
          .join('')
      : '<p>暂无后台任务</p>'
    const runsHtml = runs.length
      ? runs
          .map((r) => {
            const dur = r.ended ? fmtDuration(Math.max(0, parseTs(r.ended) - parseTs(r.started))) : '进行中'
            return `<div class="log">
              <time title="${esc(date(r.started))}">${esc(shortDate(r.started))}</time>
              <b>${esc(r.source)}</b>
              <span>入库 ${r.n}</span>
              <span>${esc(dur)}</span>
              <span class="${r.error ? 'error' : ''}">${esc(r.error || (r.ended ? '成功' : '进行中'))}</span>
            </div>`
          })
          .join('')
      : '<p>暂无单源采集记录</p>'
    const tr = state.translation || {}
    const aiQuotaText = ai.limit == null ? `${ai.calls} 次请求（不限）` : `${ai.calls} / ${ai.limit} 次请求`
    $('#other').innerHTML =
      `<h3>今日 AI 用量 · UTC</h3><p>深度分析 ${aiQuotaText}（已回报 ${fmtNum(ai.tokens)} Token，${ai.missing} 次无用量数据）；标题翻译今日 ${ai.translateCalls || 0} 次（${fmtNum(ai.translateTokens || 0)} Token），累计已译 ${fmtNum(tr.translated || 0)} / ${fmtNum(tr.total || 0)} 条。Webhook ${state.webhook ? '已配置' : '未配置'}。</p>
    <h3>最近巡检轮次</h3>${patrolHistoryHtml}
    <h3>后台任务</h3>${jobsHtml}
    <h3>最近 100 次单源采集</h3>${runsHtml}`
  }
}
function settingsUsageHtml() {
  const ai = state.ai || {}
  const cfg = state.settings || {}
  const tr = state.translation || {}
  const calls = Number(ai.calls || 0)
  const rawLimit = ai.limit !== undefined ? ai.limit : cfg.callsPerDay
  const unlimited = rawLimit === null || rawLimit === undefined
  const limit = unlimited ? null : Number(rawLimit)
  const pct = !unlimited && limit > 0 ? Math.min(100, Math.round((calls / limit) * 100)) : !unlimited && calls > 0 ? 100 : 0
  const barCls = !unlimited && (limit === 0 || pct >= 100) ? 'full-bar' : !unlimited && pct >= 80 ? 'warn-bar' : ''
  const trTotal = Number(tr.total || 0)
  const trDone = Number(tr.translated || 0)
  const trPending = Number(tr.pending || 0)
  const trPct = trTotal > 0 ? Math.min(100, Math.round((trDone / trTotal) * 100)) : 100
  const trBadge = tr.running
    ? badge('批量翻译中…', 'blue')
    : trPending === 0 && trTotal > 0
      ? badge('已全部翻译', 'ok')
      : trPending > 0
        ? badge('待译 ' + fmtNum(trPending) + ' 条', 'amber')
        : badge('无需翻译')
  const history = ai.history || []
  const recent = ai.recent || []
  const modeLabel = cfg.mode === 'relay' ? '本机 Magpie 中继' : '独立直连 API'
  const statusBadge =
    cfg.mode === 'relay'
      ? ai.relayOnline
        ? badge('Magpie 在线', 'ok')
        : badge('Magpie 离线', 'amber')
      : ai.model
        ? badge('直连就绪', 'ok')
        : badge('待配置', 'amber')
  return `<div class="card">
    <div class="row mb-10"><h3>运行状态与今日额度 · UTC</h3>${statusBadge}</div>
    <p class="mt-0">${esc(modeLabel)} · ${ai.model ? '当前模型 <code>' + esc(ai.model) + '</code>' : '尚未启用模型'} · ${cfg.autoAnalyze === false ? '仅手动分析' : '新法规自动入队'}</p>
    <p class="mt-0">${cfg.customized ? '配置来源：网页自定义（更新于 ' + date(cfg.updated) + '）' : '配置来源：环境变量默认'}</p>
    ${
      unlimited
        ? `<div class="row mb-10"><b>今日已用 ${calls} 次</b>${badge('无限制', 'ok')}</div>`
        : `<div class="row"><b>今日已用 ${calls} / ${limit} 次</b><span>${limit === 0 ? '已暂停调用' : pct + '%'}</span></div>
    <progress class="quota-meter ${barCls}" max="100" value="${pct}" aria-label="今日 AI 调用额度 ${pct}%"></progress>`
    }
    <div class="stat-grid">
      <div class="stat-box"><span>今日总 Token</span><strong>${fmtNum(ai.tokens)}</strong></div>
      <div class="stat-box"><span>输入 Token</span><strong>${fmtNum(ai.inputTokens)}</strong></div>
      <div class="stat-box"><span>输出 Token</span><strong>${fmtNum(ai.outputTokens)}</strong></div>
    </div>
    ${ai.missing ? '<p class="field-hint">注：今日有 ' + ai.missing + ' 次请求未返回 Token 明细。</p>' : ''}
    <div class="translate-box">
      <div class="row"><b>标题中文翻译 · 持久化</b>${trBadge}</div>
      <div class="row"><span>已译 ${fmtNum(trDone)} / ${fmtNum(trTotal)} 条（${trPct}%）</span><span>今日翻译 ${ai.translateCalls || 0} 次 · ${fmtNum(ai.translateTokens || 0)} Token</span></div>
      <progress class="quota-meter" max="100" value="${trPct}" aria-label="标题翻译进度 ${trPct}%"></progress>
      <div class="translate-actions">
        <span class="field-hint mt-0">${cfg.autoTranslateTitles === false ? '当前为手动模式' : '巡检后自动批量翻译新增，不占用深度分析日额度'}</span>
        <button type="button" id="btn-translate-titles" ${!ai.model || ai.relayOnline === false || tr.running || trPending === 0 ? 'disabled' : ''}>${tr.running ? '翻译进行中…' : '立即翻译未译标题'}</button>
      </div>
      ${tr.lastError ? '<p class="error mt-8">' + esc(tr.lastError) + '</p>' : ''}
    </div>
    <h3 class="mt-16">近 7 天用量统计 · UTC</h3>
    ${
      history.length
        ? `<div class="table-scroll"><table class="usage-table"><thead><tr><th>日期</th><th class="num">请求</th><th class="num">总 Token</th><th class="num">输入 / 输出</th></tr></thead><tbody>${history
            .map(
              (h) =>
                `<tr><td>${esc(h.day)}</td><td class="num">${h.calls}</td><td class="num">${fmtNum(h.tokens)}</td><td class="num">${fmtNum(h.input)} / ${fmtNum(h.output)}</td></tr>`,
            )
            .join('')}</tbody></table></div>`
        : '<p>近 7 天暂无 AI 调用记录。</p>'
    }
    <h3 class="mt-16">最近调用明细</h3>
    ${
      recent.length
        ? `<div class="table-scroll"><table class="usage-table"><thead><tr><th>时间</th><th>文档</th><th class="num">Token</th></tr></thead><tbody>${recent
            .map(
              (r) =>
                `<tr><td>${date(r.created)}</td><td>${esc(r.kind === 'translate' ? (r.ref ? '标题翻译 · ' + r.ref : '批量标题翻译') : r.ref || (r.vid ? '#' + r.vid : '—'))}</td><td class="num">${fmtNum(r.tokens)}</td></tr>`,
            )
            .join('')}</tbody></table></div>`
        : '<p>暂无调用明细。</p>'
    }
  </div>`
}
function probeResultHtml() {
  if (!probeState) return ''
  if (probeState.loading) return '<div class="probe-box">正在发送真实模型与工具调用（read）探测请求，请稍候…</div>'
  if (!probeState.ok)
    return `<div class="probe-box fail"><b>连通性测试失败</b><p class="probe-line">${esc(probeState.error)}</p></div>`
  const u = probeState.usage || {}
  return `<div class="probe-box ok">
    <b>连通性测试通过 · ${esc(probeState.latencyMs)} ms</b>
    <p class="probe-line">模型：<code>${esc(probeState.model)}</code> · 协议：${esc(probeState.api)} · 工具调用（read）：${probeState.toolCallOk ? '已通过' : '未触发（模型直接回复）'}${u.total ? ' · 消耗 ' + fmtNum(u.total) + ' Tokens' : ''}</p>
    ${probeState.reply ? '<p class="probe-line">返回：' + esc(probeState.reply) + '</p>' : ''}
  </div>`
}
function readSettingsDraft() {
  const cfg = state.settings || {}
  const mode = settingsMode || cfg.mode || (cfg.relayAvailable ? 'relay' : 'direct')
  const rawMax = $('#cfg-max-tokens')?.value?.trim() ?? ''
  const rawCalls = $('#cfg-calls-per-day')?.value?.trim() ?? ''
  return {
    mode,
    api: $('#cfg-api')?.value || cfg.api || 'openai-responses',
    baseUrl: $('#cfg-base-url')?.value?.trim() ?? cfg.baseUrl ?? '',
    apiKey: $('#cfg-api-key')?.value?.trim() || '',
    clearApiKey: !!$('#cfg-clear-key')?.checked,
    model:
      mode === 'relay'
        ? cfg.relayModel || cfg.model || ''
        : $('#cfg-model')?.value?.trim() ?? cfg.model ?? '',
    reasoning: $('#cfg-reasoning')?.value ?? cfg.reasoning ?? '',
    maxTokens: rawMax === '' ? null : Number(rawMax),
    callsPerDay: rawCalls === '' ? null : Number(rawCalls),
    autoAnalyze: !!$('#cfg-auto-analyze')?.checked,
    autoTranslateTitles: !!$('#cfg-auto-translate')?.checked,
  }
}
function renderModelChips(selectedModel) {
  const el = $('#cfg-model-chips')
  if (!el) return
  const note = modelsNote ? '<p class="field-hint">' + esc(modelsNote) + '</p>' : ''
  if (!fetchedModels.length) {
    el.innerHTML = note
    return
  }
  el.innerHTML =
    note +
    '<div class="model-chips">' +
    fetchedModels
      .slice(0, 60)
      .map(
        (m) =>
          '<button type="button" class="' +
          (m === selectedModel ? 'active' : '') +
          '" data-pick-model="' +
          esc(m) +
          '">' +
          esc(m) +
          '</button>',
      )
      .join('') +
    '</div>'
}
function renderSettings(force = false) {
  const cfg = state.settings || {}
  const formActive = !force && $('#settings-form') && (settingsDirty || $('#settings-form').contains(document.activeElement))
  if (formActive) {
    const live = $('#settings-live')
    if (live) live.innerHTML = settingsUsageHtml()
    return
  }
  if (!settingsMode || force) settingsMode = cfg.mode || (cfg.relayAvailable ? 'relay' : 'direct')
  const mode = settingsMode
  const keyBadge =
    cfg.apiKeySource === 'saved'
      ? badge('已加密保存 ' + (cfg.apiKeyMask || ''), 'ok')
      : cfg.apiKeySource === 'env'
        ? badge('环境变量 ' + (cfg.apiKeyMask || ''), 'blue')
        : cfg.apiKeySource === 'unreadable'
          ? badge('密钥无法解密，请重新输入', 'red')
          : badge('未配置')
  const reasoningChoices = [
    ['', '默认（不额外指定）'],
    ['off', '关闭 (off)'],
    ['minimal', '极低 (minimal)'],
    ['low', '低 (low)'],
    ['medium', '中 (medium)'],
    ['high', '高 (high)'],
    ['xhigh', '极高 (xhigh)'],
  ]
  $('#other').innerHTML = `<div class="settings-grid">
    <form class="card" id="settings-form" autocomplete="off">
      <h3>AI 模型与接口设置</h3>
      ${
        cfg.relayAvailable
          ? `<div class="mode-switch">
        <button type="button" class="mode-option ${mode === 'relay' ? 'active' : ''}" data-cfg-mode="relay">
          <b>本机 Magpie 中继 ${cfg.relayOnline ? badge('在线', 'ok') : badge('离线', 'amber')}</b>
          <span>复用电脑 Magpie，密钥保留在本机，离线自动排队</span>
        </button>
        <button type="button" class="mode-option ${mode === 'direct' ? 'active' : ''}" data-cfg-mode="direct">
          <b>独立直连 API</b>
          <span>服务器直接调用外部 API，电脑关机也可全天候分析</span>
        </button>
      </div>`
          : ''
      }
      <div id="cfg-direct-fields" ${mode === 'relay' ? 'hidden' : ''}>
        <div class="field">
          <label for="cfg-base-url">API 地址 ${cfg.publicOnly ? badge('仅限公开 HTTPS', 'blue') : ''}</label>
          <input id="cfg-base-url" type="url" placeholder="https://api.openai.com/v1" value="${esc(cfg.baseUrl || '')}" />
          <p class="field-hint">填写兼容 OpenAI 的服务地址（通常以 /v1 结尾），支持保存前先获取模型或连通性测试。</p>
        </div>
        <div class="field">
          <label for="cfg-api-key">API Key ${keyBadge}</label>
          <input id="cfg-api-key" type="password" autocomplete="new-password" placeholder="${cfg.hasApiKey ? '留空则继续使用当前已保存密钥' : '输入 API Key（保存时 AES-256-GCM 加密）'}" />
          ${
            cfg.apiKeySource === 'saved' || cfg.apiKeySource === 'unreadable'
              ? '<label class="inline-check"><input type="checkbox" id="cfg-clear-key"> 清除已保存的自定义 API Key</label>'
              : ''
          }
        </div>
      </div>
      <div class="field">
        <label for="cfg-model">模型名称 ${mode === 'relay' ? badge('由本机桥接锁定') : ''}</label>
        ${
          mode === 'relay'
            ? `<input id="cfg-model" type="text" value="${esc(cfg.relayModel || cfg.model || '')}" readonly />
               <p class="field-hint">本机 Magpie 桥接脚本固定转发该模型；如需在线自由切换其他模型，请切换为「独立直连 API」。</p>`
            : `<div class="input-group">
                 <input id="cfg-model" type="text" list="cfg-model-datalist" placeholder="例如 gpt-5.4 / deepseek-reasoner" value="${esc(cfg.model || '')}" />
                 <button type="button" id="btn-fetch-models" ${settingsBusy ? 'disabled' : ''}>获取模型列表</button>
               </div>
               <datalist id="cfg-model-datalist">${fetchedModels.map((m) => '<option value="' + esc(m) + '"></option>').join('')}</datalist>
               <div id="cfg-model-chips"></div>`
        }
      </div>
      <div class="field-row">
        <div class="field">
          <label for="cfg-api">API 协议</label>
          <select id="cfg-api" ${mode === 'relay' ? 'disabled' : ''}>
            <option value="openai-responses" ${(mode === 'relay' ? 'openai-responses' : cfg.api) === 'openai-responses' ? 'selected' : ''}>OpenAI Responses (/v1/responses)</option>
            <option value="openai-completions" ${(mode === 'relay' ? 'openai-responses' : cfg.api) === 'openai-completions' ? 'selected' : ''}>Chat Completions (/v1/chat/completions)</option>
          </select>
        </div>
        <div class="field">
          <label for="cfg-reasoning">思考强度</label>
          <select id="cfg-reasoning">
            ${reasoningChoices.map(([v, label]) => '<option value="' + v + '" ' + ((cfg.reasoning || '') === v ? 'selected' : '') + '>' + label + '</option>').join('')}
          </select>
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="cfg-max-tokens">最大输出 Tokens</label>
          <input id="cfg-max-tokens" type="number" min="256" max="32768" step="1" placeholder="留空自动（4096 / 有附件 8192）" value="${cfg.maxTokens ?? ''}" />
        </div>
        <div class="field">
          <label for="cfg-calls-per-day">每日请求上限（UTC）</label>
          <input id="cfg-calls-per-day" type="number" min="0" max="10000" step="1" placeholder="留空无限制（0 为暂停）" value="${cfg.callsPerDay ?? ''}" />
        </div>
      </div>
      <label class="switch-row">
        <input type="checkbox" id="cfg-auto-analyze" ${cfg.autoAnalyze === false ? '' : 'checked'} />
        <span><b>新法规 / 情报自动进入分析队列</b><small>关闭后，每日巡检发现新变更时不再自动消耗额度，仅在详情页点击「分析本版」时执行。</small></span>
      </label>
      <label class="switch-row">
        <input type="checkbox" id="cfg-auto-translate" ${cfg.autoTranslateTitles === false ? '' : 'checked'} />
        <span><b>巡检后自动批量翻译外文标题</b><small>复用当前模型并注入法规/新闻/论文语境，译文持久化保存，不占用深度分析日额度。</small></span>
      </label>
      <div class="settings-actions">
        <button type="submit" class="primary" id="btn-save-settings" ${settingsBusy ? 'disabled' : ''}>保存并立即生效</button>
        <button type="button" id="btn-test-settings" ${settingsBusy ? 'disabled' : ''}>测试连通性</button>
        <button type="button" class="danger-link" id="btn-reset-settings" ${settingsBusy || !cfg.customized ? 'disabled' : ''}>恢复环境变量默认</button>
      </div>
      <div id="cfg-probe">${probeResultHtml()}</div>
    </form>
    <div id="settings-live">${settingsUsageHtml()}</div>
  </div>`
  renderModelChips($('#cfg-model')?.value || '')
  $('#settings-form').addEventListener('input', () => {
    settingsDirty = true
  })
  $('#settings-form').addEventListener('change', () => {
    settingsDirty = true
  })
  $('#settings-form').addEventListener('submit', async (ev) => {
    ev.preventDefault()
    if (settingsBusy) return
    settingsBusy = true
    $('#btn-save-settings').disabled = true
    try {
      const res = await api('settings', readSettingsDraft())
      state.settings = res.settings
      state.ai = res.ai
      settingsDirty = false
      settingsMode = res.settings.mode
      toast('设置已保存并立即生效')
      renderSettings(true)
      await refresh()
    } finally {
      settingsBusy = false
      if ($('#btn-save-settings')) $('#btn-save-settings').disabled = false
    }
  })
}
function renderSummary() {
  const box = $('#summary')
  if (box) box.hidden = true
}
function closeUserMenu() {
  const dd = $('#user-dropdown')
  const btn = $('#user-menu-btn')
  if (dd) dd.hidden = true
  if (btn) btn.setAttribute('aria-expanded', 'false')
}
function syncHeaderUser() {
  const u = workspace?.user || currentUser
  if (!u) return
  const roles = workspace?.roles || authMeta?.roles || []
  const roleObj = roles.find((r) => r.id === u.focusRole)
  const initials = (u.realName || u.username || 'U').trim().slice(0, 1).toUpperCase()
  if ($('#user-avatar')) $('#user-avatar').textContent = initials
  if ($('#user-display-name')) $('#user-display-name').textContent = u.realName || u.username
  if ($('#dd-realname')) $('#dd-realname').textContent = u.realName || u.username
  if ($('#dd-meta')) {
    $('#dd-meta').textContent = [
      '@' + u.username,
      u.department,
      u.systemRole === 'admin' ? '管理员' : roleObj?.label || '合规认证',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  if ($('#role-pill')) $('#role-pill').textContent = roleObj?.label || '合规认证'
  if ($('#admin-menu-section')) $('#admin-menu-section').hidden = !isAdmin
}
function syncNavBadges() {
  const unread = workspace?.unreadCount || 0
  const ub = $('#nav-unread-badge')
  if (ub) {
    ub.hidden = unread <= 0
    ub.textContent = unread > 99 ? '99+' : String(unread)
  }
  const urgent = (workspace?.deadlines || []).filter((d) => d.daysLeft <= 14).length
  const db = $('#nav-urgent-badge')
  if (db) {
    db.hidden = urgent <= 0
    db.textContent = urgent > 99 ? '99+' : String(urgent)
  }
}
function syncPageVisibility() {
  const isHome = HOME_PAGES.has(page)
  const isDesk = desk()
  const isAdminOps = ['feeds', 'explore', 'log', 'settings'].includes(page)
  document.querySelectorAll('nav button').forEach((v) => {
    const active = v.dataset.page === page
    v.classList.toggle('active', active)
    if (active && isMobile()) v.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
  })
  $('#home-view').hidden = !isHome
  $('#desk').hidden = !isDesk
  $('#other').hidden = isHome || isDesk
  $('#page-intro').hidden = isHome || page === 'users' || page === 'profile'
  if (!$('#page-intro').hidden) {
    const titlesMap = {
      docs: '法规库 · 全量检索与追踪',
      intel: '海外农机行业情报',
      explore: '来源发现',
      feeds: '信息源管理',
      log: '运行记录',
      settings: 'AI 系统设置',
    }
    const eyesMap = {
      docs: 'REGULATION LIBRARY · SEARCH · WATCH · COMPARE',
      intel: 'INDUSTRY INTELLIGENCE · POLICY · COMPETITORS',
      explore: 'ADMINISTRATION · DISCOVERY',
      feeds: 'ADMINISTRATION · DATA SOURCES',
      log: 'ADMINISTRATION · PATROL & JOBS',
      settings: 'ADMINISTRATION · AI MODEL CONFIG',
    }
    $('#heading').textContent = titlesMap[page] || 'T-Argus'
    if ($('#page-eyebrow')) $('#page-eyebrow').textContent = eyesMap[page] || ''
    if ($('#scan-inline')) $('#scan-inline').hidden = !(isAdmin && isAdminOps)
  }
  renderPatrolBar()
  renderDomainBar()
}
async function navigate(nextPage, opts = {}) {
  closeUserMenu()
  if (ADMIN_PAGES.has(nextPage) && !isAdmin) {
    toast('仅管理员可访问后台管理页面', 'info')
    nextPage = 'home'
  }
  saveViewState()
  page = nextPage
  if (page === 'settings') {
    settingsDirty = false
    settingsMode = state?.settings?.mode || ''
  }
  syncPageVisibility()
  if (HOME_PAGES.has(page)) {
    setMobileDetail(false, false)
    renderHomeOrDeadlines()
    window.scrollTo({ top: 0, behavior: 'instant' })
    return
  }
  if (desk()) {
    if (opts.resetDomain) viewState[page].domain = ''
    controls(!opts.jump && opts.filter === undefined && !opts.theme)
    if (opts.theme) {
      viewState[page].domain = ''
      $('#query').value = opts.theme
      $('#source').value = ''
      $('#scope').value = ''
      syncClearBtn()
      syncQuickChips()
      renderDomainBar()
      renderActiveFilters()
    }
    if (opts.filter !== undefined) {
      $('#scope').value = opts.filter
      $('#query').value = $('#source').value = ''
      handleScopeAutoSort()
      syncClearBtn()
      syncQuickChips()
      syncSortFlip()
      renderDomainBar()
      renderActiveFilters()
    }
    if (opts.jump) {
      viewState[page].domain = ''
      $('#query').value = ''
      $('#source').value = ''
      $('#scope').value = intelPage() ? 'all' : ''
      syncClearBtn()
      syncQuickChips()
      syncSortFlip()
      renderDomainBar()
      renderActiveFilters()
      pendingHistoryOpts = opts.historyOpts || null
      await choose(+opts.jump, false, opts.initialTab || null)
      if (isMobile()) {
        setMobileDetail(true, true)
      } else {
        $('#list .active')?.scrollIntoView({ block: 'nearest' })
        $('#detail').scrollIntoView({ block: 'nearest' })
      }
      return
    }
    setMobileDetail(false, false)
    const savedId = viewState[page].selected
    const docs = visible()
    const targetId = docs.some((d) => d.id === savedId) ? savedId : docs[0]?.id
    const sameShown = targetId && doc?.id === targetId
    selected = targetId
    viewState[page].selected = targetId
    saveViewState()
    list()
    if (!isMobile()) {
      if (targetId) await choose(targetId, !!sameShown)
      else {
        doc = null
        $('#detail').innerHTML = '<div class="empty-state"><p>暂无匹配记录</p></div>'
      }
    }
    $('#list').scrollTop = viewState[page].scroll || 0
    return
  }
  setMobileDetail(false, false)
  if (page === 'users') await loadAdminUsers(true)
  other(true)
}
async function openRegulation(vid, initialTab = null, historyOpts = null) {
  const targetDoc = state?.docs?.find((d) => d.id === +vid)
  const targetPage = targetDoc?.cluster ? 'intel' : 'docs'
  await navigate(targetPage, { jump: +vid, initialTab, historyOpts })
}
function schedulePoll() {
  clearTimeout(pollTimer)
  if (!currentUser) return
  const active = !!(state?.patrol?.active || state?.busy || state?.translation?.running)
  const delay = active ? 2000 : 8000
  pollTimer = setTimeout(async () => {
    if (!document.hidden && currentUser) {
      try {
        await refresh()
      } catch {}
    }
    schedulePoll()
  }, delay)
}
function syncClockTicker() {
  clearInterval(clockTimer)
  if (!currentUser) return
  const active = !!state?.patrol?.active
  clockTimer = setInterval(() => {
    if (document.hidden || !state) return
    if (state.patrol?.active) {
      const el = $('#patrol-elapsed')
      if (el) el.textContent = fmtDuration(Math.max(0, Date.now() - parseTs(state.patrol.active.startedAt)))
    } else {
      renderPatrolBar()
    }
  }, active ? 1000 : 30000)
}
async function refresh(forceWorkspace = false) {
  if (!currentUser) return
  if (forceWorkspace) {
    workspaceTag = null
    stateTag = null
  }
  const [wsRes, stRes] = await Promise.all([
    api('workspace', null, { etag: workspaceTag, fallback: workspace, returnMeta: true }),
    api('state', null, { etag: stateTag, fallback: state, returnMeta: true }),
  ])
  if (!currentUser) return
  workspaceTag = wsRes.etag
  stateTag = stRes.etag
  const nextWs = wsRes.data
  const next = stRes.data
  const wsChanged = nextWs !== workspace && JSON.stringify(nextWs) !== JSON.stringify(workspace)
  const stateChanged = next !== state && JSON.stringify(next) !== JSON.stringify(state)
  if (!wsChanged && !stateChanged) return

  const prevUserId = currentUser?.id
  const nextUser = nextWs?.user || next?.user || currentUser
  const userSwitched = Boolean(prevUserId && nextUser?.id && prevUserId !== nextUser.id)
  if (userSwitched) {
    doc = null
    selected = undefined
    reviewDirty = false
    reviewDraft = null
    settingsDirty = false
    adminUsersData = null
    pendingHistoryOpts = null
    historyCtrl.reset()
    if ($('#detail')) $('#detail').innerHTML = ''
    if ($('#other')) $('#other').innerHTML = ''
  }

  const prevTranslated = state?.translation?.translated
  const changed =
    isAdmin &&
    (JSON.stringify(next.jobs) !== JSON.stringify(state?.jobs) || next.ai?.relayOnline !== state?.ai?.relayOnline)
  const translationsChanged = prevTranslated !== undefined && next.translation?.translated !== prevTranslated
  const previous = state?.docs?.find((d) => d.id === selected)
  const updated = next.docs?.find((d) => d.id === selected)
  const tracked =
    updated &&
    (previous?.day !== updated.day ||
      previous?.checked !== updated.checked ||
      previous?.trackingStatus !== updated.trackingStatus ||
      previous?.watched !== updated.watched ||
      previous?.reviewed !== updated.reviewed ||
      previous?.memo !== updated.memo)
  const metaChanged =
    updated &&
    (previous?.bases !== updated.bases ||
      previous?.titleZh !== updated.titleZh ||
      previous?.watched !== updated.watched ||
      previous?.reviewed !== updated.reviewed ||
      previous?.memo !== updated.memo ||
      JSON.stringify(previous?.domains || []) !== JSON.stringify(updated.domains || []))
  const first = !state || userSwitched
  const nextActive = !!next.patrol?.active
  const nextLast = next.patrol?.last

  workspace = nextWs
  state = next
  currentUser = nextUser
  isAdmin = !!next.isAdmin
  if (userSwitched && ADMIN_PAGES.has(page) && !isAdmin) page = 'home'

  syncHeaderUser()
  syncNavBadges()

  if (first) {
    lastPatrolNoticeId = nextLast?.id || 0
    if (desk()) controls(false)
    syncPageVisibility()
  }
  if (isAdmin && wasPatrolActive && !nextActive && nextLast && nextLast.id !== lastPatrolNoticeId) {
    lastPatrolNoticeId = nextLast.id
    patrolFindingsOpen = true
    patrolShowAll = false
    const t = nextLast.totals || {}
    const msg =
      t.totalSaved > 0
        ? `巡检完成：${summarizeTotals(t)}${t.failed ? '（异常 ' + t.failed + ' 源）' : ''}`
        : t.failed > 0
          ? `巡检结束，但有 ${t.failed} 个来源采集异常`
          : nextLast.status === 'skipped'
            ? '巡检结束：相关来源均已跳过，未执行实际抓取'
            : '巡检完成：暂无新增法规或情报变更'
    toast(msg, t.failed > 0 ? 'error' : nextLast.status === 'skipped' ? 'info' : 'ok')
  } else if (isAdmin && !first && nextLast && nextLast.id > lastPatrolNoticeId && !nextActive) {
    lastPatrolNoticeId = nextLast.id
    patrolFindingsOpen = true
    patrolShowAll = false
  }
  wasPatrolActive = nextActive

  const { busy, ai } = state
  const active = state.patrol?.active
  const scanLabel = active
    ? `巡检中 ${active.completed}/${active.total}…`
    : busy
      ? busy + ' 采集中…'
      : '↻ 立即全量巡检'
  if ($('#scan')) {
    $('#scan').disabled = !!(busy || active)
    $('#scan').textContent = scanLabel
  }
  if ($('#scan-inline')) {
    $('#scan-inline').disabled = !!(busy || active)
    $('#scan-inline').textContent = scanLabel
  }
  renderPatrolBar()

  if (isAdmin && ai) {
    const relay =
      ai.relayOnline === undefined
        ? ai.mode === 'direct' && ai.model
          ? '独立 API · '
          : ''
        : ai.relayOnline
          ? 'Magpie 在线 · '
          : 'Magpie 离线 · '
    const tr = state.translation || {}
    const trNote = tr.running
      ? ' · 标题翻译中 ' + fmtNum(tr.translated || 0) + '/' + fmtNum(tr.total || 0)
      : tr.pending > 0 && ai.model
        ? ' · 待译标题 ' + fmtNum(tr.pending)
        : ''
    const limitLabel = ai.limit == null ? '不限' : ai.limit
    $('#model').textContent = ai.model
      ? relay + '模型 ' + ai.model + ' · 今日 ' + ai.calls + '/' + limitLabel + trNote
      : 'AI 未配置'
  } else if ($('#model')) {
    $('#model').textContent = '合规认证工作台'
  }

  renderSummary()
  if (HOME_PAGES.has(page)) {
    renderHomeOrDeadlines()
  } else if (desk()) {
    filter()
    if ((changed || tracked || metaChanged) && selected && selected === doc?.id) {
      const seq = request
      const current = await api('version/' + selected)
      if (seq !== request) return
      doc = current
      if (tab === 'impact' || metaChanged) render(true)
      else if (tracked && $('.tracking')) {
        const open = $('.tracking details')?.open
        $('.tracking').outerHTML = fileLinks(doc)
        if (open) $('.tracking details')?.setAttribute('open', '')
      }
    } else if (translationsChanged && selected && selected === doc?.id && tab === 'impact') {
      render(true)
    }
  } else {
    other()
  }
  syncClockTicker()
}
function handleScopeAutoSort() {
  if (!desk() || intelPage()) return
  const vs = viewState[page]
  if ($('#scope').value === 'due') {
    if ($('#sort').value === DEFAULT_SORT.docs) {
      $('#sort').value = 'due_asc'
      vs.sort = 'due_asc'
      vs.autoDueSort = true
    }
  } else if (vs.autoDueSort) {
    $('#sort').value = DEFAULT_SORT.docs
    vs.sort = DEFAULT_SORT.docs
    vs.autoDueSort = false
  }
}
$('#query').oninput = $('#source').onchange = () => {
  filter()
  renderSummary()
}
$('#scope').onchange = () => {
  handleScopeAutoSort()
  filter()
  renderSummary()
}
$('#sort').onchange = () => {
  if (desk()) {
    viewState[page].sort = $('#sort').value
    viewState[page].autoDueSort = false
    setSavedSort(page, $('#sort').value)
  }
  filter()
  $('#list').scrollTop = 0
}
window.addEventListener('popstate', () => {
  if (mobileDetailOpen && isMobile()) setMobileDetail(false, false)
})
window.addEventListener('resize', () => {
  if (!isMobile()) {
    if (mobileDetailOpen) {
      mobileDetailOpen = false
      $('#desk')?.classList.remove('mobile-detail-open')
    }
    if (desk() && selected && doc?.id !== selected) choose(selected)
  }
})
document.addEventListener('click', async (e) => {
  const openDocTarget = e.target.closest('[data-open-doc]')
  if (openDocTarget && !e.target.closest('button')) {
    await openRegulation(+openDocTarget.dataset.openDoc)
    return
  }
  const b = e.target.closest('button')
  if (!b) {
    if (!e.target.closest('.user-menu-wrap')) closeUserMenu()
    return
  }
  const a = b.dataset
  if (b.id === 'user-menu-btn') {
    const dd = $('#user-dropdown')
    if (!dd) return
    const nextOpen = dd.hidden
    dd.hidden = !nextOpen
    b.setAttribute('aria-expanded', String(nextOpen))
    return
  }
  if (!b.closest('.user-menu-wrap')) closeUserMenu()
  if (b.id === 'btn-logout') {
    closeUserMenu()
    try {
      await api('auth/logout', {})
    } catch (err) {
      toast(err?.message || '退出登录失败，请检查网络连接后重试', 'error')
      return
    }
    handleAuthExpired(false, true)
    toast('已安全退出登录', 'info')
    return
  }
  if (b.id === 'onboard-skip') {
    await api('profile', { onboardingDone: true })
    await refresh(true)
    toast('已跳过引导，随时可在个人偏好中修改关注范围', 'info')
    return
  }
  if (b.id === 'onboard-save') {
    b.disabled = true
    try {
      const domains = [...document.querySelectorAll('input[name="ob-domain"]:checked')].map((i) => i.value)
      const sources = [...document.querySelectorAll('input[name="ob-source"]:checked')].map((i) => i.value)
      const items = [...document.querySelectorAll('input[name="ob-watch"]:checked')].map((i) => ({
        source: i.dataset.source,
        subjectKey: i.dataset.subject,
      }))
      await api('profile', { domains, sources, onboardingDone: true })
      if (items.length) await api('watchlist', { items })
      await refresh(true)
      toast(items.length ? `已保存关注范围并追踪 ${items.length} 项核心法规` : '已保存你的关注偏好', 'ok')
    } finally {
      if (b.isConnected) b.disabled = false
    }
    return
  }
  if (a.homeTab) {
    uiState.homeTab = a.homeTab
    renderHomeOrDeadlines()
    return
  }
  if (b.id === 'btn-toggle-more-other') {
    uiState.homeShowAllOther = !uiState.homeShowAllOther
    renderHomeOrDeadlines()
    return
  }
  if (a.dlFilter) {
    uiState.deadlineFilter = a.dlFilter
    renderHomeOrDeadlines()
    return
  }
  if (a.navPage) {
    await navigate(a.navPage)
    return
  }
  if (a.openDoc) {
    await openRegulation(+a.openDoc)
    return
  }
  if (a.openHistory) {
    const historyOpts =
      a.openHistorySource && a.openHistoryKey
        ? { source: a.openHistorySource, subjectKey: a.openHistoryKey }
        : null
    await openRegulation(+a.openHistory, 'history', historyOpts)
    return
  }
  if (a.openChange) {
    const eventKey = a.eventKey
    if (eventKey) {
      api('inbox/read', { eventKey, read: true })
        .then(() => refresh(true))
        .catch(() => {})
    }
    const historyOpts =
      a.openHistorySource && a.openHistoryKey
        ? {
            source: a.openHistorySource,
            subjectKey: a.openHistoryKey,
            ...(a.openEvFrom && a.openEvTo
              ? { autoDiff: { evidenceFrom: a.openEvFrom, evidenceTo: a.openEvTo } }
              : {}),
          }
        : a.openEvFrom && a.openEvTo
          ? { autoDiff: { evidenceFrom: a.openEvFrom, evidenceTo: a.openEvTo } }
          : null
    await openRegulation(+a.openChange, a.openTab || 'diff', historyOpts)
    return
  }
  if (a.toggleRead) {
    const read = a.readNext !== '0'
    await api('inbox/read', { eventKey: a.toggleRead, read })
    await refresh(true)
    toast(read ? '已标为已读' : '已重新标为未读', 'ok')
    return
  }
  if (b.id === 'btn-mark-all-read') {
    await api('inbox/read', { all: true })
    await refresh(true)
    toast('所有追踪变化已标为已读', 'ok')
    return
  }
  if (a.watchVid) {
    b.disabled = true
    try {
      await api('watchlist', { vid: +a.watchVid })
      await refresh(true)
      toast('已加入我的重点追踪清单', 'ok')
    } finally {
      if (b.isConnected) b.disabled = false
    }
    return
  }
  if (a.watchSource && a.watchKey) {
    b.disabled = true
    try {
      await api('watchlist', { source: a.watchSource, subjectKey: a.watchKey })
      await refresh(true)
      toast('已加入重点追踪：' + a.watchKey, 'ok')
    } finally {
      if (b.isConnected) b.disabled = false
    }
    return
  }
  if (a.unwatchSource && a.unwatchKey) {
    await api('watchlist/remove', { source: a.unwatchSource, subjectKey: a.unwatchKey })
    await refresh(true)
    toast('已取消追踪：' + a.unwatchKey, 'info')
    return
  }
  if (a.detailWatch && doc) {
    b.disabled = true
    try {
      if (doc.watched) {
        const res = await api('watchlist/remove', { vid: doc.id })
        if (res.removed > 0) {
          const removedKeys = (res.removedSubjects || []).map((s) => s.subjectKey).join('、')
          toast(removedKeys ? '已取消追踪：' + removedKeys : '已取消追踪此法规', 'info')
        } else {
          toast('未找到对应的追踪订阅', 'info')
        }
      } else {
        await api('watchlist', { vid: doc.id })
        toast('已加入我的重点追踪清单', 'ok')
      }
      await refresh(true)
      if (doc?.id) await choose(doc.id, true)
    } finally {
      if (b.isConnected) b.disabled = false
    }
    return
  }
  if (b.id === 'btn-toggle-registration') {
    const open = a.regOpen === '1'
    await api('admin/registration', { registrationOpen: open })
    await loadAdminUsers(true)
    other(true)
    toast(open ? '已开放邀请码自助注册' : '已暂停自助注册', 'ok')
    return
  }
  if (b.id === 'btn-reset-invite') {
    await api('admin/registration', { resetInviteCode: true })
    await loadAdminUsers(true)
    other(true)
    toast('已恢复默认邀请码（初始环境变量密码）', 'ok')
    return
  }
  if (a.adminToggleUid) {
    const active = a.adminActive === '1'
    await api('admin/users', { id: +a.adminToggleUid, active })
    await loadAdminUsers(true)
    other(true)
    toast(active ? '已重新启用该账号' : '已停用该账号并撤销其会话', 'ok')
    return
  }
  if (b.id === 'clear-query') {
    $('#query').value = ''
    filter()
    renderSummary()
    $('#query').focus()
    return
  }
  if (b.id === 'sort-flip') {
    const mode = currentSort()
    if (mode === 'date_desc' || mode === 'date_asc') {
      const next = mode === 'date_desc' ? 'date_asc' : 'date_desc'
      $('#sort').value = next
      if (desk()) {
        viewState[page].sort = next
        viewState[page].autoDueSort = false
        setSavedSort(page, next)
      }
      filter()
      $('#list').scrollTop = 0
    }
    return
  }
  if (a.resetFilters) {
    $('#query').value = ''
    $('#source').value = ''
    $('#scope').value = ''
    if (desk()) {
      viewState[page].domain = ''
      viewState[page].autoDueSort = false
      const def = DEFAULT_SORT[page]
      $('#sort').value = def
      viewState[page].sort = def
      setSavedSort(page, def)
    }
    filter()
    renderSummary()
    return
  }
  if (a.clearFilter) {
    if (a.clearFilter === 'domain' && desk()) viewState[page].domain = ''
    if (a.clearFilter === 'source') $('#source').value = ''
    if (a.clearFilter === 'scope') {
      $('#scope').value = ''
      handleScopeAutoSort()
    }
    if (a.clearFilter === 'sort' && desk()) {
      const def = DEFAULT_SORT[page]
      $('#sort').value = def
      viewState[page].sort = def
      viewState[page].autoDueSort = false
      setSavedSort(page, def)
    }
    if (a.clearFilter === 'query') $('#query').value = ''
    filter()
    renderSummary()
    return
  }
  if (a.domainPick !== undefined) {
    if (desk()) {
      viewState[page].domain = a.domainPick
      if (isMobile() && mobileDetailOpen) {
        if (history.state?.argusMobileDetail) history.back()
        else setMobileDetail(false, false)
      }
      filter()
      renderSummary()
    }
    return
  }
  if (a.feedsFilter) {
    feedsFilter = a.feedsFilter
    other(true)
    return
  }
  if (a.summaryDomain) {
    const nextPage = a.targetPage || (desk() ? page : 'docs')
    if (page !== nextPage) {
      saveViewState()
      page = nextPage
      document.querySelectorAll('nav button').forEach((v) => v.classList.toggle('active', v.dataset.page === page))
      $('#heading').textContent = page === 'intel' ? '海外农机行业情报' : '海外农机法规追踪'
      $('#desk').hidden = false
      $('#other').hidden = true
      controls(true)
    }
    viewState[page].domain = viewState[page].domain === a.summaryDomain ? '' : a.summaryDomain
    if (isMobile() && mobileDetailOpen) {
      if (history.state?.argusMobileDetail) history.back()
      else setMobileDetail(false, false)
    }
    filter()
    renderSummary()
    return
  }
  if (a.quickScope !== undefined) {
    $('#scope').value = a.quickScope
    handleScopeAutoSort()
    filter()
    renderSummary()
    return
  }
  if (a.mobileBack) {
    if (history.state?.argusMobileDetail) history.back()
    else setMobileDetail(false, false)
    return
  }
  if (a.mobileNav) {
    await choose(+a.mobileNav)
    window.scrollTo({ top: 0, behavior: 'instant' })
    return
  }
  if (a.patrolToggle) {
    const last = state?.patrol?.last
    const currentlyOpen =
      patrolFindingsOpen !== null ? patrolFindingsOpen : last && last.id !== getDismissedPatrolId()
    patrolFindingsOpen = !currentlyOpen
    renderPatrolBar()
    return
  }
  if (a.patrolDismiss) {
    setDismissedPatrolId(+a.patrolDismiss)
    patrolFindingsOpen = false
    renderPatrolBar()
    return
  }
  if (a.patrolMore) {
    patrolShowAll = !patrolShowAll
    renderPatrolBar()
    return
  }
  if (a.returnTab) {
    attachment = null
    tab = a.returnTab
    returnTab = null
    render()
    return
  }
  if (a.domain) {
    await act({ type: 'decide', host: a.domain, decision: a.flag })
    toast(a.flag === 'follow' ? '已关注 ' + a.domain : a.flag === 'ignore' ? '已忽略 ' + a.domain : '已恢复 ' + a.domain, 'ok')
    return
  }
  if (a.evidence) a.jump = a.evidence
  if (a.theme) a.page = 'intel'
  if (a.page || a.jump) {
    const targetDoc = a.jump ? state?.docs?.find((d) => d.id === +a.jump) : null
    if (a.jump && !targetDoc) {
      toast('未找到该记录，可能已被清理或尚未加载', 'error')
      return
    }
    const targetPage = a.jump ? (targetDoc?.cluster ? 'intel' : 'docs') : a.page
    await navigate(targetPage, {
      jump: a.jump ? +a.jump : null,
      theme: a.theme,
      filter: a.filter,
      resetDomain: !!a.resetDomain,
    })
    return
  }
  if (a.id) {
    await choose(+a.id)
    if (isMobile()) setMobileDetail(true, true)
    return
  }
  if (a.tab) {
    ++request
    attachment = null
    returnTab = null
    tab = a.tab
    render()
    return
  }
  if (a.file) {
    const seq = ++request
    const file = await api('evidence/' + a.file)
    if (seq !== request || file.vid !== selected) return
    if (tab !== 'original') returnTab = tab
    attachment = file
    tab = 'original'
    render()
    if (!a.line) $('#panel').scrollIntoView({ block: 'nearest' })
  }
  if (a.line && !a.file) {
    if (tab !== 'original') returnTab = tab
    if (a.old === '1') await choose(doc.prev)
    attachment = null
    tab = 'original'
    render()
  }
  if (a.line) {
    const line = $('#l' + a.line)
    if (line) {
      line.classList.add('focus')
      line.scrollIntoView({ block: 'center' })
    }
    return
  }
  if (b.id === 'scan' || b.id === 'scan-inline' || a.scan) {
    closeUserMenu()
    const target = a.scan || 'all'
    await act({ type: 'scan', source: target })
    schedulePoll()
    toast(target === 'all' ? '已开始全量巡检' : '已开始采集 ' + target, 'ok')
    return
  }
  if (a.toggle) {
    const feed = state.feeds.find((f) => f.source === a.toggle)
    const nextEnabled = !feed.enabled
    await act({ type: 'toggle', source: a.toggle, enabled: nextEnabled })
    toast((nextEnabled ? '已启用 ' : '已暂停 ') + (feed.name || a.toggle), 'ok')
    return
  }
  if (a.retry) {
    await act({ type: 'retry', id: +a.retry })
    toast('已重新加入通知队列', 'ok')
    return
  }
  if (b.id === 'track') {
    const id = doc?.id
    if (!id) return
    await act({ type: 'track', id })
    toast('正在核对官方文件', 'ok')
    return
  }
  if (b.id === 'ai') {
    const id = doc?.id
    if (!id) return
    await act({ type: 'analyze', id })
    toast('已加入 AI 分析队列', 'ok')
    return
  }
  if (b.id === 'translate-title') {
    const id = doc?.id
    if (!id) return
    b.disabled = true
    const origLabel = b.textContent
    b.textContent = '翻译中…'
    try {
      const res = await api('action', { type: 'translate-title', id })
      await refresh()
      if (doc?.id === id) await choose(id, true)
      toast(res.skipped ? '当前标题无需翻译' : '标题已翻译并持久化保存', 'ok')
    } finally {
      if (b.isConnected) {
        b.disabled = false
        b.textContent = origLabel
      }
    }
    return
  }
  if (b.id === 'btn-translate-titles') {
    b.disabled = true
    try {
      await act({ type: 'translate-titles' })
      schedulePoll()
      toast('已开始后台批量翻译未译标题', 'ok')
    } finally {
      if (b.isConnected && !state?.translation?.running) b.disabled = false
    }
    return
  }
  if (a.cfgMode) {
    if (a.cfgMode === settingsMode) return
    const prevMode = settingsMode
    const draft = readSettingsDraft()
    settingsMode = a.cfgMode
    settingsDirty = true
    renderSettings(true)
    if ($('#cfg-reasoning')) $('#cfg-reasoning').value = draft.reasoning
    if ($('#cfg-max-tokens')) $('#cfg-max-tokens').value = draft.maxTokens ?? ''
    if ($('#cfg-calls-per-day')) $('#cfg-calls-per-day').value = draft.callsPerDay ?? ''
    if ($('#cfg-auto-analyze')) $('#cfg-auto-analyze').checked = draft.autoAnalyze
    if ($('#cfg-auto-translate')) $('#cfg-auto-translate').checked = draft.autoTranslateTitles
    if (a.cfgMode === 'direct' && prevMode === 'direct') {
      if ($('#cfg-base-url') && draft.baseUrl) $('#cfg-base-url').value = draft.baseUrl
      if ($('#cfg-api') && draft.api) $('#cfg-api').value = draft.api
    }
    return
  }
  if (a.pickModel) {
    if ($('#cfg-model')) {
      $('#cfg-model').value = a.pickModel
      settingsDirty = true
      renderModelChips(a.pickModel)
    }
    return
  }
  if (b.id === 'btn-fetch-models') {
    if (settingsBusy) return
    settingsBusy = true
    b.disabled = true
    b.textContent = '获取中…'
    try {
      const res = await api('settings/models', readSettingsDraft())
      fetchedModels = res.models || []
      modelsNote =
        res.note ||
        (fetchedModels.length ? '已获取 ' + fetchedModels.length + ' 个可用模型，点击即可填入' : '接口未返回模型列表，请手动填写')
      const dl = $('#cfg-model-datalist')
      if (dl) dl.innerHTML = fetchedModels.map((m) => '<option value="' + esc(m) + '"></option>').join('')
      renderModelChips($('#cfg-model')?.value || '')
      toast(fetchedModels.length ? '已获取 ' + fetchedModels.length + ' 个模型' : '未返回模型列表', 'ok')
    } finally {
      settingsBusy = false
      b.disabled = false
      b.textContent = '获取模型列表'
    }
    return
  }
  if (b.id === 'btn-test-settings') {
    if (settingsBusy) return
    settingsBusy = true
    b.disabled = true
    b.textContent = '测试中…'
    probeState = { loading: true }
    if ($('#cfg-probe')) $('#cfg-probe').innerHTML = probeResultHtml()
    try {
      const res = await api('settings/test', readSettingsDraft())
      probeState = { ...res, ok: true }
      toast('连通性测试通过', 'ok')
    } catch (err) {
      probeState = { ok: false, error: err?.message || '连接测试失败' }
      toast(probeState.error, 'error')
    } finally {
      settingsBusy = false
      b.disabled = false
      b.textContent = '测试连通性'
      if ($('#cfg-probe')) $('#cfg-probe').innerHTML = probeResultHtml()
    }
    return
  }
  if (b.id === 'btn-reset-settings') {
    if (settingsBusy) return
    if (!window.confirm('确认恢复环境变量默认设置？已保存的自定义 API 地址、模型和密钥将被清除。')) return
    settingsBusy = true
    b.disabled = true
    try {
      const res = await api('settings/reset', {})
      state.settings = res.settings
      state.ai = res.ai
      settingsDirty = false
      settingsMode = res.settings.mode
      probeState = null
      fetchedModels = []
      modelsNote = ''
      toast('已恢复环境变量默认设置', 'ok')
      renderSettings(true)
      await refresh()
    } finally {
      settingsBusy = false
      if (b.isConnected) b.disabled = false
    }
    return
  }
  if (b.id === 'save') {
    const id = doc?.id
    if (!id) return
    await act({ type: 'review', id, enabled: $('#reviewed').checked, memo: $('#memo').value })
    reviewDirty = false
    reviewDraft = null
    if (doc?.id === id) await choose(id, true)
    toast('复核记录已保存', 'ok')
  }
})
document.addEventListener('change', async (e) => {
  if (e.target.id === 'version') {
    choose(+e.target.value, true)
    return
  }
  if (e.target.id === 'dl-source-select') {
    uiState.deadlineSource = e.target.value
    renderHomeOrDeadlines()
    return
  }
  if (e.target.dataset?.adminRoleUid) {
    await api('admin/users', { id: +e.target.dataset.adminRoleUid, focusRole: e.target.value })
    await loadAdminUsers(true)
    toast('已更新成员岗位方向', 'ok')
  }
})
document.addEventListener('submit', async (e) => {
  if (e.target.id === 'invite-rotate-form') {
    e.preventDefault()
    const input = $('#new-invite-code')
    const code = input?.value.trim() || ''
    if (code.length < 8) return toast('新邀请码长度需至少 8 位', 'error')
    await api('admin/registration', { newInviteCode: code })
    if (input) input.value = ''
    await loadAdminUsers(true)
    other(true)
    toast('团队注册邀请码已更新', 'ok')
    return
  }
  if (e.target.id === 'profile-form') {
    e.preventDefault()
    const realName = $('#prof-realname')?.value.trim() || ''
    const department = $('#prof-dept')?.value.trim() || ''
    const domains = [...document.querySelectorAll('input[name="prof-domain"]:checked')].map((i) => i.value)
    const sources = [...document.querySelectorAll('input[name="prof-source"]:checked')].map((i) => i.value)
    const pickedRole = document.querySelector('input[name="prof-role"]:checked')
    const payload = { realName, department, domains, sources, onboardingDone: true }
    if (pickedRole && !pickedRole.disabled) payload.focusRole = pickedRole.value
    const updated = await api('profile', payload)
    currentUser = updated
    await refresh(true)
    other(true)
    toast('个人偏好设置已保存', 'ok')
    return
  }
  if (e.target.id === 'password-form') {
    e.preventDefault()
    const currentPassword = $('#pw-current')?.value || ''
    const newPassword = $('#pw-new')?.value || ''
    const confirmPassword = $('#pw-confirm')?.value || ''
    if (newPassword.length < 8) return toast('新密码长度需至少 8 位', 'error')
    if (newPassword !== confirmPassword) return toast('两次输入的新密码不一致', 'error')
    await api('auth/password', { currentPassword, newPassword })
    if ($('#pw-current')) $('#pw-current').value = ''
    if ($('#pw-new')) $('#pw-new').value = ''
    if ($('#pw-confirm')) $('#pw-confirm').value = ''
    toast('登录密码已更新', 'ok')
  }
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeUserMenu()
  if (!desk() || e.ctrlKey || e.metaKey || e.altKey) return
  const tag = document.activeElement?.tagName
  const editing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)
  if (e.key === '/' && !editing) {
    e.preventDefault()
    $('#query')?.focus()
    $('#query')?.select()
    return
  }
  if (e.key === 'Escape') {
    if (document.activeElement === $('#query') && $('#query').value) {
      $('#query').value = ''
      filter()
      renderSummary()
      return
    }
    if (mobileDetailOpen && isMobile()) {
      if (history.state?.argusMobileDetail) history.back()
      else setMobileDetail(false, false)
    }
    return
  }
  if (editing) return
  if (['ArrowDown', 'ArrowUp', 'j', 'k'].includes(e.key)) {
    const docs = visible()
    if (!docs.length) return
    const idx = docs.findIndex((d) => d.id === selected)
    const step = e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1
    const nextIdx = idx < 0 ? 0 : Math.max(0, Math.min(docs.length - 1, idx + step))
    if (docs[nextIdx] && docs[nextIdx].id !== selected) {
      if (reviewDirty) {
        e.preventDefault()
        toast('复核记录有未保存修改，请先保存后再切换条目', 'info')
        return
      }
      e.preventDefault()
      choose(docs[nextIdx].id)
      $('#list .active')?.scrollIntoView({ block: 'nearest' })
    }
  }
})
function showAuthView(meta) {
  clearTimeout(pollTimer)
  clearInterval(clockTimer)
  currentUser = null
  isAdmin = false
  state = null
  workspace = null
  stateTag = null
  workspaceTag = null
  adminUsersData = null
  doc = null
  selected = undefined
  attachment = null
  reviewDirty = false
  reviewDraft = null
  settingsDirty = false
  settingsMode = ''
  fetchedModels = []
  modelsNote = ''
  probeState = null
  pendingHistoryOpts = null
  otherFingerprint = ''
  historyCtrl.reset()
  for (const sel of ['#home-view', '#other', '#detail', '#list', '#patrol-bar']) {
    if ($(sel)) $(sel).innerHTML = ''
  }
  if ($('#query')) $('#query').value = ''
  if ($('#boot-loading')) $('#boot-loading').hidden = true
  $('#app-shell').hidden = true
  $('#auth-shell').hidden = false
  renderAuthShell($('#auth-shell'), {
    roles: meta?.roles || [],
    registrationOpen: meta?.registrationOpen !== false,
    api,
    onSuccess: async (user, isNewUser = false) => {
      currentUser = user
      isAdmin = user.systemRole === 'admin'
      page = 'home'
      uiState.homeTab = 'unread'
      $('#auth-shell').hidden = true
      $('#app-shell').hidden = false
      syncHeaderUser()
      syncPageVisibility()
      await refresh(true)
      schedulePoll()
      toast(isNewUser ? `欢迎加入，${user.realName}！可先用 10 秒选定你的关注法规` : `欢迎回来，${user.realName}`, 'ok')
    },
  })
}
function handleAuthExpired(showToast = true, forceLogout = false) {
  api('auth/me', null, { allowUnauthorized: true })
    .then((meta) => {
      authMeta = meta
      if (forceLogout || !meta.authenticated) {
        showAuthView(meta)
        if (showToast) toast('登录状态已失效，请重新登录', 'info')
      }
    })
    .catch(() => {
      if (forceLogout) showAuthView(authMeta || { roles: [], registrationOpen: true })
    })
}
async function bootstrap() {
  try {
    authMeta = await api('auth/me', null, { allowUnauthorized: true })
  } catch {
    if ($('#boot-loading')) $('#boot-loading').innerHTML = '<p>无法连接到 T-Argus 服务，请刷新重试。</p>'
    return
  }
  if ($('#boot-loading')) $('#boot-loading').hidden = true
  if (!authMeta.authenticated || !authMeta.user) {
    showAuthView(authMeta)
    return
  }
  currentUser = authMeta.user
  isAdmin = currentUser.systemRole === 'admin'
  page = 'home'
  $('#auth-shell').hidden = true
  $('#app-shell').hidden = false
  syncHeaderUser()
  syncPageVisibility()
  await refresh(true)
  schedulePoll()
}
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || '请求失败', 'error'))
await bootstrap()

const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

const DOMAIN_OPTIONS = [
  { id: 'tractor', label: '拖拉机' },
  { id: 'harvester', label: '收获机' },
  { id: 'implement', label: '农机具' },
]

const SOURCE_OPTIONS = [
  { id: 'EU', label: '欧盟 EU' },
  { id: 'EAEU', label: '欧亚 EAEU' },
  { id: 'WTO', label: 'WTO 通报' },
  { id: 'OECD', label: 'OECD' },
  { id: 'ISO', label: 'ISO 标准' },
  { id: 'SC19', label: 'ISO SC 19 农业电子' },
]

const CHANGE_CLS = {
  version_change: 'is-change',
  linked_act: 'is-act',
  attachment_revision: 'is-file',
  proposal: 'is-proposal',
  new_version: 'is-new',
}

function urgencyLabel(u, daysLeft) {
  if (u === 'overdue' || daysLeft < 0) return { text: '已到期 · 待核实', cls: 'is-red' }
  if (daysLeft === 0) return { text: '今天到期', cls: 'is-red' }
  if (u === 'urgent') return { text: `剩 ${daysLeft} 天`, cls: 'is-red' }
  if (u === 'soon') return { text: `剩 ${daysLeft} 天`, cls: 'is-amber' }
  if (u === 'upcoming') return { text: `剩 ${daysLeft} 天`, cls: 'is-blue' }
  return { text: `剩 ${daysLeft} 天`, cls: 'is-muted' }
}

function domainPills(domains = []) {
  const map = { tractor: '拖拉机', harvester: '收获机', implement: '农机具' }
  return domains
    .filter((d) => map[d])
    .map((d) => `<span class="mini-domain is-${d}">${map[d]}</span>`)
    .join('')
}

function renderOnboardingCard(workspace) {
  const { user, recommendedSubjects = [] } = workspace
  if (user.onboardingDone) return ''
  const selDomains = new Set(user.domains?.length ? user.domains : DOMAIN_OPTIONS.map((d) => d.id))
  const selSources = new Set(user.sources?.length ? user.sources : SOURCE_OPTIONS.map((s) => s.id))
  return `
    <section class="onboard-card" id="onboard-card" aria-label="快速配置关注范围">
      <div class="onboard-head">
        <div>
          <span class="onboard-kicker">首次使用引导 · 约 10 秒</span>
          <h2>定制你的合规追踪雷达</h2>
          <p>告诉我们你负责的农机装备、目标体系，并一键勾出首批要重点盯防的法规，首页将只推送对你真正重要的动态。</p>
        </div>
        <button type="button" class="ghost-btn" id="onboard-skip">稍后设置</button>
      </div>
      <div class="onboard-grid">
        <div class="onboard-block">
          <h3>1. 重点装备</h3>
          <div class="check-pills">
            ${DOMAIN_OPTIONS.map(
              (d) =>
                `<label class="check-pill"><input type="checkbox" name="ob-domain" value="${d.id}" ${selDomains.has(d.id) ? 'checked' : ''} /><span>${d.label}</span></label>`,
            ).join('')}
          </div>
        </div>
        <div class="onboard-block">
          <h3>2. 目标法规体系</h3>
          <div class="check-pills">
            ${SOURCE_OPTIONS.map(
              (s) =>
                `<label class="check-pill"><input type="checkbox" name="ob-source" value="${s.id}" ${selSources.has(s.id) ? 'checked' : ''} /><span>${s.label}</span></label>`,
            ).join('')}
          </div>
        </div>
      </div>
      ${
        recommendedSubjects.length
          ? `<div class="onboard-block">
              <h3>3. 勾选首批重点追踪的法规（可随时增删）</h3>
              <div class="onboard-subjects">
                ${recommendedSubjects
                  .map(
                    (s, i) => `
                  <label class="subject-pick ${s.watched ? 'is-checked' : ''}">
                    <input type="checkbox" name="ob-watch" data-source="${esc(s.source)}" data-subject="${esc(s.subjectKey)}" ${s.watched || i < 3 ? 'checked' : ''} />
                    <div class="subject-pick-body">
                      <div class="subject-pick-top">
                        <span class="badge blue">${esc(s.source)}</span>
                        <code>${esc(s.subjectKey)}</code>
                      </div>
                      <strong>${esc(s.titleZh || s.title)}</strong>
                    </div>
                  </label>`,
                  )
                  .join('')}
              </div>
            </div>`
          : ''
      }
      <div class="onboard-foot">
        <span class="muted-note">后续可随时在「法规库」一键添加/取消追踪，或在右上角「个人偏好」修改关注范围。</span>
        <button type="button" class="primary" id="onboard-save">保存并开始追踪</button>
      </div>
    </section>
  `
}

export function renderHomeView(container, workspace, uiState, helpers) {
  const { relPast } = helpers
  const {
    user,
    watchlist = [],
    inbox = [],
    unreadCount = 0,
    otherUpdates = [],
    deadlines = [],
    recommendedSubjects = [],
    sourceHealth = {},
  } = workspace

  const mode = uiState.homeTab || 'unread'
  const showAllOther = !!uiState.homeShowAllOther

  const verdict = !watchlist.length
    ? { cls: 'is-setup', dot: 'setup', text: '你尚未添加重点追踪法规', sub: '从下方推荐或法规库一键加入，有变动将第一时间汇总到这里' }
    : unreadCount > 0
      ? {
          cls: 'is-unread',
          dot: 'unread',
          text: `你追踪的 ${watchlist.length} 项法规共有 ${unreadCount} 条未读变化`,
          sub: '先核对以下变化，再浏览下方其他法规更新',
        }
      : {
          cls: 'is-calm',
          dot: 'calm',
          text: `你追踪的 ${watchlist.length} 项法规暂无未读变化`,
          sub: '可随时进入任一法规查看近一年历史变动，或浏览下方最新动态',
        }

  const failedCount = sourceHealth.failedSources?.length || 0
  const urgentDeadlines = deadlines.filter((d) => d.daysLeft <= 60).slice(0, 3)

  const filteredInbox = mode === 'unread' ? inbox.filter((e) => !e.read) : inbox
  const visibleOther = showAllOther ? otherUpdates : otherUpdates.slice(0, 8)

  let primaryBody = ''
  if (mode === 'watchlist') {
    primaryBody = !watchlist.length
      ? `<div class="home-empty">
          <p>还没有重点追踪任何法规。</p>
          <p class="muted-note">你可以在下方「推荐快速追踪」或「其他法规更新」中点一下「+ 追踪」。</p>
        </div>`
      : `<div class="watch-grid">
          ${watchlist
            .map(
              (w) => `
            <article class="watch-card ${w.unreadCount > 0 ? 'has-unread' : ''}">
              <div class="watch-card-top">
                <div class="watch-id">
                  <span class="badge blue">${esc(w.source)}</span>
                  <code>${esc(w.subjectKey)}</code>
                  ${w.unreadCount > 0 ? `<span class="unread-pill">${w.unreadCount} 条未读</span>` : '<span class="calm-pill">无未读</span>'}
                </div>
                <button type="button" class="ghost-btn danger-text" data-unwatch-source="${esc(w.source)}" data-unwatch-key="${esc(w.subjectKey)}">取消追踪</button>
              </div>
              <h3 class="watch-title">${esc(w.titleZh || w.title)}</h3>
              ${w.titleZh && w.titleZh !== w.title ? `<p class="watch-sub">${esc(w.title)}</p>` : ''}
              <div class="watch-meta">
                <span>近 1 年变动 <strong>${w.totalChanges1y}</strong> 条</span>
                ${w.latestDate ? `<span>最新日期 ${esc(w.latestDate)}</span>` : ''}
                ${w.stage ? `<span class="watch-stage">${esc(w.stage)}</span>` : ''}
              </div>
              <div class="watch-actions">
                ${w.latestVid ? `<button type="button" class="primary-soft" data-open-history="${w.latestVid}" data-open-history-source="${esc(w.source)}" data-open-history-key="${esc(w.subjectKey)}">历史变动（近1年）</button>` : ''}
                ${w.latestVid ? `<button type="button" data-open-doc="${w.latestVid}">查看最新档案</button>` : ''}
              </div>
            </article>`,
            )
            .join('')}
        </div>`
  } else if (!watchlist.length) {
    primaryBody = `
      <div class="home-starter">
        <div class="home-starter-head">
          <strong>快速建立你的核心追踪清单</strong>
          <span>点击即可追踪法规族（欧盟母法规会自动归集其合并文本、修订法案与勘误）</span>
        </div>
        <div class="starter-grid">
          ${recommendedSubjects
            .map(
              (s) => `
            <div class="starter-item">
              <div class="starter-info">
                <div class="row-compact"><span class="badge blue">${esc(s.source)}</span><code>${esc(s.subjectKey)}</code>${domainPills(s.domains)}</div>
                <strong>${esc(s.titleZh || s.title)}</strong>
              </div>
              <button type="button" class="primary-soft" data-watch-source="${esc(s.source)}" data-watch-key="${esc(s.subjectKey)}">+ 追踪</button>
            </div>`,
            )
            .join('')}
        </div>
      </div>`
  } else if (!filteredInbox.length) {
    primaryBody = `
      <div class="home-empty is-calm">
        <div class="calm-check" aria-hidden="true">✓</div>
        <strong>${mode === 'unread' ? '你追踪的法规目前没有未读变化' : '你追踪的法规近期暂无变动记录'}</strong>
        <p>${
          mode === 'unread' && inbox.length
            ? `近期共有 ${inbox.length} 条已读变动，可切换到「全部变化」或「我的追踪清单」查阅近一年历史。`
            : '系统会按计划持续监测官方文本、修订法案与 PDF 附件变化；也可以切到「我的追踪清单」回看过去一年的历史变动。'
        }</p>
        <div class="home-empty-actions">
          ${mode === 'unread' && inbox.length ? '<button type="button" data-home-tab="all">查看已读变化</button>' : ''}
          <button type="button" data-home-tab="watchlist">管理我的追踪 (${watchlist.length})</button>
        </div>
      </div>`
  } else {
    primaryBody = `<div class="inbox-list">
      ${filteredInbox
        .map((ev) => {
          const title = ev.titleZh || ev.title || ev.ref
          const sub = ev.titleZh && ev.titleZh !== ev.title ? ev.title : ''
          const cls = CHANGE_CLS[ev.changeType] || ''
          return `
          <article class="inbox-card ${ev.read ? 'is-read' : 'is-unread'}">
            <div class="inbox-card-main">
              <div class="inbox-card-top">
                <span class="badge blue">${esc(ev.source)}</span>
                <code>${esc(ev.ref)}</code>
                <span class="change-pill ${cls}">${esc(ev.changeLabel)}</span>
                ${ev.stage ? `<span class="deadline-mini ${ev.priority === '紧急' ? 'is-red' : ''}">${esc(ev.stage)}</span>` : ''}
                <span class="inbox-time">发现于 ${esc(relPast(ev.captured))}${ev.date ? ` · 发布 ${esc(ev.date)}` : ''}</span>
              </div>
              <h3 class="inbox-title">${esc(title)}</h3>
              ${sub ? `<p class="inbox-sub">${esc(sub)}</p>` : ''}
              ${ev.summary ? `<p class="inbox-summary">${esc(ev.summary)}</p>` : ''}
            </div>
            <div class="inbox-card-actions">
              <button type="button" class="primary-soft" data-open-change="${ev.vid}" data-event-key="${esc(ev.eventKey)}" data-open-tab="${ev.evidenceId ? 'history' : ev.comparable ? 'diff' : 'history'}" data-open-history-source="${esc(ev.source)}" data-open-history-key="${esc(ev.subjectKey)}"${ev.evidenceId && ev.prev ? ` data-open-ev-from="${ev.prev}" data-open-ev-to="${ev.evidenceId}"` : ''}>查看变动</button>
              <button type="button" class="ghost-btn" data-open-history="${ev.vid}" data-open-history-source="${esc(ev.source)}" data-open-history-key="${esc(ev.subjectKey)}">历史脉络</button>
              <button type="button" class="ghost-btn" data-toggle-read="${esc(ev.eventKey)}" data-read-next="${ev.read ? '0' : '1'}">${ev.read ? '标为未读' : '标为已读'}</button>
            </div>
          </article>`
        })
        .join('')}
    </div>`
  }

  container.innerHTML = `
    <div class="home-wrap">
      ${renderOnboardingCard(workspace)}

      <section class="status-ribbon ${verdict.cls}" aria-live="polite">
        <div class="status-ribbon-main">
          <span class="status-dot is-${verdict.dot}" aria-hidden="true"></span>
          <div>
            <strong>${esc(verdict.text)}</strong>
            <span class="status-sub">${esc(verdict.sub)}</span>
          </div>
        </div>
        <div class="status-ribbon-right">
          ${
            failedCount > 0
              ? `<span class="health-warn" title="部分信息源近期采集异常：${esc(sourceHealth.failedSources.join('、'))}">⚠ ${failedCount} 个来源采集异常</span>`
              : ''
          }
          <span class="sync-note">${sourceHealth.busy ? '后台采集中…' : sourceHealth.lastPatrolAt ? `上次巡检 ${esc(relPast(sourceHealth.lastPatrolAt))}` : '等待首次巡检'}</span>
          ${unreadCount > 0 ? '<button type="button" class="ghost-btn" id="btn-mark-all-read">全部标为已读</button>' : ''}
        </div>
      </section>

      <section class="home-section" aria-label="我追踪的法规变化">
        <div class="section-head">
          <div class="section-title-group">
            <h2>我追踪的法规</h2>
            <div class="seg-tabs" role="tablist">
              <button type="button" role="tab" aria-selected="${mode === 'unread'}" class="${mode === 'unread' ? 'active' : ''}" data-home-tab="unread">未读变化 ${unreadCount > 0 ? `<span class="tab-badge">${unreadCount}</span>` : ''}</button>
              <button type="button" role="tab" aria-selected="${mode === 'all'}" class="${mode === 'all' ? 'active' : ''}" data-home-tab="all">全部变化 (${inbox.length})</button>
              <button type="button" role="tab" aria-selected="${mode === 'watchlist'}" class="${mode === 'watchlist' ? 'active' : ''}" data-home-tab="watchlist">我的追踪清单 (${watchlist.length})</button>
            </div>
          </div>
          <button type="button" class="ghost-btn" data-nav-page="docs">+ 去法规库添加追踪</button>
        </div>
        ${primaryBody}
      </section>

      ${
        urgentDeadlines.length
          ? `<section class="compliance-strip" aria-label="临近合规节点">
              <div class="strip-head">
                <div>
                  <strong>临近合规节点（60 天内）</strong>
                  <span>评议截止与实施生效倒计时</span>
                </div>
                <button type="button" class="ghost-btn" data-nav-page="deadlines">查看全部合规节点 (${deadlines.length}) →</button>
              </div>
              <div class="strip-cards">
                ${urgentDeadlines
                  .map((d) => {
                    const u = urgencyLabel(d.urgency, d.daysLeft)
                    return `<button type="button" class="strip-card" data-open-doc="${d.vid}">
                      <div class="strip-card-top">
                        <span class="countdown-pill ${u.cls}">${esc(u.text)}</span>
                        <span class="badge blue">${esc(d.source)}</span>
                        ${d.watched ? '<span class="watched-star" title="已追踪">★</span>' : ''}
                      </div>
                      <strong>${esc(d.titleZh || d.title)}</strong>
                      <span class="strip-card-meta">${esc(d.ref)} · ${esc(d.stage)}</span>
                    </button>`
                  })
                  .join('')}
              </div>
            </section>`
          : ''
      }

      <section class="home-section" aria-label="其他法规更新">
        <div class="section-head">
          <div class="section-title-group">
            <h2>其他法规更新</h2>
            <span class="section-hint">按发现时间排序 · 优先呈现符合你关注装备与体系的动态</span>
          </div>
          <button type="button" class="ghost-btn" data-nav-page="docs">进入完整法规库 →</button>
        </div>
        ${
          !visibleOther.length
            ? '<div class="home-empty"><p>当前没有其他未追踪的法规更新。</p></div>'
            : `<div class="other-list">
                ${visibleOther
                  .map((item) => {
                    const title = item.titleZh || item.title || item.ref
                    const sub = item.titleZh && item.titleZh !== item.title ? item.title : ''
                    return `<article class="other-row">
                      <div class="other-row-main" data-open-doc="${item.vid}" role="button" tabindex="0">
                        <div class="other-row-top">
                          <span class="badge blue">${esc(item.source)}</span>
                          <code>${esc(item.ref)}</code>
                          <span class="badge ${item.event === '变更' ? 'amber' : item.isBaseline ? '' : 'ok'}">${esc(item.isBaseline ? item.kind || '档案' : item.event)}</span>
                          ${item.matchesFocus ? '<span class="focus-tag">匹配关注</span>' : ''}
                          ${domainPills(item.domains)}
                          <span class="other-dates">发现 ${esc(relPast(item.captured))}${item.date ? ` · 发布 ${esc(item.date)}` : ''}</span>
                        </div>
                        <div class="other-row-title">${esc(title)}</div>
                        ${sub ? `<div class="other-row-sub">${esc(sub)}</div>` : ''}
                      </div>
                      <div class="other-row-actions">
                        <button type="button" class="watch-add-btn" data-watch-vid="${item.vid}">+ 追踪</button>
                        <button type="button" class="ghost-btn" data-open-history="${item.vid}">历史</button>
                      </div>
                    </article>`
                  })
                  .join('')}
              </div>
              ${
                otherUpdates.length > 8
                  ? `<div class="section-more">
                      <button type="button" class="ghost-btn" id="btn-toggle-more-other">${showAllOther ? '收起列表' : `展开其余 ${otherUpdates.length - 8} 条更新`}</button>
                    </div>`
                  : ''
              }`
        }
      </section>
    </div>
  `
}

export function renderDeadlinesView(container, workspace, uiState) {
  const { deadlines = [], roles = [] } = workspace
  const filter = uiState.deadlineFilter || 'all'
  const sourceFilter = uiState.deadlineSource || ''

  const sources = [...new Set(deadlines.map((d) => d.source))]
  const filtered = deadlines.filter((d) => {
    if (sourceFilter && d.source !== sourceFilter) return false
    if (filter === 'watched') return d.watched
    if (filter === 'urgent') return d.daysLeft <= 14
    if (filter === 'soon') return d.daysLeft <= 60
    if (filter === 'upcoming') return d.daysLeft <= 90
    return true
  })

  const urgentCount = deadlines.filter((d) => d.daysLeft <= 14).length
  const watchedCount = deadlines.filter((d) => d.watched).length
  const upcomingRoles = roles.filter((r) => !r.enabled)

  container.innerHTML = `
    <div class="deadlines-wrap">
      <div class="page-head-clean">
        <div>
          <span class="role-kicker">合规认证专属视图</span>
          <h1>评议与实施节点倒计时</h1>
          <p>聚合 WTO 评议截止、拟通过、拟生效及 EU 文本适用日期，帮助合规团队提前安排型式认证与意见反馈。</p>
        </div>
        <div class="deadlines-kpis">
          <div class="mini-stat ${urgentCount > 0 ? 'is-alert' : ''}"><span>14 天内 / 已到期</span><strong>${urgentCount}</strong></div>
          <div class="mini-stat"><span>涉及我追踪的</span><strong>${watchedCount}</strong></div>
          <div class="mini-stat"><span>全部节点</span><strong>${deadlines.length}</strong></div>
        </div>
      </div>

      <div class="deadlines-toolbar">
        <div class="seg-tabs" role="tablist">
          <button type="button" class="${filter === 'all' ? 'active' : ''}" data-dl-filter="all">全部 (${deadlines.length})</button>
          <button type="button" class="${filter === 'watched' ? 'active' : ''}" data-dl-filter="watched">我追踪的 (${watchedCount})</button>
          <button type="button" class="${filter === 'urgent' ? 'active' : ''}" data-dl-filter="urgent">紧急与已到期 (${urgentCount})</button>
          <button type="button" class="${filter === 'soon' ? 'active' : ''}" data-dl-filter="soon">60 天内</button>
          <button type="button" class="${filter === 'upcoming' ? 'active' : ''}" data-dl-filter="upcoming">90 天内</button>
        </div>
        <select id="dl-source-select" aria-label="按来源筛选">
          <option value="">全部法规来源</option>
          ${sources.map((s) => `<option value="${esc(s)}" ${sourceFilter === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select>
      </div>

      ${
        !filtered.length
          ? '<div class="home-empty"><p>当前筛选条件下暂无评议或实施时间节点。</p></div>'
          : `<div class="deadline-list">
              ${filtered
                .map((d) => {
                  const u = urgencyLabel(d.urgency, d.daysLeft)
                  const milestones = (d.events || [])
                    .filter((e) => e.date || e.note)
                    .map(
                      (e) =>
                        `<span class="dl-milestone"><em>${esc(e.name)}</em><b>${esc(e.date || e.note)}</b></span>`,
                    )
                    .join('')
                  return `<article class="deadline-card ${d.daysLeft <= 14 ? 'is-urgent' : ''}">
                    <div class="deadline-left">
                      <span class="countdown-pill large ${u.cls}">${esc(u.text)}</span>
                      <span class="dl-date">${esc(d.nextDate || '日期待核')}</span>
                    </div>
                    <div class="deadline-body">
                      <div class="deadline-top">
                        <span class="badge blue">${esc(d.source)}</span>
                        <code>${esc(d.ref)}</code>
                        ${d.watched ? '<span class="watched-chip">★ 已追踪</span>' : ''}
                        <span class="dl-stage">${esc(d.stage)}</span>
                      </div>
                      <h3>${esc(d.titleZh || d.title)}</h3>
                      ${d.action ? `<p class="dl-action">建议动作：${esc(d.action)}</p>` : ''}
                      ${milestones ? `<div class="dl-milestones">${milestones}</div>` : ''}
                    </div>
                    <div class="deadline-actions">
                      <button type="button" class="primary-soft" data-open-doc="${d.vid}">查看详情</button>
                      <button type="button" class="ghost-btn" data-open-history="${d.vid}">历史变动</button>
                      ${
                        d.watched
                          ? `<button type="button" class="ghost-btn" data-unwatch-source="${esc(d.source)}" data-unwatch-key="${esc(d.subjectKey)}">取消追踪</button>`
                          : `<button type="button" class="watch-add-btn" data-watch-vid="${d.vid}">+ 追踪</button>`
                      }
                    </div>
                  </article>`
                })
                .join('')}
            </div>`
      }

      ${
        upcomingRoles.length
          ? `<div class="roadmap-banner">
              <strong>多角色工作台筹备中</strong>
              <span>当前重点服务「合规认证」团队；${upcomingRoles.map((r) => `「${r.label}」(${r.description})`).join(' 与 ')} 专属模块正在同步规划。</span>
            </div>`
          : ''
      }
    </div>
  `
}

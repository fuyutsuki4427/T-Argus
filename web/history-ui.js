const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

const CHANGE_BADGE_CLASS = {
  version_change: 'is-change',
  linked_act: 'is-act',
  attachment_revision: 'is-file',
  proposal: 'is-proposal',
  new_version: 'is-new',
  enriched: 'is-muted',
  baseline: 'is-muted',
}

export function createHistoryController({ api, esc: escapeFn = esc, date, relPast, badge, toast, onOpenVersion }) {
  let loadSeq = 0
  let diffSeq = 0
  let state = {
    key: '',
    docId: null,
    source: '',
    subjectKey: '',
    window: '1y',
    from: '',
    to: '',
    includeBaseline: false,
    includeProposals: true,
    loading: false,
    error: '',
    data: null,
    diffLoading: false,
    diffError: '',
    diffResult: null,
    diffFrom: '',
    diffTo: '',
    showEditorial: false,
  }

  async function load(panel, doc, overrides = {}) {
    const keepFamily = !overrides.source && !overrides.subjectKey && state.docId === doc.id && state.source && state.subjectKey
    const reqSource = overrides.source || (keepFamily ? state.source : '')
    const reqSubject = overrides.subjectKey || (keepFamily ? state.subjectKey : '')
    const effectiveSource = reqSource || doc.source
    const effectiveSubject = reqSubject || doc.subjectKey || doc.doc || String(doc.id)
    const key = effectiveSource + '::' + effectiveSubject
    const autoDiff = overrides.autoDiff || null
    const cleanOverrides = { ...overrides }
    delete cleanOverrides.autoDiff

    if (state.key !== key) {
      diffSeq++
      state = {
        key,
        docId: doc.id,
        source: reqSource,
        subjectKey: reqSubject,
        window: '1y',
        from: '',
        to: '',
        includeBaseline: false,
        includeProposals: true,
        loading: false,
        error: '',
        data: null,
        diffLoading: false,
        diffError: '',
        diffResult: null,
        diffFrom: '',
        diffTo: '',
        showEditorial: false,
      }
    } else {
      state.docId = doc.id
      if (reqSource && reqSubject) {
        state.source = reqSource
        state.subjectKey = reqSubject
      }
    }
    Object.assign(state, cleanOverrides)
    const seq = ++loadSeq
    state.loading = true
    state.error = ''
    render(panel, doc)

    const params = new URLSearchParams()
    if (state.source && state.subjectKey) {
      params.set('source', state.source)
      params.set('subjectKey', state.subjectKey)
    } else {
      params.set('vid', String(doc.id))
    }
    if (state.window === 'custom' && (state.from || state.to)) {
      if (state.from) params.set('from', state.from)
      if (state.to) params.set('to', state.to)
    } else {
      params.set('window', state.window)
    }
    if (state.includeBaseline) params.set('includeBaseline', '1')
    if (!state.includeProposals) params.set('includeProposals', '0')

    try {
      const data = await api('history?' + params.toString())
      if (state.key !== key || seq !== loadSeq) return
      state.data = data
      state.loading = false
      if (!state.diffFrom && !state.diffTo && data.versions?.length >= 2) {
        state.diffTo = String(data.versions[0].id)
        state.diffFrom = String(data.versions[1].id)
      }
      render(panel, doc)
      if (autoDiff) runDiff(panel, doc, autoDiff)
    } catch (err) {
      if (state.key !== key || seq !== loadSeq) return
      state.loading = false
      state.error = err?.message || '历史变动加载失败'
      render(panel, doc)
    }
  }

  async function runDiff(panel, doc, query) {
    const capturedKey = state.key
    const seq = ++diffSeq
    state.diffLoading = true
    state.diffError = ''
    render(panel, doc)
    const params = new URLSearchParams(query)
    try {
      const res = await api('diff?' + params.toString())
      if (state.key !== capturedKey || seq !== diffSeq) return
      state.diffResult = res
      state.diffLoading = false
      render(panel, doc)
      panel.querySelector('#hist-diff-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    } catch (err) {
      if (state.key !== capturedKey || seq !== diffSeq) return
      state.diffLoading = false
      state.diffError = err?.message || '差异比对失败'
      toast?.(state.diffError, 'error')
      render(panel, doc)
    }
  }

  function renderDiffHtml() {
    if (state.diffLoading) return '<div class="hist-diff-box" id="hist-diff-box"><p class="muted-note">正在计算版本差异…</p></div>'
    if (state.diffError) return `<div class="hist-diff-box" id="hist-diff-box"><p class="error">${escapeFn(state.diffError)}</p></div>`
    const d = state.diffResult
    if (!d) return ''
    const allChanges = Array.isArray(d.changes) ? d.changes : []
    const core = allChanges.filter((c) => !c.editorial)
    const rows = state.showEditorial ? allChanges : [...core.filter((c) => c.section), ...core.filter((c) => !c.section)]
    const fromLabel = d.mode === 'evidence' ? `${d.from.name || '附件'} #${d.from.id}` : `${d.from.ref} (${d.from.date || d.from.captured?.slice(0, 10) || '#' + d.from.id})`
    const toLabel = d.mode === 'evidence' ? `${d.to.name || '附件'} #${d.to.id}` : `${d.to.ref} (${d.to.date || d.to.captured?.slice(0, 10) || '#' + d.to.id})`
    return `
      <div class="hist-diff-box" id="hist-diff-box">
        <div class="hist-diff-head">
          <div>
            <strong>差异对比结果</strong>
            <span class="hist-diff-pair">${escapeFn(fromLabel)} → ${escapeFn(toLabel)}</span>
          </div>
          <div class="hist-diff-meta">
            ${badge('+ ' + (d.stats?.added || 0), 'ok')}
            ${badge('− ' + (d.stats?.removed || 0), 'red')}
            <button type="button" class="ghost-btn" data-hist-close-diff="1">收起对比</button>
          </div>
        </div>
        <label class="hist-check-inline">
          <input type="checkbox" id="hist-editorial" ${state.showEditorial ? 'checked' : ''} />
          包含脚注编号、排版标记等疑似编排差异（共 ${allChanges.length - core.length} 行）
        </label>
        <div class="hist-diff-lines">
          ${
            !d.changes
              ? '<p class="muted-note">两版本差异量较大或格式不可直接对比，请分别下载快照复核。</p>'
              : rows.length
                ? rows
                    .slice(0, 400)
                    .map(
                      (c) =>
                        `<div class="change ${c.type === '+' ? 'add' : 'remove'}"><span class="hist-line-tag">${c.type} ${escapeFn(c.section || '')} L${c.n}</span>${escapeFn(c.text)}</div>`,
                    )
                    .join('') + (rows.length > 400 ? `<p class="muted-note">仅展示前 400 条差异行（共 ${rows.length} 条）。</p>` : '')
                : '<p class="muted-note">两个版本在当前筛选条件下无实质文本差异。</p>'
          }
        </div>
      </div>
    `
  }

  function render(panel, doc) {
    const data = state.data
    const windows = [
      ['3m', '近 3 个月'],
      ['1y', '近 1 年'],
      ['3y', '近 3 年'],
      ['all', '全部历史'],
    ]
    const spanText = data
      ? `当前范围共 <strong>${data.totalInRange}</strong> 条变动 · 全周期共 <strong>${data.totalAllTime}</strong> 条变动记录${data.oldestDate ? `（档案跨度 ${escapeFn(data.oldestDate)} 至 ${escapeFn(data.newestDate || '')}）` : ''}`
      : '默认展示近 1 年变动，可切换时间段或查询更早历史版本'

    const versions = data?.versions || []
    const versionOptions = versions
      .map((v) => {
        const dt = v.date || v.sortDate || (v.captured || '').slice(0, 10)
        return `<option value="${v.id}">${escapeFn(dt || '未标期')} · ${escapeFn(v.ref)} · ${escapeFn(v.kind || v.event || '')} (#${v.id})</option>`
      })
      .join('')

    panel.innerHTML = `
      <div class="hist-wrap">
        <div class="hist-banner">
          <div class="hist-banner-title">
            <strong>法规历史变动脉络</strong>
            <span>${spanText}</span>
          </div>
          <div class="hist-controls">
            <div class="hist-window-pills" role="group" aria-label="快捷时间段">
              ${windows
                .map(
                  ([id, label]) =>
                    `<button type="button" class="${state.window === id ? 'active' : ''}" data-hist-window="${id}">${label}</button>`,
                )
                .join('')}
            </div>
            <div class="hist-date-range">
              <input type="date" id="hist-from" value="${escapeFn(state.window === 'custom' ? state.from : data?.from || '')}" aria-label="开始日期" />
              <span>至</span>
              <input type="date" id="hist-to" value="${escapeFn(state.window === 'custom' ? state.to : data?.to || '')}" aria-label="结束日期" />
              <button type="button" id="hist-apply-range">按时段查询</button>
            </div>
          </div>
          <div class="hist-toggles">
            <label><input type="checkbox" id="hist-inc-proposals" ${state.includeProposals ? 'checked' : ''} /> 包含修订提案</label>
            <label><input type="checkbox" id="hist-inc-baseline" ${state.includeBaseline ? 'checked' : ''} /> 包含初始建档记录</label>
          </div>
        </div>

        ${
          versions.length >= 2
            ? `<div class="hist-compare-bar">
                <div class="hist-compare-head">
                  <strong>任意历史版本对比</strong>
                  <span>全周期共 ${versions.length} 个归档版本，可直接跨年份比对更早版本</span>
                </div>
                <div class="hist-compare-inputs">
                  <select id="hist-cmp-from" aria-label="基准旧版">${versionOptions}</select>
                  <span class="hist-arrow">→</span>
                  <select id="hist-cmp-to" aria-label="对比新版">${versionOptions}</select>
                  <button type="button" class="primary" id="hist-run-cmp">对比差异</button>
                </div>
              </div>`
            : ''
        }

        ${renderDiffHtml()}

        <div class="hist-timeline">
          ${
            state.loading
              ? '<p class="muted-note">正在读取历史变动记录…</p>'
              : state.error
                ? `<p class="error">${escapeFn(state.error)}</p>`
                : !data?.events?.length
                  ? `<div class="empty-state compact">
                      <p>当前时间段内没有符合条件的法规变动记录。</p>
                      <div class="row center">
                        ${state.window !== 'all' ? '<button type="button" data-hist-window="all">查看全部历史版本</button>' : ''}
                        ${!state.includeBaseline ? '<button type="button" id="hist-show-baseline-btn">同时显示初始建档</button>' : ''}
                      </div>
                    </div>`
                  : data.events
                      .map((ev) => {
                        const cls = CHANGE_BADGE_CLASS[ev.changeType] || ''
                        const titleText = ev.titleZh || ev.title || ev.ref
                        const subTitle = ev.titleZh && ev.titleZh !== ev.title ? ev.title : ''
                        const cmpAttrs =
                          ev.comparable && ev.prev
                            ? ev.evidenceId
                              ? `data-hist-diff-ev-from="${ev.prev}" data-hist-diff-ev-to="${ev.evidenceId}"`
                              : `data-hist-diff-from="${ev.prev}" data-hist-diff-to="${ev.vid}"`
                            : ''
                        return `<article class="hist-item ${ev.vid === doc.id ? 'is-current' : ''}">
                          <div class="hist-node"></div>
                          <div class="hist-card">
                            <div class="hist-card-top">
                              <span class="change-pill ${cls}">${escapeFn(ev.changeLabel)}</span>
                              <code>${escapeFn(ev.ref)}</code>
                              <span class="hist-dates">
                                ${ev.effectiveDate ? `发布/变动 ${escapeFn(ev.effectiveDate)}` : ''}
                                ${ev.captured ? ` · 发现于 ${escapeFn(relPast(ev.captured))}` : ''}
                              </span>
                            </div>
                            <div class="hist-card-title">${escapeFn(titleText)}</div>
                            ${subTitle ? `<div class="hist-card-sub">${escapeFn(subTitle)}</div>` : ''}
                            ${ev.summary ? `<p class="hist-card-summary">${escapeFn(ev.summary)}</p>` : ''}
                            <div class="hist-card-actions">
                              ${cmpAttrs ? `<button type="button" ${cmpAttrs}>对比上一版差异</button>` : ''}
                              ${ev.vid !== doc.id ? `<button type="button" data-hist-open-vid="${ev.vid}">打开此版档案</button>` : '<span class="muted-pill">当前查看版本</span>'}
                            </div>
                          </div>
                        </article>`
                      })
                      .join('')
          }
        </div>
      </div>
    `

    const selFrom = panel.querySelector('#hist-cmp-from')
    const selTo = panel.querySelector('#hist-cmp-to')
    if (selFrom && state.diffFrom) selFrom.value = state.diffFrom
    if (selTo && state.diffTo) selTo.value = state.diffTo

    panel.querySelectorAll('[data-hist-window]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const win = btn.dataset.histWindow
        load(panel, doc, {
          window: win,
          from: '',
          to: '',
          ...(win === 'all' ? { includeBaseline: true } : {}),
        })
      })
    })
    panel.querySelector('#hist-apply-range')?.addEventListener('click', () => {
      const from = panel.querySelector('#hist-from')?.value || ''
      const to = panel.querySelector('#hist-to')?.value || ''
      if (!from && !to) return toast?.('请至少选择一个开始或结束日期', 'info')
      load(panel, doc, { window: 'custom', from, to })
    })
    panel.querySelector('#hist-inc-baseline')?.addEventListener('change', (e) => {
      load(panel, doc, { includeBaseline: e.target.checked })
    })
    panel.querySelector('#hist-inc-proposals')?.addEventListener('change', (e) => {
      load(panel, doc, { includeProposals: e.target.checked })
    })
    panel.querySelector('#hist-show-baseline-btn')?.addEventListener('click', () => {
      load(panel, doc, { includeBaseline: true })
    })
    panel.querySelector('#hist-run-cmp')?.addEventListener('click', () => {
      const from = selFrom?.value
      const to = selTo?.value
      if (!from || !to) return
      if (from === to) return toast?.('请选择两个不同的版本进行对比', 'info')
      state.diffFrom = from
      state.diffTo = to
      runDiff(panel, doc, { from, to })
    })
    panel.querySelector('[data-hist-close-diff]')?.addEventListener('click', () => {
      state.diffResult = null
      state.diffError = ''
      render(panel, doc)
    })
    panel.querySelector('#hist-editorial')?.addEventListener('change', (e) => {
      state.showEditorial = e.target.checked
      render(panel, doc)
    })
    panel.querySelectorAll('[data-hist-diff-from]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.diffFrom = btn.dataset.histDiffFrom
        state.diffTo = btn.dataset.histDiffTo
        runDiff(panel, doc, { from: state.diffFrom, to: state.diffTo })
      })
    })
    panel.querySelectorAll('[data-hist-diff-ev-from]').forEach((btn) => {
      btn.addEventListener('click', () => {
        runDiff(panel, doc, {
          evidenceFrom: btn.dataset.histDiffEvFrom,
          evidenceTo: btn.dataset.histDiffEvTo,
        })
      })
    })
    panel.querySelectorAll('[data-hist-open-vid]').forEach((btn) => {
      btn.addEventListener('click', () => onOpenVersion?.(Number(btn.dataset.histOpenVid)))
    })
  }

  return {
    load,
    reset() {
      loadSeq++
      diffSeq++
      state.key = ''
      state.docId = null
      state.source = ''
      state.subjectKey = ''
      state.data = null
      state.diffResult = null
    },
  }
}

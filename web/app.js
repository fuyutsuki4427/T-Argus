const $ = (s) => document.querySelector(s)
const esc = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
const date = (s) => (s ? new Date(s).toLocaleString('zh-CN', { hour12: false }) : '—')
let page = 'docs',
  state,
  doc,
  attachment,
  selected,
  tab,
  toastTimer,
  request = 0
const titles = {
  '02013R0167': '农林车辆型式批准与市场监管',
  '02015R0208': '车辆功能安全要求',
  '02015R0068': '车辆制动要求',
  '02018R0985': '发动机排放与动力性能',
  '02015R0504': '型式批准行政要求',
  '02014R1322': '车辆结构与一般要求',
}
function name(d) {
  const base = d.ref.split('-')[0]
  return titles[base]
    ? titles[base] + ' · (EU) ' + Number(base.slice(6)) + '/' + base.slice(1, 5)
    : d.title
}
const pending = (d) => d.event !== '建档' && !d.reviewed
const badge = (v, c = '') => '<span class="badge ' + c + '">' + esc(v) + '</span>'
const link = (url, label) =>
  '<a target="_blank" rel="noopener noreferrer" href="' + esc(url) + '">' + esc(label) + ' ↗</a>'
function toast(msg) {
  $('#toast').hidden = false
  $('#toast').textContent = msg
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 3800)
}
let stateTag
async function api(path, data) {
  const res = await fetch(
    '/api/' + path,
    data
      ? {
          method: 'POST',
          body: JSON.stringify(data),
          headers: { 'Content-Type': 'application/json', 'X-Argus': '1' },
        }
      : path === 'state' && stateTag
        ? { headers: { 'If-None-Match': stateTag } }
        : {},
  )
  if (res.status === 304) return state
  if (!res.ok) throw Error((await res.text()) || '服务异常')
  const body = await res.json()
  if (path === 'state') stateTag = res.headers.get('etag')
  return body
}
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
function controls() {
  const intel = intelPage()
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
        '': '综合优先级',
        high: '优先关注 ≥65',
        recent: '按日期排序',
        ...Object.fromEntries(categories.map((c) => [c, c])),
        todo: '待复核更新',
        all: '全部证据（展开）',
      }
    : {
        '': '全部记录',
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
  $('#query').value = ''
  $('#query').placeholder = intel ? '搜索品牌、标题或主题，如 自主作业' : '搜索法规编号、标题或关联编号'
  $('#query').setAttribute('aria-label', $('#query').placeholder)
}
function visible() {
  const q = $('#query').value.trim().toLowerCase(),
    src = $('#source').value,
    scope = $('#scope').value
  const filtered = state.docs.filter(
    (d) =>
      !!d.cluster === intelPage() &&
      (!src || d.source === src) &&
      (!scope ||
        d.category === scope ||
        {
          all: true,
          recent: true,
          high: priority(d),
          draft: /^标准目录 · [1-5]\d\./.test(d.kind),
          due: ['紧急', '优先'].includes(d.priority),
          revised: d.revised,
          todo: pending(d),
          delta: d.prev,
          reviewed: d.reviewed,
        }[scope]) &&
      [d.ref, d.title, d.bases, d.kind, d.tags, d.category, name(d)].join(' ').toLowerCase().includes(q),
  )
  if (!intelPage())
    return scope === 'due' ? filtered.sort((a, b) => a.nextDate.localeCompare(b.nextDate)) : filtered
  return (scope === 'all' ? filtered : latestStories(filtered)).sort(
    (a, b) =>
      (scope === 'recent' ? 0 : b.score - a.score) || b.date.localeCompare(a.date) || b.id - a.id,
  )
}
function list() {
  const docs = visible()
  $('#list').innerHTML =
    '<div class="count">' +
      docs.length +
      (intelPage() && $('#scope').value !== 'all'
        ? ' 条情报 · 已合并相似报道</div>'
        : ' 条版本记录</div>') +
      docs
        .map(
          (d) => `
    <button class="entry ${d.id === selected ? 'active' : ''}" data-id="${d.id}">
    <div class="row">${d.cluster ? badge(d.score + ' 分', priority(d) ? 'ok' : '') + ' ' + esc(d.category) : badge(d.source, 'blue') + ' ' + esc(d.kind)} <time>${esc(d.date || (d.cluster ? '日期待核' : d.captured.slice(0, 10)))}</time></div>
    <strong>${esc(name(d))}</strong>
    <div class="row"><code>${esc(d.ref)}</code><span>${d.reviewed ? '已复核' : pending(d) ? '● ' + esc(d.event) : d.cluster ? esc(d.kind) : d.fileCount ? d.fileCount + ' 份文件' : d.ext === 'json' ? '元数据' : d.prev ? '可对比' : '建档'}</span></div>
    ${d.nextDate ? '<div class="due">' + priorityBadge(d.priority) + ' ' + esc(d.stage) + '</div>' : ''}
    </button>`,
        )
        .join('') || ''
}
function filter() {
  const docs = visible()
  if (!docs.some((d) => d.id === selected)) choose(docs[0]?.id)
  else list()
}
async function choose(id, keep = false) {
  selected = id
  const seq = ++request
  list()
  if (!id) {
    doc = null
    $('#detail').innerHTML = '<p>暂无匹配记录</p>'
    return
  }
  if (doc?.id !== id) $('#detail').innerHTML = '<p>正在读取档案…</p>'
  const next = await api('version/' + id)
  if (seq !== request) return
  doc = next
  if (!keep) tab = doc.prev ? 'diff' : 'impact'
  if (attachment?.vid !== id || !keep) attachment = null
  render()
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
    <div class="row">上次检查　${date(t.checked)} <button id="track" ${t.status === '处理中' ? 'disabled' : ''}>更新官方文件</button></div>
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
        (state.ai.model ? '点击「分析本版」可重新核对。' : '请结合最新官方文件复核。') +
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
function render() {
  const d = doc
  const filesOpen = $('.tracking details')?.open
  const datesOpen = $('.timeline details')?.open
  const tabs = { diff: '版本对比', impact: '技术影响', original: '原文证据', review: '人工复核' }
  $('#detail').innerHTML = `
    <div class="row">${badge(d.kind, 'blue')} ${badge(d.reviewed ? '已复核' : d.event, d.reviewed ? 'ok' : '')}<time>${esc(d.source)}　${esc(d.ref)}</time></div>
    <h2>${esc(name(d))}</h2>
    ${name(d) !== d.title ? '<p class="subtitle">' + esc(d.title) + '</p>' : ''}
    <div class="actions">${link(d.url, d.intel ? '查看来源' : '官方来源')}${d.notificationLink ? link(d.notificationLink, 'WTO 通报原件') : ''}<a href="/api/raw/${d.id}">下载快照 ↓</a>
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
      <label><input type="checkbox" id="editorial"> 包含脚注编号、修订标记等疑似编排变化</label><div id="changes"></div>`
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
      esc(r.title) +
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
      `<div class="row"><b>AI 分析</b>${badge(job?.status || (ai ? '历史报告' : '未分析'))}<button class="primary" id="ai" ${d.localOnly || !state.ai.model || ['等待', '处理中'].includes(job?.status) ? 'disabled' : ''}>分析本版</button></div>
    <p>${!state.ai.model ? '配置 AI API 后可生成新报告。' : esc(job?.detail)}</p>
    ${state.ai.relayOnline === false ? '<p>Magpie 离线。任务将在电脑恢复连接后自动执行。</p>' : ''}
    ${ai ? '<p>' + esc(d.report.model) + ' · ' + date(d.report.created) + '</p>' + analysisText(d, ai) : ''}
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
              esc(r.title) +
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
              esc(r.title) +
              '</button>',
          )
          .join(''),
    )
  }
  if (tab === 'original') {
    const source = attachment || d
    panel.innerHTML =
      (attachment
        ? `<div class="row"><b>${esc(source.role)} · ${esc(source.name)}</b>
      <button data-tab="original">返回通报</button>
      ${source.prev ? '<button data-file="' + source.prev + '">上一版</button>' : ''}
      ${source.origin !== source.file ? link(source.origin, '引用来源') : ''}
      <a href="/api/evidence-raw/${source.id}">下载此版 ↓</a></div>`
        : '') +
      `<p>采集于 ${date(source.captured)} · ${source.ext.toUpperCase()} · ${link(source.file, '采集地址')}</p><code class="hash">SHA-256　${source.sha}</code>
    ${d.intel ? '<p>' + (d.ext === 'json' ? '检索或订阅的结构化摘录，可能截断。' : '网页快照，正文提取可能截断。') + ' ' + d.intel.mentions.map((m) => link(m.link, m.host)).join('　') + '</p>' : ''}
    ${d.bases ? '<p>关联 CELEX　' + esc(d.bases) + '</p>' : ''}
    ${d.source === 'ISO' && d.ext === 'json' ? '<p>基于 ' + link('https://www.iso.org/open-data.html', 'ISO Open Data') + ' iso_deliverables_metadata · ' + link('https://opendatacommons.org/licenses/by/1-0/', 'ODC-By 1.0') + '</p>' : ''}
    ${['ISO', 'SC19'].includes(d.source) && d.ext === 'html' ? '<p>ISO 官方目录原始表格行，仅记录编号、标题与项目阶段。</p>' : ''}
    <p>行号对应归档提取文本，图表和排版以下载快照为准。</p>
    <input id="find" type="search" placeholder="在本版原文中检索"><div id="text"></div>`
    const rows = source.body.split('\n')
    const draw = () => {
      const q = $('#find').value.toLowerCase()
      $('#text').innerHTML =
        rows
          .map((s, i) =>
            s.toLowerCase().includes(q)
              ? '<div id="l' + (i + 1) + '"><code>' + (i + 1) + '</code>' + esc(s) + '</div>'
              : '',
          )
          .join('') || '<p>未找到匹配文字</p>'
    }
    $('#find').oninput = draw
    draw()
  }
  if (tab === 'review') {
    panel.innerHTML = `<h3>本版复核记录</h3><textarea maxlength="1500" rows="7" id="memo" placeholder="记录适用机型、技术判断、待办及责任人">${esc(d.memo)}</textarea>
    <div class="row"><label><input type="checkbox" id="reviewed" ${d.reviewed ? 'checked' : ''}> 已完成复核</label><button id="save" class="primary">保存记录</button></div>`
  }
  if (filesOpen) $('.tracking details')?.setAttribute('open', '')
  if (datesOpen) $('.timeline details')?.setAttribute('open', '')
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
function other() {
  const { feeds, runs, jobs, ai } = state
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
      .join('')}`
  }
  if (page === 'feeds')
    $('#other').innerHTML = feeds
      .map(
        (
          f,
        ) => `<div class="feed"><div><h3>${link(f.url, f.name)}　${badge(f.enabled ? f.status : '已暂停', f.status === '采集异常' ? 'red' : '')}</h3>
    <p>${esc(f.scope)}</p><p>上次成功　${date(f.success)}　　下次巡检　${!f.enabled ? '暂停' : f.due > Date.now() ? date(f.due) : '等待执行'}</p>
    ${f.note ? '<span class="error">' + esc(f.note) + '</span>' : ''}</div>
    <div class="actions"><button data-toggle="${f.source}">${f.enabled ? '暂停' : '启用'}</button><button data-scan="${f.source}" ${!f.enabled || state.busy ? 'disabled' : ''}>立即采集</button></div></div>`,
      )
      .join('')
  if (page === 'log')
    $('#other').innerHTML =
      `<h3>今日 AI 用量 · UTC</h3><p>${ai.calls} / ${ai.limit} 次请求，已回报 ${ai.tokens} Token，${ai.missing} 次无用量数据。Webhook ${state.webhook ? '已配置' : '未配置'}。</p>
    <h3>后台任务</h3>${jobs.map((j) => '<p>' + esc(j.ref) + ' · ' + esc(j.kind) + ' · ' + esc(j.status) + ' ' + esc(j.detail) + (j.status === '失败' && j.kind === '通知' ? '<button data-retry="' + j.vid + '">重试</button>' : '') + '</p>').join('') || '<p>暂无后台任务</p>'}
    <h3>最近 100 次采集</h3>${runs.map((r) => '<div class="log"><time>' + date(r.started) + '</time><b>' + esc(r.source) + '</b><span>入库 ' + r.n + '</span><span class="' + (r.error ? 'error' : '') + '">' + esc(r.error || (r.ended ? '成功' : '进行中')) + '</span></div>').join('')}`
}
async function refresh() {
  const next = await api('state')
  if (state === next || JSON.stringify(state) === JSON.stringify(next)) return
  const changed =
    JSON.stringify(next.jobs) !== JSON.stringify(state?.jobs) || next.ai.relayOnline !== state?.ai.relayOnline
  const previous = state?.docs.find((d) => d.id === selected)
  const updated = next.docs.find((d) => d.id === selected)
  const tracked =
    updated &&
    (previous?.day !== updated.day ||
      previous?.checked !== updated.checked ||
      previous?.trackingStatus !== updated.trackingStatus)
  const first = !state
  state = next
  if (first) controls()
  const { feeds, docs, busy, ai, interval } = state,
    enabled = feeds.filter((f) => f.enabled),
    failed = enabled.filter((f) => f.status === '采集异常')
  $('#scan').disabled = !!busy
  $('#scan').textContent = busy ? busy + ' 采集中…' : '↻　立即巡检'
  $('#health').textContent = '每 ' + interval + ' 小时巡检'
  const relay = ai.relayOnline === undefined ? '' : ai.relayOnline ? 'Magpie 在线 · ' : 'Magpie 离线 · '
  $('#model').textContent = ai.model ? relay + '模型 ' + ai.model : 'AI 未配置'
  const regs = docs.filter((d) => !d.cluster),
    stories = latestStories(docs.filter((d) => d.cluster))
  $('#summary').innerHTML = [
    ['法规与标准版本', regs.length, 'docs', ''],
    ['法规待复核', regs.filter(pending).length, 'docs', 'todo'],
    ['行业情报', stories.length, 'intel', ''],
    ['异常来源', failed.length + ' / ' + enabled.length, 'feeds', ''],
  ]
    .map(
      ([title, value, p, f], i) =>
        '<button class="' +
        (i === 3 && failed.length ? 'alert' : '') +
        '" data-page="' +
        p +
        '" data-filter="' +
        f +
        '">' +
        title +
        '<strong>' +
        value +
        '</strong></button>',
    )
    .join('')
  if (desk()) {
    filter()
    if ((changed || tracked) && selected && selected === doc?.id) {
      const seq = request
      const current = await api('version/' + selected)
      if (seq !== request) return
      doc = current
      if (tab === 'impact') render()
      else if (tracked && $('.tracking')) {
        const open = $('.tracking details')?.open
        $('.tracking').outerHTML = fileLinks(doc)
        if (open) $('.tracking details')?.setAttribute('open', '')
      }
    }
  } else other()
}
$('#query').oninput = $('#source').onchange = $('#scope').onchange = filter
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button')
  if (!b) return
  const a = b.dataset
  if (a.domain) await act({ type: 'decide', host: a.domain, decision: a.flag })
  if (a.evidence) a.jump = a.evidence
  if (a.theme) a.page = 'intel'
  if (a.page || a.jump) {
    page = a.jump ? (state.docs.find((d) => d.id === +a.jump)?.cluster ? 'intel' : 'docs') : a.page
    document
      .querySelectorAll('nav button')
      .forEach((v) => v.classList.toggle('active', v.dataset.page === page))
    $('#heading').textContent = {
      docs: '海外拖拉机法规追踪',
      intel: '海外农机行业情报',
      explore: '来源发现',
      feeds: '信息源管理',
      log: '运行记录',
    }[page]
    $('#desk').hidden = !desk()
    $('#other').hidden = desk()
    if (desk()) controls()
    if (a.theme) $('#query').value = a.theme
    if (a.filter !== undefined) {
      $('#scope').value = a.filter
      $('#query').value = $('#source').value = ''
    }
    if (a.jump) {
      if (intelPage()) $('#scope').value = 'all'
      await choose(+a.jump)
      $('#list .active')?.scrollIntoView({ block: 'nearest' })
      $('#detail').scrollIntoView({ block: 'nearest' })
    } else if (desk()) {
      selected = undefined
      filter()
      $('#list').scrollTop = 0
    } else other()
  }
  if (a.id) {
    await choose(+a.id)
    if (innerWidth < 800) $('#detail').scrollIntoView()
  }
  if (a.tab) {
    ++request
    attachment = null
    tab = a.tab
    render()
  }
  if (a.file) {
    const seq = ++request
    const file = await api('evidence/' + a.file)
    if (seq !== request || file.vid !== selected) return
    attachment = file
    tab = 'original'
    render()
    if (!a.line) $('#panel').scrollIntoView({ block: 'nearest' })
  }
  if (a.line && !a.file) {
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
  }
  if (b.id === 'scan' || a.scan) await act({ type: 'scan', source: a.scan || 'all' })
  if (a.toggle)
    await act({
      type: 'toggle',
      source: a.toggle,
      enabled: !state.feeds.find((f) => f.source === a.toggle).enabled,
    })
  if (a.retry) await act({ type: 'retry', id: +a.retry })
  if (b.id === 'track') {
    await act({ type: 'track', id: selected })
    toast('正在核对官方文件')
  }
  if (b.id === 'ai') await act({ type: 'analyze', id: selected })
  if (b.id === 'save') {
    const id = selected
    await act({ type: 'review', id, enabled: $('#reviewed').checked, memo: $('#memo').value })
    if (selected === id) await choose(id, true)
    toast('复核记录已保存')
  }
})
document.addEventListener('change', (e) => {
  if (e.target.id === 'version') choose(+e.target.value, true)
})
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || '请求失败'))
$('nav button').classList.add('active')
await refresh()
setInterval(() => {
  if (!document.hidden) refresh()
}, 6500)

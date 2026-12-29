import { isIP } from 'node:net'

// Links are evidence only. The downloader never takes an address from this list.
export function canonical(input) {
  try {
    const u = new URL(input)
    const h = u.hostname
    if (
      u.protocol !== 'https:' ||
      u.port ||
      u.username ||
      u.password ||
      isIP(h) ||
      !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,24}$/.test(h) ||
      /\.(?:local|internal|localhost|invalid|test|home|lan|arpa|onion)$/.test(h) ||
      u.href.length > 1000
    )
      return
    u.hash = ''
    for (const key of [...u.searchParams.keys()])
      if (/^(utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) u.searchParams.delete(key)
    u.searchParams.sort()
    return u.href
  } catch {
    return
  }
}
export const domain = (url) => new URL(url).hostname.replace(/^www\./, '')
const disciplines = [
  [
    '自主作业',
    /\bautonomous|(?<!hours? of )\bautonomy\b|driverless|obstacle detection|robotic tractor|unmanned|\b18497\b/i,
    '按田间、地头和转场拆分运行边界，验证人员检测、失联停车与人工接管。',
    '18497',
    'autonomous',
  ],
  [
    '续航与补能',
    /(?:hours? of autonomy|range extender|operating time|charging time)/i,
    '按载荷、车速与附件确认续航工况，区分增程选装和基础配置，独立核算田间续航。',
    '',
    'electric',
  ],
  [
    '农机互联',
    /isobus|task controller|11783|CAN bus|implement management/i,
    '列出终端、机具和 ECU 版本，复测任务控制、断线恢复及跨品牌互操作。',
    '11783',
    'ISOBUS',
  ],
  [
    '功能安全',
    /functional safety|safety.related parts|25119|cyber resilience/i,
    '识别安全相关控制功能，核查故障诊断、降级和验证记录，另评估联网攻击面。',
    '25119',
    'safety',
  ],
  [
    '前装与防护',
    /front[- ]loader|operator protective guard|falling objects|roll.over|\brops\b|\bfops\b|12525/i,
    '按装载高度、载荷形态和驾驶室配置复查落物路径。分别核对防落物、防翻及载荷防护试验的适用范围。',
    'Code 10',
    'loader',
  ],
  [
    '制动与牵引',
    /brak(e|ing)|towing|speed limits?|trailer weight/i,
    '区分道路和田间工况，核对牵引质量、设计车速、挂车制动接口和试验条件。',
    '02015R0068',
    'braking',
  ],
  [
    '排放与燃料',
    /emission|stage v\b|methane|hydrogen|alternative fuels?/i,
    '核对目标市场排放阶段、发动机族和燃料类别，复查储能布置、热管理与安全间距。',
    '02018R0985',
    'methane',
  ],
  [
    '电驱与混动',
    /\belectric\b|hybrid|battery|fuel cell|electrifi/i,
    '统一作业循环、续航口径与持续功率，比较 PTO 输出、补能时间、热平衡及配重。',
    'Code 2',
    'electric',
  ],
  [
    '传动与功率',
    /\bcvt\b|transmission|powertrain|powershift|horsepower|\d+\s*(?:hp|kw)\b|\bpto\b/i,
    '区分发动机额定、最大、增压与 PTO 功率，核对变速箱档位、效率和测试边界。',
    'Code 2',
    'transmission',
  ],
  [
    '准入与政策',
    /type.approval|certification|regulation |derogation|tariff|customs|legislation/i,
    '区分提案、行业意见与正式文本，核对地区、车型、过渡日期和认证文件。',
    '02013R0167',
    'regulation',
  ],
  [
    '市场需求',
    /business climate|registrations|sales|turnover|market share|order intake/i,
    '核对地区、功率段、同比基期和样本，区分企业预期、出货量、零售与上牌。',
    '',
    'sales',
  ],
]
const tractor = /\btractors?\b|traktor|tracteur|trator(?:es)?\b/i
const brands =
  /\b(AGCO|Fendt|Massey Ferguson|John Deere|CLAAS|Kubota|New Holland|Case IH|Valtra|Deutz.Fahr|Zetor|CNH|JCB|Mahindra|PTx|Zoomlion|Yanmar|Monarch|AgXeed|Sabanto)\b/gi
const standards =
  /\b(?:ISO|EN|OECD)\s*(?:\/(?:DIS|CD|FDIS))?\s*(?:Code\s*)?\d{2,6}|standardisation|standardi[sz]ation|draft standard/i
export const focus = [
  'tractor',
  'autonomous',
  'ISOBUS',
  'electric',
  'safety',
  'transmission',
  'sales',
  'regulation',
]
export function assess(source, d) {
  const s = d.text
  const names = [...new Set((s.match(brands) || []).map((x) => x.toUpperCase()))]
  const rules = disciplines.filter(([, re]) => re.test(s))
  const topics = rules.map(([name]) => name)
  const tags = [...topics, ...names]
  const isStandard = standards.test(s)
  const policy =
    source === 'GOVUK' ||
    /legislat|tariff|regulat|proposal|policy|cbam|commission|trade defence|data act|resilience act/i.test(
      s,
    )
  const category = isStandard
    ? '标准进展'
    : policy
      ? '政策动向'
      : source === 'RESEARCH'
        ? '技术趋势'
        : topics.includes('市场需求')
          ? '市场信息'
          : source === 'AGCO' || names.length
            ? '竞品动态'
            : topics.length
              ? '技术趋势'
              : '行业新闻'
  const reasons = []
  let score = 0
  function add(label, n) {
    score += n
    reasons.push(label + ' ' + (n > 0 ? '+' : '') + n)
  }
  add(d.kind, { GOVUK: 32, CEMA: 30, AGCO: 24, RESEARCH: 12, WEB: 6, NEWS: 6 }[source] ?? 16)
  if (tractor.test(s.replace(/Tractor Zoom/gi, ''))) add('拖拉机', 24)
  if (tractor.test(d.title) && rules.length) add('标题直指整机', 8)
  if (/\b(CRM|scholarship|auction|award ceremony|top 5|wellbeing)\b/i.test(d.title))
    add('非研发或汇编', -25)
  if (names.length) add('企业', 8)
  if (rules.length) add('研发主题', Math.min(26, 16 + 5 * (rules.length - 1)))
  if (isStandard || policy) add('标准或政策', 14)
  if (d.date && Date.now() - Date.parse(d.date) < 45 * 86400000 && Date.parse(d.date) <= Date.now())
    add('近45天', 12)
  if (!d.date || Date.now() - Date.parse(d.date) > 365 * 86400000) add('日期待核或超过一年', -20)
  if (score > 60 && (!d.date || Date.now() - Date.parse(d.date) > 365 * 86400000))
    add('历史资料封顶', 60 - score)
  return {
    category,
    tags,
    score: Math.max(0, Math.min(score, 100)),
    reasons,
    terms: rules.map((r) => r[4]),
  }
}
export function checks(body) {
  const rows = body.split('\n')
  const figures = rows
    .flatMap((row, i) => {
      const values = row.match(/\b\d[\d,.]*\s?(?:hp|kW|Nm|rpm|hours?|kWh|kN|km\/h|kg|litres?|bar)\b/gi)
      return values
        ? [
            {
              name: '参数线索',
              action: values.slice(0, 5).join(' · ') + '　核查机型、工况、选装和测量口径。',
              n: i + 1,
              type: '+',
            },
          ]
        : []
    })
    .slice(0, 3)
  return figures.concat(
    disciplines.flatMap(([name, re, action]) => {
      const i = rows.findIndex((s) => re.test(s))
      return i < 0 ? [] : [{ name, action, n: i + 1, type: '+' }]
    }),
  )
}
function applies(ref, key) {
  return (
    !!key &&
    (ref === key ||
      ref.startsWith(key + '-') ||
      (/^\d+$/.test(key) && new RegExp('\\b' + key + '\\b').test(ref)))
  )
}
export function watchTerms(ref, title) {
  return disciplines.filter(([, re, , key]) => applies(ref, key) || re.test(title)).map((r) => r[4])
}
export function coverage(store, doc) {
  const names = disciplines
    .filter(([, re, , key]) => applies(doc.ref, key) || re.test(doc.title))
    .map((r) => r[0])
  if (!names.length) return []
  return store
    .all(
      'SELECT v.id,v.title,v.ref,v.source,i.tags FROM intel i JOIN version v ON i.vid=v.id WHERE i.cluster=i.vid ORDER BY v.date DESC LIMIT 500',
    )
    .map((r) => ({
      ...r,
      why: JSON.parse(r.tags)
        .filter((t) => names.includes(t))
        .join(' · '),
    }))
    .filter((r) => r.why)
    .slice(0, 4)
}
export function related(store, doc) {
  const active = disciplines.filter(([name]) => doc.intel.tags.includes(name))
  const refs = active.map((r) => r[3]).filter(Boolean)
  const records = store.all(
    "SELECT id,ref,title,kind,source FROM version WHERE source IN ('EU','ISO','SC19','OECD') ORDER BY id DESC",
  )
  const law = refs
    .flatMap((key) => {
      const matches = records.filter((r) => applies(r.ref, key) && !/ · (?:95|98|99)\./.test(r.kind))
      if (/^\d+$/.test(key))
        matches.sort((a, b) => Number(b.ref.includes(key + '-1:')) - Number(a.ref.includes(key + '-1:')))
      const draft = matches.find((r) => / · [1-5]\d\.(?!98)/.test(r.kind))
      const candidates = [matches[0], draft].filter((r, i, a) => r && a.indexOf(r) === i)
      return candidates.map((r) => ({ ...r, why: active.find((t) => t[3] === key)[0] }))
    })
    .slice(0, 4)
  const other = store
    .all(
      'SELECT v.id,v.title,v.ref,v.source,i.tags FROM intel i JOIN version v ON i.vid=v.id WHERE i.cluster!=? ORDER BY i.vid DESC LIMIT 500',
      doc.intel.cluster,
    )
    .map((r) => ({ ...r, why: JSON.parse(r.tags).filter((t) => doc.intel.tags.includes(t)) }))
    .filter((r) => r.why.length)
    .sort((a, b) => b.why.length - a.why.length)
    .filter((r, i, all) => all.findIndex((t) => t.title === r.title) === i)
    .slice(0, 3)
    .map((r) => ({ ...r, why: r.why.join(' · ') }))
  return [...law, ...other]
}
const words = (s) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []
export function similar(a, b) {
  if (!a.date || !b.date || Math.abs(Date.parse(a.date) - Date.parse(b.date)) > 14 * 86400000)
    return false
  const x = words(a.title),
    y = words(b.title)
  if (x.join(' ') === y.join(' ') && x.length >= 4) return true
  if (
    x.length < 7 ||
    y.length < 7 ||
    x.filter((t) => /\d/.test(t)).join() !== y.filter((t) => /\d/.test(t)).join()
  )
    return false
  const A = new Set(x),
    B = new Set(y)
  return [...A].filter((t) => B.has(t)).length / new Set([...A, ...B]).size >= 0.82
}

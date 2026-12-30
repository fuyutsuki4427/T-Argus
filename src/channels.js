import { parseFeed } from '@rowanmanning/feed-parser'
import { setTimeout as pause } from 'node:timers/promises'
import { html, clean, hash, lines } from './content.js'
import { canonical, domain } from './insight.js'
import { classifyEquipment } from './equipment.js'
import { equipmentPrefix } from './intel.js'

const stamp = (s) => (s && Number.isFinite(+new Date(s)) ? new Date(s).toISOString().slice(0, 10) : '')
const relevant =
  /\b(?:tractors?|agricultur\w*|farm(?:ing)?|ISOBUS|agtech|agri-tech|traktor\w*|tracteur\w*|Fendt|Deere|Kubota|AGCO)\b/i
const equipmentTopics =
  /\b(?:harvesters?|harvesting machinery|combine[s]?|forage|balers?|sprayers?|seeders?|planters?|ploughs?|plows?|tillage|cultivators?|mowers?|spreaders?|headers?|threshers?|drills?|harrows?|implements?|Krone|Kuhn|Lemken|Amazone|Horsch|Kverneland|Pottinger|Pöttinger|Vaderstad|Väderstad|Grimme|Ropa|Holmer|MacDon|CLAAS|New Holland|Case IH)\b/i
const agriculturalMachinery =
  /\b(?:ag(?:ricultural)?[- ](?:machinery|equipment|engines?|regulations?|OEMs?)|farm[- ](?:machinery|equipment|engines?)|(?:agriculture|farming) (?:equipment|machinery|OEMs?))\b/i
const machineryEntry = (doc) =>
  agriculturalMachinery.test(doc.text) || classifyEquipment({ title: doc.title, body: doc.text }).length > 0
function entry({ url, title, date, summary = '', kind, file, links = [], raw, bytes }) {
  url = canonical(url)
  if (!url || typeof title !== 'string' || !clean(title)) return
  title = clean(title).slice(0, 400)
  const key = hash(url),
    ref = domain(url)
  const text = lines([title, date, summary.slice(0, 5500)].join('\n'))
  return {
    key,
    ref,
    title,
    date,
    kind,
    url,
    file,
    text,
    links,
    ext: bytes ? 'html' : 'json',
    bytes: bytes || Buffer.from(JSON.stringify(raw || { url, title, date, summary, links }, null, 2)),
  }
}
export function syndication(bytes, file) {
  const xml = bytes.toString()
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('订阅包含不支持的 XML 声明')
  const items = parseFeed(xml).items.slice(0, 60)
  const docs = items.flatMap((item) => {
    if (!canonical(item.url)) return []
    const body = html((item.content || item.description || '').slice(0, 70000))
    const links = body.links
      .map(canonical)
      .filter(Boolean)
      .filter((u) => domain(u) !== domain(item.url))
      .slice(0, 12)
    const summary = lines(body.text).slice(0, 1600)
    const d = entry({
      title: item.title,
      url: item.url,
      date: stamp(item.published || item.updated),
      summary,
      links,
      file,
      kind: domain(file) === 'news.agcocorp.com' ? '厂商发布' : '订阅摘录',
    })
    return d ? [d] : []
  })
  if (!docs.length) throw Error('订阅为空或无有效 HTTPS 条目')
  return docs
}
function feed(name, url, scope, accept) {
  return {
    name,
    url,
    scope,
    async scan({ get, save }) {
      const docs = syndication(await get(url), url)
      for (const doc of docs) if (!accept || accept(doc)) save(doc)
    },
  }
}
const cema = 'https://www.cema-agri.org/'
export async function association({ get, save }) {
  const { links } = html(await get(cema))
  const paths = links.filter((u) =>
    /^\/(?:market-trends\/24-[\w-]+|publications\/(?:17|18|31)-[\w-]+)\/\d+-[^/?#\\]+$/.test(u),
  )
  const selected = [
    ...paths.filter((u) => u.startsWith('/market')).slice(0, 2),
    ...paths.filter((u) => u.includes('/17-')).slice(0, 3),
    ...paths.filter((u) => u.includes('/18-')).slice(0, 1),
    ...paths
      .filter((u) => u.includes('/31-') && /market|tractor|machinery|registration|harvester|implement|sprayer|combine|nrmm/i.test(u))
      .slice(0, 1),
  ]
  if (!selected.length) throw Error('协会主页未找到可读条目')
  let failed = 0
  for (const path of selected) {
    const url = new URL(path, cema)
    if (url.origin !== new URL(cema).origin) continue
    await pause(400)
    try {
      const bytes = await get(url.href)
      const title = html(bytes, 'h1').text
      const date = html(bytes, 'adate-created').text.replace(/^(\d\d)-(\d\d)-(\d{4})$/, '$3-$2-$1')
      const body = html(bytes, 'article-body')
      const doc = entry({
        url: url.href,
        title,
        date: stamp(date),
        summary: body.text,
        kind: '协会网页',
        bytes,
        links: body.links,
        file: url.href,
      })
      if (!doc || !doc.date || body.text.length < 50) throw Error('协会文章格式异常')
      save(doc)
    } catch {
      failed++
    }
  }
  if (failed) throw Error('协会文章未完整读取 · ' + failed + '/' + selected.length)
}
const governmentQuery = (q) =>
  'https://www.gov.uk/api/search.json?' +
  new URLSearchParams({ q }) +
  '&count=30&fields=title,link,description,public_timestamp,format'
const governmentTerms = [
  'agricultural tractors',
  'agricultural machinery harvester',
]
async function government({ get, save }) {
  const docs = new Map()
  let found = false
  for (const term of governmentTerms) {
    const file = governmentQuery(term)
    const { results } = JSON.parse(await get(file))
    if (!Array.isArray(results)) throw Error('政策检索格式变化')
    found ||= results.length > 0
    for (const raw of results) {
      if (
        !/\b(?:tractors?|harvesters?|agricultural machinery|implements?|sprayers?|tillage|balers?)\b/i.test(raw.title + ' ' + raw.description) ||
        /tribunal|driving test/i.test(raw.title)
      )
        continue
      if (!/^\/[a-z0-9-]/.test(raw.link)) continue
      const d = entry({
        file,
        raw,
        url: 'https://www.gov.uk' + raw.link,
        title: raw.title,
        date: stamp(raw.public_timestamp),
        summary: raw.description || '',
        kind: '政府索引',
      })
      if (d && !docs.has(d.url)) docs.set(d.url, d)
    }
  }
  if (!found) throw Error('政策检索未返回结果')
  for (const doc of docs.values()) save(doc)
}
const cross = 'https://api.crossref.org/works'
async function research({ get, save, plan }) {
  const term = plan('research')
  const file =
    cross +
    '?' +
    new URLSearchParams({
      'query.title': equipmentPrefix(term) + (term ? ' ' + term : ''),
      filter:
        'from-pub-date:' + stamp(Date.now() - 150 * 86400000) + ',until-pub-date:' + stamp(Date.now()),
      select: 'title,DOI,published,container-title,publisher',
      rows: '25',
    })
  const result = JSON.parse(await get(file))
  if (!Array.isArray(result.message?.items)) throw Error('论文检索格式变化')
  for (const raw of result.message.items) {
    const title = raw.title?.[0] || ''
    if (
      !(agriculturalMachinery.test(title) || classifyEquipment({ title }).length) ||
      /semi.trailer|tractor.trailer|histor|1930s/i.test(title) ||
      !/^10\.\d+\//.test(raw.DOI)
    )
      continue
    const parts = raw.published?.['date-parts']?.[0] || []
    const date = parts.length === 3 ? stamp(parts.join('-')) : ''
    const d = entry({
      file,
      raw,
      url: 'https://doi.org/' + raw.DOI.toLowerCase(),
      title,
      date,
      kind: '论文题录',
      summary: [raw['container-title']?.[0], raw.publisher, raw.DOI].join('\n'),
    })
    if (d) save({ ...d, ref: raw['container-title']?.[0]?.slice(0, 90) || d.ref })
  }
}

// Only an operator-configured search service can receive these bounded, public-topic queries.
export function searchService() {
  if (process.env.SEARXNG_URL) {
    const url = new URL(process.env.SEARXNG_URL)
    if (
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw Error('SEARXNG_URL 应为可信服务根地址')
    return { base: url.href.replace(/\/$/, ''), name: 'SearXNG' }
  }
  if (process.env.BRAVE_API_KEY && process.env.BRAVE_STORAGE_RIGHTS === '1')
    return { base: 'https://api.search.brave.com/res/v1', name: 'Brave' }
}
export async function search({ get, save, plan }, mode, service = searchService()) {
  if (!service) throw Error('未配置检索服务')
  const q = plan(mode)
  if (!q) return { skipped: '全网检索今日预算已用完，UTC 次日恢复' }
  const brave = service.name === 'Brave'
  const file =
    service.base +
    (brave ? '/' + mode + '/search' : '/search') +
    '?' +
    new URLSearchParams(
      brave
        ? { q, freshness: 'pm', count: '10', text_decorations: 'false' }
        : { q, categories: mode === 'news' ? 'news' : 'general', time_range: 'month', format: 'json' },
    )
  const res = JSON.parse(
    await get(file, brave ? { 'X-Subscription-Token': process.env.BRAVE_API_KEY } : {}),
  )
  const rows = brave && mode === 'web' ? res.web?.results : res.results
  if (!Array.isArray(rows) || (!rows.length && res.unresponsive_engines?.length))
    throw Error('检索结果不可用')
  for (const row of rows.slice(0, 12)) {
    const title = clean(String(row.title || ''))
    const desc = html(String(row.description || row.content || '').slice(0, 2500)).text
    if (
      !(relevant.test(title + ' ' + desc) || equipmentTopics.test(title + ' ' + desc)) ||
      /semi.truck|tractor.trailer|truck tractor|lawn tractor/i.test(title)
    )
      continue
    const d = entry({
      url: row.url,
      title,
      file,
      summary: desc,
      date: stamp(row.page_age || row.publishedDate || row.meta_url?.published),
      kind: mode === 'news' ? '新闻检索' : '网页检索',
      links: [row.url],
    })
    if (d) save(d)
  }
}
export const channels = {
  CEMA: {
    name: 'CEMA · 欧洲农机协会',
    url: cema,
    scope: '拖拉机、收获机、农机具与非道路机械的市场、技术指南和政策立场，读取主页精选文章',
    scan: association,
  },
  AGCO: feed(
    'AGCO · 厂商新闻',
    'https://news.agcocorp.com/news?pagetemplate=rss',
    '官方新闻稿 RSS，厂商自述需复核',
  ),
  AMN: feed(
    'Agrimachinery News · 行业新闻',
    'https://www.agrimachinerynews.com/feed/',
    '农机新品、展会与竞品 RSS',
  ),
  FUTURE: {
    name: 'Future Farming · 专题检索',
    url: 'https://www.futurefarming.com/',
    scope: '检索拖拉机、收获机和农机具的轮换研发主题，读取 RSS 摘录和引用域名',
    async scan({ get, save, plan }) {
      const q = plan('press')
      const file = this.url + '?s=' + encodeURIComponent(q) + '&feed=rss2'
      for (const d of syndication(await get(file), file)) {
        if (
          equipmentTopics.test(d.text) ||
          /tractors?|agbot|robot|autonom|ISOBUS|machinery|powertrain|weeder|agxeed|GNSS|Fendt|Deere/i.test(d.text)
        )
          save(d)
      }
    },
  },
  PROFI: feed(
    'Profi · 欧洲农机评测',
    'https://www.profi.co.uk/feed/',
    '拖拉机、收获机与耕播植保打捆机具评测和新品 RSS',
  ),
  FUTURE_MACH: feed(
    'Future Farming · 农机装备',
    'https://www.futurefarming.com/machinery/feed/',
    '整机、收获机、喷雾植保与农机具专题 RSS',
  ),
  FARM_PROGRESS: feed(
    'Farm Progress · 北美农机',
    'https://www.farmprogress.com/rss.xml',
    '北美拖拉机、联合收获机、播种耕整机具与排放法规资讯（自动过滤农机条目）',
    machineryEntry,
  ),
  OEM_OFF_HWY: feed(
    'OEM Off-Highway · 非道路整机',
    'https://www.oemoffhighway.com/rss',
    '非道路农机整机、收获机动力系统、排放与智能化资讯（自动过滤农业机械条目）',
    machineryEntry,
  ),
  GOVUK: {
    name: 'GOV.UK · 政策检索',
    url: governmentQuery(governmentTerms[0]),
    scope: '英国政府拖拉机、收获机及农机具检索，每组前 30 条，公开时间不代表生效日',
    scan: government,
  },
  RESEARCH: {
    name: 'Crossref · 技术文献',
    url: 'https://www.crossref.org/',
    scope: '近 150 天拖拉机、联合收获机与农机具技术论文，轮换主题，限题录和 DOI',
    scan: research,
  },
}
const service = searchService()
if (service)
  for (const mode of ['news', 'web'])
    channels[mode.toUpperCase()] = {
      name: service.name + (mode === 'news' ? ' · 新闻检索' : ' · 全网检索'),
      url: service.base,
      scope: '近一个月 · 受全网检索日预算限制，仅读取结果摘要',
      scan: (args) => search(args, mode),
    }
for (const raw of (process.env.INTEL_FEEDS || '')
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean)
  .slice(0, 10)) {
  const url = canonical(raw)
  if (!url) throw Error('INTEL_FEEDS 仅允许公开 HTTPS 订阅地址')
  channels['RSS_' + hash(url).slice(0, 8)] = feed(domain(url), url, '管理员添加 · RSS / Atom')
}

import { channels } from './channels.js'
import { catalogue } from './catalogue.js'
import { scanCodes, oecd } from './oecd.js'
import { scanCatalogues, catalogues } from './catalogue.js'
import { scanNotifications } from './eping.js'
import { cellarFile, euQuery, roots } from './eu.js'
import { clean, html, pdf, lines } from './content.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { fetchSource } from './source-network.js'

const eec = 'https://eec.eaeunion.org/comission/department/deptexreg/tr/bezopSH.php'
const iso =
  'https://isopublicstorageprod.blob.core.windows.net/opendata/_latest/iso_deliverables_metadata/json/iso_deliverables_metadata.jsonl'
const useDataset = process.env.ISO_DATASET === '1'
const electronics = 'https://committee.iso.org/committee/47156/x/catalogue/'
export const sources = {
  EU: {
    name: '欧盟 · CELLAR',
    url: 'https://op.europa.eu/en/web/cellar',
    scope: '9 项欧盟农机法规的英文修订、勘误、提案与合并文本，覆盖拖拉机、收获机、非道路移动机械与农机具',
    scan: europe,
  },
  EAEU: {
    name: '欧亚经济联盟 · EEC',
    url: eec,
    scope: 'ТР ТС 031/2012 目录、修订链接和基础文本',
    scan: eurasia,
  },
  OECD: {
    name: 'OECD · Tractor Codes',
    url: oecd,
    scope: '理事会修订记录和 11 份英文 PDF，目录不可用时直读官方文件',
    scan: (args) => scanCodes({ get: download, ...args }),
  },
  ISO: {
    name: useDataset ? 'ISO · Open Data' : 'ISO · 标准目录',
    url: useDataset ? 'https://www.iso.org/open-data.html' : catalogues[0],
    scope: 'ICS 65.060.01/.10/.20/.30/.40/.50 及 TC 23/SC 2、3、4 · ' +
      (useDataset ? 'Open Data 项目阶段、版本与替代关系，仅元数据' : '编号、标题和阶段，不含标准正文'),
    scan: useDataset ? standards : (args) => scanCatalogues({ get: download, ...args }),
  },
  WTO: {
    name: 'WTO · ePing',
    url: 'https://eping.wto.org/en/Search',
    scope: '拖拉机、收获机与农机具的 SPS/TBT 通报、官方 PDF 附件、引用文件跟踪与评议时限',
    scan: (args) => scanNotifications({ get: download, ...args }),
  },
  SC19: {
    name: 'ISO · 农业电子 SC 19',
    url: electronics,
    scope: 'TC 23/SC 19 · 互联、自动化及安全相关控制系统，含历史目录',
    async scan({ save }) {
      const docs = catalogue(await download(electronics), electronics)
      if (docs.length < 10 || !docs.some((d) => d.ref.includes('11783'))) throw Error('电子目录异常')
      docs.forEach(save)
    },
  },
  ...Object.fromEntries(
    Object.entries(channels).map(([id, channel]) => [
      id,
      {
        ...channel,
        intel: true,
        scan: (args) => channel.scan({ get: readChannel, ...args }),
      },
    ]),
  ),
}
function readChannel(url, headers = {}) {
  return request(url, { 'User-Agent': 'T-Argus/0.2 (agricultural research reader)', ...headers }, 45000, 3000000)
}

async function request(url, headers, ms, maxBytes) {
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetchSource(url, { headers, signal: AbortSignal.timeout(ms) })
      if (res.status !== 200) {
        await res.body?.cancel()
        if (res.status >= 500 && !i) {
          await sleep(1600)
          continue
        }
        throw Error('HTTP ' + res.status + ' · ' + new URL(url).host)
      }
      if (!maxBytes) return res // ISO's full dataset is processed as a stream.
      const parts = []
      for await (const chunk of bounded(res, maxBytes)) parts.push(chunk)
      return Buffer.concat(parts)
    } catch (e) {
      if (i || e.message.startsWith('HTTP') || e instanceof RangeError) {
        if (e.message === 'fetch failed')
          throw Error(new URL(url).host + ' · ' + (e.cause?.code || '连接失败或发生重定向'))
        throw e
      }
      await sleep(1200)
    }
  }
}
async function* bounded(res, max) {
  let length = 0
  for await (const chunk of res.body) {
    length += chunk.length
    if (length > max) throw RangeError('文档超出下载限制')
    yield chunk
  }
}
export function download(url, headers) {
  const file = /(?:\.pdf|\/DOC_1)$/i.test(new URL(url).pathname)
  return request(url, headers, file ? 180000 : 45000, 24000000)
}

const labels = {
  resource_legal_amends_resource_legal: '修订法案',
  resource_legal_corrects_resource_legal: '勘误',
  resource_legal_proposes_to_amend_resource_legal: '修订提案',
  resource_legal_completes_resource_legal: '补充法案',
  resource_legal_repeals_resource_legal: '废止法案',
}
export function euDocuments(rows) {
  if (!rows.length || rows.length >= 1500) throw Error('CELLAR 返回为空或可能被截断')
  const docs = new Map()
  for (const r of rows) {
    const id = r.id.value,
      base = r.base.value,
      rel = r.rel?.value.split('#').pop()
    const consolidated = rel?.startsWith('act_consolidated')
    if (consolidated && !id.startsWith('0' + base.slice(1) + '-')) continue
    const doc = docs.get(id) || {
      key: consolidated ? id.split('-')[0] : id,
      ref: id,
      date: r.date.value,
      title: clean(r.title.value),
      kind: consolidated ? '合并文本' : rel ? labels[rel] || '关联文件' : '基础法规',
      bases: new Set(),
      url: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:' + encodeURIComponent(id),
    }
    doc.bases.add(base)
    if (!rel) doc.kind = '基础法规'
    const item = cellarFile(r)
    if (item) doc[item.ext] = item.file
    docs.set(id, doc)
  }
  const result = [],
    versions = new Map()
  for (const d of docs.values()) {
    const preferPdf = /^0(?:2015R0208|2015R0068|2015R0504|2014R1322)/.test(d.ref)
    d.file = preferPdf ? d.pdf || d.html : d.html || d.pdf
    d.ext = d.file === d.pdf ? 'pdf' : 'html'
    d.bases = [...d.bases].sort().join(' · ')
    if (d.kind === '合并文本') {
      const group = versions.get(d.key) || []
      if (group.length < 2) group.unshift(d)
      versions.set(d.key, group)
    } else result.push(d)
  }
  return [...versions.values()].flat().concat(result)
}

async function europe({ save, latest, baseline, get = download }) {
  const raw = await get(euQuery())
  const rows = JSON.parse(raw).results.bindings
  if (!roots.every((id) => rows.some((r) => r.base.value === id)))
    throw Error('CELLAR 法规关联结果不完整')
  const docs = euDocuments(rows)
  let errors = []
  let initial = 0
  for (const d of docs) {
    const last = latest(d.key)
    const upgradeBase = d.kind === '基础法规' && last?.ext === 'json'
    if (last?.date > d.date && !upgradeBase) continue
    if (last?.ref === d.ref && last.file === d[last.ext] && last.ext !== 'json') continue
    if (last?.ext === 'json' && !last.pending && !upgradeBase) continue
    const needsText = d.kind === '合并文本' || d.kind === '基础法规' || initial++ < 4 || !baseline
    if (errors.length >= 4 && needsText) continue
    try {
      if (!d.file || !needsText) throw Error('仅有目录记录')
      for (const ext of [d.ext, d.ext === 'pdf' ? 'html' : 'pdf']) {
        try {
          const bytes = await get(d[ext])
          const text = ext === 'html' ? html(bytes).text : await pdf(bytes)
          if (text.length < 200 || !/article|regulation|directive|corrigendum|decision/i.test(text))
            throw Error('正文格式异常')
          save({ ...d, ext, file: d[ext], text, bytes })
          break
        } catch (e) {
          if (ext !== d.ext || !d[ext === 'pdf' ? 'html' : 'pdf']) throw e
        }
      }
    } catch (e) {
      if (needsText) errors.push(d.ref + ' ' + e.message)
      if (!last) {
        const bytes = Buffer.from(
          JSON.stringify(
            rows.filter((r) => r.id.value === d.ref),
            null,
            2,
          ),
        )
        save({
          ...d,
          pending: Number(needsText),
          ext: 'json',
          file: euQuery(),
          bytes,
          text: [d.ref, d.date, d.title, d.bases, d.kind].join('\n'),
        })
      }
    }
  }
  if (errors.length) throw Error(errors.length + ' 份正文未获取 · ' + errors.slice(0, 2).join(' / '))
}

async function eurasia({ save, get = download }) {
  const bytes = await get(eec)
  const { text, links } = html(bytes, 'InfoPageText__Inner')
  if (!text.includes('031/2012') || text.length < 300) throw Error('EEC 目录结构变化')
  const files = links
    .map((h) => new URL(h, eec))
    .filter(
      (u) => u.protocol === 'https:' && ['eec.eaeunion.org', 'docs.eaeunion.org'].includes(u.hostname),
    )
    .map(String)
  save({
    key: 'index',
    ref: 'ТР ТС 031/2012',
    title: '农林拖拉机及挂车安全 · 法规、修订和标准清单',
    kind: '官方目录',
    url: eec,
    text: text + '\n' + files.join('\n'),
    bytes,
    ext: 'html',
  })
  const file = files.find((u) => /^https:\/\/eec\.eaeunion\.org\/upload\/.*\.pdf$/i.test(u))
  if (!file) throw Error('未找到基础法规 PDF')
  const raw = await get(file),
    body = await pdf(raw)
  if (!/031\s*\/\s*2012/.test(body.slice(0, 1200))) throw Error('基础法规标识不匹配')
  save({
    key: '031',
    ref: 'ТР ТС 031/2012',
    title: '农林拖拉机及挂车安全 · 基础文本（修订另见目录）',
    kind: '基础法规',
    url: file,
    bytes: raw,
    text: body,
    ext: 'pdf',
  })
}

const relevant =
  /\b(?:tractors?|harvesters?|harvesting (?:machinery|equipment)|threshers?|agricultural (?:implements?|machinery|equipment|mowers?)|forestry machinery|sprayers?|seeders?|planters?|seed drills?|ploughs?|plows?|tillage|harrows?|cultivators?|balers?|(?:fertili[sz]er|manure) spreaders?|interchangeable towed equipment)\b|agricultural and forestry vehicles|трактор|tracteur|65\.060\.(?:01|10|20|30|40|50)\b/i
export function standard(line) {
  const r = JSON.parse(line)
  if (!relevant.test(r.title?.en + ' ' + r.icsCode)) return
  if (!r.id || !r.reference || !r.title?.en || !r.currentStage) throw Error('ISO 字段缺失')
  const text = lines(
    [
      r.reference,
      r.title.en,
      'Stage ' + r.currentStage,
      'Edition ' + (r.edition ?? '—'),
      r.publicationDate,
      'Replaces ' + JSON.stringify(r.replaces ?? []),
      'Replaced by ' + JSON.stringify(r.replacedBy ?? []),
    ].join('\n'),
  )
  return {
    key: String(r.id),
    ref: r.reference,
    title: r.title.en,
    date: r.publicationDate || '',
    kind: '标准元数据',
    bases: (String(r.icsCode ?? '').match(/\b65\.060\.(?:01|10|20|30|40|50)\b/g) || [])
      .map((code) => 'ICS ' + code).join(' · '),
    url: 'https://www.iso.org/standard/' + encodeURIComponent(r.id) + '.html',
    file: iso,
    text,
    ext: 'json',
    bytes: Buffer.from(line),
  }
}
async function standards({ save }) {
  const decoder = new TextDecoder()
  let rest = '',
    matches = []
  for await (const chunk of bounded(await request(iso, {}, 150000), 240000000)) {
    const rows = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = rows.pop()
    for (const line of rows)
      if (line.trim() && relevant.test(line)) {
        const doc = standard(line)
        if (doc) matches.push(doc)
      }
  }
  rest += decoder.decode()
  if (rest.trim()) {
    const d = standard(rest)
    if (d) matches.push(d)
  }
  if (matches.length < 10) throw Error('ISO 数据集返回异常')
  matches.forEach(save)
}

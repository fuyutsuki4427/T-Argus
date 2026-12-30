import { clean, html, lines } from './content.js'
import { classifyEquipment } from './equipment.js'

const search = 'https://eping.wto.org/api/v1/azureSearch/getAll'
export const defaultTerms = [
  'tractor',
  'harvester',
  'sprayer',
  'plough',
  'seeder',
  'planter',
  'baler',
  'mower',
  'cultivator',
  'thresher',
]
const relevant =
  /\b(?:tractors?|traktor\w*|tracteurs?|tractores|trator(?:es)?|harvesters?|harvesting|combines?|threshers?|threshing|implements?|sprayers?|seeders?|planters?|ploughs?|plows?|tillage|harrows?|cultivators?|balers?|mowers?|spreaders?|front[- ]loaders?|interchangeable (?:towed|mounted) equipment)\b|agricultural and forestry vehicles|трактор|拖拉机|收获机|农机具|65\.060\.(?:01|10|20|30|40|50)\b|\bHS\s+[:(]?\s*(?:8701|8432|8433|8424[.\s]?82)/i
const agriculture =
  /agricultur|agricol|agrícol|forest(?:ry|ier|al)|\bfarm(?:s|ing)?\b|65\.060\.(?:01|10|20|30|40|50)\b|\bHS\s+[:(]?\s*(?:8432|8433|8424[.\s]?82)|农机|收获机/i
const equipmentContext =
  /\b(?:machinery|equipment|combine harvesters?|forage harvesters?|seed drills?|rotary tillers?|crop protection sprayers?|(?:grain|rice) threshers?|mower[- ]conditioners?)\b/i
const lawnAndGarden = /\b(?:lawn|garden)\b|\btrimmers?\b/i
const plain = (s) => s ? html(Buffer.from(String(s))).text : ''

// Append to the original ePing layout so pre-upgrade citations retain their line numbers.
function fullFields(row) {
  const extra = []
  for (const [name, field] of [
    ['Product coverage', 'productsFreeText'],
    ['Description', 'description'],
    ['Title', 'title'],
  ]) {
    const short = row[field + 'Plain']
    const full = plain(row[field])
    if (short && clean(full).length > clean(short).length)
      extra.push(name + ' (full) ' + full)
  }
  return extra
}
function supplement(row) {
  const extra = []
  for (const [label, key] of [
    ['Proposed adoption', 'proposedAdoptionDate'],
    ['Proposed entry into force', 'proposedEntryIntoForceDate'],
  ]) {
    if (row[key] && row[key + 'Text']?.trim())
      extra.push(label + ' · conditions / transition\n' + row[key + 'Text'])
    if (row[key + 'ToBeDetermined']) extra.push(label + ' · to be determined')
  }
  if (row.proposedEntryIntoForceFromAdoption6Months)
    extra.push('Proposed entry into force · 6 months from adoption')
  for (const field of [row.relevantDocumentTitle, row.description]) {
    const references = html(Buffer.from(String(field || '')))
    for (const href of references.links)
      if (/^https?:\/\//i.test(href) && !references.text.includes(href)) extra.push('Reference ' + href)
  }
  return extra.join('\n')
}

export function notification(row, file) {
  const ref = clean(row.documentSymbol || '')
  const date = row.distributionDate?.slice(0, 10)
  if (!ref || !/^\d+$/.test(row.id) || !/^\d{4}-\d\d-\d\d$/.test(date))
    throw Error('ePing 缺少有效的 ID、编号或分发日期')
  const title = row.titlePlain || plain(row.title)
  const description = row.descriptionPlain || plain(row.description)
  const products = row.productsFreeTextPlain || plain(row.productsFreeText)
  const expanded = fullFields(row)
  const hs = row.hsCodeText && 'HS ' + row.hsCodeText
  const wording = [title, description, products, ...expanded].filter(Boolean).join('\n')
  const scope = [wording, row.icsCodeText, hs].filter(Boolean).join('\n')
  const domains = classifyEquipment({ source: 'WTO', body: scope })
  if (!relevant.test(scope) && !domains.length) return
  const garden = lawnAndGarden.test(wording)
  if (garden && !classifyEquipment({ body: wording }).length) return
  const generalMachinery = /\b65\.060\.01\b/.test(scope) && /\bagricultural (?:machinery|equipment)\b/i.test(scope)
  if (!domains.includes('tractor') && !generalMachinery &&
      (!domains.length || !(agriculture.test(scope) || equipmentContext.test(scope)))) return
  const url = 'https://eping.wto.org/en/Search?viewData=' + encodeURIComponent(ref)
  const text = lines([
    ref, row.notifyingMember, row.notificationType, 'Distributed ' + date, title,
    products, hs, row.icsCodeText && 'ICS ' + row.icsCodeText,
    description, plain(row.objectivesFreeText), plain(row.relevantDocumentTitle),
    row.commentDeadlineDate && 'Comment deadline ' + row.commentDeadlineDate.slice(0, 10),
    (row.proposedAdoptionDate || row.proposedAdoptionDateText) &&
      'Proposed adoption ' + (row.proposedAdoptionDate || row.proposedAdoptionDateText),
    (row.proposedEntryIntoForceDate || row.proposedEntryIntoForceDateText) &&
      'Proposed entry into force ' + (row.proposedEntryIntoForceDate || row.proposedEntryIntoForceDateText),
    row.publicationDate && 'Publication ' + row.publicationDate,
    row.linkToNotification, row.notifiedDocumentLink, ...expanded, supplement(row),
  ].filter(Boolean).join('\n'))
  return {
    key: String(row.id), ref, date,
    title: clean([row.notifyingMember, title || products || ref].filter(Boolean).join(' · ')).slice(0, 320),
    kind: agriculture.test(scope) ? '农林相关通报' : '通报 · 适用性待核',
    url, file, text, bytes: Buffer.from(JSON.stringify(row, null, 2)), ext: 'json',
  }
}

export async function scanNotifications({ save, get }) {
  const configured = new URLSearchParams(process.env.WTO_QUERY).get('freeText')
  const terms = configured?.split(',').map((term) => term.trim()).filter(Boolean)
  const searchTerms = process.env.WTO_QUERY ? (terms?.length ? [...new Set(terms)] : ['tractor']) : defaultTerms
  const pageSize = 100
  const seenIds = new Set()
  const matches = []
  for (const term of searchTerms) {
    const pageIds = new Set()
    let total
    for (let page = 1; ; page++) {
      const query = new URLSearchParams({
        language: 1, page, pageSize, sortBy: 'distributionDate', sortDirection: 'desc', freeText: term,
      })
      const file = search + '?' + query
      const data = JSON.parse(await get(file))
      total ??= data.totalCount
      if (!Number.isSafeInteger(total) || total < 0 || total > 5000 || data.isServiceBusy ||
          data.isCountExceeded || data.totalCount !== total || data.currentPage !== page ||
          data.pageSize !== pageSize || !Array.isArray(data.items) ||
          data.items.length !== Math.min(pageSize, total - pageIds.size))
        throw Error('ePing 返回异常、总数变化或超出 5000 条 · 第 ' + page + ' 页')
      for (const row of data.items) {
        const doc = notification(row, file)
        const id = String(row.id)
        if (pageIds.has(id)) throw Error('ePing 分页重复，稍后重新采集')
        pageIds.add(id)
        if (doc && !seenIds.has(id)) matches.push(doc)
        seenIds.add(id)
      }
      if (pageIds.size === total) break
    }
  }
  if (!matches.length) throw Error('ePing 未识别到农机通报，需核对检索条件')
  for (const doc of matches) save(doc)
}

import { clean, html, lines } from './content.js'

const search = 'https://eping.wto.org/api/v1/azureSearch/getAll'
const relevant = /\b(?:tractors?|tracteurs?|tractores|trator(?:es)?)\b|agricultural and forestry vehicles|трактор|65\.060\.10/i
const agriculture = /agricultur|agricol|agrícol|forest(?:ry|ier|al)|\bfarm\b|65\.060\.10/i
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
  const scope = [title, description, products, row.icsCodeText, ...expanded].join(' ')
  if (!relevant.test(scope)) return
  const url = 'https://eping.wto.org/en/Search?viewData=' + encodeURIComponent(ref)
  const text = lines([
    ref, row.notifyingMember, row.notificationType, 'Distributed ' + date, title,
    products, row.hsCodeText && 'HS ' + row.hsCodeText, row.icsCodeText && 'ICS ' + row.icsCodeText,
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
  const term = new URLSearchParams(process.env.WTO_QUERY).get('freeText')?.trim() || 'tractor'
  const pageSize = 100
  const ids = new Set(), matches = []
  let total
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({
      language: 1, page, pageSize, sortBy: 'distributionDate', sortDirection: 'desc', freeText: term,
    })
    const file = search + '?' + query
    const data = JSON.parse(await get(file))
    total ??= data.totalCount
    if (!Number.isSafeInteger(total) || total <= 0 || total > 5000 || data.isServiceBusy ||
        data.isCountExceeded || data.totalCount !== total || data.currentPage !== page ||
        data.pageSize !== pageSize || !Array.isArray(data.items) ||
        data.items.length !== Math.min(pageSize, total - ids.size))
      throw Error('ePing 返回异常、总数变化或超出 5000 条 · 第 ' + page + ' 页')
    for (const row of data.items) {
      const doc = notification(row, file)
      if (ids.has(String(row.id))) throw Error('ePing 分页重复，稍后重新采集')
      ids.add(String(row.id))
      if (doc) matches.push(doc)
    }
    if (ids.size === total) break
  }
  if (!matches.length) throw Error('ePing 未识别到拖拉机通报，需核对检索条件')
  for (const doc of matches) save(doc)
}

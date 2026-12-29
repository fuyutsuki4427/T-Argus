import { html, pdf } from './content.js'
import { cellarFile, euQuery } from './eu.js'

const astra = 'https://www.astra.admin.ch'
const consultations = astra + '/de/laufende-vernehmlassungen'
const wto = /^https:\/\/members\.wto\.org\/crnattachments\/\d{4}\/(?:TBT|SPS)\/(?:[\w-]+\/)*[\w.-]+\.pdf$/i
const officialPdf =
  /^https:\/\/(?:www\.astra\.admin\.ch\/dam\/|unece\.org\/sites\/default\/files\/|(?:www\.)?tbs\.go\.tz\/uploads\/|www\.govinfo\.gov\/content\/pkg\/|assets\.publishing\.service\.gov\.uk\/media\/|www\.gov\.br\/)[^\s?#\\]+\.pdf$/i

export function celexIds(text) {
  const ids = new Set()
  const pattern =
    /\b3\d{4}[RLD]\d{4}\b|\b(?:regulation|règlement|verordnung)(?: délégué)?\s*\((?:EU|UE|EC|CE|EG)\)\s*(No\.?|n°|Nr\.)?\s*(\d{1,4})\s*\/\s*(\d{1,4})\b/gi
  for (const [match, prefix, first, second] of text.matchAll(pattern)) {
    if (!first) {
      ids.add(match.toUpperCase())
      continue
    }
    const oldNumbering = +first < 2015 || (prefix && +second >= 1958 && +second < 2015)
    const [year, number] = oldNumbering ? [second, first] : [first, second]
    if (+year >= 1958 && +year < 2100) ids.add('3' + year + 'R' + number.padStart(4, '0'))
  }
  return [...ids]
}

function euId(url) {
  const m =
    /^https?:\/\/(?:eur-lex\.europa\.eu|data\.europa\.eu)\/eli\/(reg|dir|dec)(?:_del|_impl)?\/(\d{4})\/(\d{1,4})\/oj(?:\/[a-z]{3})?$/i.exec(
      url,
    )
  if (m) return '3' + m[2] + { reg: 'R', dir: 'L', dec: 'D' }[m[1].toLowerCase()] + m[3].padStart(4, '0')
  if (/^https?:\/\/eur-lex\.europa\.eu\//i.test(url))
    return /CELEX(?::|%3A)(3\d{4}[RLD]\d{4})\b/i.exec(url)?.[1].toUpperCase()
}

// Only follow document links from the official record. Never fetch arbitrary model-supplied URLs.
export function targets(row) {
  const files = new Map(),
    ids = new Set()
  const add = (value, role) => {
    const page = html(Buffer.from(value || ''))
    const links = [...page.links, ...(page.text.match(/https?:\/\/[^\s,;<>"']+/gi) || [])]
    for (const url of links) {
      if (files.has(url) || /(?:\.\.|%2e|%2f|%5c|\\)/i.test(url)) continue
      if (wto.test(url) || officialPdf.test(url)) files.set(url, { role, url, name: url.split('/').at(-1) })
      const id = euId(url)
      if (id) ids.add(id)
    }
    for (const id of celexIds(page.text)) ids.add(id)
  }
  add(row.notifiedDocumentLink, '附件')
  add(row.relevantDocumentTitle, '引用')
  add(row.description || row.descriptionPlain, '引用')
  if (
    /\/CHE\//.test(row.documentSymbol) &&
    /VTS|technical requirements for road vehicles/i.test(row.title + row.description) &&
    /www\.fedlex\.admin\.ch\/.*consultation-procedures/.test(row.notifiedDocumentLink)
  )
    files.set(consultations, { role: '说明', url: consultations, name: 'ASTRA · 道路交通修订说明' })
  for (const id of ids) {
    const url = 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:' + id
    files.set(url, { role: '引用', url, id, name: '欧盟 · ' + id })
  }
  return [...files.values()]
}

async function swissReport(get, distribution) {
  const index = html(await get(consultations))
  const pages = index.links.filter((href) =>
    /^\/de\/[a-z-]*vernehmlassung[a-z-]*(?:strassenverkehr|vts)[a-z-]*$/.test(href),
  )
  const matches = []
  for (const path of pages.slice(0, 5)) {
    const origin = astra + path
    const page = html(await get(origin))
    const date = /Veröffentlicht am (\d+)\. (\S+) (\d{4})/.exec(page.text)
    if (!date || !/\bVTS\b/.test(page.text)) continue
    const month = 'Januar Februar März April Mai Juni Juli August September Oktober November Dezember'
      .split(' ')
      .indexOf(date[2])
    const delay = (Date.parse(distribution) - Date.UTC(+date[3], month, +date[1])) / 86400000
    if (month < 0 || !(delay >= 0 && delay <= 45)) continue
    for (const file of page.links) {
      if (file.startsWith(astra + '/dam/') && officialPdf.test(file) && /Erl.*Bericht/i.test(file))
        matches.push({ file, origin, ext: 'pdf' })
    }
  }
  if (matches.length !== 1) throw Error('未定位唯一同期开启的 VTS 说明')
  return matches[0]
}

async function euFiles(ids, get) {
  const result = new Map()
  if (!ids.length) return result
  const data = JSON.parse(await get(euQuery(ids, true)))
  for (const row of data.results.bindings) {
    const item = cellarFile(row)
    const id = row.id.value
    if (item && ids.includes(id) && (!result.has(id) || item.ext === 'html')) result.set(id, item)
  }
  return result
}

export async function collectFiles(plan, date, get, save) {
  const errors = []
  const ids = plan.filter((t) => t.id).map((t) => t.id)
  let eu
  for (const target of plan) {
    try {
      let item = { file: target.url, ext: 'pdf' }
      if (target.id) {
        eu ??= euFiles(ids, get)
        item = (await eu).get(target.id)
        if (!item) throw Error('CELLAR 未提供英文正文')
      } else if (target.url === consultations) {
        item = await swissReport(get, date)
      } else if (!wto.test(target.url) && !officialPdf.test(target.url)) {
        throw Error('不支持的官方地址')
      }
      const bytes = await get(item.file)
      const body = item.ext === 'pdf' ? await pdf(bytes) : html(bytes).text
      if (item.ext === 'html' && (body.length < 200 || !/article|regulation|directive|decision/i.test(body)))
        throw Error('法规正文无法识别')
      if (target.url === consultations && !/Strassenverkehr/i.test(body.slice(0, 1200)))
        throw Error('说明主题不符')
      save({ ...target, ...item, body, bytes })
    } catch (e) {
      errors.push(target.name + ' · ' + e.message.slice(0, 100))
    }
  }
  return errors
}

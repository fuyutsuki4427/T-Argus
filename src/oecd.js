import { html, pdf } from './content.js'

export const oecd = 'https://www.oecd.org/en/topics/tractors.html'
const directory = 'https://www.oecd.org/content/dam/oecd/en/topics/policy-sub-issues/tractors/'
const law = 'https://legalinstruments.oecd.org/en/instruments/OECD-LEGAL-0334'
const instrument = 'https://legalinstruments.oecd.org/api/instruments/OECD-LEGAL-0334?lang=en'
const headers = { 'User-Agent': 'T-Argus/0.1.1 (Tractor Codes monitor)' }
const defaults = new Map([
  ['amendments', directory + '00B-CoverPage-EN.pdf'],
  ['general', directory + '01-General-texts-EN.pdf'],
  ...Array.from({ length: 9 }, (_, i) => {
    const id = String(i + 2)
    return [id, directory + id.padStart(2, '0') + '-Code' + id + '-EN.pdf']
  }),
])

export function codeEdition(id, text) {
  const first = text.slice(0, 1000)
  const matches = id === 'general' ? /General Texts/i.test(first) && /tractor/i.test(first)
    : id === 'amendments' ? /amendments/i.test(first) && /tractor codes/i.test(first)
    : new RegExp('\\bCODE\\s+' + id + '\\b', 'i').test(first)
  const year = first.match(/\b20\d\d\b/)?.[0]
  if (!matches || !year) throw Error('PDF 文件编号或年份异常')
  return year
}

function legalRecord(raw) {
  const data = JSON.parse(raw)
  const date = data.statusSummary?.lastAmendmentDate
  const rows = data.changeHistory?.update
  if (data.key !== 'OECD/LEGAL/0334' || !Array.isArray(rows) || !rows.some((r) => r.date === date) ||
      !/^\d{4}-\d\d-\d\d$/.test(date)) throw Error('OECD 决定修订记录异常')
  return {
    key: '0334', ref: data.key, kind: '修订沿革', title: 'OECD 拖拉机试验规则 · 理事会决定修订记录',
    url: law, file: instrument, date, ext: 'json',
    text: [data.key, ...rows.map((r) => [r.date, ...(r.OLISRef || []).map((v) => v.uri)].join(' '))].join('\n'),
    bytes: Buffer.from(JSON.stringify({ key: data.key, lastAmendmentDate: date, changeHistory: data.changeHistory }, null, 2)),
  }
}

export async function scanCodes({ save, get }) {
  const files = new Map(defaults)
  // The topic page can be unavailable even when all official PDFs are accessible.
  try {
    const { links } = html(await get(oecd, { ...headers, Accept: 'text/html' }))
    for (const href of links) {
      const url = new URL(href, oecd)
      if (!url.href.startsWith(directory) || !/\.pdf$/i.test(url.pathname)) continue
      const match = url.pathname.match(/\/(?:\d+[-_])?code[-_ ]?(10|[2-9])[-_]en/i)
      if (match) files.set(match[1], url.href)
      if (/\/00B-CoverPage-EN/i.test(url.pathname)) files.set('amendments', url.href)
      if (/\/01-General-texts-EN/i.test(url.pathname)) files.set('general', url.href)
    }
  } catch {
    // Validate the fixed links against the independent amendment register below.
  }
  const errors = [], editions = new Set()
  let legal
  try {
    legal = legalRecord(await get(instrument))
    save(legal)
  } catch (e) {
    errors.push('理事会决定 ' + e.message)
  }
  for (const [id, url] of files) {
    try {
      const bytes = await get(url, { ...headers, Accept: 'application/pdf' })
      const text = await pdf(bytes)
      const year = codeEdition(id, text)
      editions.add(year)
      const ref = { amendments: '修订说明', general: '通则' }[id] || 'Code ' + id
      const title = 'OECD Tractor Codes · ' + ref + ' · ' + year
      save({ key: id, ref, title, kind: '试验规则', url, ext: 'pdf', bytes, text })
    } catch (e) {
      errors.push(id + ' ' + e.message)
    }
  }
  if (editions.size > 1 || (legal && [...editions].some((y) => y < legal.date.slice(0, 4))))
    errors.push('年度不一致或 PDF 落后于决定修订年份，请核对 OECD 目录')
  if (errors.length) throw Error(errors.join(' / '))
}

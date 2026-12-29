import { parse } from 'parse5'
import { extractText } from 'unpdf'
import { diffLines } from 'diff'
import { createHash } from 'node:crypto'

export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const clean = (s) =>
  s
    .normalize('NFC')
    .replace(/[\u00ad\u200b\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
export const lines = (s) => s.split('\n').map(clean).filter(Boolean).join('\n')

export function html(bytes, scope = 'body') {
  const tree = parse(bytes.toString())
  const links = [],
    parts = []
  function walk(node, active) {
    const tag = node.tagName
    if (['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header'].includes(tag)) return
    const attrs = Object.fromEntries((node.attrs || []).map((a) => [a.name, a.value]))
    active ||= tag === scope || attrs.class?.split(' ').includes(scope)
    if (active) {
      if (node.nodeName === '#text') parts.push(node.value.replace(/\s+/g, ' '))
      if (['br', 'p', 'div', 'tr', 'li', 'summary', 'h1', 'h2', 'h3', 'h4'].includes(tag))
        parts.push('\n')
      if (tag === 'td') parts.push(' ')
      if (tag === 'a' && attrs.href) links.push(attrs.href)
    }
    for (const child of node.childNodes || []) walk(child, active)
    if (active && ['p', 'div', 'tr', 'li', 'summary', 'h1', 'h2', 'h3', 'h4'].includes(tag))
      parts.push('\n')
  }
  walk(tree, false)
  return { text: lines(parts.join('')), links: [...new Set(links)] }
}
export async function pdf(bytes) {
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw Error('响应不是 PDF')
  const { text } = await extractText(new Uint8Array(bytes))
  if (text.join('').trim().length < 150) throw Error('PDF 缺少可提取文字，需人工核查')
  return text.map((v, i) => '〔PDF ' + (i + 1) + '〕\n' + lines(v)).join('\n')
}
export function compare(before, after) {
  if (!before) return []
  const changes = diffLines(before + '\n', after + '\n', { timeout: 1200, maxEditLength: 8000 })
  if (!changes) return null
  let a = 1,
    b = 1,
    section = '',
    page = '',
    result = []
  for (const part of changes) {
    const type = part.added ? '+' : part.removed ? '-' : '='
    for (const s of part.value.trimEnd().split('\n')) {
      if (type !== '-' && /^〔PDF \d+〕$/.test(s)) page = s
      if (type !== '-' && /^(Article \d+\w*|ANNEX [IVX]+|Статья \d+.*)$/i.test(s))
        section = s.slice(0, 90)
      if (type !== '=') result.push({ type, n: type === '+' ? b : a, section: page || section, text: s })
      if (type !== '+') a++
      if (type !== '-') b++
    }
  }
  // Keep all edits for audit, separate likely editorial changes for triage.
  const notes = (s) => s.replace(/\( \d+ \)/g, '( # )')
  const removed = new Set(result.filter((x) => x.type === '-').map((x) => notes(x.text)))
  const added = new Set(result.filter((x) => x.type === '+').map((x) => notes(x.text)))
  for (const r of result) {
    r.editorial =
      /^(?:[►▼]|0\d{4}R\d+ — |\( \d+ \) |L \d+$|\d{1,2}\.\d{1,2}\.\d{4}$)/.test(r.text) ||
      (r.text !== notes(r.text) && removed.has(notes(r.text)) && added.has(notes(r.text)))
  }
  return result
}
const topics = [
  [
    /\bUTTO\b|tractor transmission oil|wet brakes?\b/i,
    '油液与湿式制动',
    '核对共用油池、油品等级、湿式摩擦兼容性与供应商检测报告',
  ],
  [/brak(e|ing)|тормоз/i, '制动系统', '核对适用车辆类别、制动功能及试验报告'],
  [
    /roll.over|\brops\b|falling objects?|защитн.{1,8}конструк/i,
    '防护装置',
    '复查防翻架、驾驶室及防落物试验覆盖范围',
  ],
  [/emission|pollutant|выброс/i, '发动机排放', '核对发动机族、排放阶段和装机条件'],
  [/lighting|signalling|headlamp/i, '灯光信号', '核对安装位置、可见角和灯具批准文件'],
  [/artificial intelligence|AI systems/i, '人工智能', '排查安全相关软件功能及其在型式批准中的适用性'],
  [
    /certificate of conformity|type.approval|сертификац/i,
    '认证资料',
    '核对型式批准文件、变型范围及一致性证书',
  ],
  [/noise|шум/i, '噪声', '复查测点、工况和限值'],
]
export function hints(text, changes) {
  const lubricant = /\bUTTO\b|tractor transmission oil|ICS 75\.100/i.test(text)
  const rows = changes?.length
    ? changes
    : text.split('\n').map((text, i) => ({ n: i + 1, text, type: '+' }))
  return topics.flatMap(([re, name, action]) => {
    if (lubricant && name === '制动系统') return []
    const hit = rows.find((r) => !r.editorial && re.test(r.text))
    return hit ? [{ name, action, n: hit.n, type: hit.type }] : []
  })
}

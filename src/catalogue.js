import { parse } from 'parse5'
import { clean } from './content.js'

const host = 'https://committee.iso.org'
export const catalogues = [
  host + '/ics/65.060.10/x/',
  host + '/ics/65.060.50/x/',
  host + '/ics/65.060.20/x/',
  host + '/ics/65.060.30/x/',
  host + '/ics/65.060.40/x/',
  host + '/ics/65.060.01/x/',
  ...['47012', '47022', '47032'].map((id) => host + '/committee/' + id + '/x/catalogue/'),
]
const committees = { 47012: 'TC 23/SC 2', 47022: 'TC 23/SC 3', 47032: 'TC 23/SC 4' }
function catalogueLabel(file) {
  const [, type, id] = new URL(file).pathname.split('/')
  return type === 'ics' ? 'ICS ' + id : committees[id]
}
function* elements(node) {
  if (node.tagName) yield node
  for (const child of node.childNodes || []) yield* elements(child)
}
const attr = (node, key) => node.attrs.find((a) => a.name === key)?.value || ''
const content = (node) => node.value || (node.childNodes || []).map(content).join('')

export function catalogue(bytes, file) {
  const source = bytes.toString()
  const tree = parse(source, { sourceCodeLocationInfo: true })
  const docs = []
  for (const row of elements(tree)) {
    if (row.tagName !== 'tr') continue
    const nodes = [...elements(row)]
    const field = (name) => nodes.find((n) => attr(n, 'class').split(/\s+/).includes(name))
    const name = field('entry-name')
    const stageCell = nodes.find((n) => attr(n, 'data-title') === 'Stage')
    if (!name && !stageCell) continue
    const id = nodes.map((n) => attr(n, 'href').match(/^\/standard\/(\d+)\.html(?:\?|$)/)).find(Boolean)?.[1]
    const stage = stageCell && clean(content(stageCell))
    const title = clean(content(field('entry-description') || {}))
    const ref = name && clean(content(name))
    if (!id || !ref || !title || !/^\d\d\.\d\d$/.test(stage))
      throw Error('ISO 目录行缺少编号、标题或阶段 · ' + (ref || file))
    const loc = row.sourceCodeLocation
    docs.push({
      key: id, ref, title, kind: '标准目录 · ' + stage,
      url: host + '/standard/' + id + '.html',
      file, text: [ref, title, 'Stage ' + stage].join('\n'),
      ext: 'html', bytes: Buffer.from(source.slice(loc.startOffset, loc.endOffset)),
    })
  }
  return docs
}

export async function scanCatalogues({ save, get }) {
  const docs = new Map()
  for (const file of catalogues) {
    const rows = catalogue(await get(file), file)
    const label = catalogueLabel(file)
    if (rows.length < 10) throw Error('ISO 目录异常或不完整 · ' + file)
    for (const d of rows) {
      const prior = docs.get(d.key)
      if (prior && prior.doc.text !== d.text) throw Error('ISO 各目录内容不一致 · ' + d.ref)
      if (!prior) docs.set(d.key, { doc: d, bases: new Set([label]) })
      else prior.bases.add(label)
    }
  }
  for (const { doc, bases } of docs.values()) save({ ...doc, bases: [...bases].join(' · ') })
}

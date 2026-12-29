export function readLines(rows, { keyword, start, offset }, limit = 3000) {
  if (!rows) return '无此档案'
  const search = keyword.toLowerCase()
  const output = []
  let remaining = limit - 100
  for (let i = start - 1; i < rows.length; i++) {
    const line = rows[i]
    const pos = search ? line.toLowerCase().indexOf(search) : 0
    if (pos < 0) continue
    const prefix = 'L' + (i + 1) + ' | '
    const from =
      i === start - 1 && offset > 0 ? offset : line.length > limit - 130 ? Math.max(0, pos - 300) : 0
    if (from && from >= line.length) continue
    const room = remaining - prefix.length - 1
    if (output.length && (line.length - from > room || output.length >= 100)) {
      output.push('〔续读 start=' + (i + 1) + '〕')
      break
    }
    output.push(prefix + line.slice(from, from + room))
    if (from + room < line.length) {
      output.push('〔本行未完，续读 start=' + (i + 1) + ' offset=' + (from + room) + '〕')
      break
    }
    remaining -= prefix.length + line.length - from + 1
  }
  return output.join('\n') || '无结果'
}

const tractor =
  /\b(?:tractors?|traktor(?:en)?|tracteurs?|tractores|UTTO|wet brakes?)\b|agricol|forstwirtschaft|трактор|拖拉机/i
const technical =
  /Table(?:au)? \d|Tabelle \d|performance levels|viscosity|remorques?|anhäng|brems|freinage|cybers|software.update|coupling|attelage|sattelkupp|übergangs/i
export function fileIndex(rows) {
  const focused = [],
    supporting = []
  let page = 0
  for (const [i, line] of rows.entries()) {
    const marker = /^〔PDF (\d+)〕$/.exec(line)
    if (marker) page = Number(marker[1])
    if (line.includes('.....')) continue
    const list = tractor.test(line) ? focused : technical.test(line) ? supporting : null
    if (!list || i - (list.at(-1)?.index ?? -9) < 9) continue
    list.push({ index: i, text: (page ? 'p' + page + ' ' : '') + 'L' + (i + 1) + ' ' + line.slice(0, 100) })
  }
  // Keep hits from later annexes even when the introduction mentions tractors repeatedly.
  const sample = (hits, limit) =>
    hits.length <= limit
      ? hits
      : Array.from({ length: limit }, (_, i) => hits[Math.round((i * (hits.length - 1)) / (limit - 1))])
  return [...sample(focused, 10), ...sample(supporting, 6)].map((e) => e.text)
}

export function evidencePage(body, line) {
  for (let i = line - 1; i >= 0; i--) {
    const marker = /^〔PDF (\d+)〕$/.exec(body[i])
    if (marker) return Number(marker[1])
  }
}

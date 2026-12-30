export const REG_SORT_MODES = ['date_desc', 'date_asc', 'captured_desc', 'todo_first', 'due_asc', 'source_ref']
export const INTEL_SORT_MODES = ['score_desc', 'date_desc', 'date_asc', 'captured_desc', 'todo_first']

const precisionRank = { day: 3, month: 2, year: 1, none: 0 }

function latestYear(value, pattern) {
  let latest = 0
  for (const match of (value || '').matchAll(pattern)) {
    const year = Number(match[1])
    if (year >= 1950 && year <= 2100) latest = Math.max(latest, year)
  }
  return latest
}

export function inferDocDate(doc) {
  const date = String(doc.date ?? '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return { sortDate: date, datePrecision: 'day' }
  if (/^\d{4}-\d{2}$/.test(date)) return { sortDate: date + '-00', datePrecision: 'month' }
  if (/^\d{4}$/.test(date)) return { sortDate: date + '-00-00', datePrecision: 'year' }

  if (!doc.cluster) {
    const year = latestYear(doc.ref, /(?:^|[:/])((?:19|20)\d{2})(?![0-9])/g) ||
      latestYear(doc.title, /\b((?:19|20)\d{2})\b/g)
    if (year) return { sortDate: year + '-00-00', datePrecision: 'year' }
  }
  return { sortDate: '', datePrecision: 'none' }
}

function dateFields(doc) {
  if (doc.sortDate != null && doc.datePrecision != null) return doc
  const inferred = inferDocDate(doc)
  return {
    sortDate: doc.sortDate ?? inferred.sortDate,
    datePrecision: doc.datePrecision ?? inferred.datePrecision,
  }
}

function compareDates(left, right, direction) {
  if (!left || !right) return Number(Boolean(right)) - Number(Boolean(left))
  return direction * left.localeCompare(right)
}

export function compareDocs(a, b, mode = 'date_desc') {
  const left = dateFields(a)
  const right = dateFields(b)
  const capturedA = a.captured || ''
  const capturedB = b.captured || ''
  const idDesc = (b.id ?? 0) - (a.id ?? 0)
  const ascending = mode === 'date_asc'
  const dateOrder = compareDates(left.sortDate, right.sortDate, ascending ? 1 : -1)
  const capturedDesc = capturedB.localeCompare(capturedA)
  const recentFirst = dateOrder || capturedDesc || idDesc
  const changesFirst = Number(b.event === '变更') - Number(a.event === '变更')

  switch (mode) {
    case 'captured_desc':
      return capturedB.slice(0, 10).localeCompare(capturedA.slice(0, 10)) || changesFirst || recentFirst
    case 'todo_first': {
      const pendingA = !a.reviewed && a.event !== '建档'
      const pendingB = !b.reviewed && b.event !== '建档'
      return Number(pendingB) - Number(pendingA) || changesFirst ||
        (b.score || 0) - (a.score || 0) || recentFirst
    }
    case 'due_asc':
      return compareDates(a.nextDate, b.nextDate, 1) || recentFirst
    case 'source_ref':
      return (a.source || '').localeCompare(b.source || '') ||
        (a.ref || '').localeCompare(b.ref || '', undefined, { numeric: true, sensitivity: 'base' }) ||
        dateOrder || idDesc
    case 'score_desc':
      return (b.score ?? -1) - (a.score ?? -1) || recentFirst
    case 'date_asc':
    case 'date_desc':
    default: {
      const precisionDesc = (precisionRank[right.datePrecision] ?? 0) -
        (precisionRank[left.datePrecision] ?? 0)
      const tieBreak = precisionDesc || capturedDesc || idDesc
      return dateOrder || (ascending ? -tieBreak : tieBreak)
    }
  }
}

export function sortDocs(docs, mode = 'date_desc') {
  return [...docs].sort((a, b) => compareDocs(a, b, mode))
}

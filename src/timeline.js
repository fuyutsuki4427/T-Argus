const day = 86400000
function iso(value) {
  const date = value?.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return
  const ms = Date.parse(date)
  if (Number.isFinite(ms) && new Date(ms).toISOString().startsWith(date)) return date
}

export function notificationDates(row) {
  const events = []
  function add(name, key, value, note = '') {
    const date = iso(value)
    if (date || note) events.push({ name, key, date, note })
  }
  add('通报分发', 'distributed', row.distributionDate)
  add('评议截止', 'comment', row.commentDeadlineDate)
  for (const [name, type, key] of [
    ['拟通过', 'adoption', 'proposedAdoptionDate'],
    ['拟生效', 'entry', 'proposedEntryIntoForceDate'],
  ]) {
    const note = [
      row[key + 'ToBeDetermined'] && '待定',
      type === 'entry' && row.proposedEntryIntoForceFromAdoption6Months && '通过后 6 个月',
      row[key + 'Text']?.trim(),
    ]
      .filter(Boolean)
      .join('\n')
    add(name, type, row[key], note)
  }
  add('公布', 'published', row.publicationDate)
  return events
}

// Only absolute, explicitly stated dates. Preserve the line to check exceptions and scope.
export function applicationDates(body) {
  const events = []
  for (const [i, line] of body.split('\n').entries()) {
    const match =
      /^(?:It|This (?:Regulation|Directive|Decision)) shall (apply from|enter into force on) (\d{1,2}) ([A-Za-z]+) (\d{4})\b/i.exec(
        line,
      )
    if (!match) continue
    const month =
      'january february march april may june july august september october november december'
        .split(' ')
        .indexOf(match[3].toLowerCase()) + 1
    const date = iso([match[4], String(month).padStart(2, '0'), match[2].padStart(2, '0')].join('-'))
    if (date)
      events.push({
        key: 'application',
        name: /apply/i.test(match[1]) ? '文本适用日' : '文本生效日',
        date,
        line: i + 1,
      })
  }
  return events
}

export function timing(events, today = new Date().toISOString().slice(0, 10)) {
  if (!events.length) return
  const days = (e) => (Date.parse(e.date) - Date.parse(today)) / day
  const deadline = events.find((e) => e.key === 'comment' && e.date)
  const dates = events
    .filter((e) => e.date && ['comment', 'adoption', 'entry', 'application'].includes(e.key))
    .sort((a, b) => a.date.localeCompare(b.date))
  const next = dates.find((e) => days(e) >= 0)
  const closed = deadline && days(deadline) < 0
  let stage = closed ? '评议已截止 · 等待发布确认' : '时间待核'
  let action = '跟踪正式发布、通过和实施信息'
  let priority = '跟踪'
  if (next) {
    const left = days(next)
    const remaining = left === 0 ? '今天' : '剩 ' + left + ' 天'
    stage = (closed ? '评议已截止 · ' : '') + next.name + ' · ' + remaining
    priority = left <= 14 ? '紧急' : left <= 60 ? '优先' : '跟踪'
    action =
      next.key === 'comment'
        ? '评议中，确认适用机型，汇总评议意见'
        : next.key === 'adoption'
          ? '跟踪通过文本及修订差异'
          : '准备实施，核实正式文本、过渡期和适用批次，安排验证'
  } else {
    const last = dates.findLast((e) => e.key !== 'comment')
    if (last) {
      stage = last.name + '已到 · 待核实'
      action = '核查正式公布、现行版本、适用批次及例外'
    } else if (events.some((e) => e.key === 'published' && e.date && days(e) <= 0)) {
      stage = '已公布 · 实施时间待核'
      action = '核对公布文本、适用日期与过渡条件'
    }
  }
  return { today, stage, priority, action, next: next?.date, events }
}

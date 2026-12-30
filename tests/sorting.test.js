import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareDocs, inferDocDate, sortDocs } from '../src/sorting.js'

test('normalizes explicit dates before considering regulatory references and titles', () => {
  for (const [doc, sortDate, datePrecision] of [
    [{ date: ' 2026-04-02 ', ref: 'ISO 1:2027' }, '2026-04-02', 'day'],
    [{ date: '2026-04' }, '2026-04-00', 'month'],
    [{ date: '2026' }, '2026-00-00', 'year'],
    [{ date: 'unknown', ref: 'ISO 4251-3:1980/Amd 1:1982', title: '2026' }, '1982-00-00', 'year'],
    [{ ref: 'ТР ТС 031/2012' }, '2012-00-00', 'year'],
    [{ title: 'OECD Tractor Codes · Code 10 · 2026' }, '2026-00-00', 'year'],
    [{ ref: 'ISO/FDIS 14982-1' }, '', 'none'],
    [{ ref: 'ISO 1:1949/20261', title: '2024 and 2015' }, '2024-00-00', 'year'],
    [{ cluster: 'news', title: 'Tractor sales in 2026' }, '', 'none'],
    [{ cluster: 'news', ref: 'news/2025', date: null }, '', 'none'],
  ]) {
    assert.deepEqual(inferDocDate(doc), { sortDate, datePrecision })
  }
})

function ids(docs, mode) {
  return sortDocs(docs, mode).map((doc) => doc.id)
}

test('sorts newer baseline regs above newly captured 1996 WTO records', () => {
  const docs = [
    { id: 2, source: 'WTO', event: '新增', date: '1996-06-12', captured: '2026-05-01T18:00:00Z' },
    { id: 1, source: 'EU', event: '建档', date: '2026-03', captured: '2026-05-01T08:00:00Z' },
  ]
  assert.deepEqual(ids(docs, 'date_desc'), [1, 2])
  assert.deepEqual(ids(docs, 'captured_desc'), [1, 2])
  const sorted = sortDocs(docs)
  assert.notEqual(sorted, docs)
  assert.equal(sorted[0], docs[1])
  assert.deepEqual(docs.map((doc) => doc.id), [2, 1])
})

test('date modes keep missing dates last and honor metadata, precision, capture and id', () => {
  const docs = [
    { id: 1, date: null, captured: null },
    { id: 2, date: '1996' },
    { id: 3, date: '2026', captured: '2026-05-02' },
    { id: 4, date: '2026', captured: '2026-05-02' },
    { id: 5, date: '2026', captured: '2026-05-01' },
    { id: 6, sortDate: '2026-00-00', datePrecision: 'day', date: '1990' },
    { id: 7, sortDate: '', date: '2030' },
  ]
  assert.deepEqual(ids(docs, 'date_desc'), [6, 4, 3, 5, 2, 7, 1])
  assert.deepEqual(ids(docs, 'date_asc'), [2, 5, 3, 4, 6, 1, 7])
  assert.deepEqual(ids(docs, 'unknown'), ids(docs))
  assert.equal(compareDocs({}, { date: null, captured: null }), 0)
})

test('capture day precedes changes, then document date', () => {
  const docs = [
    { id: 1, captured: '2026-04-01', event: '变更' },
    { id: 2, captured: '2026-04-02T12:00', date: '2026' },
    { id: 3, captured: '2026-04-02T08:00', event: '变更' },
  ]
  assert.deepEqual(ids(docs, 'captured_desc'), [3, 2, 1])
})

test('todo prioritizes pending work, changes and score, while score ranks zero above missing', () => {
  const docs = [
    { id: 1, event: '建档', score: 100 },
    { id: 2, event: '变更', reviewed: true, score: 90 },
    { id: 3, event: '新增', score: 80 },
    { id: 4, event: '变更', score: 0 },
    { id: 5, event: '新增', score: null, date: '2026' },
  ]
  assert.deepEqual(ids(docs, 'todo_first'), [4, 3, 5, 2, 1])
  assert.deepEqual(ids(docs, 'score_desc'), [1, 2, 3, 4, 5])
})

test('due dates sort earliest first with undated deadlines last', () => {
  const docs = [
    { id: 1, nextDate: null, date: '2026' },
    { id: 2, nextDate: '2026-02-01' },
    { id: 3, nextDate: '2026-01-01' },
    { id: 4, nextDate: '2026-02-01', date: '1996' },
    { id: 5, nextDate: '' },
  ]
  assert.deepEqual(ids(docs, 'due_asc'), [3, 4, 2, 1, 5])
})

test('source groups use numeric case-insensitive references with date and id tie breaks', () => {
  const docs = [
    { id: 1, source: 'WTO', ref: 'N/1' },
    { id: 2, source: 'ISO', ref: 'Code 10' },
    { id: 3, source: 'ISO', ref: 'code 2', date: '2026', captured: '2026-01-01' },
    { id: 4, source: 'ISO', ref: 'Code 2', date: '2026' },
    { id: 5, source: 'ISO', ref: 'Code 2', date: '1996' },
  ]
  assert.deepEqual(ids(docs, 'source_ref'), [4, 3, 5, 2, 1])
})

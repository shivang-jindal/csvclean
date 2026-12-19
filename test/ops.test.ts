import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  UsageError,
  applyHeaderOps,
  dedupeKey,
  isEmptyRow,
  normalizeHeaders,
  projectFields,
  splitList,
  trimFields,
} from '../src/ops.ts'

test('normalizes headers to snake_case', () => {
  assert.deepEqual(normalizeHeaders(['First Name', 'Last Name', 'E-mail Address']), [
    'first_name',
    'last_name',
    'e_mail_address',
  ])
})

test('splits camelCase and acronyms when normalizing', () => {
  assert.deepEqual(normalizeHeaders(['firstName', 'HTTPStatus']), ['first_name', 'http_status'])
})

test('deduplicates repeated header names', () => {
  assert.deepEqual(normalizeHeaders(['Name', 'name', 'NAME']), ['name', 'name_2', 'name_3'])
})

test('avoids collisions when deduplicating', () => {
  assert.deepEqual(normalizeHeaders(['a', 'a_2', 'a']), ['a', 'a_2', 'a_3'])
})

test('names empty headers by position', () => {
  assert.deepEqual(normalizeHeaders(['', ' ']), ['column_1', 'column_2'])
})

test('renames columns', () => {
  const result = applyHeaderOps(['id', 'name'], { rename: [['name', 'full_name']] })
  assert.deepEqual(result.header, ['id', 'full_name'])
  assert.deepEqual(result.indices, [0, 1])
})

test('keeps columns in the requested order', () => {
  const result = applyHeaderOps(['a', 'b', 'c'], { keep: ['c', 'a'] })
  assert.deepEqual(result.header, ['c', 'a'])
  assert.deepEqual(result.indices, [2, 0])
})

test('drops columns after keeping', () => {
  const result = applyHeaderOps(['a', 'b', 'c'], { keep: ['a', 'b'], drop: ['b'] })
  assert.deepEqual(result.header, ['a'])
  assert.deepEqual(result.indices, [0])
})

test('rejects unknown columns', () => {
  assert.throws(() => applyHeaderOps(['a'], { keep: ['nope'] }), UsageError)
  assert.throws(() => applyHeaderOps(['a'], { drop: ['nope'] }), UsageError)
  assert.throws(() => applyHeaderOps(['a'], { rename: [['nope', 'x']] }), UsageError)
})

test('rejects duplicate raw header names', () => {
  assert.throws(() => applyHeaderOps(['a', 'a'], {}), UsageError)
  assert.doesNotThrow(() => applyHeaderOps(['a', 'a'], { normalize: true }))
})

test('rejects renames that collide', () => {
  assert.throws(() => applyHeaderOps(['a', 'b'], { rename: [['b', 'a']] }), UsageError)
})

test('rejects selections that remove every column', () => {
  assert.throws(() => applyHeaderOps(['a'], { drop: ['a'] }), UsageError)
})

test('trims fields and detects empty rows', () => {
  assert.deepEqual(trimFields([' a ', '\tb\t']), ['a', 'b'])
  assert.equal(isEmptyRow(['', ' ', '\t']), true)
  assert.equal(isEmptyRow(['', 'x']), false)
})

test('projects fields by index', () => {
  assert.deepEqual(projectFields(['a', 'b', 'c'], [2, 0]), ['c', 'a'])
})

test('builds collision-free dedupe keys', () => {
  assert.notEqual(dedupeKey(['1', '2']), dedupeKey(['1,2']))
  assert.equal(dedupeKey(['a', 'b', 'c'], [0, 2]), dedupeKey(['a', 'x', 'c'], [0, 2]))
  assert.notEqual(dedupeKey(['a', 'b', 'c'], [0, 2]), dedupeKey(['a', 'b', 'd'], [0, 2]))
})

test('flattens repeatable comma-separated option values', () => {
  assert.deepEqual(splitList(['a, b', 'c', '']), ['a', 'b', 'c'])
  assert.deepEqual(splitList(undefined), [])
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CsvParser, formatRow, parseCsv } from '../src/csv.ts'

test('parses simple unquoted rows', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n').map(row => row.fields), [
    ['a', 'b'],
    ['1', '2'],
  ])
})

test('parses quoted fields with embedded commas, newlines and escaped quotes', () => {
  const rows = parseCsv('"a,b","line1\nline2","say ""hi"""\n')
  assert.deepEqual(rows[0]?.fields, ['a,b', 'line1\nline2', 'say "hi"'])
})

test('keeps empty fields and trailing delimiters', () => {
  assert.deepEqual(parseCsv('a,b,\n,,\n').map(row => row.fields), [
    ['a', 'b', ''],
    ['', '', ''],
  ])
})

test('skips blank lines', () => {
  assert.deepEqual(parseCsv('a\n\n\nb\n').map(row => row.fields), [['a'], ['b']])
})

test('accepts LF, CRLF and CR line endings', () => {
  assert.deepEqual(parseCsv('a\nb\r\nc\rd').map(row => row.fields), [['a'], ['b'], ['c'], ['d']])
})

test('parses a final row without a trailing newline', () => {
  assert.deepEqual(parseCsv('a,b\n1,2').map(row => row.fields), [
    ['a', 'b'],
    ['1', '2'],
  ])
})

test('strips a leading BOM', () => {
  assert.deepEqual(parseCsv('\uFEFFname,age\n').map(row => row.fields), [['name', 'age']])
})

test('returns no rows for empty input', () => {
  assert.deepEqual(parseCsv(''), [])
})

test('keeps state across chunk boundaries', () => {
  const parser = new CsvParser()
  const rows = [
    ...parser.write('"he'),
    ...parser.write('llo, wo'),
    ...parser.write('rld",2\r'),
    ...parser.write('\n3,4'),
    ...parser.end(),
  ]
  assert.deepEqual(rows.map(row => row.fields), [
    ['hello, world', '2'],
    ['3', '4'],
  ])
})

test('handles a CRLF split across chunks', () => {
  const parser = new CsvParser()
  const rows = [...parser.write('a\r'), ...parser.write('\nb'), ...parser.end()]
  assert.deepEqual(rows.map(row => row.fields), [['a'], ['b']])
})

test('tracks the start line of multi-line records', () => {
  const rows = parseCsv('h\n"multi\nline"\nx\n')
  assert.deepEqual(rows.map(row => row.line), [1, 2, 4])
})

test('supports a custom delimiter', () => {
  assert.deepEqual(
    parseCsv('a\tb\n1\t2\n', { delimiter: '\t' }).map(row => row.fields),
    [
      ['a', 'b'],
      ['1', '2'],
    ],
  )
})

test('rejects unusable delimiters', () => {
  assert.throws(() => new CsvParser({ delimiter: '::' }))
  assert.throws(() => new CsvParser({ delimiter: '"' }))
  assert.throws(() => new CsvParser({ delimiter: '\n' }))
})

test('warns but recovers on an unterminated quoted field', () => {
  const parser = new CsvParser()
  const rows = [...parser.write('a,"b'), ...parser.end()]
  assert.deepEqual(rows[0]?.fields, ['a', 'b'])
  assert.equal(parser.warnings.length, 1)
})

test('quotes fields only when needed', () => {
  assert.equal(
    formatRow(['plain', 'with,comma', 'with "quote"', 'multi\nline', '']),
    'plain,"with,comma","with ""quote""","multi\nline",\n',
  )
})

test('round-trips awkward values', () => {
  const rows = [
    ['plain', 'with,comma', 'with "quote"', 'multi\nline', ''],
    ['', ' leading space', 'tab\there'],
  ]
  const text = rows.map(row => formatRow(row)).join('')
  assert.deepEqual(parseCsv(text).map(row => row.fields), rows)
})

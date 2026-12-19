import { test } from 'node:test'
import assert from 'node:assert/strict'
import { UsageError } from '../src/ops.ts'
import {
  isValidDate,
  parseValidationSpecs,
  resolveChecks,
  validateFields,
  validateValue,
} from '../src/validate.ts'

test('parses validation specs with multiple entries', () => {
  assert.deepEqual(parseValidationSpecs(['age:int,email:email']), [
    { column: 'age', type: 'int' },
    { column: 'email', type: 'email' },
  ])
})

test('rejects malformed validation specs', () => {
  assert.throws(() => parseValidationSpecs(['age']), UsageError)
  assert.throws(() => parseValidationSpecs(['age:nope']), UsageError)
  assert.throws(() => parseValidationSpecs([':int']), UsageError)
})

test('resolves checks against the header', () => {
  const checks = resolveChecks(['id', 'age'], parseValidationSpecs(['age:int']))
  assert.deepEqual(checks, [{ column: 'age', type: 'int', index: 1 }])
  assert.throws(() => resolveChecks(['id'], parseValidationSpecs(['age:int'])), UsageError)
})

test('int accepts signed integers and rejects the rest', () => {
  assert.equal(validateValue('int', '42'), null)
  assert.equal(validateValue('int', '-7'), null)
  assert.notEqual(validateValue('int', '4.2'), null)
  assert.notEqual(validateValue('int', 'abc'), null)
})

test('type checks pass on empty cells', () => {
  for (const type of ['int', 'number', 'date', 'email'] as const) {
    assert.equal(validateValue(type, '  '), null)
  }
})

test('required rejects empty cells', () => {
  assert.equal(validateValue('required', 'x'), null)
  assert.notEqual(validateValue('required', ' '), null)
})

test('number accepts decimals and exponents', () => {
  assert.equal(validateValue('number', '3.14'), null)
  assert.equal(validateValue('number', '-1e5'), null)
  assert.notEqual(validateValue('number', '1,000'), null)
})

test('date accepts ISO dates and datetimes', () => {
  assert.equal(validateValue('date', '2024-02-29'), null)
  assert.equal(validateValue('date', '2024-01-31T23:59:59Z'), null)
  assert.notEqual(validateValue('date', '2023-02-29'), null)
  assert.notEqual(validateValue('date', '2024-13-01'), null)
  assert.notEqual(validateValue('date', '31/01/2024'), null)
})

test('email checks the basic shape', () => {
  assert.equal(validateValue('email', 'a.b@example.co'), null)
  assert.notEqual(validateValue('email', 'not-an-email'), null)
  assert.notEqual(validateValue('email', 'a@b'), null)
})

test('validates a whole row and names the failing column', () => {
  const checks = resolveChecks(['id', 'age'], parseValidationSpecs(['id:required', 'age:int']))
  assert.deepEqual(validateFields(['1', '30'], checks), [])
  const problems = validateFields(['', 'x'], checks)
  assert.equal(problems.length, 2)
  assert.match(problems[0] as string, /^id: /)
  assert.match(problems[1] as string, /^age: /)
})

test('date sanity helper rejects impossible calendars', () => {
  assert.equal(isValidDate('2000-02-29'), true)
  assert.equal(isValidDate('1900-02-29'), false)
})

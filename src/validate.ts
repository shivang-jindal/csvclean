/**
 * Column validation: int, number, date, email and required.
 *
 * Empty cells pass the type checks (there is nothing to type-check) and fail
 * `required`. Combine checks per column, e.g. --validate "age:int,age:required".
 */

import { UsageError } from './ops.ts'

export const VALIDATION_TYPES = ['int', 'number', 'date', 'email', 'required'] as const
export type ValidationType = (typeof VALIDATION_TYPES)[number]

export interface ColumnCheck {
  column: string
  type: ValidationType
}

export interface ResolvedCheck extends ColumnCheck {
  index: number
}

const INT_PATTERN = /^[+-]?\d+$/
const NUMBER_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/** True for real calendar dates: YYYY-MM-DD, optionally with a time. */
export function isValidDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12) return false
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] as number
  if (day < 1 || day > daysInMonth) return false
  if (match[4] !== undefined && (Number(match[4]) > 23 || Number(match[5]) > 59)) return false
  if (match[6] !== undefined && Number(match[6]) > 59) return false
  return true
}

function quoteValue(value: string): string {
  const short = value.length > 40 ? `${value.slice(0, 37)}...` : value
  return JSON.stringify(short)
}

type Checker = (value: string) => string | null

function formatCheck(predicate: (value: string) => boolean, label: string): Checker {
  return raw => {
    const value = raw.trim()
    if (value === '') return null
    return predicate(value) ? null : `expected ${label}, got ${quoteValue(raw)}`
  }
}

const CHECKERS: Record<ValidationType, Checker> = {
  int: formatCheck(value => INT_PATTERN.test(value), 'int'),
  number: formatCheck(value => NUMBER_PATTERN.test(value), 'number'),
  date: formatCheck(isValidDate, 'date'),
  email: formatCheck(value => EMAIL_PATTERN.test(value), 'email'),
  required: raw => (raw.trim() === '' ? 'value is required' : null),
}

/** Check one value; returns an error message or null. */
export function validateValue(type: ValidationType, raw: string): string | null {
  return CHECKERS[type](raw)
}

/** Parse "--validate col:type,col:type" entries. */
export function parseValidationSpecs(specs: readonly string[]): ColumnCheck[] {
  const checks: ColumnCheck[] = []
  for (const spec of specs) {
    for (const part of spec.split(',')) {
      const entry = part.trim()
      if (entry === '') continue
      const colon = entry.indexOf(':')
      if (colon <= 0 || colon === entry.length - 1) {
        throw new UsageError(`--validate: expected "column:type", got "${entry}"`)
      }
      const column = entry.slice(0, colon).trim()
      const type = entry.slice(colon + 1).trim()
      if (!(VALIDATION_TYPES as readonly string[]).includes(type)) {
        throw new UsageError(`--validate: unknown type "${type}" (valid types: ${VALIDATION_TYPES.join(', ')})`)
      }
      checks.push({ column, type: type as ValidationType })
    }
  }
  return checks
}

/** Bind checks to column positions in the (final) header. */
export function resolveChecks(header: readonly string[], checks: readonly ColumnCheck[]): ResolvedCheck[] {
  return checks.map(check => {
    const index = header.indexOf(check.column)
    if (index === -1) {
      throw new UsageError(`--validate: column "${check.column}" not found (available: ${header.join(', ')})`)
    }
    return { ...check, index }
  })
}

/** Run all checks on one row; returns one message per failed check. */
export function validateFields(fields: readonly string[], checks: readonly ResolvedCheck[]): string[] {
  const problems: string[] = []
  for (const check of checks) {
    const problem = validateValue(check.type, fields[check.index] ?? '')
    if (problem !== null) problems.push(`${check.column}: ${problem}`)
  }
  return problems
}

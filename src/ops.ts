/**
 * Header reshaping and row helpers shared by the CLI and the tests.
 */

/** A user-facing mistake in the arguments or their combination. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

/** Flatten repeatable comma-separated option values ("a,b" + "c" -> [a, b, c]). */
export function splitList(values: readonly string[] | undefined): string[] {
  if (!values) return []
  const parts: string[] = []
  for (const value of values) {
    for (const part of value.split(',')) {
      const entry = part.trim()
      if (entry.length > 0) parts.push(entry)
    }
  }
  return parts
}

/**
 * Turn a header name into a snake_case identifier:
 * "First Name" -> "first_name", "HTTPStatus" -> "http_status".
 */
export function normalizeHeaderName(name: string): string {
  return name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/** Make names unique by suffixing "_2", "_3", ... and never colliding with existing names. */
export function dedupeNames(names: readonly string[]): string[] {
  const used = new Set<string>()
  return names.map(base => {
    let name = base
    let suffix = 2
    while (used.has(name)) name = `${base}_${suffix++}`
    used.add(name)
    return name
  })
}

/** Normalize every header name and guarantee uniqueness. */
export function normalizeHeaders(header: readonly string[]): string[] {
  return dedupeNames(header.map((name, index) => normalizeHeaderName(name) || `column_${index + 1}`))
}

export interface ColumnSelection {
  header: string[]
  indices: number[]
}

/** Resolve column names to positions, with a helpful error listing what exists. */
export function columnIndices(header: readonly string[], names: readonly string[], flag: string): number[] {
  return names.map(name => {
    const index = header.indexOf(name)
    if (index === -1) throw new UsageError(`${flag}: column "${name}" not found (available: ${header.join(', ')})`)
    return index
  })
}

/** Names that appear more than once, in first-seen order. */
export function duplicateNames(header: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const name of header) {
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return [...duplicates]
}

export interface HeaderOptions {
  normalize?: boolean
  rename?: ReadonlyArray<readonly [string, string]>
  keep?: readonly string[]
  drop?: readonly string[]
}

/**
 * Apply header operations in a fixed order: normalize, rename, keep, drop.
 * Returns the resulting header and the source indices of its columns.
 */
export function applyHeaderOps(original: readonly string[], options: HeaderOptions): ColumnSelection {
  let header = [...original]
  if (options.normalize) header = normalizeHeaders(header)

  if (options.rename && options.rename.length > 0) {
    for (const [from, to] of options.rename) {
      let found = false
      for (let i = 0; i < header.length; i++) {
        if (header[i] === from) {
          header[i] = to
          found = true
        }
      }
      if (!found) throw new UsageError(`--rename: column "${from}" not found (available: ${header.join(', ')})`)
    }
    const duplicates = duplicateNames(header)
    if (duplicates.length > 0) {
      throw new UsageError(`--rename: duplicate column name(s) after rename: ${duplicates.join(', ')}`)
    }
  }

  const duplicates = duplicateNames(header)
  if (duplicates.length > 0) {
    throw new UsageError(
      `duplicate column name(s): ${duplicates.join(', ')}; use --normalize-headers or --rename to make them unique`,
    )
  }

  let indices = header.map((_, index) => index)
  if (options.keep && options.keep.length > 0) {
    indices = [...new Set(columnIndices(header, options.keep, '--keep-cols'))]
  }
  if (options.drop && options.drop.length > 0) {
    const dropSet = new Set(columnIndices(header, options.drop, '--drop-cols'))
    indices = indices.filter(index => !dropSet.has(index))
  }
  if (indices.length === 0) throw new UsageError('no columns left after --keep-cols/--drop-cols')

  return { header: indices.map(index => header[index] as string), indices }
}

/** Trim surrounding whitespace from every field. */
export function trimFields(fields: readonly string[]): string[] {
  return fields.map(field => field.trim())
}

/** True when every field is empty or whitespace. */
export function isEmptyRow(fields: readonly string[]): boolean {
  return fields.every(field => field.trim() === '')
}

/** Pick fields by index, in the given order. */
export function projectFields(fields: readonly string[], indices: readonly number[]): string[] {
  return indices.map(index => fields[index] ?? '')
}

/**
 * Build a comparison key for a row. JSON encoding keeps the key unambiguous
 * no matter what characters the values contain.
 */
export function dedupeKey(fields: readonly string[], indices?: readonly number[]): string {
  const values = indices ? indices.map(index => fields[index] ?? '') : fields
  return JSON.stringify(values)
}

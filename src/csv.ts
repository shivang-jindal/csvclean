/**
 * RFC 4180 CSV parsing and serialization.
 *
 * The parser is a character state machine that can be fed chunks as they
 * arrive from a stream: it returns complete records and keeps partial state
 * between calls, so a 2 GB file costs one chunk of memory instead of the
 * whole file. It is lenient where real-world files need it: LF, CRLF and CR
 * line endings, a leading BOM, blank lines, stray quotes kept as text, and an
 * unterminated quoted field closed at end of input with a warning.
 */

export interface CsvRow {
  /** Field values of the record. */
  fields: string[]
  /** 1-based physical line in the input where the record starts. */
  line: number
}

export interface CsvParserOptions {
  /** Single-character field separator. Defaults to ",". */
  delimiter?: string
}

type State = 'start' | 'field' | 'quoted' | 'quote'

function checkDelimiter(delimiter: string): void {
  if (delimiter.length !== 1) throw new Error('CSV delimiter must be a single character')
  if (delimiter === '"' || delimiter === '\n' || delimiter === '\r') {
    throw new Error('CSV delimiter cannot be a quote or a line break')
  }
}

/**
 * Incremental CSV parser. Feed it chunks with `write`, then call `end`.
 */
export class CsvParser {
  readonly delimiter: string
  /** Non-fatal problems found while parsing (for example, an unterminated quote). */
  readonly warnings: string[] = []

  private fields: string[] = []
  private field = ''
  private state: State = 'start'
  private line = 1
  private recordLine = 1
  private lastWasCR = false
  private touched = false
  private atStart = true

  constructor(options: CsvParserOptions = {}) {
    const delimiter = options.delimiter ?? ','
    checkDelimiter(delimiter)
    this.delimiter = delimiter
  }

  /** Consume a chunk of text and return the records it completed. */
  write(chunk: string): CsvRow[] {
    if (this.atStart && chunk.length > 0) {
      this.atStart = false
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1)
    }
    const rows: CsvRow[] = []
    for (let i = 0; i < chunk.length; i++) {
      const char = chunk[i] as string
      this.trackLine(char)

      if (this.state === 'quote') {
        if (char === '"') {
          this.field += '"'
          this.state = 'quoted'
          this.touched = true
          continue
        }
        this.state = 'field'
        // fall through: this character belongs after the closing quote
      }

      if (this.state === 'quoted') {
        if (char === '"') this.state = 'quote'
        else {
          this.field += char
          this.touched = true
        }
        continue
      }

      if (char === this.delimiter) {
        this.fields.push(this.field)
        this.field = ''
        this.state = 'start'
        this.touched = true
      } else if (char === '\n' || char === '\r') {
        this.flushRecord(rows)
      } else if (char === '"' && this.state === 'start') {
        this.state = 'quoted'
        this.touched = true
      } else {
        this.field += char
        this.state = 'field'
        this.touched = true
      }
    }
    return rows
  }

  /** Finish parsing and return the final record, if any. */
  end(): CsvRow[] {
    const rows: CsvRow[] = []
    if (this.state === 'quote') {
      this.state = 'field'
    } else if (this.state === 'quoted') {
      this.warnings.push(`unterminated quoted field in the record starting at line ${this.recordLine}`)
    }
    if (this.touched || this.field.length > 0 || this.fields.length > 0) {
      this.fields.push(this.field)
      rows.push({ fields: this.fields, line: this.recordLine })
      this.fields = []
      this.field = ''
      this.touched = false
    }
    return rows
  }

  // Count physical lines. CRLF counts once, not twice.
  private trackLine(char: string): void {
    if (char === '\n') {
      if (!this.lastWasCR) this.line++
      this.lastWasCR = false
    } else if (char === '\r') {
      this.line++
      this.lastWasCR = true
    } else {
      this.lastWasCR = false
    }
  }

  private flushRecord(rows: CsvRow[]): void {
    // A blank line is not a record; a line with delimiters or quotes is.
    if (this.touched || this.field.length > 0 || this.fields.length > 0) {
      this.fields.push(this.field)
      rows.push({ fields: this.fields, line: this.recordLine })
      this.fields = []
      this.field = ''
      this.touched = false
    }
    this.state = 'start'
    this.recordLine = this.line
  }
}

/** Parse a whole CSV string in one go. */
export function parseCsv(text: string, options: CsvParserOptions = {}): CsvRow[] {
  const parser = new CsvParser(options)
  return [...parser.write(text), ...parser.end()]
}

/** Quote a single field if it contains a delimiter, quote or line break. */
export function formatField(field: string, delimiter = ','): string {
  if (field.includes(delimiter) || field.includes('"') || field.includes('\n') || field.includes('\r')) {
    return `"${field.replaceAll('"', '""')}"`
  }
  return field
}

/** Serialize one record as a CSV line terminated with "\n". */
export function formatRow(fields: readonly string[], delimiter = ','): string {
  let line = ''
  for (let i = 0; i < fields.length; i++) {
    if (i > 0) line += delimiter
    line += formatField(fields[i] as string, delimiter)
  }
  return `${line}\n`
}

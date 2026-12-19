#!/usr/bin/env node
/**
 * csvclean - clean and reshape CSV files.
 *
 * Reads CSV from a file or stdin, applies the requested operations, and writes
 * cleaned CSV (or JSON) to stdout or --out. The parser is fed chunk by chunk,
 * so large files stream through with constant memory except for the dedupe
 * key set (and the buffered output in --strict mode, which must not write a
 * partial result before knowing every row is valid).
 */

import { once } from 'node:events'
import { createReadStream, createWriteStream, openSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { loadConfig, type LoadedConfig } from './config.ts'
import { CsvParser, formatRow } from './csv.ts'
import type { CsvRow } from './csv.ts'
import {
  UsageError,
  applyHeaderOps,
  columnIndices,
  dedupeKey,
  isEmptyRow,
  projectFields,
  splitList,
  trimFields,
} from './ops.ts'
import { parseValidationSpecs, resolveChecks, validateFields } from './validate.ts'
import type { ResolvedCheck } from './validate.ts'

const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

const HELP = `csvclean ${VERSION} - clean and reshape CSV files

Usage:
  csvclean [input.csv] [options]
  cat input.csv | csvclean --trim --dedupe

Reads a CSV file or stdin ("-"). The first record is the header. Output goes
to stdout, or to --out.

Header operations (applied in this order):
  --no-header              no header record: name the columns column_1, column_2, ...
                           and treat the first record as data
  --normalize-headers      lowercase, snake_case and deduplicate header names
  --rename old=new         rename a column (repeatable; "a=b,c=d" is allowed)
  --keep-cols a,b          keep only these columns, in this order
  --drop-cols a,b          remove these columns

Row operations (applied in this order):
  --trim                   trim surrounding whitespace from every field
  --drop-empty             drop rows where every field is empty
  --pad                    fill missing trailing fields with empty values
  --validate col:type,...  validate columns; types: int, number, date, email, required
  --dedupe                 drop duplicate rows (the first occurrence wins)
  --key a,b                with --dedupe: only compare these columns

Output:
  --json                   output rows as a JSON array of objects
  --report                 print a summary to stderr (rows in/out, duplicates, invalid rows)
  --strict                 if any row is invalid, write nothing and exit 2
  --delimiter <char>       input and output delimiter (default ","; "\\t" for tab)
  --out <file>             write output to a file instead of stdout

Other:
  --config <file>          read defaults from a JSON config file
  -h, --help               show this help
  -v, --version            show the version

Exit codes:
  0  success
  1  usage or I/O error
  2  invalid rows found with --strict

Validation notes:
  Empty cells pass int/number/date/email and fail required. Combine checks on
  one column: --validate "email:email,email:required".
  date accepts ISO 8601: YYYY-MM-DD, optionally with a time.

Config:
  Defaults can come from a JSON file: ~/.csvcleanrc.json, ./.csvcleanrc.json,
  $CSVCLEAN_CONFIG or --config <file> (the most specific one that exists wins).
  Keys are the long option names without dashes, e.g.
  {"trim": true, "validate": ["email:email"], "delimiter": ";"}.
  Flags on the command line always override the config file.

Examples:
  csvclean users.csv --trim --normalize-headers --dedupe --report
  csvclean orders.csv --validate email:email,age:int,id:required --strict
  csvclean data.csv --keep-cols name,email --rename name=full_name --json
  csvclean huge.csv --trim --drop-empty --out cleaned.csv`

interface Options {
  input?: string
  trim: boolean
  dedupe: boolean
  key: string[]
  dropEmpty: boolean
  pad: boolean
  noHeader: boolean
  normalizeHeaders: boolean
  validate: string[]
  keepCols: string[]
  dropCols: string[]
  rename: string[]
  json: boolean
  report: boolean
  strict: boolean
  delimiter: string
  out?: string
  config?: string
  help: boolean
  version: boolean
}

const VALUE_FLAGS = new Set([
  '--key',
  '--validate',
  '--keep-cols',
  '--drop-cols',
  '--rename',
  '--delimiter',
  '--out',
  '--config',
])

function defaultOptions(): Options {
  return {
    trim: false,
    dedupe: false,
    key: [],
    dropEmpty: false,
    pad: false,
    noHeader: false,
    normalizeHeaders: false,
    validate: [],
    keepCols: [],
    dropCols: [],
    rename: [],
    json: false,
    report: false,
    strict: false,
    delimiter: ',',
    help: false,
    version: false,
  }
}

function parseDelimiter(value: string): string {
  const decoded = value === '\\t' ? '\t' : value
  if (decoded.length !== 1) throw new UsageError(`--delimiter must be a single character, got "${value}"`)
  if (decoded === '"' || decoded === '\n' || decoded === '\r') {
    throw new UsageError('--delimiter cannot be a quote or a line break')
  }
  return decoded
}

function parseArgs(argv: readonly string[]): { options: Options; seen: Set<string> } {
  const options = defaultOptions()
  const seen = new Set<string>()
  const positionals: string[] = []
  let flagsDone = false
  let index = 0
  while (index < argv.length) {
    const arg = argv[index] as string
    index++
    if (flagsDone || arg === '-' || !arg.startsWith('-')) {
      positionals.push(arg)
      continue
    }
    if (arg === '--') {
      flagsDone = true
      continue
    }
    const equals = arg.indexOf('=')
    const flag = equals === -1 ? arg : arg.slice(0, equals)
    const inlineValue = equals === -1 ? undefined : arg.slice(equals + 1)
    if (flag.startsWith('--')) seen.add(flag.slice(2))
    if (inlineValue !== undefined && !VALUE_FLAGS.has(flag)) {
      throw new UsageError(`option ${flag} does not take a value`)
    }
    const takeValue = (): string => {
      if (inlineValue !== undefined) return inlineValue
      const next = argv[index]
      // "--out --report" is a forgotten value, not a file named "--report".
      if (next === undefined || next === '' || next.startsWith('--')) {
        throw new UsageError(`option ${flag} requires a value`)
      }
      index++
      return next
    }
    switch (flag) {
      case '-h':
      case '--help':
        options.help = true
        break
      case '-v':
      case '--version':
        options.version = true
        break
      case '--trim':
        options.trim = true
        break
      case '--dedupe':
        options.dedupe = true
        break
      case '--drop-empty':
        options.dropEmpty = true
        break
      case '--pad':
        options.pad = true
        break
      case '--no-header':
        options.noHeader = true
        break
      case '--normalize-headers':
        options.normalizeHeaders = true
        break
      case '--json':
        options.json = true
        break
      case '--report':
        options.report = true
        break
      case '--strict':
        options.strict = true
        break
      case '--key':
        options.key.push(takeValue())
        break
      case '--validate':
        options.validate.push(takeValue())
        break
      case '--keep-cols':
        options.keepCols.push(takeValue())
        break
      case '--drop-cols':
        options.dropCols.push(takeValue())
        break
      case '--rename':
        options.rename.push(takeValue())
        break
      case '--delimiter':
        options.delimiter = parseDelimiter(takeValue())
        break
      case '--out':
        options.out = takeValue()
        break
      case '--config':
        options.config = takeValue()
        break
      default:
        throw new UsageError(`unknown option "${flag}"`)
    }
  }
  if (positionals.length > 1) {
    throw new UsageError(`expected at most one input file, got: ${positionals.join(' ')}`)
  }
  if (positionals.length === 1) options.input = positionals[0]
  return { options, seen }
}

/**
 * Applies config-file values as defaults: a flag given on the command line
 * always wins, and a repeatable option from the CLI replaces the file's list.
 */
function applyConfig(options: Options, seen: Set<string>, config: LoadedConfig): void {
  const value = (key: string): boolean | string | string[] | undefined =>
    seen.has(key) ? undefined : config.values.get(key)

  if (value('trim') === true) options.trim = true
  if (value('dedupe') === true) options.dedupe = true
  if (value('drop-empty') === true) options.dropEmpty = true
  if (value('pad') === true) options.pad = true
  if (value('no-header') === true) options.noHeader = true
  if (value('normalize-headers') === true) options.normalizeHeaders = true
  if (value('json') === true) options.json = true
  if (value('report') === true) options.report = true
  if (value('strict') === true) options.strict = true

  const key = value('key')
  if (key !== undefined) options.key = [...(key as string[])]
  const validate = value('validate')
  if (validate !== undefined) options.validate = [...(validate as string[])]
  const keep = value('keep-cols')
  if (keep !== undefined) options.keepCols = [...(keep as string[])]
  const drop = value('drop-cols')
  if (drop !== undefined) options.dropCols = [...(drop as string[])]
  const rename = value('rename')
  if (rename !== undefined) options.rename = [...(rename as string[])]

  const delimiter = value('delimiter')
  if (delimiter !== undefined) {
    try {
      options.delimiter = parseDelimiter(delimiter as string)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new UsageError(`${config.path}: ${message}`)
    }
  }
  const out = value('out')
  if (out !== undefined) options.out = out as string
}

function parseRenames(values: readonly string[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = []
  for (const value of values) {
    for (const part of value.split(',')) {
      const entry = part.trim()
      if (entry === '') continue
      const equals = entry.indexOf('=')
      if (equals <= 0) throw new UsageError(`--rename: expected "old=new", got "${entry}"`)
      pairs.push([entry.slice(0, equals), entry.slice(equals + 1)])
    }
  }
  return pairs
}

interface InvalidRow {
  row: number
  line: number
  reasons: string[]
}

interface Report {
  rowsIn: number
  rowsOut: number
  duplicates: number
  emptyRows: number
  padded: number
  invalid: InvalidRow[]
}

export interface RunIO {
  /** Text, or a readable stream of string/Buffer chunks. Defaults to process.stdin. */
  stdin?: string | AsyncIterable<string | Buffer>
  stdout?: Writable
  stderr?: Writable
  /** Environment used to find config files (defaults to process.env). */
  env?: NodeJS.ProcessEnv
  /** Working directory used to find a project config (defaults to process.cwd()). */
  cwd?: string
}

/**
 * Write chunks to a destination, buffering everything first in strict mode so
 * that a failed run leaves no partial output behind.
 */
class Output {
  private readonly outPath: string | undefined
  private readonly fallback: Writable
  private readonly chunks: string[] | null
  private stream: Writable | null = null
  private ownsStream = false

  constructor(outPath: string | undefined, fallback: Writable, bufferAll: boolean) {
    this.outPath = outPath
    this.fallback = fallback
    this.chunks = bufferAll ? [] : null
  }

  private target(): Writable {
    if (this.stream === null) {
      if (this.outPath !== undefined) {
        // Open up front so bad paths fail loudly and synchronously.
        const fd = openSync(this.outPath, 'w')
        this.stream = createWriteStream(this.outPath, { fd })
        this.ownsStream = true
      } else {
        this.stream = this.fallback
      }
    }
    return this.stream
  }

  async write(chunk: string): Promise<void> {
    if (this.chunks !== null) {
      this.chunks.push(chunk)
      return
    }
    await writeChunk(this.target(), chunk)
  }

  async commit(): Promise<void> {
    if (this.chunks !== null) {
      const pending = this.chunks.splice(0)
      for (const chunk of pending) await writeChunk(this.target(), chunk)
    }
    if (this.outPath !== undefined && this.stream === null) this.target()
    if (this.ownsStream && this.stream !== null) {
      this.stream.end()
      await once(this.stream, 'finish')
    }
  }

  discard(): void {
    if (this.chunks !== null) this.chunks.length = 0
  }
}

async function writeChunk(stream: Writable, chunk: string): Promise<void> {
  if (!stream.write(chunk)) await once(stream, 'drain')
}

function formatReport(report: Report, failed: boolean): string {
  const lines = [
    'csvclean report',
    `  rows in        ${report.rowsIn}`,
    `  rows out       ${report.rowsOut}`,
    `  duplicates     ${report.duplicates}`,
    `  empty rows     ${report.emptyRows}`,
  ]
  if (report.padded > 0) lines.push(`  padded rows    ${report.padded}`)
  lines.push(`  invalid rows   ${report.invalid.length}`)
  if (report.invalid.length > 0) {
    lines.push('', failed ? 'invalid rows (--strict, no output written):' : 'invalid rows (skipped):')
    for (const item of report.invalid) {
      lines.push(`  row ${item.row} (line ${item.line}): ${item.reasons.join('; ')}`)
    }
  }
  return `${lines.join('\n')}\n`
}

async function clean(options: Options, io: RunIO, stdout: Writable, stderr: Writable): Promise<number> {
  if (options.input !== undefined && options.input !== '-' && options.out !== undefined) {
    const inputPath = resolve(options.input)
    const outPath = resolve(options.out)
    const same = process.platform === 'win32' ? inputPath.toLowerCase() === outPath.toLowerCase() : inputPath === outPath
    if (same) throw new UsageError('input and output are the same file; choose a different --out')
  }
  const input = options.input && options.input !== '-' ? createReadStream(options.input) : (io.stdin ?? process.stdin)
  const source: AsyncIterable<string | Buffer> = typeof input === 'string' ? Readable.from([input]) : input
  const parser = new CsvParser({ delimiter: options.delimiter })
  const output = new Output(options.out, stdout, options.strict)
  const report: Report = { rowsIn: 0, rowsOut: 0, duplicates: 0, emptyRows: 0, padded: 0, invalid: [] }

  const renames = parseRenames(options.rename)
  const keep = splitList(options.keepCols)
  const drop = splitList(options.dropCols)
  const keyNames = splitList(options.key)
  if (keyNames.length > 0 && !options.dedupe) throw new UsageError('--key requires --dedupe')

  let header: string[] | null = null
  let headerOut: string[] = []
  let indices: number[] | null = null
  let checks: ResolvedCheck[] = []
  let keyIndices: number[] | undefined
  let seen: Set<string> | null = null
  let dataRow = 0
  let jsonFirst = true

  const writeJsonRow = async (fields: readonly string[]): Promise<void> => {
    // A null prototype keeps a column literally named "__proto__" a normal key.
    const record: Record<string, string> = Object.create(null)
    headerOut.forEach((name, column) => {
      record[name] = fields[column] ?? ''
    })
    await output.write(`${jsonFirst ? '[\n  ' : ',\n  '}${JSON.stringify(record)}`)
    jsonFirst = false
  }

  const initHeader = async (first: readonly string[]): Promise<string[]> => {
    // Without a header record the columns get stable synthetic names, so
    // header operations, validation, --key and --json still work.
    const names = options.noHeader ? first.map((_, index) => `column_${index + 1}`) : [...first]
    const selection = applyHeaderOps(names, {
      normalize: options.normalizeHeaders,
      rename: renames,
      keep,
      drop,
    })
    headerOut = selection.header
    indices = selection.indices
    checks = resolveChecks(headerOut, parseValidationSpecs(options.validate))
    if (keyNames.length > 0) keyIndices = columnIndices(headerOut, keyNames, '--key')
    if (options.dedupe) seen = new Set()
    if (!options.json && !options.noHeader) await output.write(formatRow(headerOut, options.delimiter))
    return names
  }

  const handle = async (row: CsvRow): Promise<void> => {
    if (header === null) {
      header = await initHeader(row.fields)
      if (!options.noHeader) return
    }

    dataRow++
    report.rowsIn++
    let fields = row.fields
    if (options.trim) fields = trimFields(fields)
    if (options.dropEmpty && isEmptyRow(fields)) {
      report.emptyRows++
      return
    }
    if (fields.length !== header.length) {
      if (options.pad && fields.length < header.length) {
        fields = [...fields, ...Array.from({ length: header.length - fields.length }, () => '')]
        report.padded++
      } else {
        report.invalid.push({
          row: dataRow,
          line: row.line,
          reasons: [`expected ${header.length} fields, got ${fields.length}`],
        })
        return
      }
    }
    if (indices !== null) fields = projectFields(fields, indices)
    const problems = validateFields(fields, checks)
    if (problems.length > 0) {
      report.invalid.push({ row: dataRow, line: row.line, reasons: problems })
      return
    }
    if (seen !== null) {
      const key = dedupeKey(fields, keyIndices)
      if (seen.has(key)) {
        report.duplicates++
        return
      }
      seen.add(key)
    }
    report.rowsOut++
    if (options.json) await writeJsonRow(fields)
    else await output.write(formatRow(fields, options.delimiter))
  }

  // Decode bytes across chunk boundaries: a multi-byte UTF-8 character can be
  // split between two chunks, and chunk.toString() would mangle it.
  const decoder = new StringDecoder('utf8')
  for await (const chunk of source) {
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
    for (const row of parser.write(text)) {
      await handle(row)
    }
  }
  const tail = decoder.end()
  if (tail.length > 0) {
    for (const row of parser.write(tail)) await handle(row)
  }
  for (const row of parser.end()) await handle(row)

  for (const warning of parser.warnings) stderr.write(`csvclean: warning: ${warning}\n`)

  if (options.json) await output.write(header === null || jsonFirst ? '[]\n' : '\n]\n')

  const failed = options.strict && report.invalid.length > 0
  if (options.report || failed) stderr.write(formatReport(report, failed))
  if (failed) {
    output.discard()
    return 2
  }
  await output.commit()
  return 0
}

/** Run the CLI. Returns the process exit code instead of exiting. */
export async function runCli(argv: readonly string[], io: RunIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout
  const stderr = io.stderr ?? process.stderr
  let options: Options
  let seen: Set<string>
  try {
    ;({ options, seen } = parseArgs(argv))
  } catch (error) {
    if (error instanceof UsageError) {
      stderr.write(`csvclean: ${error.message}\nTry 'csvclean --help' for usage.\n`)
      return 1
    }
    throw error
  }
  if (options.help) {
    stdout.write(`${HELP}\n`)
    return 0
  }
  if (options.version) {
    stdout.write(`csvclean ${VERSION}\n`)
    return 0
  }
  try {
    const config = loadConfig(options.config, io.env ?? process.env, io.cwd ?? process.cwd())
    if (config !== undefined) applyConfig(options, seen, config)
    return await clean(options, io, stdout, stderr)
  } catch (error) {
    if (error instanceof UsageError) {
      stderr.write(`csvclean: ${error.message}\n`)
      return 1
    }
    const message = error instanceof Error ? error.message : String(error)
    stderr.write(`csvclean: ${message}\n`)
    return 1
  }
}

if (import.meta.main) {
  // A closed pipe (csvclean ... | head) is a normal way to stop, not an error.
  process.stdout.on('error', error => {
    if ((error as { code?: string }).code === 'EPIPE') process.exit(0)
    throw error
  })
  process.exitCode = await runCli(process.argv.slice(2))
}

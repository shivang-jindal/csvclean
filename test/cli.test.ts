import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Writable } from 'node:stream'
import { runCli } from '../src/cli.ts'

function collector(): { stream: Writable; text: () => string } {
  const chunks: string[] = []
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk))
      callback()
    },
  })
  return { stream, text: () => chunks.join('') }
}

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

async function run(args: string[], stdin = ''): Promise<RunResult> {
  const out = collector()
  const err = collector()
  const code = await runCli(args, { stdin, stdout: out.stream, stderr: err.stream })
  return { code, stdout: out.text(), stderr: err.text() }
}

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

test('cleans and normalizes a CSV from stdin', async () => {
  const result = await run(['--trim', '--normalize-headers'], ' Name , age \n Alice , 30 \n')
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'name,age\nAlice,30\n')
})

test('outputs rows as JSON objects', async () => {
  const result = await run(['--json'], 'a,b\n1,2\n3,4\n')
  assert.equal(result.code, 0)
  assert.deepEqual(JSON.parse(result.stdout), [
    { a: '1', b: '2' },
    { a: '3', b: '4' },
  ])
})

test('outputs [] as JSON when there are no rows', async () => {
  const result = await run(['--json'], 'a,b\n')
  assert.equal(result.stdout.trim(), '[]')
})

test('dedupes rows and reports the counts', async () => {
  const result = await run(['--dedupe', '--report'], fixture('users.csv'))
  assert.equal(result.code, 0)
  assert.equal(result.stdout.trimEnd().split('\n').length, 4) // header + 3 unique rows
  assert.match(result.stderr, /rows in\s+4/)
  assert.match(result.stderr, /rows out\s+3/)
  assert.match(result.stderr, /duplicates\s+1/)
})

test('dedupes on selected key columns only', async () => {
  const result = await run(['--dedupe', '--key', 'city'], 'city,name\nBerlin,A\nBerlin,B\nParis,C\n')
  assert.equal(result.stdout, 'city,name\nBerlin,A\nParis,C\n')
})

test('--key without --dedupe is a usage error', async () => {
  const result = await run(['--key', 'a'], 'a\n1\n')
  assert.equal(result.code, 1)
  assert.match(result.stderr, /--key requires --dedupe/)
})

test('keeps and drops columns', async () => {
  const result = await run(['--keep-cols', 'b,a', '--drop-cols', 'a'], 'a,b,c\n1,2,3\n')
  assert.equal(result.stdout, 'b\n2\n')
})

test('drops empty rows', async () => {
  const result = await run(['--drop-empty'], 'a,b\n1,2\n, \n,\n')
  assert.equal(result.stdout, 'a,b\n1,2\n')
})

test('renames columns', async () => {
  const result = await run(['--rename', 'a=alpha,b=beta'], 'a,b\n1,2\n')
  assert.equal(result.stdout, 'alpha,beta\n1,2\n')
})

test('skips invalid rows by default and reports them', async () => {
  const result = await run(['--validate', 'age:int', '--report'], fixture('invalid.csv'))
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'id,age\n1,30\n4,40\n')
  assert.match(result.stderr, /row 2 \(line 3\): age: expected int/)
  assert.match(result.stderr, /row 3 \(line 4\): expected 2 fields, got 1/)
})

test('--strict exits 2, lists invalid rows and writes no output', async () => {
  const result = await run(['--strict', '--validate', 'age:int'], fixture('invalid.csv'))
  assert.equal(result.code, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /invalid rows \(--strict, no output written\)/)
  assert.match(result.stderr, /row 2/)
})

test('honours a custom delimiter', async () => {
  const result = await run(['--delimiter', ';'], 'a;b\n1;2\n')
  assert.equal(result.stdout, 'a;b\n1;2\n')
})

test('writes output to a file with --out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'csvclean-'))
  try {
    const outFile = join(dir, 'out.csv')
    const result = await run(['--out', outFile], 'a,b\n1,2\n')
    assert.equal(result.code, 0)
    assert.equal(result.stdout, '')
    assert.equal(readFileSync(outFile, 'utf8'), 'a,b\n1,2\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reads an input file given as an argument', async () => {
  const file = fileURLToPath(new URL('./fixtures/users.csv', import.meta.url))
  const result = await run([file, '--keep-cols', 'Name'])
  assert.equal(result.code, 0)
  assert.equal(result.stdout.split('\n')[0], 'Name')
})

test('parses quoted fields end to end', async () => {
  const result = await run(['--json'], fixture('quoted.csv'))
  const rows = JSON.parse(result.stdout)
  assert.equal(rows[1].note, 'line one\nline two')
  assert.equal(rows[2].note, 'say "hi"')
})

test('handles the messy fixture with every header operation', async () => {
  const result = await run(
    ['--normalize-headers', '--rename', 'e_mail=email', '--trim', '--drop-empty'],
    fixture('messy.csv'),
  )
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'first_name,last_name,email\nAlice,Smith,alice@example.com\nBob,Jones,bob@example.com\n')
})

test('prints help and exits 0', async () => {
  const result = await run(['--help'])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /Usage:/)
  assert.match(result.stdout, /--normalize-headers/)
})

test('prints the version', async () => {
  const result = await run(['--version'])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^csvclean \d+\.\d+\.\d+/)
})

test('rejects unknown options', async () => {
  const result = await run(['--nope'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /unknown option "--nope"/)
})

test('rejects duplicate header names without a fix', async () => {
  const result = await run([], 'a,a\n1,2\n')
  assert.equal(result.code, 1)
  assert.match(result.stderr, /duplicate column name/)
})

test('fails cleanly for a missing input file', async () => {
  const result = await run(['does-not-exist.csv'])
  assert.equal(result.code, 1)
  assert.match(result.stderr, /csvclean: /)
})

test('reports to stderr, never to stdout', async () => {
  const result = await run(['--report'], 'a\n1\n1\n')
  assert.equal(result.stdout, 'a\n1\n1\n')
  assert.match(result.stderr, /csvclean report/)
})

test('boots when run as a real command', () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const result = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /Usage:/)
})

test('decodes UTF-8 split across input chunks', async () => {
  const bytes = Buffer.from('name\nhéllo\n', 'utf8')
  // Cut inside the two-byte é so the first chunk ends with a partial character.
  const chunks = [bytes.subarray(0, 7), bytes.subarray(7)]
  const out = collector()
  const err = collector()
  const code = await runCli([], {
    stdin: (async function* () {
      yield chunks[0] as Buffer
      yield chunks[1] as Buffer
    })(),
    stdout: out.stream,
    stderr: err.stream,
  })
  assert.equal(code, 0)
  assert.equal(out.text(), 'name\nhéllo\n')
})

test('refuses to write output over the input file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'csvclean-'))
  try {
    const file = join(dir, 'data.csv')
    writeFileSync(file, 'a,b\n1,2\n')
    const result = await run([file, '--out', file])
    assert.equal(result.code, 1)
    assert.match(result.stderr, /same file/)
    assert.equal(readFileSync(file, 'utf8'), 'a,b\n1,2\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--json keeps a column named __proto__', async () => {
  const result = await run(['--json'], '__proto__,b\nx,y\n')
  assert.equal(result.code, 0)
  assert.match(result.stdout, /"__proto__":"x"/)
  assert.match(result.stdout, /"b":"y"/)
})

test('a value option does not take the next option as its value', async () => {
  const result = await run(['--out', '--report'], 'a\n1\n')
  assert.equal(result.code, 1)
  assert.match(result.stderr, /--out requires a value/)
})

test('--pad fills missing trailing fields and reports them', async () => {
  const result = await run(['--pad', '--report'], 'a,b,c\n1,2\n3,4,5,6\n')
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'a,b,c\n1,2,\n')
  assert.match(result.stderr, /padded rows\s+1/)
  assert.match(result.stderr, /row 2 \(line 3\): expected 3 fields, got 4/)
})

test('--no-header treats the first record as data', async () => {
  const result = await run(['--no-header'], '1,2\n3,4\n')
  assert.equal(result.code, 0)
  assert.equal(result.stdout, '1,2\n3,4\n')
})

test('--no-header exposes column_1.. names to the other options', async () => {
  const result = await run(
    ['--no-header', '--json', '--keep-cols', 'column_2,column_1', '--validate', 'column_2:int'],
    '1,2\n3,x\n',
  )
  assert.equal(result.code, 0)
  assert.deepEqual(JSON.parse(result.stdout), [{ column_2: '2', column_1: '1' }])
})

test('--no-header with empty input writes nothing', async () => {
  const result = await run(['--no-header'], '')
  assert.equal(result.code, 0)
  assert.equal(result.stdout, '')
})

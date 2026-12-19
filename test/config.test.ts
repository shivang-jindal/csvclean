import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

interface RunOptions {
  stdin?: string
  env?: NodeJS.ProcessEnv
  cwd?: string
}

async function run(args: string[], options: RunOptions = {}): Promise<RunResult> {
  const out = collector()
  const err = collector()
  const code = await runCli(args, {
    stdin: options.stdin ?? '',
    stdout: out.stream,
    stderr: err.stream,
    env: options.env,
    cwd: options.cwd,
  })
  return { code, stdout: out.text(), stderr: err.text() }
}

interface Sandbox {
  root: string
  home: string
  work: string
  write(path: string, content: unknown): string
  cleanup(): void
}

function sandbox(t: { after(fn: () => void): void }): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'csvclean-config-'))
  const home = join(root, 'home')
  const work = join(root, 'work')
  mkdirSync(home)
  mkdirSync(work)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return {
    root,
    home,
    work,
    write(path, content) {
      const target = join(root, path)
      writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content))
      return target
    },
    cleanup() {},
  }
}

test('~/.csvcleanrc.json supplies defaults', async t => {
  const box = sandbox(t)
  box.write('home/.csvcleanrc.json', { trim: true, dedupe: true })

  const result = await run([], {
    stdin: ' a , b \n 1 , 2 \n 1 , 2 \n',
    env: { HOME: box.home },
    cwd: box.work,
  })
  assert.equal(result.code, 0)
  // --trim applies to data rows; the header record keeps its spacing.
  assert.equal(result.stdout, ' a , b \n1,2\n')
})

test('a project rc file wins over the home rc file', async t => {
  const box = sandbox(t)
  box.write('home/.csvcleanrc.json', { trim: true })
  box.write('work/.csvcleanrc.json', { json: true })

  const result = await run([], {
    stdin: ' a , b \n 1 , 2 \n',
    env: { HOME: box.home },
    cwd: box.work,
  })
  assert.equal(result.code, 0)
  assert.deepEqual(JSON.parse(result.stdout), [{ ' a ': ' 1 ', ' b ': ' 2 ' }])
})

test('--config wins over the project rc file', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', { json: true })
  const explicit = box.write('explicit.json', { trim: true, dedupe: true })

  const result = await run(['--config', explicit], {
    stdin: ' a , b \n 1 , 2 \n 1 , 2 \n',
    env: { HOME: box.home },
    cwd: box.work,
  })
  assert.equal(result.code, 0)
  assert.equal(result.stdout, ' a , b \n1,2\n')
})

test('$CSVCLEAN_CONFIG wins over the project rc file', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', { json: true })
  const fromEnv = box.write('env.json', { trim: true })

  const result = await run([], {
    stdin: ' a , b \n 1 , 2 \n',
    env: { HOME: box.home, CSVCLEAN_CONFIG: fromEnv },
    cwd: box.work,
  })
  assert.equal(result.code, 0)
  assert.equal(result.stdout, ' a , b \n1,2\n')
})

test('command-line flags override the config file', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', { delimiter: ';' })

  const result = await run(['--delimiter', ','], {
    stdin: 'a,b\n1,2\n',
    env: { HOME: box.home },
    cwd: box.work,
  })
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'a,b\n1,2\n')
})

test('a repeatable flag on the command line replaces the config list', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', { 'keep-cols': ['a'] })

  const fromConfig = await run([], { stdin: 'a,b\n1,2\n', env: { HOME: box.home }, cwd: box.work })
  assert.equal(fromConfig.stdout, 'a\n1\n')

  const fromFlag = await run(['--keep-cols', 'b'], {
    stdin: 'a,b\n1,2\n',
    env: { HOME: box.home },
    cwd: box.work,
  })
  assert.equal(fromFlag.stdout, 'b\n2\n')
})

test('config can set out and validation defaults', async t => {
  const box = sandbox(t)
  const outFile = join(box.work, 'cleaned.csv')
  box.write('work/.csvcleanrc.json', { out: outFile, validate: ['age:int'] })

  const result = await run([], {
    stdin: 'id,age\n1,30\n2,old\n',
    env: { HOME: box.home },
    cwd: box.work,
  })
  assert.equal(result.code, 0)
  assert.equal(result.stdout, '')
})

test('a missing --config file is an error', async t => {
  const box = sandbox(t)
  const result = await run(['--config', join(box.root, 'nope.json')], {
    stdin: 'a\n1\n',
    env: { HOME: box.home },
    cwd: box.work,
  })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /config file not found: .*nope\.json/)
})

test('a missing $CSVCLEAN_CONFIG file is an error', async t => {
  const box = sandbox(t)
  const result = await run([], {
    stdin: 'a\n1\n',
    env: { HOME: box.home, CSVCLEAN_CONFIG: join(box.root, 'nope.json') },
    cwd: box.work,
  })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /CSVCLEAN_CONFIG not found/)
})

test('invalid JSON in the config is reported with the path', async t => {
  const box = sandbox(t)
  const path = box.write('work/.csvcleanrc.json', '{ nope')
  const result = await run([], { stdin: 'a\n1\n', env: { HOME: box.home }, cwd: box.work })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /invalid JSON in config /)
  assert.ok(result.stderr.includes(path))
})

test('unknown config keys are rejected and the known keys listed', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', { trm: true })
  const result = await run([], { stdin: 'a\n1\n', env: { HOME: box.home }, cwd: box.work })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /unknown option "trm" in config /)
  assert.match(result.stderr, /known: .*trim/)
})

test('wrong config value types are rejected', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', { trim: 'yes' })
  const result = await run([], { stdin: 'a\n1\n', env: { HOME: box.home }, cwd: box.work })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /"trim" must be true or false/)

  box.write('work/.csvcleanrc.json', { validate: [1] })
  const second = await run([], { stdin: 'a\n1\n', env: { HOME: box.home }, cwd: box.work })
  assert.equal(second.code, 1)
  assert.match(second.stderr, /"validate" must be a string or an array of strings/)
})

test('a bad delimiter in the config is reported with the config path', async t => {
  const box = sandbox(t)
  const path = box.write('work/.csvcleanrc.json', { delimiter: ';;' })
  const result = await run([], { stdin: 'a\n1\n', env: { HOME: box.home }, cwd: box.work })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /--delimiter must be a single character/)
  assert.ok(result.stderr.includes(path))
})

test('a non-object config is rejected', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', '[1, 2]')
  const result = await run([], { stdin: 'a\n1\n', env: { HOME: box.home }, cwd: box.work })
  assert.equal(result.code, 1)
  assert.match(result.stderr, /must be a JSON object/)
})

test('--help works even when a config file is broken', async t => {
  const box = sandbox(t)
  box.write('work/.csvcleanrc.json', '{ nope')
  const result = await run(['--help'], { env: { HOME: box.home }, cwd: box.work })
  assert.equal(result.code, 0)
  assert.match(result.stdout, /--config <file>/)
  assert.match(result.stdout, /\.csvcleanrc\.json/)
})

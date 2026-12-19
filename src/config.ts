/**
 * Config-file defaults for csvclean.
 *
 * One JSON file supplies defaults for the long options. Precedence, lowest to
 * highest: ~/.csvcleanrc.json, ./.csvcleanrc.json, $CSVCLEAN_CONFIG, --config.
 * Only the highest-priority file that exists is read; command-line flags always
 * win over its values (for repeatable options the whole list is replaced).
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { UsageError } from './ops.ts'

export type ConfigValue = boolean | string | string[]

export interface LoadedConfig {
  path: string
  values: Map<string, ConfigValue>
}

export const BOOLEAN_KEYS = new Set([
  'trim',
  'dedupe',
  'drop-empty',
  'pad',
  'no-header',
  'normalize-headers',
  'json',
  'report',
  'strict',
])

export const STRING_KEYS = new Set(['delimiter', 'out'])

export const LIST_KEYS = new Set(['key', 'validate', 'keep-cols', 'drop-cols', 'rename'])

export const CONFIG_KEYS = new Set([...BOOLEAN_KEYS, ...STRING_KEYS, ...LIST_KEYS])

function readConfig(path: string): LoadedConfig {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new UsageError(`cannot read config ${path}: ${message}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new UsageError(`invalid JSON in config ${path}: ${message}`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError(`config ${path} must be a JSON object`)
  }

  const values = new Map<string, ConfigValue>()
  for (const [key, value] of Object.entries(parsed)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new UsageError(`unknown option "${key}" in config ${path} (known: ${[...CONFIG_KEYS].sort().join(', ')})`)
    }
    if (BOOLEAN_KEYS.has(key)) {
      if (typeof value !== 'boolean') throw new UsageError(`config ${path}: "${key}" must be true or false`)
      values.set(key, value)
    } else if (STRING_KEYS.has(key)) {
      if (typeof value !== 'string') throw new UsageError(`config ${path}: "${key}" must be a string`)
      values.set(key, value)
    } else {
      if (typeof value === 'string') values.set(key, [value])
      else if (Array.isArray(value) && value.every(item => typeof item === 'string')) values.set(key, value)
      else throw new UsageError(`config ${path}: "${key}" must be a string or an array of strings`)
    }
  }
  return { path, values }
}

/**
 * Finds and reads the config file. An explicitly named file (--config or
 * $CSVCLEAN_CONFIG) must exist; the user and project rc files are optional.
 */
export function loadConfig(
  explicitPath: string | undefined,
  env: NodeJS.ProcessEnv,
  cwd: string,
): LoadedConfig | undefined {
  const home = env.HOME ?? env.USERPROFILE
  const candidates: string[] = []
  if (home) candidates.push(join(home, '.csvcleanrc.json'))
  candidates.push(join(cwd, '.csvcleanrc.json'))

  const fromEnv = env.CSVCLEAN_CONFIG
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new UsageError(`config file from CSVCLEAN_CONFIG not found: ${fromEnv}`)
    candidates.push(fromEnv)
  }
  if (explicitPath !== undefined) {
    if (!existsSync(explicitPath)) throw new UsageError(`config file not found: ${explicitPath}`)
    candidates.push(explicitPath)
  }

  for (let index = candidates.length - 1; index >= 0; index--) {
    const candidate = candidates[index] as string
    if (existsSync(candidate)) return readConfig(candidate)
  }
  return undefined
}

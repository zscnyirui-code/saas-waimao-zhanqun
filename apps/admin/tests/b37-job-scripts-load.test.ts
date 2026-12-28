// The server's timers run these scripts with plain node: everything they import has to load that way.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const scripts = ['send-weekly-reports.ts', 'run-scheduled-publishes.ts', 'purge-kyb-files.ts', 'rescan-uploads.ts']

describe('job scripts under plain node', () => {
  it.each(scripts)('%s loads its whole import graph', (name) => {
    const file = path.resolve(import.meta.dirname, '../scripts', name)
    // import what the script imports, without running the job itself
    const specs = [...readFileSync(file, 'utf8').matchAll(/(?:^import\s(?!type\s)[^'"]*?from\s+|^import\s+|\bimport\()\s*'([^']+)'/gm)].map(
      (m) => m[1] as string,
    )
    expect(specs.length).toBeGreaterThan(0)
    const probe = specs.map(
      (spec) => `await import(${JSON.stringify(spec.startsWith('.') ? pathToFileURL(path.resolve(path.dirname(file), spec)).href : spec)})`,
    )
    // run from the script's folder, so that packages resolve as they do for it
    execFileSync(process.execPath, ['--input-type=module', '-e', probe.join('\n')], {
      cwd: path.dirname(file),
      stdio: 'pipe',
      env: { ...process.env, VITEST: undefined, NODE_OPTIONS: undefined },
    })
  })
})

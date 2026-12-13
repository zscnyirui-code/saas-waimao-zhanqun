// J4: candidate integrity and retained migration history answer different questions.
// Synthetic data only. Neither CLI applies SQL or demonstrates a working restore.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const repo = resolve(import.meta.dirname, '../../..')
const manifest = ['--import', 'tsx', 'infra/deploy/release-manifest.mjs']
const preflight = 'tools/accept/migration-upgrade-preflight.mjs'
const digest = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')
const base = '0001_fixture.sql'
const extra = '0002_fixture.sql'
const lock = "lockfileVersion: '9.0'\n"
const older = { commit: 'a1b2c3d4'.repeat(5), buildId: 'fixture_old', sql: { [base]: 'SELECT 1;\r\n' } }
const newer = { commit: '5e6f7081'.repeat(5), buildId: 'fixture_new', sql: { [extra]: 'SELECT 2;\n', ...older.sql } }
type Candidate = { commit: string; buildId: string; sql: Record<string, string> }

it('两代离线候选各自匹配清单，前滚仍有待应用，回切缺迁移；仅混入旧构建则历史无差但指纹不同', () => {
  const folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'j4-double-check-'))
  try {
    function put(path: string, content: string) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content, { flag: 'wx' })
      return path
    }
    const snapshot = () =>
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .map((entry) => {
          const path = join(entry.parentPath, entry.name)
          return [path, entry.isDirectory() ? 'dir' : digest(readFileSync(path))]
        })
        .sort()
    function run(args: string[], exit: 0 | 1) {
      const before = snapshot()
      const result = spawnSync(process.execPath, args, {
        cwd: repo,
        encoding: 'utf8',
        timeout: 15_000,
        env: { NODE_NO_WARNINGS: '1', TSX_DISABLE_CACHE: '1', TMPDIR: tmpdir() },
      })
      expect(result.error).toBeUndefined()
      expect(result.signal).toBeNull()
      expect(result.status).toBe(exit)
      expect(snapshot()).toStrictEqual(before)
      return result.stdout
    }

    // Independent fixtures, not extracted from a candidate, its manifest or a database.
    const first = { name: base, sha256: digest('SELECT 1;\r\n') }
    const second = { name: extra, sha256: digest('SELECT 2;\n') }
    const oldHistory = put(join(folder, 'history-old.json'), JSON.stringify([first]))
    const newHistory = put(join(folder, 'history-new.json'), JSON.stringify([first, second]))

    function stage(label: string, version: Candidate, scriptId = version.buildId) {
      const root = join(folder, label)
      const sqlDir = join(root, 'packages/db/migrations')
      const assets: Record<string, string> = {
        BUILD_ID: version.buildId + '\n',
        'build-manifest.json': '{"pages":{}}',
        'routes-manifest.json': '{"version":3}',
        'prerender-manifest.json': '{"routes":{}}',
        'required-server-files.json': '{"files":[]}',
        'server/app/page.js': '// server ' + version.buildId,
        'static/chunks/main.js': '// client ' + scriptId,
      }
      put(join(root, 'pnpm-lock.yaml'), lock)
      for (const [name, sql] of Object.entries(version.sql)) put(join(sqlDir, name), sql)
      for (const [name, bytes] of Object.entries(assets)) put(join(root, 'apps/admin/.next', name), bytes)
      const { commit, buildId } = version
      const files = Object.entries(assets)
        .map(([path, bytes]) => ({ path, sha256: digest(bytes) }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      return { root, sqlDir, commit, buildId, files }
    }
    const old = stage('old', older)
    const next = stage('new', newer)
    const mixed = stage('mixed', newer, older.buildId)

    function record(candidate: typeof old, migrations: (typeof first)[]) {
      const { root, commit, buildId, files } = candidate
      const bytes = run([...manifest, 'create', root, commit], 0)
      const expected = { schema: 1, source: 'caller', commit, lockSha256: digest(lock), buildId, files, migrations }
      expect(bytes).toBe(JSON.stringify(expected) + '\n')
      return put(join(folder, buildId + '.json'), bytes)
    }
    function verify(candidate: typeof old, recordPath: string, code: 0 | 1) {
      expect(run([...manifest, 'verify', candidate.root, candidate.commit, recordPath], code)).toBe('')
    }
    const oldRecord = record(old, [first])
    const newRecord = record(next, [first, second])
    verify(old, oldRecord, 0)
    verify(next, newRecord, 0)

    const compare = (candidate: typeof old, history: string, code: 0 | 1) =>
      JSON.parse(run([preflight, '--history', history, '--migrations', candidate.sqlDir], code))
    const clean = { ok: true, appliedCount: 2, targetCount: 2, latestApplied: extra, pending: [], missing: [], modified: [], outOfOrder: [] }
    expect(compare(old, oldHistory, 0)).toStrictEqual({ ...clean, appliedCount: 1, targetCount: 1, latestApplied: base })
    expect(compare(next, oldHistory, 0)).toStrictEqual({ ...clean, appliedCount: 1, latestApplied: base, pending: [extra] })
    expect(compare(old, newHistory, 1)).toStrictEqual({ ...clean, ok: false, targetCount: 1, missing: [extra] })
    expect(compare(next, newHistory, 0)).toStrictEqual(clean)

    // Keep the original external record. A clean SQL comparison cannot attest the client bundle.
    expect(compare(mixed, newHistory, 0)).toStrictEqual(clean)
    verify(mixed, newRecord, 1)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}, 120_000)

// C6 (#806): compatibility contract and static references only. No publishing or database.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { expect, expectTypeOf, it } from 'vitest'
import { createPgDatabaseRepositories, type PgDatabaseRepositories, type PgSiteReleaseSummary } from '../src/index.ts'

const packageRoot = fileURLToPath(new URL('../', import.meta.url))
const method = 'publishApprovedSiteReleaseInDb'

type LegacyInput = {
  readonly tenantId: string
  readonly userId: string
  readonly defaultLocale: string
  readonly locales: readonly string[]
  readonly specJson: Record<string, unknown>
  readonly factCheckJson: Record<string, unknown>
  readonly storagePrefix: string
}

it('retains the legacy factory member and its original public input and result without accessing a DB', () => {
  expectTypeOf(createPgDatabaseRepositories).toEqualTypeOf<(db: Db) => PgDatabaseRepositories>()
  expectTypeOf<PgDatabaseRepositories[typeof method]>().parameters.toEqualTypeOf<[LegacyInput]>()
  expectTypeOf<PgDatabaseRepositories[typeof method]>().returns.toEqualTypeOf<Promise<PgSiteReleaseSummary>>()
  expectTypeOf<PgSiteReleaseSummary>().toEqualTypeOf<{
    readonly siteId: string
    readonly specVersionId: string
    readonly releaseId: string
    readonly status: 'BUILDING' | 'READY' | 'LIVE' | 'SUPERSEDED' | 'FAILED'
    readonly storagePrefix: string | null
  }>()
  const unused = (): never => {
    throw new Error('The compatibility check must never access a database')
  }
  const repos = createPgDatabaseRepositories({
    roles: [],
    asTenant: unused,
    asPublic: unused,
    asPlatform: unused,
    asAuth: unused,
    asSystem: unused,
    close: unused,
  })
  expect(typeof repos[method]).toBe('function')
})

function checkBoundary(text: string) {
  expect(text).toMatch(/0001[\s\S]*0006/)
  expect(text).toMatch(/兼容|相容|旧测|基线|legacy|compatib/i)
  expect(text).toMatch(
    /不(?:是|再|能|得|支持|可|应用|用于|适用)|禁止|勿|严禁|禁用|仅(?:供|限|用于|保留|为|兼容)|只(?:供|限|用于|保留|为|兼容)|unsupported|not (?:for|supported)|must not|do not/i,
  )
}

it('the public member itself has a legacy-test-only deprecation notice', () => {
  const source = readFileSync(join(packageRoot, 'src/types.ts'), 'utf8')
  const start = source.search(/^\s*publishApprovedSiteReleaseInDb\s*\(/m)
  expect(start).toBeGreaterThan(0)
  const before = source.slice(0, start).trimEnd()
  const doc = before.slice(before.lastIndexOf('/**'))
  expect(doc.indexOf('*/')).toBe(doc.length - 2)
  expect(doc).toMatch(/@deprecated\b/)
  checkBoundary(doc)
})

it('the package documents the static path separately from full PostgreSQL release and QA requirements', () => {
  const readme = readFileSync(join(packageRoot, 'README.md'), 'utf8')
  checkBoundary(readme)
  for (const term of [method, 'publishStaticRelease', '0400', '0440', 'R-106', 'R-108']) expect(readme).toContain(term)
  expect(readme).toMatch(/769|launch-real-pg-e2e-2026-12-13/)
  expect(readme).toMatch(/§\s*4|第\s*[4四]\s*[章节]|#4[-.]|section\s+4/i)
  expect(readme).toMatch(/PostgreSQL|全量\s*PG|真库/i)
  expect(readme).toMatch(/质检|qa_report|\bQA\b/i)
})

// Check ordinary source references including property reads, destructuring and bracket notation.
// Skip tests, build outputs and third-party directories; never import application/worker entry points.
function* sources(dir: string): Generator<string> {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name)
    if (item.isDirectory()) {
      if (!/^(?:__tests__|tests?|fixtures|node_modules|dist|build|\..*)$/.test(item.name)) yield* sources(path)
    } else if (item.isFile() && /\.[cm]?[jt]sx?$/.test(item.name) && !/\.(?:spec|test|d)\.[cm]?[jt]sx?$/.test(item.name)) yield path
  }
}

it('no application, worker or library consumes the deprecated release method', () => {
  const root = join(packageRoot, '../..')
  const offenders: string[] = []
  for (const area of ['apps', 'packages']) {
    const base = join(root, area)
    let scanned = 0
    for (const unit of readdirSync(base, { withFileTypes: true })) {
      if (!unit.isDirectory() || unit.name.startsWith('.') || unit.name === 'node_modules') continue
      for (const kind of ['src', 'scripts', 'internal']) {
        const sourceDir = join(base, unit.name, kind)
        if (!existsSync(sourceDir)) continue
        for (const file of sources(sourceDir)) {
          scanned++
          if (file === join(packageRoot, 'src/types.ts')) continue
          const text = readFileSync(file, 'utf8')
          if (!text.includes(method)) continue
          const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
          // The implementation contains type references, a local definition and an export, not a call.
          const legacy = file === join(packageRoot, 'src/site-and-inquiry-repo.ts')
          if (legacy ? /\bpublishApprovedSiteReleaseInDb\s*(?:\?\.)?\s*\(/.test(code) : /\bpublishApprovedSiteReleaseInDb\b/.test(code))
            offenders.push(relative(root, file))
        }
      }
    }
    expect(scanned).toBeGreaterThan(0)
  }
  expect(offenders).toStrictEqual([])
})

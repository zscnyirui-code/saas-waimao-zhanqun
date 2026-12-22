// FIX-M-J5-E independent acceptance tests (locked before implementation).
// Verifies J5-05 14-day soak gate uses verifiable upstream release URL + timestamp,
// never hand-filled releaseAgeDays in selfhosted-stack.json, and records locked/pinned time
// from PostgreSQL now() (ignoring caller-supplied pinnedAt).
// Note: DB tests run on in-process PGlite (not real PostgreSQL).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAdapterSuite } from '@platform/adapters'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { auditSelfHostedSpecs, createPgOssGovernanceService, loadDefaultSelfHostedSpecs, type SelfHostedContainerSpec } from '../src/index.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STACK_PATH = path.resolve(HERE, '../../../infra/selfhosted/selfhosted-stack.json')
const STAFF_ID = 'e5e00000-2222-4000-8000-000000000009'
const VALID_DIGEST = `sha256:${'f0e1d2c3'.repeat(8)}`

const P = { staffId: STAFF_ID, reason: 'FIX-M-J5-E 14 天闸门与数据库时间独立验收核验' }

function replaceSpec(
  specs: readonly SelfHostedContainerSpec[],
  key: SelfHostedContainerSpec['key'],
  patch: Partial<SelfHostedContainerSpec>,
): SelfHostedContainerSpec[] {
  return specs.map((spec) => (spec.key === key ? { ...spec, ...patch } : spec))
}

describe('FIX-M-J5-E: selfhosted-stack.json upstream release provenance & dynamic age', () => {
  it('omits hand-filled releaseAgeDays on disk and records verifiable https upstreamReleaseUrl + ISO upstreamPublishedAt for all 9 services', () => {
    const raw = JSON.parse(fs.readFileSync(STACK_PATH, 'utf8')) as { services: Record<string, unknown>[] }
    expect(raw.services).toHaveLength(9)
    for (const svc of raw.services) {
      expect(svc).not.toHaveProperty('releaseAgeDays')
      expect(typeof svc.upstreamReleaseUrl).toBe('string')
      expect(String(svc.upstreamReleaseUrl)).toMatch(/^https:\/\//)
      expect(typeof svc.upstreamPublishedAt).toBe('string')
      const parsed = Date.parse(String(svc.upstreamPublishedAt))
      expect(Number.isFinite(parsed)).toBe(true)
    }
  })

  it('dynamically computes releaseAgeDays from upstreamPublishedAt in loadDefaultSelfHostedSpecs()', () => {
    const specs = loadDefaultSelfHostedSpecs()
    expect(specs).toHaveLength(9)
    const nowMs = Date.now()
    for (const spec of specs) {
      expect(spec.upstreamReleaseUrl).toMatch(/^https:\/\//)
      expect(spec.upstreamPublishedAt).toBeTruthy()
      const expectedAge = Math.floor((nowMs - Date.parse(spec.upstreamPublishedAt ?? '')) / 86_400_000)
      expect(Math.abs(spec.releaseAgeDays - expectedAge)).toBeLessThanOrEqual(1)
      expect(spec.releaseAgeDays).toBeGreaterThanOrEqual(14)
    }
  })

  it('auditSelfHostedSpecs rejects specs with upstreamPublishedAt < 14 days ago, invalid timestamp, or non-https upstreamReleaseUrl', () => {
    const base = loadDefaultSelfHostedSpecs()

    const tooNewIso = new Date(Date.now() - 5 * 86_400_000).toISOString()
    const tooNewResult = auditSelfHostedSpecs(replaceSpec(base, 'litellm', { upstreamPublishedAt: tooNewIso, releaseAgeDays: 99 }))
    expect(tooNewResult.compliant).toBe(false)
    expect(tooNewResult.violations.some((v) => v.serviceKey === 'litellm' && v.ruleId === 'J5-05')).toBe(true)

    const badDateResult = auditSelfHostedSpecs(replaceSpec(base, 'logto', { upstreamPublishedAt: 'not-a-date' }))
    expect(badDateResult.compliant).toBe(false)
    expect(badDateResult.violations.some((v) => v.serviceKey === 'logto' && v.ruleId === 'J5-05')).toBe(true)

    const badUrlResult = auditSelfHostedSpecs(replaceSpec(base, 'chatwoot', { upstreamReleaseUrl: 'http://example.com/releases' }))
    expect(badUrlResult.compliant).toBe(false)
    expect(badUrlResult.violations.some((v) => v.serviceKey === 'chatwoot' && v.ruleId === 'J5-05')).toBe(true)
  })
})

describe('FIX-M-J5-E: registerComponentDecision enforces release provenance & DB now() pinnedAt', () => {
  let testDb: TestDb
  let gov: ReturnType<typeof createPgOssGovernanceService>

  beforeAll(async () => {
    testDb = await createTestDb({ engine: 'pglite' })
    const suite = createAdapterSuite()
    gov = createPgOssGovernanceService({ db: testDb.db, suite })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it('seedComponentRegistry seeds all 9 adopted R1 systems with valid upstream release metadata', async () => {
    const seeded = await gov.seedComponentRegistry(P)
    expect(seeded.adoptedSystems).toHaveLength(9)
    expect(seeded.upsertedCount).toBeGreaterThanOrEqual(12)
  })

  it('rejects ADOPTED without versionReleasedAt', async () => {
    await expect(
      gov.registerComponentDecision(P, {
        key: 'gate-no-released-at',
        name: 'NoReleasedAt',
        capability: 'test',
        kind: 'SYSTEM',
        status: 'ADOPTED',
        repoUrl: 'https://github.com/example/no-released-at',
        upstreamReleaseUrl: 'https://github.com/example/no-released-at/releases/tag/v1.0.0',
        licenseSpdx: 'MIT',
        imageDigest: VALID_DIGEST,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.code === 'validation_failed')
  })

  it('rejects ADOPTED without valid https upstreamReleaseUrl', async () => {
    const oldRelease = new Date(Date.now() - 30 * 86_400_000)
    await expect(
      gov.registerComponentDecision(P, {
        key: 'gate-no-release-url',
        name: 'NoReleaseUrl',
        capability: 'test',
        kind: 'SYSTEM',
        status: 'ADOPTED',
        repoUrl: 'https://github.com/example/no-release-url',
        licenseSpdx: 'MIT',
        imageDigest: VALID_DIGEST,
        versionReleasedAt: oldRelease,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.code === 'validation_failed')

    await expect(
      gov.registerComponentDecision(P, {
        key: 'gate-bad-release-url',
        name: 'BadReleaseUrl',
        capability: 'test',
        kind: 'SYSTEM',
        status: 'ADOPTED',
        repoUrl: 'https://github.com/example/bad-release-url',
        upstreamReleaseUrl: 'http://github.com/example/bad-release-url/releases/tag/v1.0.0',
        licenseSpdx: 'MIT',
        imageDigest: VALID_DIGEST,
        versionReleasedAt: oldRelease,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.code === 'validation_failed')
  })

  it('evaluates the 14-day soak gate against DB now() even if caller supplies a future pinnedAt', async () => {
    const recentRelease = new Date(Date.now() - 3 * 86_400_000)
    const fakeFuturePinnedAt = new Date(Date.now() + 90 * 86_400_000)
    await expect(
      gov.registerComponentDecision(P, {
        key: 'gate-spoofed-pin',
        name: 'SpoofedPin',
        capability: 'test',
        kind: 'SYSTEM',
        status: 'ADOPTED',
        repoUrl: 'https://github.com/example/spoofed-pin',
        upstreamReleaseUrl: 'https://github.com/example/spoofed-pin/releases/tag/v1.0.0',
        licenseSpdx: 'MIT',
        imageDigest: VALID_DIGEST,
        versionReleasedAt: recentRelease,
        pinnedAt: fakeFuturePinnedAt,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof AppError && err.code === 'validation_failed')
  })

  it('ignores caller-supplied pinnedAt on valid ADOPTED and records pinned_at from DB now()', async () => {
    const oldRelease = new Date(Date.now() - 30 * 86_400_000)
    const fakePastPinnedAt = new Date('2020-01-01T00:00:00.000Z')
    const beforeMs = await testDb.db.asPlatform(P, async (tx) => {
      const r = await tx.query<{ t: string }>(`SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS t`)
      return Date.parse(String(r.rows[0]?.t))
    })

    await gov.registerComponentDecision(P, {
      key: 'gate-valid-adopt',
      name: 'ValidAdopt',
      capability: 'test',
      kind: 'SYSTEM',
      status: 'ADOPTED',
      phase: 'R1',
      purpose: 'FIX-M-J5-E test adoption fixture',
      repoUrl: 'https://github.com/example/valid-adopt',
      upstreamReleaseUrl: 'https://github.com/example/valid-adopt/releases/tag/v1.0.0',
      licenseSpdx: 'MIT',
      tenantModel: 'Tenant-scoped test fixture',
      decisionReason: 'Valid adoption with >= 14 days soak period',
      version: '1.0.0',
      imageDigest: VALID_DIGEST,
      versionReleasedAt: oldRelease,
      pinnedAt: fakePastPinnedAt,
      stateful: true,
      maxDataLevel: 'INTERNAL',
      owner: 'oss-governance-test',
      exitPlan: 'Fallback to builtin fixture',
    })

    const stored = await testDb.db.asPlatform(P, async (tx) => {
      const r = await tx.query<{ pinned_at: Date | string; now_t: string }>(
        `SELECT pinned_at, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS now_t
           FROM oss_component
          WHERE key = 'gate-valid-adopt'`,
      )
      return r.rows[0]
    })
    expect(stored).toBeTruthy()
    const pinnedMs = stored?.pinned_at instanceof Date ? stored.pinned_at.getTime() : Date.parse(String(stored?.pinned_at))
    const afterMs = Date.parse(String(stored?.now_t))
    expect(pinnedMs).toBeGreaterThanOrEqual(beforeMs - 2000)
    expect(pinnedMs).toBeLessThanOrEqual(afterMs + 2000)
    expect(Math.abs(pinnedMs - fakePastPinnedAt.getTime())).toBeGreaterThan(86_400_000)
  })
})

// A product card that leads with a certificate names it: "Certified" alone says nothing.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { triggerExplicitSitePublish } from '@/server/site-releases'
import { openFactEvidenceDb } from './fact-evidence-fixture'

describe('b34 product list card', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  let root = ''
  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'b34-card-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await env?.tdb.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('shows CE beside the confirmed wording', async () => {
    const ws = await env.workspace('card-cert')
    const { tenantId, userId } = ws.OWNER
    await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
    await generateOnboardingDraft(env.db, ws.OWNER, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const [product] = await env.sql<{ id: string }>(
      `INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, 'lamp', 'Lamp', 'ACTIVE') RETURNING id`,
      [tenantId],
    )
    const [fact] = await env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, async (tx) => {
      const res = await tx.query<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'PRODUCT', $2, 'cert_ce', '{"t":"text","text":"Certified"}', 'OWNER_INPUT', 'CONFIRMED', $3, now()) RETURNING id`,
        [tenantId, product?.id, userId],
      )
      return res.rows
    })
    await env.sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, check_result, checked_at, created_by)
       VALUES ($1, $2, 'TEST_REPORT', $3, 'PASSED', '{}', now(), $4)`,
      [tenantId, fact?.id, await env.file(ws, 'ce.pdf'), userId],
    )
    const outcome = await triggerExplicitSitePublish(env.db, ws.OWNER, 'en')
    expect(outcome).toMatchObject({ ok: true })
    const [release] = await env.sql<{ prefix: string }>(
      'SELECT r.storage_prefix AS prefix FROM site s JOIN site_release r ON r.id = s.current_release_id WHERE s.tenant_id = $1',
      [tenantId],
    )
    const html = readFileSync(path.join(root, 'objects', String(release?.prefix), 'products/index.html'), 'utf8')
    expect(html).toContain('CE: Certified')
  }, 120_000)
})

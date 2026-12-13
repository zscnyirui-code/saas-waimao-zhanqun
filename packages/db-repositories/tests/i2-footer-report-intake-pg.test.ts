// Independent I2-03/C10-05 acceptance. All sites, tenants and submission IDs are disposable fixtures.
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import * as repositories from '@platform/db-repositories'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

type Site = { tenantId: string; canonicalSiteUrl: string }
type Input = { category: string; submissionId: string }
type Intake = (db: Db, site: Site, input: Input) => Promise<{ accepted: true }>
function entry(): Intake {
  const fn = (repositories as unknown as { acceptFooterReportInDb?: Intake }).acceptFooterReportInDb
  if (typeof fn !== 'function') throw new Error('Missing public repository export acceptFooterReportInDb')
  return fn
}
const id = (n: number) => 'a2200000-1111-4000-8000-' + String(n).padStart(12, '0')
const a = id(1)
const b = id(2)
let fx: TestDb, edge: Db
const site = (label: string, tenantId = a): Site => ({ tenantId, canonicalSiteUrl: 'https://' + label + '.example.invalid/' })
const input = (n: number, category = 'OTHER'): Input => ({ category, submissionId: id(n) })
const accepted = { accepted: true }

// Only the fixture's separate observer reads back queue rows; the public repository receives edge only.
async function rows(ctx: Site) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (
      await tx.query<{
        tenant_id: string
        source: string
        status: string
        category: string
        target_url: string
        description: string
        evidence: unknown
        reporter_name: string | null
        reporter_email: string | null
        assignee_id: string | null
        resolved_at: string | null
      }>(
        `SELECT tenant_id,source,status,category,target_url,description,evidence,reporter_name,reporter_email,assignee_id,resolved_at
        FROM abuse_report WHERE tenant_id=$1 AND target_url=$2 ORDER BY category,received_at`,
        [ctx.tenantId, ctx.canonicalSiteUrl],
      )
    ).rows
  })
}
beforeAll(async () => {
  const files = loadMigrations()
  expect(files.some((x) => x.name === '0910_i2_abuse_report.sql')).toBe(true)
  fx = await createTestDb({ files })
  edge = createEntryDb(fx.appDriver, 'edge')
  await fx.admin.exec(`SET ROLE app_platform;
    INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
      ('${a}','i2-footer-test-a','Fixture A','测试甲','VN','lighting','1.0'),
      ('${b}','i2-footer-test-b','Fixture B','测试乙','VN','lighting','1.0');
    INSERT INTO user_account (id,email,display_name) VALUES ('${id(3)}','owner@example.invalid','Fixture owner');
    INSERT INTO membership (tenant_id,user_id,role) VALUES ('${a}','${id(3)}','OWNER'),('${b}','${id(3)}','OWNER');
    RESET ROLE;`)
}, 120_000)
afterAll(async () => {
  await fx?.close()
})

describe('I2: anonymous site-footer intake through the restricted repository', () => {
  it('fixture control: actual public role has column insert but no report-table read', async () => {
    const result = await edge.asPublic({ tenantId: a }, (tx) =>
      tx.query(`SELECT current_user::text AS role,
      has_column_privilege(current_user,'abuse_report','category','INSERT') AS can_submit,
      has_table_privilege(current_user,'abuse_report','SELECT') AS can_read`),
    )
    expect(result.rows).toStrictEqual([{ role: 'app_public', can_submit: true, can_read: false }])
  })

  it('stores a minimal NEW footer record in the trusted site; returns no report identifier, content or queue details', async () => {
    const call = entry(),
      ctx = site('intake'),
      request = input(10)
    const access = vi.spyOn(edge, 'asPublic')
    try {
      expect(await call(edge, ctx, request)).toStrictEqual(accepted)
      expect(access).toHaveBeenCalledWith(expect.objectContaining({ tenantId: ctx.tenantId }), expect.any(Function))
    } finally {
      access.mockRestore()
    }
    const data = await rows(ctx)
    expect(data).toHaveLength(1)
    expect(data[0]).toMatchObject({
      tenant_id: a,
      category: 'OTHER',
      source: 'SITE_FOOTER',
      status: 'NEW',
      target_url: ctx.canonicalSiteUrl,
      evidence: [],
      reporter_name: null,
      reporter_email: null,
      assignee_id: null,
      resolved_at: null,
    })
    const text = data[0]?.description ?? ''
    expect(text.trim().length).toBeGreaterThan(0)
    expect(text).not.toContain(request.submissionId)
    expect(text).not.toContain(ctx.canonicalSiteUrl)
  })

  it('sequential replays and concurrent submissions of the same identifier have one row and identical opaque receipts', async () => {
    const call = entry(),
      ctx = site('concurrent'),
      request = input(11)
    const receipts = await Promise.all([call(edge, ctx, request), call(edge, ctx, request), call(edge, ctx, request)])
    receipts.push(await call(edge, ctx, request))
    expect(receipts).toStrictEqual(Array.from({ length: 4 }, () => accepted))
    expect(await rows(ctx)).toHaveLength(1)
  })

  it('the same synthetic submission ID is independent across two real fixture tenants and their sites', async () => {
    const call = entry(),
      one = site('org-a', a),
      two = site('org-b', b),
      request = input(12, 'TRADEMARK')
    expect(await Promise.all([call(edge, one, request), call(edge, two, request)])).toStrictEqual([accepted, accepted])
    for (const ctx of [one, two]) {
      expect(await rows(ctx)).toMatchObject([{ tenant_id: ctx.tenantId, category: 'TRADEMARK', target_url: ctx.canonicalSiteUrl }])
    }
  })

  it('accepts the eight 0910 categories with deterministic per-category descriptions and no submitted personal fields', async () => {
    const call = entry(),
      ctx = site('categories')
    const cats = ['COUNTERFEIT', 'PROHIBITED_GOODS', 'EXPORT_CONTROLLED', 'FRAUD', 'COPYRIGHT', 'TRADEMARK', 'IMPERSONATION', 'OTHER']
    for (const [n, cat] of cats.entries()) expect(await call(edge, ctx, input(40 + n, cat))).toStrictEqual(accepted)
    expect(await call(edge, ctx, input(60, 'OTHER'))).toStrictEqual(accepted)
    const data = await rows(ctx)
    expect(data.map((r) => r.category).sort()).toStrictEqual([...cats, 'OTHER'].sort())
    expect(data.every((r) => r.status === 'NEW' && r.source === 'SITE_FOOTER' && r.reporter_name === null && r.reporter_email === null)).toBe(true)
    expect(new Set(data.filter((r) => r.category === 'OTHER').map((r) => r.description)).size).toBe(1)
  })

  it('never persists URL query/fragment values or an unstructured optional note, even if the input is rejected', async () => {
    const call = entry(),
      ctx = site('minimal'),
      marker = 'synthetic-extra-field'
    const request = { ...input(66), description: marker }
    const unnormalized = { ...ctx, canonicalSiteUrl: ctx.canonicalSiteUrl + '?sample=fixture#section' }
    const result = await call(edge, unnormalized, request).then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    )
    const observed = await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ target_url: string; description: string; evidence: unknown; reporter_name: string | null; reporter_email: string | null }>(
          'SELECT target_url, description, evidence, reporter_name, reporter_email FROM abuse_report WHERE tenant_id=$1 AND target_url LIKE $2',
          [ctx.tenantId, ctx.canonicalSiteUrl + '%'],
        )
      ).rows
    })
    if (result.ok) {
      expect(result.value).toStrictEqual(accepted)
      expect(observed).toHaveLength(1)
      expect(observed[0]).toMatchObject({ target_url: ctx.canonicalSiteUrl, evidence: [], reporter_name: null, reporter_email: null })
      expect(observed[0]?.description).not.toContain(marker)
    } else expect(observed).toStrictEqual([])
  })

  it('rejects an ordinary unsupported category and a non-UUID submission identifier without creating a queue row', async () => {
    const call = entry(),
      ctx = site('invalid')
    await expect(call(edge, ctx, input(70, 'GENERAL_FEEDBACK'))).rejects.toThrow()
    await expect(call(edge, ctx, { category: 'OTHER', submissionId: 'not-a-submission-uuid' })).rejects.toThrow()
    expect(await rows(ctx)).toStrictEqual([])
  })
})

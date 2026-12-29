// Up to PostgreSQL 17 a deferred trigger runs as the role active at COMMIT, from 18 on as the role that queued it. The
// member publish function queues the release pointer check as app_platform and the member session commits it, so the
// check carries its own role. Runs on PGlite; TEST_DB=real also proves the refusal on an older server.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

const uid = (n: number) => `b4216000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER] = [uid(1), uid(11)]

describe('b42 release pointer check on an older server', () => {
  let t: TestDb
  const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    t.db.asSystem(
      { workflowKey: 'b42.fixture', runId: 'pg16', tenantId: TENANT },
      async (tx) => (await tx.query<T & Record<string, unknown>>(sql, params)).rows,
    )
  const asOwner = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    t.db.asTenant({ tenantId: TENANT, userId: OWNER, actor: 'MEMBER' }, async (tx) => (await tx.query<T & Record<string, unknown>>(sql, params)).rows)
  const liveReleases = () => platform<{ id: string }>("SELECT id FROM site_release WHERE tenant_id = $1 AND status = 'LIVE'", [TENANT])

  beforeAll(async () => {
    t = await createTestDb()
    await platform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'pg16', 'pg16', 'pg16', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@pg16.test', 'o')", [OWNER])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [TENANT, OWNER])
    const [site] = await platform<{ id: string }>("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', '{en}') RETURNING id", [TENANT])
    const [spec] = await platform<{ id: string }>(
      `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
       VALUES ($1, $2, 1, '1.0', '{}'::jsonb, 'OWNER', $3, 'APPROVED') RETURNING id`,
      [TENANT, site?.id, OWNER],
    )
    const release = uid(21)
    // A3 keeps releases on the path BUILDING, READY, LIVE; the fixture only needs the end of it
    await t.admin.query('ALTER TABLE site_release DISABLE TRIGGER USER')
    await t.admin.query('ALTER TABLE site_release DROP CONSTRAINT site_release_qa_required')
    await platform(
      `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, storage_prefix, fact_check, published_by, published_at)
       VALUES ($1, $2, $3, $4, 'LIVE', $5, '{}'::jsonb, $6, now())`,
      [release, TENANT, site?.id, spec?.id, `releases/${TENANT}/v1/`, OWNER],
    )
    await t.admin.query('ALTER TABLE site_release ENABLE TRIGGER USER')
    // the quality-report guard would refuse first; only the pointer check is under test here
    await t.admin.query('ALTER TABLE site_release DISABLE TRIGGER site_release_guard')
    await platform(
      `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ('pg16.sites.example', $1, $2, $3, 'SUBDOMAIN_ONLY')`,
      [TENANT, site?.id, release],
    )
    // stands for a publish that forgets the route: a definer function of the platform role, called by a member
    await t.admin.query('GRANT CREATE ON SCHEMA public TO app_platform')
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`CREATE FUNCTION b42_forget_the_route() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
        $$ UPDATE site_release SET status = 'SUPERSEDED' WHERE tenant_id = app_tenant_id() AND status = 'LIVE' $$`)
    })
    await t.admin.query('REVOKE CREATE ON SCHEMA public FROM app_platform')
  }, 180_000)

  afterAll(async () => {
    await t?.close()
  }, 30_000)

  it('runs the check as the platform role with a fixed search path, callable only as a trigger', async () => {
    const [fn] = await platform<{ owner: string; definer: boolean; config: string[]; member: boolean; anyone: boolean }>(
      `SELECT pg_get_userbyid(proowner) AS owner, prosecdef AS definer, proconfig AS config,
              has_function_privilege('app_user', oid, 'EXECUTE') AS member, has_function_privilege('app_public', oid, 'EXECUTE') AS anyone
         FROM pg_proc WHERE proname = 'trg_site_release_pointer_check'`,
    )
    expect(fn).toEqual({ owner: 'app_platform', definer: true, config: ['search_path=public, pg_temp'], member: false, anyone: false })
  })

  it('refuses a release left pointed to by a route the member cannot read', async () => {
    await expect(asOwner('SELECT 1 FROM edge_route')).rejects.toThrow(/permission denied/)
    const before = await liveReleases()
    await expect(asOwner('SELECT b42_forget_the_route()')).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('边缘路由') })
    expect(await liveReleases()).toEqual(before)
    expect(before).toHaveLength(1)
  })
})

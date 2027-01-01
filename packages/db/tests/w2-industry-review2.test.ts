// Migration 1452: asking again for a workspace that is already there gives that workspace back (as migration 1402 did),
// also when its trade can no longer be chosen. Only a workspace that has yet to be made needs a trade that is open.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDb, type TestDb } from '../src/testing.ts'

type Opened = { tenant: string; owner: string; slug: string; name: string }

describe('a repeated sign-up when the last published version of lighting is retired', () => {
  let t: TestDb
  let first: Opened | undefined
  let neighbour: Opened | undefined
  const OWNER = 'owner@old-lamps.test'

  const sql = <T>(text: string, params: unknown[] = []) =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const call = (email: string, slug: string | null, pack: string | null) =>
    t.db.asAuth(
      {},
      async (tx) =>
        (
          await tx.query<Opened>(
            `SELECT out_tenant_id AS tenant, out_user_id AS owner, out_workspace_slug AS slug, out_workspace_name AS name
               FROM a1_self_service_provision_workspace($1, 'Old Lamps', $2, $3, 'en', NULL)`,
            [email, slug, pack],
          )
        ).rows[0],
    )
  const everything = () =>
    sql(`SELECT (SELECT count(*)::int FROM tenant) AS tenants, (SELECT count(*)::int FROM user_account) AS users,
                (SELECT count(*)::int FROM membership) AS members, (SELECT count(*)::int FROM site) AS sites,
                (SELECT count(*)::int FROM audit_log) AS audits`)

  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite' })
    first = await call(OWNER, 'old-lamps', 'lighting')
    neighbour = await call('owner@neighbour.test', 'neighbour', 'lighting')
    await sql("UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = 'lighting' AND status = 'PUBLISHED'")
    expect(first).toMatchObject({ slug: 'old-lamps', name: 'Old Lamps' })
    expect(neighbour?.tenant).not.toBe(first?.tenant)
  }, 180_000)
  afterAll(async () => {
    await t?.close()
  })

  it.each([
    ['the same slug and trade', 'old-lamps', 'lighting'],
    ['the same slug, no trade named', 'old-lamps', null],
    ['no slug (signing in)', null, 'lighting'],
    ['no slug and no trade', null, null],
    ['the same slug and a trade that is not on the list', 'old-lamps', 'chemicals'],
  ])('the owner gets the same workspace back, each time, and nothing is added: %s', async (_what, slug, pack) => {
    const before = await everything()
    for (let n = 0; n < 2; n++) expect(await call(OWNER, slug, pack)).toEqual(first)
    expect(await everything()).toEqual(before)
  })

  it.each([
    ['a new owner with a slug', 'new@lamps.test', 'new-lamps'],
    ['a new owner without a slug', 'new@lamps.test', null],
    ['the existing owner asking for a second workspace', OWNER, 'second-lamps'],
  ])('%s is still refused with IND01, and nothing is written (guard)', async (_who, email, slug) => {
    const before = await everything()
    await expect(call(email, slug, 'lighting')).rejects.toMatchObject({ code: 'IND01' })
    expect(await everything()).toEqual(before)
  })

  it('a stranger and the owner of another shop never get this workspace by its slug (guard)', async () => {
    const before = await everything()
    for (const email of ['stranger@lamps.test', 'owner@neighbour.test'])
      await expect(call(email, 'old-lamps', 'lighting')).rejects.toMatchObject({ code: expect.stringMatching(/^(23505|IND01)$/) })
    expect(await everything()).toEqual(before)
  })
})

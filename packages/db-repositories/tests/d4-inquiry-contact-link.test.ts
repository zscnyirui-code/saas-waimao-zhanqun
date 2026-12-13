import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories } from '../src/index.ts'

const tenantA = 'd4010000-0000-4000-8000-000000000001'
const tenantB = 'd4010000-0000-4000-8000-000000000002'
const userA = 'd4010000-0000-4000-8000-000000000011'
const userB = 'd4010000-0000-4000-8000-000000000012'
const savedContact = 'd4010000-0000-4000-8000-000000000021'
const historical = 'd4010000-0000-4000-8000-000000000031'

describe('D4-01 · inquiry admission links the stored contact inside the tenant', () => {
  let t: TestDb
  beforeAll(async () => {
    t = await createTestDb({ engine: 'pglite', files: loadMigrations(undefined, { range: '0100-0520' }) })
    await t.admin.exec(`
      ALTER TABLE contact ADD CHECK (email <> 'fixture-reject@example.test');
      SET ROLE app_platform;
      INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES
        ('${tenantA}','d4-contact-a','Example A','甲','CN','lighting','1.0'),
        ('${tenantB}','d4-contact-b','Example B','乙','CN','lighting','1.0');
      INSERT INTO user_account (id,email,display_name) VALUES
        ('${userA}','member-a@example.test','A'), ('${userB}','member-b@example.test','B');
      INSERT INTO membership (tenant_id,user_id,role) VALUES ('${tenantA}','${userA}','OWNER'), ('${tenantB}','${userB}','OWNER');
      INSERT INTO contact (id,tenant_id,email,name,country,tags,source,pii_purge_after)
      VALUES ('${savedContact}','${tenantA}','existing@example.test','Saved name','MY',ARRAY['reviewed'],'MANUAL','2033-02-04');
      INSERT INTO inquiry (id,tenant_id,channel,external_ref,buyer_email,message)
      VALUES ('${historical}','${tenantA}','EMAIL','historical','historical@example.test','Synthetic historical row');
      RESET ROLE;
    `)
  }, 120_000)
  afterAll(async () => {
    await t?.close()
  })

  const member = (tenantId: string) => ({ tenantId, userId: tenantId === tenantA ? userA : userB, actor: 'MEMBER' as const, readOnly: true })
  const admit = (tenantId: string, externalRef: string, buyerEmail: string) =>
    createPgDatabaseRepositories(t.db).insertInquiryInDb({
      tenantId,
      userId: member(tenantId).userId,
      channel: 'EMAIL',
      externalRef,
      buyerEmail,
      buyerName: 'Incoming name',
      buyerCountry: 'SG',
      message: 'Synthetic inquiry',
    })
  const link = (tenantId: string, inquiryId: string) =>
    t.db.asTenant(
      member(tenantId),
      async (tx) => (await tx.query<{ contact_id: string | null }>('SELECT contact_id FROM inquiry WHERE id=$1::uuid', [inquiryId])).rows,
    )
  const contacts = (tenantId: string, email: string) =>
    t.db.asTenant(
      member(tenantId),
      async (tx) =>
        (
          await tx.query<{ id: string; email: string; source: string; name: string; country: string; tags: string[]; purge: string }>(
            'SELECT id,email,source,name,country,tags,pii_purge_after::text AS purge FROM contact WHERE email=$1',
            [email],
          )
        ).rows,
    )

  it('creates and links one inquiry-sourced contact per tenant for the same incoming address', async () => {
    const contactIds: string[] = []
    for (const tenant of [tenantA, tenantB]) {
      const result = await admit(tenant, 'new-contact', 'Mixed@Example.Test')
      const rows = await contacts(tenant, 'mixed@example.test')
      expect(result.deduplicated).toBe(false)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ email: 'mixed@example.test', source: 'INQUIRY' })
      const contact = rows[0]
      if (!contact) throw new Error('Expected the new tenant contact')
      expect(await link(tenant, result.inquiry.id)).toEqual([{ contact_id: contact.id }])
      contactIds.push(contact.id)
    }
    expect(new Set(contactIds).size).toBe(2)
  })

  it('reuses the tenant’s normalized existing contact without rewriting its profile or retention date', async () => {
    const before = await contacts(tenantA, 'existing@example.test')
    expect(before).toHaveLength(1)
    const first = await admit(tenantA, 'returning-contact', 'EXISTING@example.test')
    expect(await link(tenantA, first.inquiry.id)).toEqual([{ contact_id: savedContact }])
    const second = await admit(tenantA, 'returning-contact', 'different@example.test')
    expect(second.deduplicated).toBe(true)
    expect(second.inquiry.id).toBe(first.inquiry.id)
    expect(await link(tenantA, first.inquiry.id)).toEqual([{ contact_id: savedContact }])
    expect(await contacts(tenantA, 'existing@example.test')).toEqual(before)
    expect(await contacts(tenantA, 'different@example.test')).toEqual([])
  })

  it('does not backfill an unlinked historical inquiry or add a contact on idempotent replay', async () => {
    const result = await admit(tenantA, 'historical', 'replay@example.test')
    expect(result).toMatchObject({ deduplicated: true, inquiry: { id: historical } })
    expect(await link(tenantA, historical)).toEqual([{ contact_id: null }])
    expect(await contacts(tenantA, 'historical@example.test')).toEqual([])
    expect(await contacts(tenantA, 'replay@example.test')).toEqual([])
  })

  it('rolls back the new inquiry when its contact cannot be stored', async () => {
    await expect(admit(tenantA, 'atomic', 'fixture-reject@example.test')).rejects.toThrow()
    const rows = await t.db.asTenant(
      member(tenantA),
      async (tx) => (await tx.query("SELECT id FROM inquiry WHERE channel='EMAIL' AND external_ref='atomic'")).rows,
    )
    expect(rows).toEqual([])
  })
})

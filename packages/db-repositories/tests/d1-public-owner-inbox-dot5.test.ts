// D1-06 → D2-01/03. Trusted target and validated consent are inputs, not Worker or browser coverage.
import { createTestDb } from '@platform/db/testing'
import { acceptPublicInquiryInDb, type PublicInquirySubmission } from '@platform/db-repositories'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const tenantId = 'de510000-0000-4000-8000-000000000001'
const siteId = 'de510000-0000-4000-8000-000000000002'
const ownerId = 'de510000-0000-4000-8000-000000000003'

it('shows both of a buyer’s accepted requests to the owner immediately and keeps the same summaries after reverse retries', async () => {
  const fixture = await createTestDb({ files: loadMigrations(), engine: 'pglite', cache: false })
  try {
    // Only the merchant, owner and site are seeded. No inquiry rows, hidden ID lookup or assignment step.
    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
        VALUES ('${tenantId}', 'synthetic-lamp-desk', 'Synthetic Lamp Desk', '合成灯具商户', 'CN', 'lighting', '1.0');
      INSERT INTO site (id, tenant_id, default_locale, locales, status)
        VALUES ('${siteId}', '${tenantId}', 'en', ARRAY['en'], 'LIVE');
      INSERT INTO user_account (id, email, display_name) VALUES ('${ownerId}', 'lamp-owner@example.invalid', 'Synthetic Owner');
      INSERT INTO membership (tenant_id, user_id, role) VALUES ('${tenantId}', '${ownerId}', 'OWNER');
      RESET ROLE;
    `)
    const openInbox = () => listMemberInquiryInboxInDb(createEntryDb(fixture.appDriver, 'admin'), tenantId, ownerId)
    const submit = async (request: PublicInquirySubmission) => {
      const acknowledgement = await acceptPublicInquiryInDb(createEntryDb(fixture.appDriver, 'edge'), { tenantId, siteId }, request)
      expect(acknowledgement).toStrictEqual({ accepted: true })
    }

    const buyer = { buyerEmail: 'lamp-buyer@example.invalid', language: 'en', consent: { version: '2026-01', accepted: true } }
    const panel = { ...buyer, idempotencyKey: 'lamp-request-panel-0001', message: 'What is the minimum order for the panel lamp?' }
    const strip = { ...buyer, idempotencyKey: 'lamp-request-strip-0002', message: 'What lengths of LED strip can you supply?' }

    expect(await openInbox()).toStrictEqual([])
    await submit(panel)
    const first = await openInbox()
    expect(first).toHaveLength(1)

    await submit(strip)
    const pair = await openInbox()
    expect(pair).toHaveLength(2)
    expect(pair).toContainEqual(first[0])
    expect(new Set(pair.map((row) => row.id)).size).toBe(2)
    for (const row of pair) {
      expect(row).toStrictEqual({
        id: expect.stringMatching(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i),
        status: 'NEW',
        channel: 'WEB_FORM',
        receivedAtIso: new Date(row.receivedAtIso).toISOString(),
      })
    }

    // Retry only after the preceding transaction has committed. Neither retry should re-date or reorder a lead.
    for (const request of [strip, panel]) {
      await submit(request)
      expect(await openInbox()).toStrictEqual(pair)
    }
  } finally {
    await fixture.close()
  }
}, 120_000)

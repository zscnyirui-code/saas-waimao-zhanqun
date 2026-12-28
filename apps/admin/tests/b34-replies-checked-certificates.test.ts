// Batch 34: a reply draft names a certification to a buyer only while a staff check of it stands.
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: async () => null, requireSession: async () => null }))

import { draftContextAwareReply } from '@/server/f5-interactions-pg'
import { generateMerchantInquiryBilingualDraft } from '@/server/inquiry-bilingual-draft'
import { openFactEvidenceDb } from './fact-evidence-fixture'

it('leaves an unchecked or refused certification out of inquiry and social reply drafts', async () => {
  const env = await openFactEvidenceDb()
  try {
    const ws = await env.workspace('reply-certificates')
    await env.confirmed(ws, 'cert_ce', 'CE certified')
    await env.confirmed(ws, 'moq', '100 pcs')
    const inquiry = randomUUID()
    const platform = (text: string, values: unknown[]) =>
      env.tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query(text, values)
      })
    await platform(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, intake_signals, idempotency_key, buyer_country)
       VALUES ($1, $2, 'WEB_FORM', 'Lars', 'lars@buyer.example.test', 'MOQ and CE certificate?', '{"entryKind":"CONTACT_FORM"}', $3, 'NO')`,
      [inquiry, ws.OWNER.tenantId, `b34-${inquiry}`],
    )
    const drafts = async () => {
      const { draft } = await generateMerchantInquiryBilingualDraft(env.db, ws.OWNER as never, inquiry, { language: 'en', translationLocale: 'zh-CN' })
      const social = await env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' } as never, (tx) =>
        draftContextAwareReply(tx, ws.OWNER.tenantId, 'Lars', 'What is your MOQ and do you have a CE certificate?', false),
      )
      return [draft.body, social]
    }
    for (const text of await drafts()) {
      expect(text).toContain('100 pcs')
      expect(text).not.toContain('CE certified')
    }

    const file = await env.file(ws, 'ce.pdf')
    const certificate = randomUUID()
    await platform(
      `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, source_file_id)
       VALUES ($1, $2, 'CE', 'CE-1', 'My Factory', true, 'AS_HOLDER', $3)`,
      [certificate, ws.OWNER.tenantId, file],
    )
    const check = (status: string) =>
      platform(
        `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, certificate_id, check_status, checked_at, check_result)
         SELECT f.tenant_id, f.id, 'CERTIFICATE', $2, $3, $4, now(), '{}'::jsonb FROM fact f WHERE f.tenant_id = $1 AND f.attribute_key = 'cert_ce'`,
        [ws.OWNER.tenantId, file, certificate, status],
      )
    await check('FAILED')
    for (const text of await drafts()) expect(text).not.toContain('CE certified')
    await platform('DELETE FROM fact_evidence WHERE tenant_id = $1', [ws.OWNER.tenantId])
    await check('PASSED')
    for (const text of await drafts()) expect(text).toContain('CE certified')
  } finally {
    await env.tdb.close()
  }
}, 120_000)

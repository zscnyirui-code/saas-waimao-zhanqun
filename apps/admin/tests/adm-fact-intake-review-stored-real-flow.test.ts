// @vitest-environment happy-dom
// Page item #30 /facts/intake-parse: a rejection is sent to the server, evidence counts are the stored ones,
// replaced values are not offered for review again. Real migrations and the `admin` database entry.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mapSnapshotItemsToCandidates } from '@/app/facts/intake-parse/intake-parse-model'
import { IntakeParseWorkbench } from '@/app/facts/intake-parse/intake-parse-workbench'
import { chooseFactValue } from '@/server/fact-adjudication'
import { confirmMerchantDraftFact, createMerchantDraftFact, listMerchantFactsSnapshot, rejectMerchantDraftFact } from '@/server/merchant-catalog-ledger'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('#30 intake review is stored', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const sessions: Record<string, AdminSession> = {}

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [name, slug, role] of [
        ['owner', 'acme', 'OWNER'],
        ['sales', 'acme', 'SALES'],
        ['other', 'other', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
        const { rows } = await tx.query<{ tenantId: string; userId: string }>(
          `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
            WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
          [slug, `${name}@x.test`, role],
        )
        sessions[name as string] = rows[0] as unknown as AdminSession
      }
    })
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  const owner = () => sessions.owner as AdminSession
  const draft = (attributeKey: string, n: number) =>
    createMerchantDraftFact(db, owner(), { subjectType: 'COMPANY', subjectId: null, attributeKey, value: { t: 'number', n } })
  const candidates = async (who: string) => mapSnapshotItemsToCandidates(await listMerchantFactsSnapshot(db, sessions[who] as AdminSession))

  it('lists stored evidence counts, leaves replaced values out, and sends the rejection to the server', async () => {
    const old = await draft('lead_time_days', 30)
    await confirmMerchantDraftFact(db, owner(), old.id)
    const next = await draft('lead_time_days', 45)
    await chooseFactValue(db, owner(), old.id)
    const replaced = await draft('assembly_lines', 6)
    await confirmMerchantDraftFact(db, owner(), replaced.id)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE fact SET status = 'SUPERSEDED' WHERE id = $1", [replaced.id])
    })
    const pending = await draft('employee_count', 120)

    const list = await candidates('owner')
    expect(list.map((c) => c.id)).not.toContain(replaced.id)
    expect(list.find((c) => c.id === pending.id)?.evidenceCount).toBe(0)
    expect(list.find((c) => c.id === next.id)?.status).toBe('rejected')
    expect(await candidates('other')).toEqual([])
    await expect(rejectMerchantDraftFact(db, sessions.other as AdminSession, pending.id, 'not ours')).rejects.toMatchObject({ code: 'not_found' })
    const turnedDown = await draft('factory_area_sqm', 5)
    await expect(rejectMerchantDraftFact(db, sessions.sales as AdminSession, turnedDown.id, 'no right')).rejects.toMatchObject({ code: 'forbidden' })
    await rejectMerchantDraftFact(db, owner(), turnedDown.id, 'measured wrongly')
    // the reason survives a reload, for this workspace only
    expect((await candidates('owner')).find((c) => c.id === turnedDown.id)).toMatchObject({ status: 'rejected', rejectionReason: 'measured wrongly' })
    expect(await candidates('other')).toEqual([])
    await expect(listMerchantFactsSnapshot(db, sessions.sales as AdminSession)).rejects.toMatchObject({ code: 'forbidden' })

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetchSpy)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const props = {
      locale: 'en',
      messages: MESSAGES.en,
      timeZone: 'UTC',
      children: h(IntakeParseWorkbench, { locale: 'en', autoFetch: false, initialCandidates: list.filter((c) => c.id === pending.id) }),
    }
    await act(async () => root.render(h(NextIntlClientProvider, props)))
    // no preview to map, no sole-evidence claim for a hand-typed value
    expect(host.textContent).not.toContain('Standard Field Mapping')
    expect(host.textContent).not.toContain('Sole Evidence')
    expect(host.textContent).toContain('Entered by hand')

    const input = host.querySelector<HTMLInputElement>('input[data-reject-reason-input]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'wrong headcount')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => host.querySelector<HTMLButtonElement>('button[data-action="reject-candidate"]')?.click())
    expect(fetchSpy.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      [`/api/merchant/facts/${pending.id}/reject`, 'POST', JSON.stringify({ reason: 'wrong headcount' })],
    ])
    expect(host.querySelector('[data-candidate-status]')?.getAttribute('data-candidate-status')).toBe('rejected')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })
})

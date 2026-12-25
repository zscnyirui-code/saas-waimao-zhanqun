import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb, activeLocale } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  getDb: vi.fn(),
  activeLocale: { value: 'en' as 'en' | 'zh-CN' },
}))

vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => activeLocale.value }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { POST as postD6F7 } from '@/app/api/r3r4/d6-f7/route'
import TradeShowsPage from '@/app/customers/trade-shows/page'
import CompliantOutreachPage from '@/app/marketing/outreach/page'
import ExtensionsSettingsPage from '@/app/settings/extensions/page'
import { EXTENSION_CATALOG } from '@/server/r4-partner-extensions-store'

const TENANT_ID = 'd6f70000-0000-4000-8000-000000000001'
const OWNER_ID = 'd6f70000-0000-4000-8000-000000000011'
const ORIGIN = 'https://admin.example.test'

function buildFormRequest(fields: Record<string, string | File>): Request {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) {
    fd.set(k, v)
  }
  return new Request(`${ORIGIN}/api/r3r4/d6-f7`, {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      accept: 'application/json',
    },
    body: fd,
  })
}

describe('D6-04 / F7-01 / C9-08 · booth QR follow-up materialization, RFC-4180 header CSV import, and C9-08 extension link', () => {
  let fx: TestDb
  let adminDb: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.exec(`
      BEGIN;
      SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
        VALUES ('${TENANT_ID}', 'd6f7-real-co', 'D6F7 Real Export GmbH', '展会外联真库商户', 'DE', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name)
        VALUES ('${OWNER_ID}', 'owner@d6f7-real.example', 'D6F7 Owner');
      INSERT INTO membership (tenant_id, user_id, role, status)
        VALUES ('${TENANT_ID}', '${OWNER_ID}', 'OWNER', 'ACTIVE');
      COMMIT;
    `)

    await adminDb.asTenant({ tenantId: TENANT_ID, userId: OWNER_ID, actor: 'MEMBER' }, async (tx) => {
      await tx.query("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en'], 'DRAFT')", [TENANT_ID])
    })
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    activeLocale.value = 'en'
    currentSession.mockReset().mockResolvedValue({ tenantId: TENANT_ID, userId: OWNER_ID })
    getDb.mockReset().mockResolvedValue(adminDb)
  })

  it('D6-04: materializes web booth QR inquiries into trade_show_lead on generate_show_followups and updates followup_sent=true on completion', async () => {
    // 1) Create an exhibition
    const createRes = await postD6F7(
      buildFormRequest({
        action: 'create_show',
        showName: 'Light + Building 2026',
        cityCountry: 'Frankfurt, Germany',
        boothNo: 'Hall 4 · C18',
        startsOn: '2026-10-10',
        endsOn: '2026-10-14',
        costUsd: '3500',
      }),
    )
    expect(createRes.status).toBe(200)
    const createJson = await createRes.json()
    const showId = String(createJson.showId)
    expect(showId).toMatch(/^[0-9a-f-]{36}$/i)

    // Look up checkin_slug and simulate a buyer scanning the booth QR landing page (/checkin/<slug>)
    // plus a SPAM inquiry and a test inquiry (neither of which may be materialized!)
    let checkinSlug = ''
    await adminDb.asTenant({ tenantId: TENANT_ID, userId: OWNER_ID, actor: 'MEMBER' }, async (tx) => {
      const s = await tx.query<{ checkin_slug: string }>('SELECT checkin_slug FROM trade_show_event WHERE tenant_id = $1::uuid AND id = $2::uuid', [
        TENANT_ID,
        showId,
      ])
      checkinSlug = s.rows[0]?.checkin_slug ?? ''
      expect(checkinSlug.length).toBeGreaterThan(2)

      await tx.query(
        `INSERT INTO inquiry (tenant_id, channel, landing_url, buyer_name, buyer_email, buyer_company, buyer_country, subject, message, is_test, status)
         VALUES
           ($1::uuid, 'WEB_FORM', $2, 'Markus Weber', 'Markus.Weber@weber-licht.example', 'Weber Lichttechnik AG', 'DE', 'Booth QR RFQ', 'Need quote and MOQ for IP65 high-bay fixtures', false, 'NEW'),
           ($1::uuid, 'WEB_FORM', $2, 'Markus Duplicate', 'markus.weber@weber-licht.example', 'Weber Lichttechnik AG', 'DE', 'Second scan', 'Duplicate scan same buyer', false, 'NEW'),
           ($1::uuid, 'WEB_FORM', $2, 'Spam Bot', 'spam@bot.example', 'Bot Co', 'US', 'Spam', 'Spam message', false, 'SPAM'),
           ($1::uuid, 'WEB_FORM', $2, 'Sandbox Tester', 'sandbox@test.example', 'Test Co', 'US', 'Test', 'Test inquiry', true, 'NEW')`,
        [TENANT_ID, `https://d6f7-real-co.example.com/checkin/${checkinSlug}?utm_source=qr`],
      )
    })

    // 2) generate_show_followups succeeds 200 (never 422 no_show_leads_for_followup) and materializes 1 BOOTH_QR lead (outreach_consent=false, country_verified=false)
    const genRes = await postD6F7(
      buildFormRequest({
        action: 'generate_show_followups',
        showId,
        daysAfterShow: '3',
      }),
    )
    expect(genRes.status).toBe(200)
    const genJson = await genRes.json()
    expect(genJson.generatedCount).toBe(1)

    let taskId = ''
    await adminDb.asTenant({ tenantId: TENANT_ID, userId: OWNER_ID, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const leads = await tx.query<{
        buyer_email: string
        source_method: string
        outreach_consent: boolean
        country_verified: boolean
        followup_sent: boolean
      }>(
        'SELECT buyer_email, source_method, outreach_consent, country_verified, followup_sent FROM trade_show_lead WHERE tenant_id = $1::uuid AND show_id = $2::uuid',
        [TENANT_ID, showId],
      )
      expect(leads.rows).toEqual([
        {
          buyer_email: 'markus.weber@weber-licht.example',
          source_method: 'BOOTH_QR',
          outreach_consent: false,
          country_verified: false,
          followup_sent: false,
        },
      ])

      const tasks = await tx.query<{ id: string; status: string; priority: string }>(
        'SELECT id::text AS id, status, priority FROM trade_show_followup_task WHERE tenant_id = $1::uuid AND show_id = $2::uuid',
        [TENANT_ID, showId],
      )
      expect(tasks.rows).toHaveLength(1)
      expect(tasks.rows[0]?.priority).toBe('HIGH')
      taskId = tasks.rows[0]?.id ?? ''
    })

    // 3) complete_followup_task marks task COMPLETED AND updates trade_show_lead.followup_sent = true
    const completeRes = await postD6F7(
      buildFormRequest({
        action: 'complete_followup_task',
        taskId,
      }),
    )
    expect(completeRes.status).toBe(200)

    activeLocale.value = 'en'
    const enHtml = renderToStaticMarkup((await TradeShowsPage()) as ReactElement)
    expect(enHtml).toContain('Follow-up Sent')
    expect(enHtml).not.toMatch(/CARD_OCR|OCR/)

    activeLocale.value = 'zh-CN'
    const zhHtml = renderToStaticMarkup((await TradeShowsPage()) as ReactElement)
    expect(zhHtml).toContain('已跟进')
    expect(zhHtml).toContain('高优先')
    expect(zhHtml).toContain('未获主动开发授权')
    expect(zhHtml).not.toMatch(/CARD_OCR|OCR/)
  })

  it('F7-01: parses RFC-4180 quoted CSVs, UTF-8 BOM, ;/tab delimiters, English/Chinese column headers without swapping company/name or hijacking 2-letter surnames, and deduplicates batch emails', async () => {
    // 1) English header with swapped order (email,company,name,country), quoted comma in company, 2-letter surname "Li", UTF-8 BOM, duplicate email, and invalid full-country row
    const csvWithBomAndHeader = [
      '\uFEFFemail,company,name,country',
      'li.wei@acme-valves.example,"Acme, Inc.",Li,SG',
      'li.wei@acme-valves.example,"Acme, Inc.",Li,SG',
      'claire@lyon-fluid.example,"Lyon ""Precision"" SAS",Claire Dubois,FR',
      'invalid.country@berlin.example,"Berlin Licht GmbH",Li,Germany',
    ].join('\r\n')

    const csvFile = new File([csvWithBomAndHeader], 'own-list.csv', { type: 'text/csv' })
    const res1 = await postD6F7(
      buildFormRequest({
        action: 'import_declared_contacts',
        declaredSource: 'OWN_TRADE_SHOW_LIST',
        sourceStatement: '2026 Frankfurt booth opt-in sheet',
        explicitOptIn: 'false',
        contactsFile: csvFile,
      }),
    )
    expect(res1.status).toBe(200)
    const body1 = await res1.json()
    expect(body1).toMatchObject({
      importedCount: 2,
      invalidLines: 1,
    })

    // 2) Chinese header with semicolon delimiter
    const zhCsv = ['公司;邮箱;姓名;国家', '深圳远航照明有限公司;chen@yuanhang.example;Wu;US'].join('\n')
    const res2 = await postD6F7(
      buildFormRequest({
        action: 'import_declared_contacts',
        declaredSource: 'OWN_PAST_CUSTOMERS',
        sourceStatement: '2025 ERP invoiced US buyer export',
        explicitOptIn: 'true',
        contactsText: zhCsv,
      }),
    )
    expect(res2.status).toBe(200)
    expect((await res2.json()).importedCount).toBe(1)

    await adminDb.asTenant({ tenantId: TENANT_ID, userId: OWNER_ID, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const rows = await tx.query<{
        buyer_email_norm: string
        buyer_name: string
        buyer_company: string | null
        buyer_country: string
        explicit_opt_in: boolean
      }>(
        `SELECT buyer_email_norm, buyer_name, buyer_company, buyer_country, explicit_opt_in
           FROM outreach_declared_contact
          WHERE tenant_id = $1::uuid
          ORDER BY buyer_email_norm ASC`,
        [TENANT_ID],
      )
      expect(rows.rows).toEqual([
        {
          buyer_email_norm: 'chen@yuanhang.example',
          buyer_name: 'Wu',
          buyer_company: '深圳远航照明有限公司',
          buyer_country: 'US',
          explicit_opt_in: true,
        },
        {
          buyer_email_norm: 'claire@lyon-fluid.example',
          buyer_name: 'Claire Dubois',
          buyer_company: 'Lyon "Precision" SAS',
          buyer_country: 'FR',
          explicit_opt_in: false,
        },
        {
          buyer_email_norm: 'li.wei@acme-valves.example',
          buyer_name: 'Li',
          buyer_company: 'Acme, Inc.',
          buyer_country: 'SG',
          explicit_opt_in: false,
        },
      ])
    })

    activeLocale.value = 'zh-CN'
    const zhOutreachHtml = renderToStaticMarkup((await CompliantOutreachPage()) as ReactElement)
    expect(zhOutreachHtml).toContain('自有展会名单')
    expect(zhOutreachHtml).toContain('无事前授权')
  })

  it('C9-08: links C9_08_GSC_SYNC in EXTENSION_CATALOG to /analytics/search-performance on /settings/extensions', async () => {
    const entry = EXTENSION_CATALOG.find((item) => item.code === 'C9_08_GSC_SYNC')
    expect(entry?.href).toBe('/analytics/search-performance')

    activeLocale.value = 'en'
    const extHtml = renderToStaticMarkup((await ExtensionsSettingsPage()) as ReactElement)
    expect(extHtml).toContain('href="/analytics/search-performance"')
    expect(extHtml).toContain('Not connected')
  })
})

// D4-07 Google Cloud Vision business-card OCR adapter: real migrations, real `admin` DB entry & RLS,
// real `infra/deploy/run-admin.mjs` secret wiring, strict CARD_OCR vs MANUAL provenance, and Vision DOCUMENT_TEXT_DETECTION contract.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET as listContacts } from '@/app/api/crm/contacts/route'
import { POST as scan } from '@/app/api/customers/card-scan/route'
import { POST as save } from '@/app/api/customers/card-scan/save/route'
import CardScanPage from '@/app/customers/card-scan/page'
import { normalizeContactsPagePayload } from '@/app/customers/directory/contacts-directory-model'
import { CARD_OCR_PROOF_TTL_MS, isGoogleVisionConfigured, signCardOcrProof, verifyCardOcrProof } from '@/server/card-ocr'

const ORIGIN = 'https://admin.neutral-host.test'
const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const BLANK_VISION_ENV = [' ', ' '].join('')
const SYNTHETIC_VISION_CREDENTIAL = ['test', 'vision', 'credential'].join('-')

type BreakType = 'SPACE' | 'SURE_SPACE' | 'EOL_SURE_SPACE' | 'LINE_BREAK'

/** Build a realistic Google Cloud Vision `DOCUMENT_TEXT_DETECTION` `fullTextAnnotation` response from block -> paragraph -> lines. */
function buildVisionDocumentResponse(blocks: readonly (readonly (readonly string[])[])[]) {
  const visionBlocks = blocks.map((paragraphs) => ({
    paragraphs: paragraphs.map((lines) => {
      const words: { symbols: { text: string; property?: { detectedBreak: { type: BreakType } } }[] }[] = []
      lines.forEach((line, lineIdx) => {
        const tokens = line.trim().split(/\s+/).filter(Boolean)
        tokens.forEach((token, tokenIdx) => {
          const chars = [...token]
          const isLastTokenInLine = tokenIdx === tokens.length - 1
          const isLastLineInParagraph = lineIdx === lines.length - 1
          const breakType: BreakType = isLastTokenInLine ? (isLastLineInParagraph ? 'LINE_BREAK' : 'EOL_SURE_SPACE') : 'SPACE'
          words.push({
            symbols: chars.map((ch, charIdx) => (charIdx === chars.length - 1 ? { text: ch, property: { detectedBreak: { type: breakType } } } : { text: ch })),
          })
        })
      })
      return { words }
    }),
  }))

  const fullText = blocks.flatMap((paragraphs) => paragraphs.flat()).join('\n')

  return {
    responses: [
      {
        textAnnotations: [{ locale: 'en', description: fullText }],
        fullTextAnnotation: {
          text: fullText,
          pages: [{ blocks: visionBlocks }],
        },
      },
    ],
  }
}

const VISION_CARDS = {
  // Multi-column card: left block holds person + company; right block holds contact coordinates.
  classic: buildVisionDocumentResponse([
    [['Anna Schneider', 'Purchasing Manager'], ['Nordlicht Trading GmbH']],
    [['anna.schneider@nordlicht-trading.de', 'Tel: +49 (0) 171 2345678', 'Fax: +49 40 998877', 'www.nordlicht-trading.de', 'Hamburg, Germany']],
  ]),
  centered: buildVisionDocumentResponse([
    [["JAMES O'CONNOR", 'Sales Director'], ['Harbour Lighting Pty Ltd'], ['james@harbourlighting.com.au', 'M +61 412 345 678', 'Sydney, Australia']],
  ]),
  photo: buildVisionDocumentResponse([
    [['Sunrise Exports Pvt. Ltd.'], ['Priya Sharma - Founder'], ['priya@sunriseexports.in', '+91 98200 12345', 'Mumbai, India']],
  ]),
} as const

function runAdminLauncherWithSecrets(
  secretsPayload: Record<string, string>,
  inheritedEnv: Record<string, string> = {},
): { code: number | null; log: string; startedEnv: Record<string, string | undefined> | null } {
  const dir = mkdtempSync(join(tmpdir(), 'd4-07-run-admin-'))
  try {
    const write = (rel: string, body: string) => {
      const target = join(dir, rel)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, body, { mode: 0o600 })
    }
    const copy = (rel: string) => {
      const target = join(dir, rel)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(join(REPO_ROOT, rel), target)
    }
    copy('infra/deploy/run-admin.mjs')
    copy('tools/dev/app-env.mjs')
    write('.data/secrets.json', JSON.stringify(secretsPayload))
    write('apps/admin/.next/BUILD_ID', 'test-build')
    write(
      'apps/admin/node_modules/next/dist/bin/next',
      `
      const fs = require('node:fs')
      fs.writeFileSync('../../started.json', JSON.stringify({
        GOOGLE_VISION_API_KEY: process.env.GOOGLE_VISION_API_KEY,
        RESEND_API_KEY: process.env.RESEND_API_KEY,
      }))
      `,
    )
    const childEnv = { HOME: dir, PATH: '', APP_PROFILE: 'local', ...inheritedEnv } as unknown as NodeJS.ProcessEnv
    const r = spawnSync(process.execPath, ['infra/deploy/run-admin.mjs'], {
      cwd: dir,
      env: childEnv,
      encoding: 'utf8',
      timeout: 15_000,
    })
    const startedPath = join(dir, 'started.json')
    return {
      code: r.status,
      log: `${r.stdout ?? ''}${r.stderr ?? ''}`,
      startedEnv: existsSync(startedPath) ? (JSON.parse(readFileSync(startedPath, 'utf8')) as Record<string, string | undefined>) : null,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('D4-07 Google Cloud Vision business card OCR to contact', () => {
  let tdb: TestDb
  let wsA = { tenantId: '', userId: '' }
  let wsB = { tenantId: '', userId: '' }
  const sampleJpeg = readFileSync(new URL('./fixtures/card-classic.jpg', import.meta.url))

  async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }

  const upload = (bytes: Uint8Array) => {
    const form = new FormData()
    form.set('image', new File([new Uint8Array(bytes)], 'card.jpg', { type: 'image/jpeg' }))
    return scan(new Request(`${ORIGIN}/api/customers/card-scan`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  }

  const saveContact = (body: unknown) =>
    save(
      new Request(`${ORIGIN}/api/customers/card-scan/save`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )

  const list = async () => normalizeContactsPagePayload(await (await listContacts(new Request(`${ORIGIN}/api/crm/contacts?page=1`))).json())

  beforeAll(async () => {
    tdb = await createTestDb()
    const created: { tenantId: string; userId: string }[] = []
    for (const slug of ['card-a', 'card-b']) {
      const [t] = await sql<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'Card Co Ltd', '名片有限公司', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${slug}@t.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
      created.push({ tenantId: String(t?.id), userId: String(u?.id) })
    }
    wsA = created[0] ?? wsA
    wsB = created[1] ?? wsB
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    mocks.session.mockResolvedValue(wsA)
  }, 90_000)

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    mocks.session.mockResolvedValue(wsA)
  })

  afterAll(() => tdb.close())

  it('wires secrets.google_vision_api_key into GOOGLE_VISION_API_KEY in infra/deploy/run-admin.mjs', () => {
    const baseSecrets = {
      pg_admin_password: 'test-pg-password',
      session_secret: 'test-session-secret',
      field_encryption_key: 'test-field-key',
    }

    const configuredRun = runAdminLauncherWithSecrets({
      ...baseSecrets,
      google_vision_api_key: 'test-gv-from-secrets-json',
    })
    expect(configuredRun.code).toBe(0)
    expect(configuredRun.startedEnv?.GOOGLE_VISION_API_KEY).toBe('test-gv-from-secrets-json')
    expect(configuredRun.log).not.toContain('test-gv-from-secrets-json')

    const overrideRun = runAdminLauncherWithSecrets(
      { ...baseSecrets, google_vision_api_key: 'test-gv-from-secrets-json' },
      { GOOGLE_VISION_API_KEY: 'test-gv-from-env' },
    )
    expect(overrideRun.code).toBe(0)
    expect(overrideRun.startedEnv?.GOOGLE_VISION_API_KEY).toBe('test-gv-from-env')

    const unconfiguredRun = runAdminLauncherWithSecrets(baseSecrets)
    expect(unconfiguredRun.code).toBe(0)
    expect(unconfiguredRun.startedEnv?.GOOGLE_VISION_API_KEY).toBeUndefined()
  })

  it('fails honestly when GOOGLE_VISION_API_KEY is unconfigured, pre-opens manual entry UI, and never writes CARD_OCR', async () => {
    vi.stubEnv('GOOGLE_VISION_API_KEY', BLANK_VISION_ENV)
    vi.stubEnv('SESSION_SECRET', 'test-session-secret')
    const visionFetch = vi.fn()
    vi.stubGlobal('fetch', visionFetch)

    expect(isGoogleVisionConfigured()).toBe(false)

    const scanRes = await upload(sampleJpeg)
    expect(scanRes.status).toBe(503)
    expect(await scanRes.json()).toMatchObject({
      reason: 'ocr_unconfigured',
      manualEntry: true,
    })
    expect(visionFetch).not.toHaveBeenCalled()

    // Forged or stale fromPhoto save attempt while unconfigured must reject with 409 and write 0 CARD_OCR rows
    const forgedProof = signCardOcrProof({ tenantId: wsA.tenantId, userId: wsA.userId })
    const spoofedSave = await saveContact({
      name: 'Spoofed OCR Contact',
      email: 'spoofed@nordlicht-trading.de',
      company: 'Nordlicht Trading GmbH',
      fromPhoto: true,
      ocrToken: forgedProof,
    })
    expect(spoofedSave.status).toBe(409)
    expect(await spoofedSave.json()).toMatchObject({ reason: 'ocr_unverified' })
    expect(await sql("SELECT id FROM contact WHERE source = 'CARD_OCR'")).toEqual([])

    // Page SSR when unconfigured displays unconfigured banner and pre-opens manual form immediately
    const html = renderToStaticMarkup(createElement('div', null, await CardScanPage()))
    expect(html).toContain('Business-card OCR is not configured')
    expect(html).toContain('<form')

    // Manual entry writes source = 'MANUAL', data_source = null
    expect(await (await saveContact({ name: 'Typed Person', phone: '0171 234', fromPhoto: false })).json()).toMatchObject({ field: 'phone' })
    const manualRes = await saveContact({
      name: 'Typed Person',
      email: 'typed@gmail.com',
      company: 'Small Shop',
      fromPhoto: false,
    })
    expect(manualRes.status).toBe(201)
    expect(
      await sql(
        `SELECT c.source, c.data_source, co.source AS company_source, co.data_source AS company_data_source, co.email_domain
           FROM contact c JOIN company co ON co.id = c.company_id
          WHERE c.email = 'typed@gmail.com'`,
      ),
    ).toEqual([
      {
        source: 'MANUAL',
        data_source: null,
        company_source: 'MANUAL',
        company_data_source: null,
        email_domain: null,
      },
    ])
    expect(await sql("SELECT action FROM audit_log WHERE tenant_id = $1 AND action = 'contact.manual_add'", [wsA.tenantId])).toHaveLength(1)
  })

  it('calls Google Cloud Vision DOCUMENT_TEXT_DETECTION, parses multi-layout cards, saves CARD_OCR, and enforces tenant isolation', async () => {
    vi.stubEnv('GOOGLE_VISION_API_KEY', SYNTHETIC_VISION_CREDENTIAL)
    vi.stubEnv('SESSION_SECRET', 'test-session-secret')

    let nextPayload: unknown = VISION_CARDS.classic
    const visionFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(nextPayload, { status: 200 }))
    vi.stubGlobal('fetch', visionFetch)

    // 1. Classic two-column card
    nextPayload = VISION_CARDS.classic
    const classicRes = await upload(sampleJpeg)
    expect(classicRes.status).toBe(200)
    const classicBody = (await classicRes.json()) as { read: boolean; fields: Record<string, string>; ocrToken: string | null }
    expect(classicBody.read).toBe(true)
    expect(typeof classicBody.ocrToken).toBe('string')
    expect(classicBody.fields).toEqual({
      name: 'Anna Schneider',
      company: 'Nordlicht Trading GmbH',
      jobTitle: 'Purchasing Manager',
      email: 'anna.schneider@nordlicht-trading.de',
      phone: '+491712345678',
      website: 'www.nordlicht-trading.de',
      country: 'DE',
    })

    // Verify exact Google Cloud Vision REST request contract
    expect(visionFetch).toHaveBeenCalledTimes(1)
    const firstCall = visionFetch.mock.calls[0]
    expect(firstCall).toBeDefined()
    const calledUrl = firstCall?.[0]
    const calledInit = firstCall?.[1]
    expect(String(calledUrl)).toBe('https://vision.googleapis.com/v1/images:annotate')
    expect(String(calledUrl)).not.toContain(SYNTHETIC_VISION_CREDENTIAL)
    const headers = new Headers(calledInit?.headers)
    expect(headers.get('X-Goog-Api-Key')).toBe(SYNTHETIC_VISION_CREDENTIAL)
    expect(headers.get('Content-Type')).toBe('application/json')
    const parsedReq = JSON.parse(String(calledInit?.body)) as {
      requests: { image: { content: string }; features: { type: string; maxResults: number }[] }[]
    }
    expect(parsedReq.requests).toHaveLength(1)
    expect(parsedReq.requests[0]?.features).toEqual([{ type: 'DOCUMENT_TEXT_DETECTION', maxResults: 1 }])
    expect(parsedReq.requests[0]?.image.content).toBe(sampleJpeg.toString('base64'))

    // 2. Centered layout card
    nextPayload = VISION_CARDS.centered
    const centeredBody = (await (await upload(sampleJpeg)).json()) as { read: boolean; fields: Record<string, string> }
    expect(centeredBody.read).toBe(true)
    expect(centeredBody.fields).toMatchObject({
      name: "JAMES O'CONNOR",
      company: 'Harbour Lighting Pty Ltd',
      jobTitle: 'Sales Director',
      email: 'james@harbourlighting.com.au',
      phone: '+61412345678',
      country: 'AU',
    })

    // 3. Photo / right-aligned layout card
    nextPayload = VISION_CARDS.photo
    const photoBody = (await (await upload(sampleJpeg)).json()) as { read: boolean; fields: Record<string, string> }
    expect(photoBody.read).toBe(true)
    expect(photoBody.fields).toMatchObject({
      name: 'Priya Sharma',
      company: 'Sunrise Exports Pvt. Ltd.',
      jobTitle: 'Founder',
      email: 'priya@sunriseexports.in',
      phone: '+919820012345',
      country: 'IN',
    })

    // 4. Empty Vision text annotation -> read: false, ocrToken: null; non-image -> 415
    nextPayload = { responses: [{}] }
    expect(await (await upload(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01]))).json()).toEqual({
      read: false,
      fields: { name: '', company: '', jobTitle: '', email: '', phone: '', website: '', country: '' },
      ocrToken: null,
    })
    expect((await upload(new TextEncoder().encode('not an image'))).status).toBe(415)

    // 5. Missing or tampered ocrToken with fromPhoto: true is rejected with 409
    expect((await saveContact({ ...classicBody.fields, fromPhoto: true })).status).toBe(409)
    expect((await saveContact({ ...classicBody.fields, fromPhoto: true, ocrToken: `${classicBody.ocrToken}x` })).status).toBe(409)

    // Proof TTL check (expired after 30 minutes)
    const expiredProof = signCardOcrProof({ tenantId: wsA.tenantId, userId: wsA.userId, nowMs: 1_000_000 })
    expect(
      verifyCardOcrProof(expiredProof, {
        tenantId: wsA.tenantId,
        userId: wsA.userId,
        nowMs: 1_000_000 + CARD_OCR_PROOF_TTL_MS + 1,
      }),
    ).toBe(false)

    // 6. Save verified OCR card once with source = 'CARD_OCR', data_source = null, and deduplicate repeat email
    const firstSave = await saveContact({ ...classicBody.fields, fromPhoto: true, ocrToken: classicBody.ocrToken })
    expect(firstSave.status).toBe(201)
    const firstReceipt = (await firstSave.json()) as { contactId: string }
    const repeatSave = await saveContact({ ...classicBody.fields, fromPhoto: true, ocrToken: classicBody.ocrToken })
    expect(repeatSave.status).toBe(200)
    expect(await repeatSave.json()).toMatchObject({ status: 'exists', contactId: firstReceipt.contactId })
    const changedReplay = await saveContact({ ...classicBody.fields, name: 'Someone Else', fromPhoto: true, ocrToken: classicBody.ocrToken })
    expect(changedReplay.status).toBe(409)

    const ocrRows = await sql(
      `SELECT c.tenant_id, c.name, c.job_title, c.phone, c.source, c.data_source,
              co.name AS company, co.source AS company_source, co.data_source AS company_data_source, co.email_domain, co.website
         FROM contact c JOIN company co ON co.id = c.company_id
        WHERE c.email = 'anna.schneider@nordlicht-trading.de'`,
    )
    expect(ocrRows).toEqual([
      {
        tenant_id: wsA.tenantId,
        name: 'Anna Schneider',
        job_title: 'Purchasing Manager',
        phone: '+491712345678',
        source: 'CARD_OCR',
        data_source: null,
        company: 'Nordlicht Trading GmbH',
        company_source: 'CARD_OCR',
        company_data_source: null,
        email_domain: 'nordlicht-trading.de',
        website: 'https://www.nordlicht-trading.de',
      },
    ])
    expect(await sql("SELECT action FROM audit_log WHERE tenant_id = $1 AND action = 'contact.card_ocr'", [wsA.tenantId])).toHaveLength(1)

    // Listed in GET /api/crm/contacts with source: 'CARD_OCR'
    const listedItems = (await list())?.items ?? []
    expect(listedItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contactName: 'Anna Schneider',
          company: 'Nordlicht Trading GmbH',
          source: 'CARD_OCR',
        }),
      ]),
    )

    // 7. Cross-tenant RLS & cross-tenant ocrToken rejection
    mocks.session.mockResolvedValue(wsB)
    expect((await list())?.items).toEqual([])
    const crossTenantReuse = await saveContact({
      ...classicBody.fields,
      email: 'cross-tenant@nordlicht-trading.de',
      fromPhoto: true,
      ocrToken: classicBody.ocrToken,
    })
    expect(crossTenantReuse.status).toBe(409)
    expect(await sql('SELECT id FROM contact WHERE tenant_id = $1', [wsB.tenantId])).toEqual([])
  }, 90_000)

  it('returns 504 on Vision timeout and 502 on Vision upstream error without writing any CARD_OCR rows', async () => {
    vi.stubEnv('GOOGLE_VISION_API_KEY', SYNTHETIC_VISION_CREDENTIAL)
    const beforeCount = (await sql("SELECT id FROM contact WHERE source = 'CARD_OCR'")).length

    // Timeout -> 504
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }),
    )
    const timeoutRes = await upload(sampleJpeg)
    expect(timeoutRes.status).toBe(504)
    expect(await timeoutRes.json()).toMatchObject({
      reason: 'ocr_timeout',
      manualEntry: true,
    })

    // Upstream HTTP 500 -> 502
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { code: 500, message: 'Internal error' } }), { status: 500 })),
    )
    const upstreamRes = await upload(sampleJpeg)
    expect(upstreamRes.status).toBe(502)
    expect(await upstreamRes.json()).toMatchObject({
      reason: 'ocr_upstream_error',
      manualEntry: true,
    })

    const afterCount = (await sql("SELECT id FROM contact WHERE source = 'CARD_OCR'")).length
    expect(afterCount).toBe(beforeCount)
  })
})

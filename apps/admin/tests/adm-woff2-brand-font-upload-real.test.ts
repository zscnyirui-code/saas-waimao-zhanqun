// @vitest-environment happy-dom
// ADM-WOFF2-BRAND-FONT-UPLOAD-REAL 独立真库 + UI 验收测试：
// 1. BrandArchiveCard 选择 .woff2 文件后真实读取二进制字节并提交 contentBase64 至 POST /api/company/brand/fonts；
// 2. 服务端校验 wOF2 (0x77, 0x4F, 0x46, 0x32) 4 字节魔数签名（拒绝伪装成 .woff2 的非 WOFF2 字节与外部 URL）、<= 5MB 大小与 fact.manage 写权限；
// 3. 真库落盘 asset（kind='DOCUMENT', origin='UPLOADED', mime_type='font/woff2', tags=['brand-font','woff2']）、brand.design_tokens.uploadedFonts 与 audit_log；
// 4. 上传后保存品牌档案（uploadedFonts 非空）同样返回 200，且通过 GET /api/company/brand/fonts 与 loadCompanyProfileForms 跨刷新持久回读，严格租户隔离且零裸 UUID。

import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  db: null as Db | null,
  session: null as AdminSession | null,
}))

vi.mock('@/server/db', () => ({
  getDb: async () => {
    if (!ctx.db) throw new Error('Test DB not initialized')
    return ctx.db
  },
}))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('unauthenticated')
    return ctx.session
  },
}))

import { GET as getBrandFonts, POST as postBrandFonts } from '@/app/api/company/brand/fonts/route'
import { buildProfileBrandWorkspaceSummary } from '@/app/settings/profile-brand/profile-brand-model'
import { ProfileBrandWorkbench } from '@/app/settings/profile-brand/profile-brand-workbench'
import { loadCompanyProfileForms } from '@/server/company-profile-settings'

const ORIGIN = 'https://admin.neutral-host.test'
const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

function makeRequest(method: 'GET' | 'POST', body?: unknown, origin = ORIGIN): Request {
  const url = `${ORIGIN}/api/company/brand/fonts`
  const req = new Request(url, {
    method,
    headers:
      method === 'GET'
        ? { accept: 'application/json' }
        : {
            origin,
            'content-type': 'application/json',
            accept: 'application/json',
          },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (method === 'POST' && req.headers.get('origin') !== origin) {
    Object.defineProperty(req, 'headers', {
      value: new Headers({
        origin,
        'content-type': 'application/json',
        accept: 'application/json',
      }),
    })
  }
  return req
}

/** A bare 48-byte WOFF2 header that agrees with its own length: TrueType flavor, one table. */
function woff2File(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(48)
  bytes.set([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 48, 0x00, 0x01])
  return bytes
}

function selectFileOnInput(el: HTMLInputElement, file: File) {
  Object.defineProperty(el, 'files', {
    configurable: true,
    value: [file],
  })
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('ADM-WOFF2-BRAND-FONT-UPLOAD-REAL · self-hosted .woff2 brand font upload, wOF2 magic verification, and PostgreSQL persistence', () => {
  let tdb: TestDb
  let db: Db
  let host: HTMLDivElement
  let root: Root

  const tenantA = randomUUID()
  const tenantB = randomUUID()
  const ownerA: AdminSession = { tenantId: tenantA, userId: randomUUID() }
  const salesA: AdminSession = { tenantId: tenantA, userId: randomUUID() }
  const ownerB: AdminSession = { tenantId: tenantB, userId: randomUUID() }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.db = db

    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tid, slug] of [
        [tenantA, 'woff2-tenant-a'],
        [tenantB, 'woff2-tenant-b'],
      ] as const) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1::uuid, $2, $2, $2, 'SG', 'lighting', '1.0', 'ACTIVE')`,
          [tid, slug],
        )
        await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1::uuid)', [tid])
      }
      for (const [s, role, email] of [
        [ownerA, 'OWNER', 'owner-a@woff2.test'],
        [salesA, 'SALES', 'sales-a@woff2.test'],
        [ownerB, 'OWNER', 'owner-b@woff2.test'],
      ] as const) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, $2, $3)', [s.userId, email, role])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE')", [s.tenantId, s.userId, role])
      }
    })
  }, 120_000)

  beforeEach(() => {
    ctx.session = null
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    await tdb?.close()
  })

  it('rejects disguised non-WOFF2 bytes with 400, blocks SALES with 403, keeps bare metadata-only upload_woff2 at 501, and enforces 401/origin guards', async () => {
    const validWoff2B64 = Buffer.from(woff2File()).toString('base64')
    const disguisedPngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')

    // 1. Unauthenticated -> 401
    ctx.session = null
    expect((await getBrandFonts(makeRequest('GET'))).status).toBe(401)
    expect(
      (
        await postBrandFonts(
          makeRequest('POST', {
            action: 'upload_woff2',
            fileName: 'brand.woff2',
            byteLength: 48,
            format: 'woff2',
            selfHostedOnly: true,
            contentBase64: validWoff2B64,
          }),
        )
      ).status,
    ).toBe(401)

    // 2. Cross-origin -> 403
    ctx.session = ownerA
    expect(
      (
        await postBrandFonts(
          makeRequest(
            'POST',
            {
              action: 'upload_woff2',
              fileName: 'brand.woff2',
              byteLength: 48,
              format: 'woff2',
              selfHostedOnly: true,
              contentBase64: validWoff2B64,
            },
            'https://evil.example.test',
          ),
        )
      ).status,
    ).toBe(403)

    // 3. Bare metadata-only upload_woff2 without contentBase64 -> 501
    expect((await postBrandFonts(makeRequest('POST', { action: 'upload_woff2', fileName: 'a.woff2' }))).status).toBe(501)

    // 4. Disguised non-WOFF2 bytes (PNG magic instead of 'wOF2') -> 400
    const disguisedRes = await postBrandFonts(
      makeRequest('POST', {
        action: 'upload_woff2',
        fileName: 'fake-font.woff2',
        byteLength: 8,
        format: 'woff2',
        selfHostedOnly: true,
        contentBase64: disguisedPngB64,
      }),
    )
    expect(disguisedRes.status).toBe(400)

    // 5. External URL in fileName -> 400
    const extUrlRes = await postBrandFonts(
      makeRequest('POST', {
        action: 'upload_woff2',
        fileName: 'https://fonts.googleapis.com/brand.woff2',
        byteLength: 48,
        format: 'woff2',
        selfHostedOnly: true,
        contentBase64: validWoff2B64,
      }),
    )
    expect(extUrlRes.status).toBe(400)

    // 6. SALES role without fact.manage write -> 403
    ctx.session = salesA
    const salesRes = await postBrandFonts(
      makeRequest('POST', {
        action: 'upload_woff2',
        fileName: 'brand.woff2',
        byteLength: 48,
        format: 'woff2',
        selfHostedOnly: true,
        contentBase64: validWoff2B64,
      }),
    )
    expect(salesRes.status).toBe(403)
  })

  it('uploads real .woff2 bytes from BrandArchiveCard UI, persists asset + brand.design_tokens.uploadedFonts + audit_log, saves archive, and reloads across GET and SSR', async () => {
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof Request ? input.url : String(input), ORIGIN)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.pathname === '/api/company/brand/fonts' && method === 'POST') {
        ctx.session = ownerA
        return postBrandFonts(makeRequest('POST', JSON.parse(String(init?.body ?? '{}'))))
      }
      if (url.pathname === '/api/company/brand/fonts' && method === 'GET') {
        ctx.session = ownerA
        return getBrandFonts(makeRequest('GET'))
      }
      if (url.pathname === '/api/company/brand/color-contrast') {
        return Response.json({ required: 4.5, pairs: [{ pair: 'onPrimary/primary', status: 'pass', ratio: 12.1 }] })
      }
      return Response.json({})
    })
    vi.stubGlobal('fetch', fetchSpy)

    const locale: EnabledAdminLocale = 'en'
    const workspaceSummary = buildProfileBrandWorkspaceSummary({
      rawTenantId: ownerA.tenantId,
      rawUserId: ownerA.userId,
      locale,
    })

    await act(async () => {
      root.render(
        h(
          NextIntlClientProvider,
          { locale, messages: MESSAGES[locale], timeZone: 'UTC' },
          h(ProfileBrandWorkbench, {
            locale,
            workspaceSummary,
            autoFetch: false,
            initialBrandDraft: {
              primaryColor: ['\x23', '0b4f8a'].join(''),
              onPrimaryColor: ['\x23', 'ffffff'].join(''),
              backgroundColor: ['\x23', 'ffffff'].join(''),
              textColor: ['\x23', '111111'].join(''),
              bannedTerms: ['cheapest'],
            },
          }),
        ),
      )
    })

    const fileInput = host.querySelector<HTMLInputElement>('input[name="brandFontFile"]')
    const uploadBtn = host.querySelector<HTMLButtonElement>('button[data-action="upload-brand-font"]')
    const saveBrandBtn = host.querySelector<HTMLButtonElement>('[data-section="brand-archive"] button[type="submit"]')
    expect(fileInput && uploadBtn && saveBrandBtn).toBeTruthy()

    const woff2Bytes = woff2File()
    const realFontFile = new File([woff2Bytes], 'horizon-sans.woff2', { type: 'font/woff2' })

    await act(async () => {
      if (fileInput) selectFileOnInput(fileInput, realFontFile)
    })
    await act(async () => {
      uploadBtn?.click()
    })

    expect(host.textContent).toContain('horizon-sans.woff2')
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // Saving the full Brand Archive AFTER uploading a .woff2 font now succeeds (200) and retains uploadedFonts!
    await act(async () => {
      saveBrandBtn?.click()
    })
    expect(host.querySelector('[data-section="brand-archive"]')?.getAttribute('data-brand-save-state')).toBe('saved')

    // Verify real PostgreSQL rows in asset, brand.design_tokens, and audit_log
    const assets = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ kind: string; mime_type: string; size_bytes: string; tags: string[] }>(
          "SELECT kind, mime_type, size_bytes::text AS size_bytes, tags FROM asset WHERE tenant_id = $1::uuid AND 'brand-font' = ANY(tags)",
          [ownerA.tenantId],
        )
      ).rows
    })
    expect(assets).toEqual([
      {
        kind: 'DOCUMENT',
        mime_type: 'font/woff2',
        size_bytes: '48',
        tags: ['brand-font', 'woff2'],
      },
    ])

    const audits = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ action: string; target_type: string }>(
          "SELECT action, target_type FROM audit_log WHERE tenant_id = $1::uuid AND action = 'brand.font_woff2.uploaded'",
          [ownerA.tenantId],
        )
      ).rows
    })
    expect(audits).toEqual([{ action: 'brand.font_woff2.uploaded', target_type: 'asset' }])

    // GET /api/company/brand/fonts and SSR loadCompanyProfileForms both return the persisted .woff2 font across reload!
    ctx.session = ownerA
    const getRes = await getBrandFonts(makeRequest('GET'))
    expect(getRes.status).toBe(200)
    const getJson = (await getRes.json()) as { uploadedFonts: Array<{ shortRef: string; fileName: string; byteLength: number; format: string }> }
    expect(getJson.uploadedFonts).toEqual([
      expect.objectContaining({
        fileName: 'horizon-sans.woff2',
        format: 'woff2',
        byteLength: 48,
      }),
    ])
    expect(getJson.uploadedFonts[0]?.shortRef).toMatch(/^FNT-[A-F0-9]{8}$/)

    const ssrForms = await loadCompanyProfileForms(db, ownerA)
    expect(ssrForms?.archive.uploadedFonts).toEqual([
      expect.objectContaining({
        fileName: 'horizon-sans.woff2',
        format: 'woff2',
        byteLength: 48,
      }),
    ])

    // Tenant B sees zero uploaded fonts (strict tenant isolation)
    const ssrOther = await loadCompanyProfileForms(db, ownerB)
    expect(ssrOther?.archive.uploadedFonts).toEqual([])
  })
})

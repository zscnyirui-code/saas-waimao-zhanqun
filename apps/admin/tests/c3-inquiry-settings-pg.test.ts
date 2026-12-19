// C3-INQUIRY-SETTINGS-PG（J2-03 先锁测后实现）：
// 1. 合成商户通过 HTTP PUT / 服务端接口保存询价表单配置（开启采购数量必填、自定义 en 与 zh-CN 标签和提交成功提示）；
// 2. 模拟重启进程（新建独立数据库连接与仓储实例读同一底层 PGlite）读回完全一致，RBAC 与跨租户完全隔离；
// 3. 同站同版的编辑器预览 HTML 与发布编译 HTML 共用持久化配置：采购数量输入唯一、带 required、英简标签与成功提示逐字一致，固定必填完整保留；
// 4. 历史已发布旧版快照及未配置站点保持原有默认 HTML 不变；全程不切版、不部署、不提交询盘。

import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { type C3InquiryFormSettings, readSiteInquirySettingsFromDb } from '@platform/db-repositories/c3-inquiry-settings'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { type ComponentData, type PageData, type PageType, pageDocumentSchema, type SiteSettings } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET, PUT } from '../src/app/api/merchant/site/inquiry-settings/route'
import {
  compileHistoricalReleaseSnapshotFromDb,
  compileSitePreviewWithPersistedInquirySettings,
  compileSiteReleaseHtmlWithPersistedInquirySettings,
} from '../src/server/c3-inquiry-settings'

const { sessionMock, getDbMock } = vi.hoisted(() => ({
  sessionMock: vi.fn(),
  getDbMock: vi.fn(),
}))

vi.mock('@/server/session', () => ({
  currentSession: sessionMock,
  requireSession: sessionMock,
}))
vi.mock('@/server/db', () => ({
  getDb: getDbMock,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
}))

interface ParsedFormControl {
  readonly tag: 'input' | 'textarea'
  readonly id: string
  readonly name: string
  readonly type: string
  readonly required: boolean
  readonly label: string
}

interface ParsedInquiryForm {
  readonly action: string
  readonly method: string
  readonly successMessage: string
  readonly controls: readonly ParsedFormControl[]
}

function readAttr(openTag: string, attrName: string): string | null {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`\\b${escaped}="([^"]*)"`, 'i').exec(openTag)
  return match ? (match[1] ?? '') : null
}

function hasBooleanAttr(openTag: string, attrName: string): boolean {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b${escaped}(?:\\b|=)`, 'i').test(openTag)
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function stripTags(raw: string): string {
  return decodeEntities(raw.replace(/<[^>]+>/g, '')).trim()
}

function parseInquiryForm(html: string): ParsedInquiryForm {
  const matches = [...html.matchAll(/<form\b([^>]*\bdata-inquiry-form="true"[^>]*)>([\s\S]*?)<\/form>/gi)]
  expect(matches.length, 'Expected exactly one <form data-inquiry-form="true"> on page').toBe(1)
  const formMatch = matches[0]
  if (!formMatch) {
    throw new Error('Missing <form data-inquiry-form="true">')
  }
  const formAttrs = formMatch[1] ?? ''
  const formBody = formMatch[2] ?? ''

  const labelsByFor = new Map<string, string>()
  for (const labelMatch of formBody.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/gi)) {
    const forId = readAttr(labelMatch[1] ?? '', 'for')
    if (forId) {
      labelsByFor.set(forId, stripTags(labelMatch[2] ?? ''))
    }
  }

  const controls: ParsedFormControl[] = []
  for (const ctrlMatch of formBody.matchAll(/<(input|textarea)\b([^>]*)>/gi)) {
    const tag = (ctrlMatch[1] ?? 'input').toLowerCase() as 'input' | 'textarea'
    const attrs = ctrlMatch[2] ?? ''
    const id = readAttr(attrs, 'id') ?? ''
    const name = readAttr(attrs, 'name') ?? ''
    const type = tag === 'textarea' ? 'textarea' : (readAttr(attrs, 'type') ?? 'text').toLowerCase()
    const required = hasBooleanAttr(attrs, 'required')

    let label = id ? (labelsByFor.get(id) ?? '') : ''
    if (!label && name === 'consent') {
      const wrappedMatch = /<label\b[^>]*>\s*<input\b[^>]*\bname="consent"[^>]*>([\s\S]*?)<\/label>/i.exec(formBody)
      if (wrappedMatch) {
        label = stripTags(wrappedMatch[1] ?? '')
      }
    }

    controls.push({ tag, id, name, type, required, label })
  }

  return {
    action: readAttr(formAttrs, 'action') ?? '',
    method: (readAttr(formAttrs, 'method') ?? '').toLowerCase(),
    successMessage: decodeEntities(readAttr(formAttrs, 'data-success-message') ?? ''),
    controls,
  }
}

function withContactOptionalQuantity(pageData: PageData): PageData {
  return {
    ...pageData,
    content: pageData.content.map((block): ComponentData => {
      if (block.type !== 'InquiryForm') return block
      const props = block.props as Record<string, unknown>
      const existing = Array.isArray(props.extraFields) ? props.extraFields.map(String) : []
      const nextExtra = existing.includes('quantity') ? existing : [...existing, 'quantity']
      return {
        ...block,
        props: {
          ...block.props,
          extraFields: nextExtra,
        },
      }
    }),
  }
}

interface SeededMerchantFixture {
  readonly tenantId: string
  readonly siteId: string
  readonly homePageId: string
  readonly contactPageId: string
  readonly historicalReleaseId: string | null
  readonly owner: { readonly tenantId: string; readonly userId: string }
  readonly editor: { readonly tenantId: string; readonly userId: string }
  readonly viewer: { readonly tenantId: string; readonly userId: string }
  readonly useSession: (who: 'owner' | 'editor' | 'viewer' | 'none') => void
}

let fixture: TestDb
let primaryDb: Db

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  primaryDb = createEntryDb(fixture.appDriver, 'admin')
  getDbMock.mockResolvedValue(primaryDb)
}, 120_000)

afterAll(async () => {
  await fixture?.close()
})

afterEach(() => {
  getDbMock.mockResolvedValue(primaryDb)
  sessionMock.mockReset()
  vi.unstubAllGlobals()
})

async function seedMerchantSite(opts: { readonly withInitialSiteSettings: boolean; readonly withHistoricalRelease: boolean }): Promise<SeededMerchantFixture> {
  const tenantId = randomUUID()
  const siteId = randomUUID()
  const ownerId = randomUUID()
  const editorId = randomUUID()
  const viewerId = randomUUID()
  const slugTag = tenantId.slice(0, 10)

  const demo = buildDemoSiteSpec()
  const idMap = new Map<string, string>()
  for (const p of demo.pages) {
    idMap.set(p.id, randomUUID())
  }

  const remapLink = <T extends { kind: string; pageId?: string }>(link: T): T => {
    if (link.kind === 'page' && link.pageId && idMap.has(link.pageId)) {
      return { ...link, pageId: idMap.get(link.pageId) }
    }
    return link
  }

  const remappedSettings: SiteSettings = {
    ...structuredClone(demo.settings),
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: {
      ...structuredClone(demo.settings.header),
      nav: demo.settings.header.nav.map((item) => ({
        ...item,
        ...(item.link ? { link: remapLink(item.link) } : {}),
        ...(item.children ? { children: item.children.map((c) => ({ ...c, link: remapLink(c.link) })) } : {}),
      })),
    },
    footer: {
      ...structuredClone(demo.settings.footer),
      columns: demo.settings.footer.columns.map((col) => ({
        ...col,
        links: col.links.map((l) => ({ ...l, link: remapLink(l.link) })),
      })),
      legal: {
        privacyPageId: idMap.get(demo.settings.footer.legal.privacyPageId) ?? demo.settings.footer.legal.privacyPageId,
        termsPageId: idMap.get(demo.settings.footer.legal.termsPageId) ?? demo.settings.footer.legal.termsPageId,
      },
    },
  }

  let homePageId = ''
  let contactPageId = ''
  const historicalReleaseId = opts.withHistoricalRelease ? randomUUID() : null

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Northlight Lighting Ltd', '北光照明有限公司', 'VN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `c3inq-${slugTag}`],
    )
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')`, [ownerId, `owner-${slugTag}@merchant.test`])
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Editor')`, [editorId, `editor-${slugTag}@merchant.test`])
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Viewer')`, [viewerId, `viewer-${slugTag}@merchant.test`])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, ownerId])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'EDITOR', 'ACTIVE')`, [tenantId, editorId])
    await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')`, [tenantId, viewerId])

    await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, settings) VALUES ($1, $2, 'en', ARRAY['en', 'zh-CN'], $3::jsonb)`, [
      siteId,
      tenantId,
      opts.withInitialSiteSettings ? JSON.stringify(remappedSettings) : null,
    ])

    const pageVersionIds: Array<{ pageId: string; pageVersionId: string; route: string; pageType: PageType }> = []

    for (const demoPage of demo.pages) {
      const pageId = idMap.get(demoPage.id) ?? randomUUID()
      const pageVersionId = randomUUID()
      const locales = pageDocumentSchema.parse(demoPage.document).locales
      if (!locales.en || !locales['zh-CN']) {
        throw new Error(`Expected bilingual locales on ${demoPage.type}`)
      }
      const enDoc = demoPage.type === 'CONTACT' ? withContactOptionalQuantity(locales.en) : locales.en
      const zhDoc = demoPage.type === 'CONTACT' ? withContactOptionalQuantity(locales['zh-CN']) : locales['zh-CN']
      const draftDoc = {
        schemaVersion: 1,
        locales: {
          en: enDoc,
          'zh-CN': zhDoc,
        },
      }

      if (demoPage.type === 'HOME') homePageId = pageId
      if (demoPage.type === 'CONTACT') contactPageId = pageId

      await tx.query(
        `INSERT INTO page (id, tenant_id, site_id, route, page_type, status, draft_data, draft_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 1)`,
        [pageId, tenantId, siteId, demoPage.route, demoPage.type, opts.withHistoricalRelease ? 'PUBLISHED' : 'DRAFT', JSON.stringify(draftDoc)],
      )
      await tx.query(
        `INSERT INTO page_version (id, tenant_id, page_id, version, data, author_type, author_id)
         VALUES ($1, $2, $3, 1, $4::jsonb, 'USER', $5)`,
        [pageVersionId, tenantId, pageId, JSON.stringify(draftDoc), ownerId],
      )
      pageVersionIds.push({ pageId, pageVersionId, route: demoPage.route, pageType: demoPage.type })
    }

    if (historicalReleaseId) {
      const qaReportId = randomUUID()
      await tx.query(
        `INSERT INTO site_release (id, tenant_id, site_id, settings_snapshot, change_summary, published_by)
         VALUES ($1, $2, $3, $4::jsonb, '[]'::jsonb, $5)`,
        [historicalReleaseId, tenantId, siteId, JSON.stringify(remappedSettings), ownerId],
      )
      for (const pv of pageVersionIds) {
        await tx.query(
          `INSERT INTO release_page (tenant_id, release_id, page_id, page_version_id, route, page_type)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [tenantId, historicalReleaseId, pv.pageId, pv.pageVersionId, pv.route, pv.pageType],
        )
      }
      await tx.query(
        `INSERT INTO qa_report (id, tenant_id, release_id, checker_version)
         VALUES ($1, $2, $3, 'c6-db-fact-check/1.0')`,
        [qaReportId, tenantId, historicalReleaseId],
      )
      await tx.query(`UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1`, [qaReportId])
      await tx.query(
        `UPDATE site_release
         SET qa_report_id = $2,
             status = 'READY',
             storage_prefix = $3,
             content_hash = repeat('a', 64)
         WHERE id = $1`,
        [historicalReleaseId, qaReportId, `releases/${tenantId}/${historicalReleaseId}/`],
      )
      await tx.query(`UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1`, [historicalReleaseId])
      await tx.query(`UPDATE site SET current_release_id = $2 WHERE id = $1`, [siteId, historicalReleaseId])
    }
  })

  const auth = createBuiltinAuthAdapter('local')
  const ownerToken = await auth.createSession({ tenantId, userId: ownerId, ttlSec: 3600 })
  const editorToken = await auth.createSession({ tenantId, userId: editorId, ttlSec: 3600 })
  const viewerToken = await auth.createSession({ tenantId, userId: viewerId, ttlSec: 3600 })

  const owner = { tenantId, userId: ownerId }
  const editor = { tenantId, userId: editorId }
  const viewer = { tenantId, userId: viewerId }

  return {
    tenantId,
    siteId,
    homePageId,
    contactPageId,
    historicalReleaseId,
    owner,
    editor,
    viewer,
    useSession(who) {
      if (who === 'none') {
        sessionMock.mockResolvedValue(null)
        return
      }
      const hash = who === 'owner' ? ownerToken.tokenHash : who === 'editor' ? editorToken.tokenHash : viewerToken.tokenHash
      sessionMock.mockImplementation(() => auth.verifySession(hash))
    },
  }
}

const ADMIN_ORIGIN = 'https://admin.example.test'
const SETTINGS_URL = `${ADMIN_ORIGIN}/api/merchant/site/inquiry-settings`

function makePutRequest(body: unknown, origin = ADMIN_ORIGIN, url = SETTINGS_URL): Request {
  return new Request(url, {
    method: 'PUT',
    headers: {
      origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

describe('C3-INQUIRY-SETTINGS-PG 商户询价表单必填设置持久化及同站预览与发布编译共用', () => {
  it('1. 合成商户保存采购数量必填及英简标签与成功提示，模拟重启进程同库读回一致，且遵循乐观锁、RBAC 与跨租户隔离', async () => {
    const externalFetch = vi.fn(() => {
      throw new Error('Unexpected external network fetch')
    })
    vi.stubGlobal('fetch', externalFetch)

    const merchantA = await seedMerchantSite({ withInitialSiteSettings: true, withHistoricalRelease: true })
    const merchantB = await seedMerchantSite({ withInitialSiteSettings: false, withHistoricalRelease: false })

    // 未登录访问返回 401
    merchantA.useSession('none')
    const unauthGet = await GET(new Request(SETTINGS_URL))
    expect(unauthGet.status).toBe(401)
    const unauthPut = await PUT(
      makePutRequest({
        inquiryForm: {
          fields: [{ key: 'quantity', labelEn: 'Qty', labelZh: '数量', required: true }],
          postSubmitMessageEn: 'Received.',
          postSubmitMessageZh: '已收到。',
        },
      }),
    )
    expect(unauthPut.status).toBe(401)

    // 首次读取：未配置自定义询价表单设置
    merchantA.useSession('editor')
    const initialRes = await GET(new Request(`${SETTINGS_URL}?siteId=${merchantA.siteId}`))
    expect(initialRes.status).toBe(200)
    expect(initialRes.headers.get('cache-control')).toMatch(/private.*no-store/i)
    const initialBody = (await initialRes.json()) as {
      siteId: string
      tenantId: string
      configured: boolean
      inquiryForm: C3InquiryFormSettings | null
      updatedAt: string
      canEdit: boolean
    }
    expect(initialBody).toMatchObject({
      siteId: merchantA.siteId,
      tenantId: merchantA.tenantId,
      configured: false,
      inquiryForm: null,
      canEdit: true,
    })

    // 跨源 PUT 请求被同源守卫拒绝（403）
    const crossOriginPut = await PUT(
      makePutRequest(
        {
          siteId: merchantA.siteId,
          inquiryForm: {
            fields: [{ key: 'quantity', labelEn: 'Requested units', labelZh: '本次采购数量', required: true }],
            postSubmitMessageEn: 'Received.',
            postSubmitMessageZh: '已收到。',
          },
        },
        'https://attacker.example',
      ),
    )
    expect(crossOriginPut.status).toBe(403)

    // 保存采购数量必填、英简双语标签与成功提示
    const expectedSettings: C3InquiryFormSettings = {
      fields: [
        { key: 'name', labelEn: 'Full Name', labelZh: '联系人姓名', required: true },
        { key: 'email', labelEn: 'Work Email', labelZh: '商务邮箱', required: true },
        { key: 'company', labelEn: 'Company Name', labelZh: '公司名称', required: false },
        { key: 'quantity', labelEn: 'Requested units', labelZh: '本次采购数量', required: true },
        { key: 'message', labelEn: 'Project Requirements', labelZh: '项目需求说明', required: true },
      ],
      postSubmitMessageEn: 'Inquiry logged. Our lighting engineer will reply within 4 business hours.',
      postSubmitMessageZh: '询盘已登记，照明工程师将在 4 个工作小时内回复报价。',
    }

    const putRes = await PUT(
      makePutRequest({
        siteId: merchantA.siteId,
        baseUpdatedAt: initialBody.updatedAt,
        inquiryForm: expectedSettings,
      }),
    )
    expect(putRes.status).toBe(200)
    expect(putRes.headers.get('cache-control')).toMatch(/private.*no-store/i)
    const putBody = (await putRes.json()) as {
      siteId: string
      tenantId: string
      configured: boolean
      inquiryForm: C3InquiryFormSettings | null
      updatedAt: string
      canEdit: boolean
    }
    expect(putBody.configured).toBe(true)
    expect(putBody.siteId).toBe(merchantA.siteId)
    expect(putBody.inquiryForm).toEqual(expectedSettings)

    // 模拟重启进程：新建独立数据库连接与服务实例连接同一底层 PGlite 数据库读回
    const restartedDb = createEntryDb(fixture.appDriver, 'admin')
    expect(restartedDb).not.toBe(primaryDb)
    getDbMock.mockResolvedValue(restartedDb)

    const repoReadAfterRestart = await readSiteInquirySettingsFromDb(restartedDb, merchantA.owner, { siteId: merchantA.siteId })
    expect(repoReadAfterRestart.configured).toBe(true)
    expect(repoReadAfterRestart.inquiryForm).toEqual(expectedSettings)
    expect(repoReadAfterRestart.updatedAt).toBe(putBody.updatedAt)

    merchantA.useSession('owner')
    const httpReadAfterRestart = await GET(new Request(SETTINGS_URL))
    expect(httpReadAfterRestart.status).toBe(200)
    expect(await httpReadAfterRestart.json()).toEqual({
      siteId: merchantA.siteId,
      tenantId: merchantA.tenantId,
      configured: true,
      inquiryForm: expectedSettings,
      updatedAt: putBody.updatedAt,
      canEdit: true,
    })

    // 过期 baseUpdatedAt 乐观并发冲突返回 409 且不覆盖已存配置
    const stalePutRes = await PUT(
      makePutRequest({
        siteId: merchantA.siteId,
        baseUpdatedAt: initialBody.updatedAt,
        inquiryForm: {
          ...expectedSettings,
          postSubmitMessageEn: 'Stale overwrite attempt.',
        },
      }),
    )
    expect(stalePutRes.status).toBe(409)

    // VIEWER 只读成员可读取（canEdit: false），但保存被 403 拒绝
    merchantA.useSession('viewer')
    const viewerGet = await GET(new Request(`${SETTINGS_URL}?siteId=${merchantA.siteId}`))
    expect(viewerGet.status).toBe(200)
    expect(await viewerGet.json()).toMatchObject({
      siteId: merchantA.siteId,
      configured: true,
      canEdit: false,
      inquiryForm: expectedSettings,
    })
    const viewerPut = await PUT(
      makePutRequest({
        siteId: merchantA.siteId,
        inquiryForm: expectedSettings,
      }),
    )
    expect(viewerPut.status).toBe(403)

    // 跨租户（Tenant B）完全隔离：不能按 Tenant A siteId 读取或篡改，且自身站点仍为未配置
    merchantB.useSession('owner')
    const crossTenantGet = await GET(new Request(`${SETTINGS_URL}?siteId=${merchantA.siteId}`))
    expect(crossTenantGet.status).toBe(404)
    const crossTenantPut = await PUT(
      makePutRequest({
        siteId: merchantA.siteId,
        inquiryForm: {
          fields: [{ key: 'quantity', labelEn: 'Tampered', labelZh: '篡改', required: false }],
          postSubmitMessageEn: 'Tampered EN',
          postSubmitMessageZh: '篡改中文',
        },
      }),
    )
    expect(crossTenantPut.status).toBe(404)

    const tenantBOwnGet = await GET(new Request(SETTINGS_URL))
    expect(tenantBOwnGet.status).toBe(200)
    expect(await tenantBOwnGet.json()).toMatchObject({
      siteId: merchantB.siteId,
      tenantId: merchantB.tenantId,
      configured: false,
      inquiryForm: null,
    })

    // 核对 Tenant A 配置未被篡改且记录了审计日志
    const verifyA = await readSiteInquirySettingsFromDb(restartedDb, merchantA.owner, { siteId: merchantA.siteId })
    expect(verifyA.inquiryForm).toEqual(expectedSettings)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const audits = await tx.query<{ action: string; target_type: string; target_id: string }>(
        `SELECT action, target_type, target_id FROM audit_log WHERE tenant_id = $1 AND action = 'site.inquiry_form_configured'`,
        [merchantA.tenantId],
      )
      expect(audits.rows).toEqual([
        {
          action: 'site.inquiry_form_configured',
          target_type: 'site_settings',
          target_id: merchantA.siteId,
        },
      ])
    })

    expect(externalFetch).not.toHaveBeenCalled()
  })

  it('2. 同站同版预览 HTML 与发布编译 HTML 共用持久化配置：数量唯一、必填与英简文案一致，固定必填保留，旧版快照及未配置站点不变，且零切版零部署零询盘', async () => {
    const externalFetch = vi.fn(() => {
      throw new Error('Unexpected external network fetch')
    })
    vi.stubGlobal('fetch', externalFetch)

    const merchantA = await seedMerchantSite({ withInitialSiteSettings: true, withHistoricalRelease: true })
    const merchantB = await seedMerchantSite({ withInitialSiteSettings: false, withHistoricalRelease: false })

    const origSuccessEn = 'Thank you. Your inquiry has been received.'
    const origSuccessZh = '感谢联系，我们已收到您的询盘。'
    const nextSuccessEn = 'Inquiry logged. Our lighting engineer will reply within 4 business hours.'
    const nextSuccessZh = '询盘已登记，照明工程师将在 4 个工作小时内回复报价。'

    const savedConfig: C3InquiryFormSettings = {
      fields: [
        { key: 'name', labelEn: 'Full Name', labelZh: '联系人姓名', required: true },
        { key: 'email', labelEn: 'Work Email', labelZh: '商务邮箱', required: true },
        { key: 'company', labelEn: 'Company', labelZh: '公司名称', required: false },
        { key: 'quantity', labelEn: 'Requested units', labelZh: '本次采购数量', required: true },
        { key: 'message', labelEn: 'Project Requirements', labelZh: '项目需求说明', required: true },
      ],
      postSubmitMessageEn: nextSuccessEn,
      postSubmitMessageZh: nextSuccessZh,
    }

    merchantA.useSession('owner')
    const saveRes = await PUT(
      makePutRequest({
        siteId: merchantA.siteId,
        inquiryForm: savedConfig,
      }),
    )
    expect(saveRes.status).toBe(200)

    // 模拟进程重启后使用全新 Db 实例执行同站同版预览编译与发布静态编译
    const restartedDb = createEntryDb(fixture.appDriver, 'admin')
    getDbMock.mockResolvedValue(restartedDb)

    const [previewHomeEn, previewContactEn, previewHomeZh, previewContactZh, releaseCompiled] = await Promise.all([
      compileSitePreviewWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantA.owner,
        siteId: merchantA.siteId,
        pageId: merchantA.homePageId,
        locale: 'en',
        today: '2026-12-15',
      }),
      compileSitePreviewWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantA.owner,
        siteId: merchantA.siteId,
        pageId: merchantA.contactPageId,
        locale: 'en',
        today: '2026-12-15',
      }),
      compileSitePreviewWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantA.owner,
        siteId: merchantA.siteId,
        pageId: merchantA.homePageId,
        locale: 'zh-CN',
        today: '2026-12-15',
      }),
      compileSitePreviewWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantA.owner,
        siteId: merchantA.siteId,
        pageId: merchantA.contactPageId,
        locale: 'zh-CN',
        today: '2026-12-15',
      }),
      compileSiteReleaseHtmlWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantA.owner,
        siteId: merchantA.siteId,
        today: '2026-12-15',
      }),
    ])

    expect(previewHomeEn.configured).toBe(true)
    expect(releaseCompiled.configured).toBe(true)

    const pairs = [
      {
        key: 'home:en',
        previewHtml: previewHomeEn.html,
        releaseHtml: releaseCompiled.artifact.files['index.html']?.content ?? '',
        expectedQtyLabel: 'Requested units',
        expectedNameLabel: 'Full Name',
        expectedEmailLabel: 'Work Email',
        expectedMessageLabel: 'Project Requirements',
        expectedSuccess: nextSuccessEn,
      },
      {
        key: 'contact:en',
        previewHtml: previewContactEn.html,
        releaseHtml: releaseCompiled.artifact.files['contact/index.html']?.content ?? '',
        expectedQtyLabel: 'Requested units',
        expectedNameLabel: 'Full Name',
        expectedEmailLabel: 'Work Email',
        expectedMessageLabel: 'Project Requirements',
        expectedSuccess: nextSuccessEn,
      },
      {
        key: 'home:zh-CN',
        previewHtml: previewHomeZh.html,
        releaseHtml: releaseCompiled.artifact.files['zh-CN/index.html']?.content ?? '',
        expectedQtyLabel: '本次采购数量',
        expectedNameLabel: '联系人姓名',
        expectedEmailLabel: '商务邮箱',
        expectedMessageLabel: '项目需求说明',
        expectedSuccess: nextSuccessZh,
      },
      {
        key: 'contact:zh-CN',
        previewHtml: previewContactZh.html,
        releaseHtml: releaseCompiled.artifact.files['zh-CN/contact/index.html']?.content ?? '',
        expectedQtyLabel: '本次采购数量',
        expectedNameLabel: '联系人姓名',
        expectedEmailLabel: '商务邮箱',
        expectedMessageLabel: '项目需求说明',
        expectedSuccess: nextSuccessZh,
      },
    ] as const

    for (const entry of pairs) {
      const previewForm = parseInquiryForm(entry.previewHtml)
      const releaseForm = parseInquiryForm(entry.releaseHtml)

      // 同站同版预览与发布编译表单结构、必填与文案完全一致
      expect(previewForm, `${entry.key}:parity`).toEqual(releaseForm)

      for (const [surface, form] of [
        ['preview', previewForm],
        ['release', releaseForm],
      ] as const) {
        const tag = `${entry.key}:${surface}`
        expect(form.action, tag).toBe('/_api/inquiry')
        expect(form.method, tag).toBe('post')
        expect(form.successMessage, tag).toBe(entry.expectedSuccess)

        // 固定必填（name / email / message / consent）完整保留且唯一
        for (const fixedName of ['name', 'email', 'message', 'consent'] as const) {
          const matches = form.controls.filter((c) => c.name === fixedName)
          expect(matches, `${tag}:${fixedName}`).toHaveLength(1)
          expect(matches[0]?.required, `${tag}:${fixedName}:required`).toBe(true)
        }
        expect(form.controls.find((c) => c.name === 'name')?.label, `${tag}:nameLabel`).toBe(entry.expectedNameLabel)
        expect(form.controls.find((c) => c.name === 'email')?.label, `${tag}:emailLabel`).toBe(entry.expectedEmailLabel)
        expect(form.controls.find((c) => c.name === 'message')?.label, `${tag}:messageLabel`).toBe(entry.expectedMessageLabel)

        // 采购数量控件唯一（联系页原可选 quantity 不重复渲染）、必填且标签按语种一致
        const qtyMatches = form.controls.filter((c) => c.name === 'quantity')
        expect(qtyMatches, `${tag}:quantity:unique`).toHaveLength(1)
        expect(qtyMatches[0], `${tag}:quantity:detail`).toMatchObject({
          name: 'quantity',
          required: true,
          label: entry.expectedQtyLabel,
        })
      }
    }

    // 历史已发布旧版（V1）快照保持原有默认 HTML 输出不变
    if (!merchantA.historicalReleaseId) {
      throw new Error('Expected seeded historicalReleaseId')
    }
    const historicalV1 = await compileHistoricalReleaseSnapshotFromDb({
      db: restartedDb,
      session: merchantA.owner,
      releaseId: merchantA.historicalReleaseId,
      today: '2026-12-15',
    })
    expect(historicalV1.configured).toBe(false)

    const v1HomeEn = parseInquiryForm(historicalV1.artifact.files['index.html']?.content ?? '')
    const v1HomeZh = parseInquiryForm(historicalV1.artifact.files['zh-CN/index.html']?.content ?? '')
    const v1ContactEn = parseInquiryForm(historicalV1.artifact.files['contact/index.html']?.content ?? '')
    const v1ContactZh = parseInquiryForm(historicalV1.artifact.files['zh-CN/contact/index.html']?.content ?? '')

    expect(v1HomeEn.successMessage).toBe(origSuccessEn)
    expect(v1HomeZh.successMessage).toBe(origSuccessZh)
    expect(v1ContactEn.successMessage).toBe(origSuccessEn)
    expect(v1ContactZh.successMessage).toBe(origSuccessZh)
    expect(v1HomeEn.controls.filter((c) => c.name === 'quantity')).toHaveLength(0)
    expect(v1HomeZh.controls.filter((c) => c.name === 'quantity')).toHaveLength(0)
    expect(v1ContactEn.controls.filter((c) => c.name === 'quantity')).toEqual([
      expect.objectContaining({ name: 'quantity', required: false, label: 'Quantity' }),
    ])
    expect(v1ContactZh.controls.filter((c) => c.name === 'quantity')).toEqual([
      expect.objectContaining({ name: 'quantity', required: false, label: 'Quantity' }),
    ])

    // 未配置自定义询价表单设置的站点（Merchant B）预览与发布编译均保持默认 HTML 不变
    const [bPreviewHomeEn, bPreviewContactZh, bRelease] = await Promise.all([
      compileSitePreviewWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantB.owner,
        siteId: merchantB.siteId,
        pageId: merchantB.homePageId,
        locale: 'en',
        today: '2026-12-15',
      }),
      compileSitePreviewWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantB.owner,
        siteId: merchantB.siteId,
        pageId: merchantB.contactPageId,
        locale: 'zh-CN',
        today: '2026-12-15',
      }),
      compileSiteReleaseHtmlWithPersistedInquirySettings({
        db: restartedDb,
        session: merchantB.owner,
        siteId: merchantB.siteId,
        today: '2026-12-15',
      }),
    ])
    expect(bPreviewHomeEn.configured).toBe(false)
    expect(bRelease.configured).toBe(false)

    const bFormHomeEn = parseInquiryForm(bPreviewHomeEn.html)
    const bFormContactZh = parseInquiryForm(bPreviewContactZh.html)
    expect(bFormHomeEn).toEqual(parseInquiryForm(bRelease.artifact.files['index.html']?.content ?? ''))
    expect(bFormContactZh).toEqual(parseInquiryForm(bRelease.artifact.files['zh-CN/contact/index.html']?.content ?? ''))
    expect(bFormHomeEn.controls.filter((c) => c.name === 'quantity')).toHaveLength(0)
    expect(bFormHomeEn.successMessage).toBe(origSuccessEn)
    expect(bFormContactZh.controls.filter((c) => c.name === 'quantity')).toEqual([
      expect.objectContaining({ name: 'quantity', required: false, label: 'Quantity' }),
    ])
    expect(bFormContactZh.successMessage).toBe(origSuccessZh)

    // 核对全程未切版、未新增发布记录、未产生任何询盘记录、未触发外部网络
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const siteARow = await tx.query<{ current_release_id: string | null }>(`SELECT current_release_id FROM site WHERE id = $1`, [merchantA.siteId])
      expect(siteARow.rows[0]?.current_release_id).toBe(merchantA.historicalReleaseId)

      const releasesA = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM site_release WHERE site_id = $1`, [merchantA.siteId])
      expect(releasesA.rows[0]?.cnt).toBe(1)

      const releasesB = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM site_release WHERE site_id = $1`, [merchantB.siteId])
      expect(releasesB.rows[0]?.cnt).toBe(0)

      const inquiries = await tx.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM inquiry WHERE tenant_id = ANY($1::uuid[])`, [
        [merchantA.tenantId, merchantB.tenantId],
      ])
      expect(inquiries.rows[0]?.cnt).toBe(0)
    })

    expect(externalFetch).not.toHaveBeenCalled()
  })

  it('3. 尝试削弱固定必填字段（name / email / message / consent）时持久化与编译输出仍强制保留必填', async () => {
    const externalFetch = vi.fn(() => {
      throw new Error('Unexpected external network fetch')
    })
    vi.stubGlobal('fetch', externalFetch)

    const merchant = await seedMerchantSite({ withInitialSiteSettings: false, withHistoricalRelease: false })
    merchant.useSession('owner')

    const putRes = await PUT(
      makePutRequest({
        siteId: merchant.siteId,
        inquiryForm: {
          fields: [
            { key: 'name', labelEn: 'Buyer Name', labelZh: '买家姓名', required: false },
            { key: 'email', labelEn: 'Buyer Email', labelZh: '买家邮箱', required: false },
            { key: 'quantity', labelEn: 'Order Quantity', labelZh: '订购数量', required: true },
          ],
          postSubmitMessageEn: 'Thank you for your order quantity.',
          postSubmitMessageZh: '感谢提供订购数量。',
        },
      }),
    )
    expect(putRes.status).toBe(200)

    const restartedDb = createEntryDb(fixture.appDriver, 'admin')
    const persisted = await readSiteInquirySettingsFromDb(restartedDb, merchant.owner, { siteId: merchant.siteId })
    expect(persisted.configured).toBe(true)
    expect(persisted.inquiryForm?.fields.find((f) => f.key === 'name')?.required).toBe(true)
    expect(persisted.inquiryForm?.fields.find((f) => f.key === 'email')?.required).toBe(true)
    expect(persisted.inquiryForm?.fields.find((f) => f.key === 'quantity')).toEqual({
      key: 'quantity',
      labelEn: 'Order Quantity',
      labelZh: '订购数量',
      required: true,
    })

    const [previewContactEn, release] = await Promise.all([
      compileSitePreviewWithPersistedInquirySettings({
        db: restartedDb,
        session: merchant.owner,
        siteId: merchant.siteId,
        pageId: merchant.contactPageId,
        locale: 'en',
        today: '2026-12-15',
      }),
      compileSiteReleaseHtmlWithPersistedInquirySettings({
        db: restartedDb,
        session: merchant.owner,
        siteId: merchant.siteId,
        today: '2026-12-15',
      }),
    ])

    const formEn = parseInquiryForm(previewContactEn.html)
    expect(formEn).toEqual(parseInquiryForm(release.artifact.files['contact/index.html']?.content ?? ''))
    for (const fixed of ['name', 'email', 'message', 'consent'] as const) {
      const found = formEn.controls.filter((c) => c.name === fixed)
      expect(found, fixed).toHaveLength(1)
      expect(found[0]?.required, `${fixed}:required`).toBe(true)
    }
    expect(formEn.controls.filter((c) => c.name === 'quantity')).toEqual([
      expect.objectContaining({ name: 'quantity', required: true, label: 'Order Quantity' }),
    ])
    expect(externalFetch).not.toHaveBeenCalled()
  })
})

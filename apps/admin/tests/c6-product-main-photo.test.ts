// C6-PRODUCT-MAIN-PHOTO（Dot2）：
// 全迁移隔离库同店在架品，商品级 MAIN 关联已确认且实拍另获公开许可（source_file PUBLIC 已确认 + 干净权利 + RESPONSIVE 公开派生图）。
// 显式发布两版，本地 Worker 核对中英目录与详情各自的公开派生图原始二进制字节和双语替代文本；
// 仅甲款换图：重发前买家站不变，重发后仅甲款切换新派生图与新替代文本，乙款派生图字节与首版历史产物字节完全不变；
// 未获公开许可（INTERNAL 源文件 / 未确认权利）或未确认商品级 MAIN 关联的一律不配图，绝不回退私有原件或猜测路径。
import { createHash, randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import type { MerchantProductCopy } from '@platform/db-repositories/merchant-product-copy'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { PUT as putCopyRoute } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

function mustExist<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be defined`)
  }
  return value
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 构造含非 UTF-8 字节序列（0x89, 0xff, 0xd8, 0xfe）的合成二进制派生图，任何 UTF-8 TextDecoder 误解码都会破坏字节等价性 */
function makeBinaryDerivativeBytes(tag: string, seedByte: number): Uint8Array {
  const header = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xd8, 0xfe, seedByte & 0xff])
  const label = new TextEncoder().encode(`DERIVATIVE:${tag}`)
  const trailer = new Uint8Array([0x00, 0xc3, 0x28, 0xa0, 0xa1, 0xff, 0x49, 0x45, 0x4e, 0x44])
  const out = new Uint8Array(header.byteLength + label.byteLength + trailer.byteLength)
  out.set(header, 0)
  out.set(label, header.byteLength)
  out.set(trailer, header.byteLength + label.byteLength)
  return out
}

function makePrivateOriginalBytes(tag: string): Uint8Array {
  return new TextEncoder().encode(`PRIVATE_ORIGINAL_EXIF_DO_NOT_PUBLISH:${tag}`)
}

function extractImgTag(fragment: string): { readonly src: string; readonly alt: string } | null {
  const imgMatch = /<img\b[^>]*>/.exec(fragment)
  if (!imgMatch) return null
  const tag = imgMatch[0]
  const src = /\bsrc="([^"]*)"/.exec(tag)?.[1] ?? ''
  const alt = /\balt="([^"]*)"/.exec(tag)?.[1] ?? ''
  return { src, alt }
}

function extractHeroSection(html: string): string {
  const match = /<section\b[^>]*class="[^"]*\bblock-hero\b[^"]*"[^>]*>[\s\S]*?<\/section>/.exec(html)
  if (!match) throw new Error('Missing Hero section on product detail page')
  return match[0]
}

function extractCatalogCardForRoute(html: string, detailRoute: string): string {
  const cards = html.match(/<article\b[^>]*>[\s\S]*?<\/article>/g) ?? []
  const matched = cards.filter((card) => card.includes(`href="${detailRoute}"`))
  expect(matched, `catalog card for ${detailRoute}`).toHaveLength(1)
  const card = matched[0]
  if (!card) throw new Error(`Missing catalog card for ${detailRoute}`)
  return card
}

it('同店两款获公开许可主图在架品与两款未获许可/未确认对照品：显式发布两版核对中英目录与详情派生图字节和替代文本，仅甲换图重发前不变、重发后仅甲变且乙图与旧版字节不变', async () => {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = session
  const siteId = randomUUID()
  const previousTarget = getConfiguredStorefrontPublishTarget()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })

  try {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    const outbound = vi.fn(() => {
      throw new Error('Local requests only')
    })
    vi.stubGlobal('fetch', outbound)

    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue(session)

    let stepMs = Date.parse('2026-12-20T10:00:00.000Z')
    const now = () => new Date(stepMs)
    const runtime = createPlatformBackendRuntime({ now })
    const { storage, edgeKv } = runtime.adapters
    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine, edgeKv, now })
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })

    const tenantSlug = 'cedar-photo-lighting'
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, tenantSlug)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Cedar Photo Lighting', '雪松影像照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, tenantSlug],
      )
      await tx.query("INSERT INTO user_account(id, email, display_name) VALUES ($1, 'owner@cedar-photo.test', 'Cedar Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN']::text[])", [siteId, tenantId])
      await tx.query("INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
        host,
        tenantId,
        siteId,
      ])
    })

    await createHomeDraft(db, session, siteId, 'en', {
      root: { props: { title: 'Cedar Photo Lighting', description: 'Commercial luminaires with verified product photography.' } },
      content: [
        { type: 'Hero', props: { id: 'home-hero', _v: 1, headline: 'Cedar Photo Lighting', media: { kind: 'none' }, align: 'start' } },
        {
          type: 'InquiryForm',
          props: {
            id: 'home-inquiry',
            _v: 1,
            title: 'Request Quotation',
            extraFields: ['company', 'country'],
            submitLabel: 'Send Inquiry',
            consentText: 'Used solely to reply to your inquiry.',
            successMessage: 'Inquiry received.',
          },
        },
      ],
    })

    const repo = createExtendedPgRepositories(db)

    async function saveCopy(productId: string, locale: 'en' | 'zh-CN', title: string, description: string) {
      const origin = 'https://merchant.example.test'
      const url = `${origin}/api/merchant/products/${productId}/copy/${locale}`
      const payload: MerchantProductCopy = { locale, title, description, sellingPoints: [], applications: [] }
      const res = await putCopyRoute(
        new Request(url, {
          method: 'PUT',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ expected: null, next: payload }),
        }),
        { params: Promise.resolve({ productId, locale }) },
      )
      expect(res.status).toBe(200)
    }

    async function createActiveProduct(spec: {
      sku: string
      modelNo: string
      nameZh: string
      slug: string
      enTitle: string
      enDesc: string
      zhTitle: string
      zhDesc: string
    }) {
      const draft = await repo.upsertProductInDb({
        ...session,
        sku: spec.sku,
        modelNo: spec.modelNo,
        nameZh: spec.nameZh,
        slug: spec.slug,
        status: 'DRAFT',
      })
      await saveCopy(draft.id, 'en', spec.enTitle, spec.enDesc)
      await saveCopy(draft.id, 'zh-CN', spec.zhTitle, spec.zhDesc)
      const active = await repo.upsertProductInDb({
        ...session,
        sku: spec.sku,
        modelNo: spec.modelNo,
        nameZh: spec.nameZh,
        slug: spec.slug,
        status: 'ACTIVE',
      })
      expect(active.id).toBe(draft.id)
      return { ...spec, id: active.id }
    }

    const alpha = await createActiveProduct({
      sku: 'CP-A1',
      modelNo: 'CP-A1',
      nameZh: '甲款工矿灯',
      slug: 'alpha-highbay',
      enTitle: 'Alpha Highbay Luminaire',
      enDesc: 'Die-cast aluminum highbay for warehouse aisles.',
      zhTitle: '甲款仓储高天棚灯',
      zhDesc: '适用于高架仓库通道的压铸铝工矿灯。',
    })

    const beta = await createActiveProduct({
      sku: 'CP-B2',
      modelNo: 'CP-B2',
      nameZh: '乙款线条灯',
      slug: 'beta-linear',
      enTitle: 'Beta Linear Batten',
      enDesc: 'Linkable linear batten for assembly lines.',
      zhTitle: '乙款流水线支架灯',
      zhDesc: '适用于装配产线的可串联线性灯。',
    })

    const unlicensed = await createActiveProduct({
      sku: 'CP-U3',
      modelNo: 'CP-U3',
      nameZh: '丙款未公开许可灯',
      slug: 'gamma-internal-only',
      enTitle: 'Gamma InternalFixture',
      enDesc: 'Product whose photo source file remains internal only.',
      zhTitle: '丙款源文件未公开灯具',
      zhDesc: '主图关联已确认但原始资料未获公开许可。',
    })

    const unconfirmedMain = await createActiveProduct({
      sku: 'CP-U4',
      modelNo: 'CP-U4',
      nameZh: '丁款主图未确认灯',
      slug: 'delta-unconfirmed-main',
      enTitle: 'Delta UnconfirmedPhoto',
      enDesc: 'Product whose MAIN asset suggestion is not merchant-confirmed.',
      zhTitle: '丁款主图待确认灯具',
      zhDesc: '素材已公开但商品级主图归属尚未人工确认。',
    })

    interface SeededPhoto {
      readonly assetId: string
      readonly origKey: string
      readonly renditionKey: string
      readonly derivativeBytes: Uint8Array
      readonly altEn: string
      readonly altZh: string
    }

    async function seedUploadedPhoto(opts: {
      tag: string
      seedByte: number
      dataLevel: 'PUBLIC' | 'INTERNAL'
      dataLevelConfirmed: boolean
      altEn: string
      altZh: string
      unconfirmedRightsIssue?: 'THIRD_PARTY_LOGO'
    }): Promise<SeededPhoto> {
      const sourceFileId = randomUUID()
      const assetId = randomUUID()
      const renditionId = randomUUID()
      const origBytes = makePrivateOriginalBytes(opts.tag)
      const derivativeBytes = makeBinaryDerivativeBytes(opts.tag, opts.seedByte)
      const origKey = `tenants/${tenantId}/private-originals/${opts.tag}-raw.png`
      const renditionKey = `tenants/${tenantId}/renditions/${opts.tag}-960w.png`

      await storage.putObject({
        tenantId,
        path: origKey,
        body: origBytes,
        contentType: 'image/png',
      })
      await storage.putObject({
        tenantId,
        path: renditionKey,
        body: derivativeBytes,
        contentType: 'image/png',
      })

      await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
        await tx.query(
          `INSERT INTO source_file (
             id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key,
             uploaded_by, data_level, data_level_confirmed_by, data_level_confirmed_at, scan_status
           ) VALUES (
             $1::uuid, $2::uuid, 'IMAGE', $3, 'image/png', $4, $5, $6,
             $7::uuid, $8, $9::uuid, $10::timestamptz, 'CLEAN'
           )`,
          [
            sourceFileId,
            tenantId,
            `${opts.tag}.png`,
            origBytes.byteLength,
            sha256Hex(origBytes),
            origKey,
            userId,
            opts.dataLevel,
            opts.dataLevelConfirmed ? userId : null,
            opts.dataLevelConfirmed ? now().toISOString() : null,
          ],
        )

        await tx.query(
          `INSERT INTO asset (
             id, tenant_id, kind, origin, is_factual_depiction, storage_key, mime_type, size_bytes, sha256,
             source_file_id, alt_text, rights_issues
           ) VALUES (
             $1::uuid, $2::uuid, 'IMAGE', 'UPLOADED', true, $3, 'image/png', $4, $5,
             $6::uuid, $7::jsonb, $8::text[]
           )`,
          [
            assetId,
            tenantId,
            origKey,
            origBytes.byteLength,
            sha256Hex(origBytes),
            sourceFileId,
            JSON.stringify({ en: opts.altEn, 'zh-CN': opts.altZh }),
            opts.unconfirmedRightsIssue ? [opts.unconfirmedRightsIssue] : [],
          ],
        )

        await tx.query(
          `INSERT INTO asset_rendition (
             id, tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid, 'RESPONSIVE', 'PNG', 960, 720, $4, 'image/png', $5
           )`,
          [renditionId, tenantId, assetId, renditionKey, derivativeBytes.byteLength],
        )
      })

      return {
        assetId,
        origKey,
        renditionKey,
        derivativeBytes,
        altEn: opts.altEn,
        altZh: opts.altZh,
      }
    }

    async function setProductLevelMainPhoto(productId: string, assetId: string, confirmed: boolean) {
      await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
        await tx.query(`DELETE FROM product_asset WHERE tenant_id = $1::uuid AND product_id = $2::uuid AND variant_id IS NULL AND role = 'MAIN'`, [
          tenantId,
          productId,
        ])
        await tx.query(
          `INSERT INTO product_asset (
             tenant_id, product_id, asset_id, variant_id, role, sort_order, match_method, confirmed_by, confirmed_at
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid, NULL, 'MAIN', 0, 'MANUAL', $4::uuid, $5::timestamptz
           )`,
          [tenantId, productId, assetId, confirmed ? userId : null, confirmed ? now().toISOString() : null],
        )
      })
    }

    const alphaPhotoV1 = await seedUploadedPhoto({
      tag: 'alpha-v1-front',
      seedByte: 0xa1,
      dataLevel: 'PUBLIC',
      dataLevelConfirmed: true,
      altEn: 'Alpha highbay luminaire front heatsink view',
      altZh: '甲款仓储高天棚灯正面散热器实拍',
    })

    const alphaPhotoV2 = await seedUploadedPhoto({
      tag: 'alpha-v2-angle',
      seedByte: 0xa2,
      dataLevel: 'PUBLIC',
      dataLevelConfirmed: true,
      altEn: 'Alpha highbay luminaire 45-degree lens closeup',
      altZh: '甲款仓储高天棚灯 45 度透镜特写实拍',
    })

    const betaPhoto = await seedUploadedPhoto({
      tag: 'beta-v1-batten',
      seedByte: 0xb1,
      dataLevel: 'PUBLIC',
      dataLevelConfirmed: true,
      altEn: 'Beta linkable linear batten profile photo',
      altZh: '乙款可串联流水线支架灯侧面实拍',
    })

    const internalOnlyPhoto = await seedUploadedPhoto({
      tag: 'gamma-internal-raw',
      seedByte: 0xc1,
      dataLevel: 'INTERNAL',
      dataLevelConfirmed: true,
      altEn: 'Internal factory bench shot not cleared for public site',
      altZh: '未获公开许可的内部测试台实拍',
    })

    const unconfirmedMainPhoto = await seedUploadedPhoto({
      tag: 'delta-unconfirmed-link',
      seedByte: 0xd1,
      dataLevel: 'PUBLIC',
      dataLevelConfirmed: true,
      altEn: 'Candidate photo awaiting product MAIN confirmation',
      altZh: '待人工确认归属的候选主图',
    })

    await setProductLevelMainPhoto(alpha.id, alphaPhotoV1.assetId, true)
    await setProductLevelMainPhoto(beta.id, betaPhoto.assetId, true)
    // 丙款：MAIN 已确认，但源文件 data_level = INTERNAL（未获公开许可 -> 不配图）
    await setProductLevelMainPhoto(unlicensed.id, internalOnlyPhoto.assetId, true)
    // 丁款：源文件已 PUBLIC，但商品级 MAIN 关联未确认（confirmed_by IS NULL -> 不配图）
    await setProductLevelMainPhoto(unconfirmedMain.id, unconfirmedMainPhoto.assetId, false)

    async function publishExplicitly() {
      stepMs += 60_000
      const home = await loadHomeDraft(db, session, 'en')
      if (home.status !== 'ok' || !home.page) throw new Error('Missing saved home draft')
      const receipt = await publishReleaseAction(home.page, 'en')
      if (!receipt.ok) throw new Error(`Publish failed: ${JSON.stringify(receipt)}`)
      expect(receipt).toMatchObject({ siteId, status: 'LIVE' })
      const ptr = await edgeKv.resolveHost(host)
      if (!ptr) throw new Error('Missing edgeKv host pointer')
      expect(ptr).toMatchObject({ tenantId, releaseId: receipt.releaseId })
      return ptr
    }

    async function fetchHtml(pathname: string): Promise<string> {
      const res = await worker.fetch(new Request(`https://${host}${pathname}`))
      expect(res.status, pathname).toBe(200)
      return res.text()
    }

    async function fetchImageBytes(publicSrc: string): Promise<Uint8Array> {
      expect(publicSrc.startsWith('/')).toBe(true)
      expect(publicSrc).not.toContain('private-originals')
      expect(publicSrc).not.toContain('/renditions/')
      expect(publicSrc).not.toContain('/media/')
      const res = await worker.fetch(new Request(`https://${host}${publicSrc}`))
      expect(res.status, publicSrc).toBe(200)
      expect(res.headers.get('content-type')).toBe('image/png')
      expect(res.headers.get('cache-control')).toContain('immutable')
      return new Uint8Array(await res.arrayBuffer())
    }

    async function verifyStorefrontPhotos(expectedAlpha: SeededPhoto): Promise<{
      readonly alphaSrc: string
      readonly betaSrc: string
    }> {
      let observedAlphaSrc = ''
      let observedBetaSrc = ''

      for (const locale of ['en', 'zh-CN'] as const) {
        const zh = locale === 'zh-CN'
        const prefix = zh ? '/zh-CN' : ''
        const catalogPath = `${prefix}/products`
        const catalogHtml = await fetchHtml(catalogPath)

        expect(catalogHtml).not.toContain('private-originals')
        expect(catalogHtml).not.toContain('PRIVATE_ORIGINAL_EXIF_DO_NOT_PUBLISH')

        // 1) 甲款：中英目录与详情均展示合格公开派生图与对应语种替代文本
        const alphaRoute = `${catalogPath}/${alpha.slug}`
        const alphaCardImg = extractImgTag(extractCatalogCardForRoute(catalogHtml, alphaRoute))
        expect(alphaCardImg, `alpha catalog img (${locale})`).not.toBeNull()
        expect(alphaCardImg?.alt).toBe(zh ? expectedAlpha.altZh : expectedAlpha.altEn)
        const alphaBytesFromCatalog = await fetchImageBytes(mustExist(alphaCardImg, 'alphaCardImg').src)
        expect(alphaBytesFromCatalog).toEqual(expectedAlpha.derivativeBytes)

        const alphaDetailHtml = await fetchHtml(alphaRoute)
        const alphaHeroImg = extractImgTag(extractHeroSection(alphaDetailHtml))
        expect(alphaHeroImg, `alpha detail hero img (${locale})`).not.toBeNull()
        expect(alphaHeroImg?.src).toBe(alphaCardImg?.src)
        expect(alphaHeroImg?.alt).toBe(zh ? expectedAlpha.altZh : expectedAlpha.altEn)
        const alphaBytesFromDetail = await fetchImageBytes(mustExist(alphaHeroImg, 'alphaHeroImg').src)
        expect(alphaBytesFromDetail).toEqual(expectedAlpha.derivativeBytes)
        observedAlphaSrc = mustExist(alphaHeroImg, 'alphaHeroImg').src

        // 2) 乙款：中英目录与详情均展示乙款合格公开派生图与对应语种替代文本
        const betaRoute = `${catalogPath}/${beta.slug}`
        const betaCardImg = extractImgTag(extractCatalogCardForRoute(catalogHtml, betaRoute))
        expect(betaCardImg, `beta catalog img (${locale})`).not.toBeNull()
        expect(betaCardImg?.alt).toBe(zh ? betaPhoto.altZh : betaPhoto.altEn)
        const betaBytesFromCatalog = await fetchImageBytes(mustExist(betaCardImg, 'betaCardImg').src)
        expect(betaBytesFromCatalog).toEqual(betaPhoto.derivativeBytes)

        const betaDetailHtml = await fetchHtml(betaRoute)
        const betaHeroImg = extractImgTag(extractHeroSection(betaDetailHtml))
        expect(betaHeroImg, `beta detail hero img (${locale})`).not.toBeNull()
        expect(betaHeroImg?.src).toBe(betaCardImg?.src)
        expect(betaHeroImg?.alt).toBe(zh ? betaPhoto.altZh : betaPhoto.altEn)
        const betaBytesFromDetail = await fetchImageBytes(mustExist(betaHeroImg, 'betaHeroImg').src)
        expect(betaBytesFromDetail).toEqual(betaPhoto.derivativeBytes)
        observedBetaSrc = mustExist(betaHeroImg, 'betaHeroImg').src

        // 3) 未获公开许可（丙款）与主图未确认（丁款）：目录卡片与详情首屏一律不配图，不回退私有原件或猜图
        for (const blocked of [unlicensed, unconfirmedMain]) {
          const blockedRoute = `${catalogPath}/${blocked.slug}`
          const blockedCard = extractCatalogCardForRoute(catalogHtml, blockedRoute)
          expect(extractImgTag(blockedCard), `blocked catalog img for ${blocked.slug} (${locale})`).toBeNull()
          const blockedDetailHtml = await fetchHtml(blockedRoute)
          expect(extractImgTag(extractHeroSection(blockedDetailHtml)), `blocked hero img for ${blocked.slug} (${locale})`).toBeNull()
          expect(blockedDetailHtml).not.toContain('private-originals')
          expect(blockedDetailHtml).not.toContain('/media/')
        }
      }

      return { alphaSrc: observedAlphaSrc, betaSrc: observedBetaSrc }
    }

    // 第 1 次显式发布
    const firstRelease = await publishExplicitly()
    const v1Observed = await verifyStorefrontPhotos(alphaPhotoV1)

    // 记录首版存储中的关键产物原始字节（中英目录、甲乙详情与甲乙公开派生图对象）
    const v1PathsToFreeze = [
      'products/index.html',
      'zh-CN/products/index.html',
      `products/${alpha.slug}/index.html`,
      `zh-CN/products/${alpha.slug}/index.html`,
      `products/${beta.slug}/index.html`,
      `zh-CN/products/${beta.slug}/index.html`,
      v1Observed.alphaSrc.slice(1),
      v1Observed.betaSrc.slice(1),
    ]
    const v1FrozenObjects = new Map<string, Uint8Array>()
    for (const relPath of v1PathsToFreeze) {
      const stored = await storage.getObject({ tenantId, path: `${firstRelease.storagePrefix}/${relPath}` })
      expect(stored, `V1 object ${relPath}`).not.toBeNull()
      v1FrozenObjects.set(relPath, new Uint8Array(mustExist(stored, relPath).body))
    }

    // 仅甲款更换为已确认且另获公开许可的新主图 alphaPhotoV2；重发前买家站与边缘指针保持不变
    await setProductLevelMainPhoto(alpha.id, alphaPhotoV2.assetId, true)
    expect(await edgeKv.resolveHost(host)).toEqual(firstRelease)
    const beforeRepublish = await verifyStorefrontPhotos(alphaPhotoV1)
    expect(beforeRepublish).toEqual(v1Observed)

    // 第 2 次显式发布：仅甲款切换新派生图与双语替代文本，乙款派生图字节及 V1 历史快照字节完全不变
    const secondRelease = await publishExplicitly()
    expect(secondRelease.releaseId).not.toBe(firstRelease.releaseId)
    expect(secondRelease.storagePrefix).not.toBe(firstRelease.storagePrefix)

    const v2Observed = await verifyStorefrontPhotos(alphaPhotoV2)
    expect(v2Observed.alphaSrc).not.toBe(v1Observed.alphaSrc)
    expect(v2Observed.betaSrc).toBe(v1Observed.betaSrc)

    const v2BetaStored = await storage.getObject({
      tenantId,
      path: `${secondRelease.storagePrefix}/${v2Observed.betaSrc.slice(1)}`,
    })
    expect(v2BetaStored).not.toBeNull()
    expect(new Uint8Array(mustExist(v2BetaStored, 'v2BetaStored').body)).toEqual(betaPhoto.derivativeBytes)

    for (const [relPath, expectedBytes] of v1FrozenObjects) {
      const stillStored = await storage.getObject({ tenantId, path: `${firstRelease.storagePrefix}/${relPath}` })
      expect(stillStored, `V1 historical immutability for ${relPath}`).not.toBeNull()
      expect(new Uint8Array(mustExist(stillStored, relPath).body), `V1 bytes unchanged for ${relPath}`).toEqual(expectedBytes)
    }

    expect(outbound).not.toHaveBeenCalled()
  } finally {
    configureStorefrontPublishTarget(previousTarget)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)

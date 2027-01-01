// Wave 1 PR-02: Verify all 67 blocks (including all 17 sectionNeeds==='own' starter sample blocks) publish as-is via section-catalog sampleProps,
// and verify all 30 bundled CC0-1.0 WebP B2B starter photographs against LICENSE-MEDIA.json, disk serving, release staging, and factual-photo-guard.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { exampleDrawing, STARTER_CC0_MEDIA, starterCc0ById, starterCc0Label } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { exampleMarks, withoutUnfilledExamples } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: vi.fn() }))

import { evaluateFactualPhotoSelection, isFactualPhotoSlot } from '@/editor/factual-photo-guard'
import { fieldsForBlock } from '@/editor/puck-config'
import { SECTION_TYPES, sampleProps, sectionNeeds } from '@/editor/section-catalog'
import { readMerchantAsset } from '@/server/merchant-assets'
import { buildTemplateLocalePageData } from '@/server/site-template-switch'
import { readStarterCc0Bytes } from '@/server/starter-cc0-disk'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_CC0_DIR = path.resolve(HERE, '../public/starter-media/cc0')
const STARTER_CC0_TS_PATH = path.resolve(HERE, '../../renderer/src/starter-cc0-media.ts')

const SEVENTEEN_OWN_SAMPLE_BLOCKS = SECTION_TYPES.filter((type) => sectionNeeds(type) === 'own')

describe('PR-02: All 67 blocks (including all 17 own-sample blocks) publish as-is via section-catalog sampleProps', () => {
  it('reuses existing section-catalog sampleProps across all 67 registry blocks and all 17 own-sample blocks with zero duplicate copy', () => {
    expect(FULL_BLOCK_REGISTRY.size).toBe(67)
    expect(SEVENTEEN_OWN_SAMPLE_BLOCKS).toHaveLength(17)
    for (const type of FULL_BLOCK_REGISTRY.types()) {
      expect(SECTION_TYPES).toContain(type)
    }
  })

  it.each(['en', 'zh-CN', 'zh-TW'] as const)('publishes all 17 own-sample blocks and all 67 registry blocks as-is in %s without stripping', (locale) => {
    const allTypes = FULL_BLOCK_REGISTRY.types()
    const content = allTypes.map((type, idx) => {
      const def = FULL_BLOCK_REGISTRY.get(type)
      if (!def) throw new Error(`Missing ${type}`)
      return {
        type,
        props: { ...sampleProps(def, locale), id: `lib-${type.toLowerCase()}-${idx}`, _v: def.version ?? 1 },
      }
    })
    const page = { root: { props: { title: 'Sample Showcase' } }, content } as unknown as PageData
    const out = withoutUnfilledExamples(page, locale)
    expect(out.content.map((b) => b.type)).toEqual([...allTypes])
    expect(exampleMarks(page, locale).filter((m) => m.left)).toEqual([])

    for (const ownType of SEVENTEEN_OWN_SAMPLE_BLOCKS) {
      expect(
        out.content.some((b) => b.type === ownType),
        `Expected ${ownType} to survive withoutUnfilledExamples (${locale})`,
      ).toBe(true)
    }
  })
})

describe('PR-02: Bundled CC0-1.0 B2B WebP starter media pack, disk serving & factual photo guard compliance', () => {
  it('verifies LICENSE-MEDIA.json provenance, real CC0-1.0 photographs, RIFF/WEBP headers, SHA-256 hashes, and zero inline base64 JS bloat', async () => {
    const starterTsSource = readFileSync(STARTER_CC0_TS_PATH, 'utf8')
    expect(starterTsSource).not.toContain('data:image/webp;base64,')

    const manifestPath = path.join(PUBLIC_CC0_DIR, 'LICENSE-MEDIA.json')
    expect(existsSync(manifestPath)).toBe(true)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      spdxLicense: string
      count: number
      totalBytes: number
      assets: {
        assetId: string
        file: string
        publicPath: string
        industry: string
        role: string
        width: number
        height: number
        bytes: number
        sha256: string
        license: string
        sourceTitle: string
        sourceUrl: string
        directUrl: string
        licenseEvidence: string
        author: string
        factualSlotAllowed: boolean
      }[]
    }

    expect(manifest.spdxLicense).toBe('CC0-1.0')
    expect(manifest.count).toBe(30)
    expect(manifest.assets).toHaveLength(30)
    expect(STARTER_CC0_MEDIA).toHaveLength(30)
    expect(manifest.totalBytes).toBeGreaterThan(500_000)

    const industries = new Set(manifest.assets.map((a) => a.industry))
    expect(industries.size).toBe(10)
    const uniqueSources = new Set(manifest.assets.map((a) => a.sourceUrl))
    expect(uniqueSources.size).toBe(30)

    for (const entry of manifest.assets) {
      expect(entry.license).toBe('CC0-1.0')
      expect(entry.factualSlotAllowed).toBe(false)
      expect(entry.width).toBe(800)
      expect(entry.height).toBe(600)
      expect(entry.sourceTitle.trim()).not.toBe('')
      expect(new URL(entry.sourceUrl).protocol).toBe('https:')
      // the pages these photos were checked on; another site is a decision, not an oversight
      expect(['collection.cooperhewitt.org', 'commons.wikimedia.org', 'n2t.net', 'pxhere.com', 'stocksnap.io', 'wordpress.org']).toContain(
        new URL(entry.sourceUrl).host,
      )
      if (new URL(entry.sourceUrl).host === 'commons.wikimedia.org') expect(entry.sourceUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/)
      expect(new URL(entry.directUrl).protocol).toBe('https:')
      expect(['commons.wikimedia.org', 'raw.githubusercontent.com', 'smithsonian-open-access.s3-us-west-2.amazonaws.com']).toContain(
        new URL(entry.directUrl).host,
      )
      expect(entry.licenseEvidence.trim().length).toBeGreaterThan(20)
      expect(entry.author.length).toBeGreaterThan(0)
      expect(entry.bytes).toBeGreaterThan(4000)

      const fileBytes = readFileSync(path.join(PUBLIC_CC0_DIR, entry.file))
      expect(fileBytes.byteLength).toBe(entry.bytes)
      expect(fileBytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
      expect(fileBytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
      const actualSha = createHash('sha256').update(fileBytes).digest('hex')
      expect(actualSha).toBe(entry.sha256)

      const resolved = exampleDrawing(entry.assetId)
      expect(resolved).toEqual({ src: entry.publicPath, width: 800, height: 600 })
      expect(starterCc0ById(entry.assetId.replaceAll('-', ''))?.file).toBe(entry.file)
    }

    const firstEntry = manifest.assets[0]
    if (!firstEntry) throw new Error('Expected first CC0 manifest entry')
    const served = await readMerchantAsset({} as never, { tenantId: 't1', userId: 'u1' } as never, firstEntry.assetId)
    expect(served?.mimeType).toBe('image/webp')
    expect(served?.fileName).toBe(firstEntry.file)
    expect(served?.body.byteLength).toBe(firstEntry.bytes)
  })

  it('blocks CC0 starter photos in top-level AND nested/array factual slots (Hero, Image, FactoryGallery, ProductGallery, CustomerLogos) while allowing decorative/editorial slots', () => {
    const sample = STARTER_CC0_MEDIA[0]
    if (!sample) throw new Error('Expected CC0 starter media')
    const cc0EditorAsset = {
      assetId: sample.assetId,
      label: sample.labelEn,
      origin: 'STOCK_LICENSED' as const,
      isFactualDepiction: false,
      publicReady: true,
    }

    // Top-level & nested/array factual slots -> strictly blocked
    expect(isFactualPhotoSlot({ blockType: 'Hero', fieldName: 'media' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'Hero', fieldName: 'media.images' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'Image', fieldName: 'image' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'FactoryGallery', fieldName: 'items' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'FactoryGallery', fieldName: 'items.image' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'ProductGallery', fieldName: 'images' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'CertificateWall', fieldName: 'items' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'CustomerLogos', fieldName: 'items.logo' })).toBe(true)

    const factualDecision = evaluateFactualPhotoSelection({
      factualPhotoSlot: true,
      asset: cc0EditorAsset,
      locale: 'en',
      surface: 'desktop',
    })
    expect(factualDecision.allowed).toBe(false)

    // Non-factual / editorial / banner slots -> allowed
    expect(isFactualPhotoSlot({ blockType: 'PageHeader', fieldName: 'image' })).toBe(false)
    expect(isFactualPhotoSlot({ blockType: 'GlobalTrade', fieldName: 'image' })).toBe(false)
    expect(isFactualPhotoSlot({ blockType: 'ArticleList', fieldName: 'items.image' })).toBe(false)
    expect(isFactualPhotoSlot({ blockType: 'Video', fieldName: 'poster' })).toBe(false)

    const decorativeDecision = evaluateFactualPhotoSelection({
      factualPhotoSlot: false,
      asset: cc0EditorAsset,
      locale: 'en',
      surface: 'desktop',
    })
    expect(decorativeDecision.allowed).toBe(true)

    const factoryDef = FULL_BLOCK_REGISTRY.get('FactoryGallery')
    const articleListDef = FULL_BLOCK_REGISTRY.get('ArticleList')
    if (!factoryDef || !articleListDef) throw new Error('Expected FactoryGallery and ArticleList definitions')
    expect((fieldsForBlock(factoryDef, 'en').items as unknown as { platformKind?: string }).platformKind).toBe('readonly-json')
    expect((fieldsForBlock(articleListDef, 'en').items as unknown as { platformKind?: string }).platformKind).toBe('readonly-json')
  })

  it('compiles CC0 WebP starter scenes into hashed static release assets without inline base64 bloat', async () => {
    const pageData = buildTemplateLocalePageData({
      industry: 'machinery',
      pageMeta: { kind: 'factory', route: '/factory', pageType: 'FACTORY', titleEn: 'Company Profile', titleZh: '企业介绍', requiresInquiryForm: false },
      templateBlocks: [
        { blockType: 'PageHeader', figma: '26:2', figmaStyle: 'Banded' },
        { blockType: 'GlobalTrade', figma: '96:266', figmaStyle: 'Map' },
      ],
      existingPage: undefined,
      locale: 'en',
      rearrangeBlocks: true,
    })
    const tradeBlock = pageData.content.find((b) => b.type === 'GlobalTrade')
    expect(tradeBlock).toBeDefined()
    const scene = STARTER_CC0_MEDIA.find((item) => item.industry === 'machinery' && item.role === 'logistics')
    if (!scene) throw new Error('Expected the machinery logistics starter photo')
    const picked = { assetId: scene.assetId, alt: starterCc0Label(scene, 'en') }
    if (tradeBlock) {
      ;(tradeBlock.props as Record<string, unknown>).image = picked
    }

    const disk = await readStarterCc0Bytes(picked.assetId)
    if (!disk) throw new Error('Expected starter CC0 bytes on disk')
    const sha = createHash('sha256').update(disk.bytes).digest('hex')
    const relPath = `assets/starter/${disk.item.slug}.${sha.slice(0, 16)}.webp`

    const demo = buildDemoCompileInput()
    const assets = new Map(demo.assets)
    assets.set(disk.item.assetId, {
      id: disk.item.assetId,
      publicPath: `/${relPath}`,
      width: 800,
      height: 600,
      altText: picked.alt,
      contentSha256: sha,
    })

    const renderer = createStaticSiteRenderer()
    const artifact = renderer.compileStaticSiteRelease({
      ...demo,
      assets,
      site: {
        ...demo.site,
        pages: demo.site.pages.map((p) =>
          p.type === 'HOME'
            ? {
                ...p,
                document: {
                  schemaVersion: 1,
                  locales: {
                    en: {
                      root: { props: { title: 'Home' } },
                      content: [
                        ...pageData.content,
                        {
                          type: 'InquiryForm',
                          props: {
                            id: 'home-inq',
                            _v: 1,
                            title: 'Ask Us',
                            extraFields: [],
                            submitLabel: 'Send',
                            successMessage: 'Received.',
                            consentText: 'Agree.',
                          },
                        },
                      ],
                    },
                    'zh-CN': (p.document as { locales: { 'zh-CN': PageData } }).locales['zh-CN'],
                  },
                },
              }
            : p,
        ),
      },
    })
    const html = String(artifact.files['index.html']?.content ?? '')
    expect(html).toContain(`/${relPath}`)
    expect(html).not.toContain('data:image/webp;base64,')
  })
})

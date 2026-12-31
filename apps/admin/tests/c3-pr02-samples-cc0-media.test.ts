// Wave 1 PR-02: Verify all 17 starter sample blocks publish as-is and all 30 bundled CC0-1.0 WebP B2B starter assets verify against LICENSE-MEDIA.json and factual-photo-guard.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { exampleDrawing, STARTER_CC0_MEDIA, starterCc0PictureForIndustry } from '@platform/renderer/example-content'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { exampleMarks, hydrateStarterSampleBlock, SEVENTEEN_SAMPLE_BLOCKS, withoutUnfilledExamples } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: vi.fn() }))

import { evaluateFactualPhotoSelection, isFactualPhotoSlot } from '@/editor/factual-photo-guard'
import { sampleProps } from '@/editor/section-catalog'
import { buildTemplateLocalePageData } from '@/server/site-template-switch'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_CC0_DIR = path.resolve(HERE, '../public/starter-media/cc0')

describe('PR-02: All 17 sample-content blocks publish as-is without stripping', () => {
  it('covers all 17 historical WHOLE_BLOCK + StaticMap + AboutStory types', () => {
    expect(SEVENTEEN_SAMPLE_BLOCKS).toHaveLength(17)
    for (const type of SEVENTEEN_SAMPLE_BLOCKS) {
      expect(FULL_BLOCK_REGISTRY.has(type), `Missing registry block ${type}`).toBe(true)
    }
  })

  it.each(['en', 'zh-CN', 'zh-TW'] as const)('publishes all 17 blocks as-is in %s when inserted from sampleProps', (locale) => {
    const content = SEVENTEEN_SAMPLE_BLOCKS.map((type, idx) => {
      const def = FULL_BLOCK_REGISTRY.get(type)
      if (!def) throw new Error(`Missing ${type}`)
      return {
        type,
        props: { ...sampleProps(def, locale), id: `lib-${type.toLowerCase()}-${idx}`, _v: def.version ?? 1 },
      }
    })
    const page = { root: { props: { title: 'Sample Showcase' } }, content } as unknown as PageData
    const out = withoutUnfilledExamples(page, locale)
    expect(out.content.map((b) => b.type)).toEqual([...SEVENTEEN_SAMPLE_BLOCKS])
    expect(exampleMarks(page, locale).filter((m) => m.left)).toEqual([])
  })

  it.each(['en', 'zh-CN', 'zh-TW'] as const)(
    'hydrates and publishes all 17 legacy tpl-* or publishSample=true blocks in %s instead of dropping them',
    (locale) => {
      const content = SEVENTEEN_SAMPLE_BLOCKS.map((type, idx) => {
        const def = FULL_BLOCK_REGISTRY.get(type)
        if (!def) throw new Error(`Missing ${type}`)
        return {
          type,
          props: {
            ...structuredClone(def.defaults as Record<string, unknown>),
            id: `tpl-lighting-home-${idx + 1}`,
            _v: def.version ?? 1,
            publishSample: true,
          },
        }
      })
      const page = { root: { props: { title: 'Template Page' } }, content } as unknown as PageData
      const out = withoutUnfilledExamples(page, locale)
      expect(out.content).toHaveLength(17)
      expect(out.content.map((b) => b.type)).toEqual([...SEVENTEEN_SAMPLE_BLOCKS])
      for (const blk of out.content) {
        const def = FULL_BLOCK_REGISTRY.get(blk.type)
        const { id: _id, _v: _version, _variant: _look, publishSample: _ps, ...rawProps } = blk.props as Record<string, unknown>
        const parsed = def?.props.safeParse(rawProps)
        expect(parsed?.error?.issues ?? [], `Zod validation for hydrated ${blk.type} (${locale})`).toEqual([])
      }
      // Direct hydration helper produces localized Chinese copy on zh-CN and zh-TW
      if (locale !== 'en') {
        const hydrated = hydrateStarterSampleBlock('AboutStory', { id: 'tpl-about', _v: 1 }, locale)
        expect(String(hydrated.summary)).toMatch(/[\u4e00-\u9fff]/)
      }
    },
  )
})

describe('PR-02: Bundled CC0-1.0 B2B WebP starter media pack & factual photo guard compliance', () => {
  it('verifies LICENSE-MEDIA.json, SPDX CC0-1.0 declaration, RIFF/WEBP headers, and SHA-256 hashes for all 30 files', () => {
    const manifestPath = path.join(PUBLIC_CC0_DIR, 'LICENSE-MEDIA.json')
    expect(existsSync(manifestPath)).toBe(true)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      spdxLicense: string
      count: number
      assets: {
        assetId: string
        file: string
        industry: string
        role: string
        width: number
        height: number
        bytes: number
        sha256: string
        license: string
        factualSlotAllowed: boolean
      }[]
    }

    expect(manifest.spdxLicense).toBe('CC0-1.0')
    expect(manifest.count).toBe(30)
    expect(manifest.assets).toHaveLength(30)
    expect(STARTER_CC0_MEDIA).toHaveLength(30)

    const industries = new Set(manifest.assets.map((a) => a.industry))
    expect(industries.size).toBe(10)

    for (const entry of manifest.assets) {
      expect(entry.license).toBe('CC0-1.0')
      expect(entry.factualSlotAllowed).toBe(false)
      expect(entry.width).toBe(800)
      expect(entry.height).toBe(600)

      const fileBytes = readFileSync(path.join(PUBLIC_CC0_DIR, entry.file))
      expect(fileBytes.byteLength).toBe(entry.bytes)
      // Verify RIFF....WEBP binary magic bytes
      expect(fileBytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
      expect(fileBytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
      const actualSha = createHash('sha256').update(fileBytes).digest('hex')
      expect(actualSha).toBe(entry.sha256)

      const resolved = exampleDrawing(entry.assetId)
      expect(resolved?.width).toBe(800)
      expect(resolved?.height).toBe(600)
      expect(resolved?.src.startsWith('data:image/webp;base64,')).toBe(true)
    }
  })

  it('allows CC0 starter photos in non-factual slots while blocking them in factual SKU/product/factory slots', () => {
    const sample = STARTER_CC0_MEDIA[0]
    if (!sample) throw new Error('Expected CC0 starter media')
    const cc0EditorAsset = {
      assetId: sample.assetId,
      label: sample.labelEn,
      origin: 'STOCK_LICENSED' as const,
      isFactualDepiction: false,
      publicReady: true,
    }

    // Factual slot (Hero / ProductGallery / FactoryGallery) -> strictly blocked
    expect(isFactualPhotoSlot({ blockType: 'Hero', fieldName: 'media' })).toBe(true)
    const factualDecision = evaluateFactualPhotoSelection({
      factualPhotoSlot: true,
      asset: cc0EditorAsset,
      locale: 'en',
      surface: 'desktop',
    })
    expect(factualDecision.allowed).toBe(false)

    // Non-factual slot (PageHeader / GlobalTrade / ArticleList / Video poster) -> allowed
    expect(isFactualPhotoSlot({ blockType: 'PageHeader', fieldName: 'image' })).toBe(false)
    const decorativeDecision = evaluateFactualPhotoSelection({
      factualPhotoSlot: false,
      asset: cc0EditorAsset,
      locale: 'en',
      surface: 'desktop',
    })
    expect(decorativeDecision.allowed).toBe(true)
  })

  it('compiles CC0 WebP starter scenes cleanly into static storefront HTML and template starter pages', () => {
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
    const headerBlock = pageData.content.find((b) => b.type === 'PageHeader')
    expect(headerBlock).toBeDefined()
    if (headerBlock) {
      ;(headerBlock.props as Record<string, unknown>).image = starterCc0PictureForIndustry('machinery', 'studio', 'en')
    }

    const demo = buildDemoCompileInput()
    const renderer = createStaticSiteRenderer()
    const artifact = renderer.compileStaticSiteRelease({
      ...demo,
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
    expect(artifact.files['index.html']?.content).toContain('data:image/webp;base64,')
  })
})

import type { AuditEntry, AuditSink, FactRecord, SiteLocale, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import type { RenderAssetMeta } from '@platform/renderer'
import type { PageData, SiteSettings } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorAssetDescriptor, type EditorEngineDeps, type InquiryFormSettings, type VisualEditorEngine } from '../src/index.ts'

const TENANT_1 = '10000000-0000-4000-8000-000000000001'
const TENANT_2 = '10000000-0000-4000-8000-000000000002'

const PAGE_HOME_ID = '20000000-0000-4000-8000-000000000001'
const PAGE_CONTACT_ID = '20000000-0000-4000-8000-000000000002'
const PAGE_PRIVACY_ID = '20000000-0000-4000-8000-000000000003'
const PAGE_TERMS_ID = '20000000-0000-4000-8000-000000000004'
const PAGE_NOT_FOUND_ID = '20000000-0000-4000-8000-000000000005'
const PAGE_ABOUT_ID = '20000000-0000-4000-8000-000000000006'

const FACT_LUMENS_ID = '30000000-0000-4000-8000-000000000001'
const ASSET_REAL_ID = '40000000-0000-4000-8000-000000000001'
const ASSET_AI_ID = '40000000-0000-4000-8000-000000000002'

function makeCtx(overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    tenantId: TENANT_1,
    userId: 'user-owner-1',
    membershipId: 'mem-owner-1',
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'zh-CN',
    timeZone: 'Asia/Shanghai',
    requestId: 'req-001',
    ip: '203.0.113.10',
    country: 'SG',
    ...overrides,
  }
}

function makeSiteSettings(overrides: Partial<SiteSettings> = {}): SiteSettings {
  return {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: {
      logo: null,
      nav: [],
      languageSwitcher: true,
      inquiryButton: {
        enabled: true,
        label: { en: 'Contact Us', 'zh-CN': '联系我们' },
      },
    },
    footer: {
      columns: [],
      legal: {
        privacyPageId: PAGE_PRIVACY_ID,
        termsPageId: PAGE_TERMS_ID,
      },
      copyright: { en: 'Copyright BrightLum Ltd.', 'zh-CN': '版权所有 明光照明' },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@brightlum.example',
    },
    seo: {
      titleTemplate: { en: '%s | BrightLum', 'zh-CN': '%s | 明光照明' },
      defaultDescription: { en: 'Industrial LED manufacturer', 'zh-CN': '工业 LED 照明制造商' },
    },
    analytics: {},
    ...overrides,
  }
}

function makeHomePageData(title = 'BrightLum Home'): PageData {
  return {
    root: {
      props: {
        title,
        description: 'Commercial and industrial lighting systems.',
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-main',
          headline: 'Industrial LED High Bay',
          subheadline: 'Engineered for factories and warehouses',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'RichText',
        props: {
          id: 'intro-text',
          content: {
            blocks: [
              { type: 'h', level: 2, children: [{ text: 'Manufacturing Capabilities' }] },
              { type: 'p', children: [{ text: 'Direct factory supply with strict quality inspection.' }] },
            ],
          },
          width: 'normal',
        },
      },
      {
        type: 'Image',
        props: {
          id: 'factory-photo',
          image: { assetId: ASSET_REAL_ID, alt: 'Production line overview' },
          aspect: '16:9',
        },
      },
    ],
  }
}

function makeSimplePageData(title: string, blockId = 'rt-simple'): PageData {
  return {
    root: {
      props: {
        title,
      },
    },
    content: [
      {
        type: 'RichText',
        props: {
          id: blockId,
          content: {
            blocks: [{ type: 'p', children: [{ text: `${title} content.` }] }],
          },
          width: 'normal',
        },
      },
    ],
  }
}

function makeAsset(overrides: Partial<EditorAssetDescriptor> = {}): EditorAssetDescriptor {
  return {
    assetId: ASSET_REAL_ID,
    origin: 'MERCHANT_UPLOAD',
    publicPath: '/assets/factory-real.jpg',
    width: 1200,
    height: 800,
    altText: 'Real product photograph in warehouse',
    contentSha256: 'a'.repeat(64),
    ...overrides,
  }
}

function createHarness(initialIso = '2026-11-28T06:00:00.000Z') {
  let currentMs = Date.parse(initialIso)
  const auditEntries: AuditEntry[] = []
  const meterCalls: Array<{
    readonly tenantId: string
    readonly userId: string
    readonly tokens: number
    readonly costMicros: number
  }> = []

  const audit: AuditSink = {
    async record(entry) {
      auditEntries.push(entry)
    },
  }

  const deps: EditorEngineDeps = {
    audit,
    now: () => new Date(currentMs),
    lockTtlMs: 30_000,
    previewSecret: 'test-preview-key',
    onMeterAiUsage: (usage) => {
      meterCalls.push(usage)
    },
  }

  const engine: VisualEditorEngine = createVisualEditorEngine(deps)

  const advanceMs = (ms: number) => {
    currentMs += ms
  }

  const seedRequiredSitePages = (ctx: TenantContext) => {
    engine.seedSiteSettings(ctx, makeSiteSettings())
    engine.createPage(ctx, {
      pageId: PAGE_HOME_ID,
      pageType: 'HOME',
      route: '/',
      sourceMode: 'TEMPLATE',
      initialData: makeHomePageData('BrightLum Industrial Lighting'),
      locale: 'en',
      requiredBlockIds: ['hero-main'],
      factBindings: [{ blockId: 'hero-main', propKey: 'subheadline', factId: FACT_LUMENS_ID }],
    })
    engine.createPage(ctx, {
      pageId: PAGE_CONTACT_ID,
      pageType: 'CONTACT',
      route: '/contact',
      sourceMode: 'TEMPLATE',
      initialData: makeSimplePageData('Contact Us', 'rt-contact'),
      locale: 'en',
    })
    engine.createPage(ctx, {
      pageId: PAGE_PRIVACY_ID,
      pageType: 'PRIVACY',
      route: '/privacy',
      sourceMode: 'TEMPLATE',
      initialData: makeSimplePageData('Privacy Policy', 'rt-privacy'),
      locale: 'en',
    })
    engine.createPage(ctx, {
      pageId: PAGE_TERMS_ID,
      pageType: 'TERMS',
      route: '/terms',
      sourceMode: 'TEMPLATE',
      initialData: makeSimplePageData('Terms of Use', 'rt-terms'),
      locale: 'en',
    })
    engine.createPage(ctx, {
      pageId: PAGE_NOT_FOUND_ID,
      pageType: 'NOT_FOUND',
      route: '/404',
      sourceMode: 'TEMPLATE',
      initialData: makeSimplePageData('Page Not Found', 'rt-not-found'),
      locale: 'en',
    })
  }

  return {
    engine,
    auditEntries,
    meterCalls,
    advanceMs,
    seedRequiredSitePages,
  }
}

function expectAppError(fn: () => unknown, expectedCode?: AppError['code']): AppError {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    if (expectedCode) {
      expect(appErr.code).toBe(expectedCode)
    }
    return appErr
  }
  throw new Error('Expected function to throw AppError, but it succeeded')
}

describe('C3 Visual Editor Engine (PKG-22 TDD Acceptance Suite)', () => {
  it('C3-01: 桌面模式允许拖拽重排与插入新区块 (DESKTOP allows REORDER_BLOCK_DRAG and INSERT_BLOCK)', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const afterInsert = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'INSERT_BLOCK',
        locale: 'en',
        index: 1,
        block: {
          type: 'Spacer',
          props: { id: 'spacer-mid', size: 'md', divider: false },
        },
      },
    })
    const idsAfterInsert = afterInsert.locales.en?.content.map((b) => b.props.id)
    expect(idsAfterInsert).toEqual(['hero-main', 'spacer-mid', 'intro-text', 'factory-photo'])

    const afterDrag = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'REORDER_BLOCK_DRAG',
        locale: 'en',
        fromIndex: 3,
        toIndex: 1,
      },
    })
    const idsAfterDrag = afterDrag.locales.en?.content.map((b) => b.props.id)
    expect(idsAfterDrag).toEqual(['hero-main', 'factory-photo', 'spacer-mid', 'intro-text'])
  })

  it('C3-02: 手机简易模式允许上下移/隐藏/改文字/选图，并拒绝自由拖拽与插入区块', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const moved = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'MOBILE_SIMPLIFIED',
      command: { kind: 'MOVE_BLOCK_STEP', locale: 'en', blockId: 'factory-photo', direction: 'UP' },
    })
    expect(moved.locales.en?.content.map((b) => b.props.id)).toEqual(['hero-main', 'factory-photo', 'intro-text'])

    const hidden = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'MOBILE_SIMPLIFIED',
      command: { kind: 'TOGGLE_BLOCK_HIDDEN', locale: 'en', blockId: 'intro-text', hidden: true },
    })
    const hiddenBlock = hidden.locales.en?.content.find((b) => b.props.id === 'intro-text')
    expect((hiddenBlock?.props as Record<string, unknown> | undefined)?.hidden).toBe(true)

    const edited = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'MOBILE_SIMPLIFIED',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'headline',
        nextValue: 'High-Efficiency Industrial Lighting',
      },
    })
    expect((edited.locales.en?.content[0]?.props as Record<string, unknown> | undefined)?.headline).toBe('High-Efficiency Industrial Lighting')

    const withAsset = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'MOBILE_SIMPLIFIED',
      command: {
        kind: 'SELECT_ASSET_FOR_SLOT',
        locale: 'en',
        blockId: 'factory-photo',
        propKey: 'image',
        slotKind: 'REAL_PRODUCT_PHOTO',
        asset: makeAsset(),
      },
    })
    expect((withAsset.locales.en?.content.find((b) => b.props.id === 'factory-photo')?.props as Record<string, unknown> | undefined)?.image).toBeTruthy()

    expectAppError(() =>
      engine.applyCommand(ctx, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'MOBILE_SIMPLIFIED',
        command: { kind: 'REORDER_BLOCK_DRAG', locale: 'en', fromIndex: 0, toIndex: 2 },
      }),
    )

    expectAppError(() =>
      engine.applyCommand(ctx, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'MOBILE_SIMPLIFIED',
        command: {
          kind: 'INSERT_BLOCK',
          locale: 'en',
          index: 0,
          block: { type: 'Spacer', props: { id: 'spacer-mobile', size: 'sm', divider: false } },
        },
      }),
    )
  })

  it('C3-03: 绑定 factBindings 的字段禁止直接改值，未确认解绑拒绝，确认解绑后扫描违规声明', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    expectAppError(() =>
      engine.applyCommand(ctx, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'DESKTOP',
        command: {
          kind: 'UPDATE_TEXT_FIELD',
          locale: 'en',
          blockId: 'hero-main',
          propKey: 'subheadline',
          nextValue: 'Manual override without unbinding',
        },
      }),
    )

    expectAppError(() =>
      engine.unbindFactField(ctx, {
        pageId: PAGE_HOME_ID,
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'subheadline',
        confirmUnbind: false,
        fallbackPlainText: 'FDA approved with 99.99% sterilization',
      }),
    )

    const result = engine.unbindFactField(ctx, {
      pageId: PAGE_HOME_ID,
      locale: 'en',
      blockId: 'hero-main',
      propKey: 'subheadline',
      confirmUnbind: true,
      fallbackPlainText: 'FDA approved with 99.99% sterilization',
      industry: 'small_appliance',
    })

    expect(result.page.factBindings.some((b) => b.blockId === 'hero-main' && b.propKey === 'subheadline')).toBe(false)
    expect(result.claimViolations.length).toBeGreaterThan(0)
    const matchedText = result.claimViolations.map((v) => v.matched.toLowerCase()).join(' | ')
    expect(matchedText).toContain('fda')
    expect(matchedText).toMatch(/99\.99%|sterilization/)
  })

  it('C3-04: AI_GENERATED 图片严禁选入 REAL_PRODUCT_PHOTO，允许选入 DECORATIVE_BANNER', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const aiAsset = makeAsset({
      assetId: ASSET_AI_ID,
      origin: 'AI_GENERATED',
      publicPath: '/assets/ai-concept.png',
      altText: 'AI concept render',
    })

    expectAppError(() =>
      engine.applyCommand(ctx, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'DESKTOP',
        command: {
          kind: 'SELECT_ASSET_FOR_SLOT',
          locale: 'en',
          blockId: 'factory-photo',
          propKey: 'image',
          slotKind: 'REAL_PRODUCT_PHOTO',
          asset: aiAsset,
        },
      }),
    )

    const updated = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'SELECT_ASSET_FOR_SLOT',
        locale: 'en',
        blockId: 'factory-photo',
        propKey: 'image',
        slotKind: 'DECORATIVE_BANNER',
        asset: aiAsset,
      },
    })
    const imgBlock = updated.locales.en?.content.find((b) => b.props.id === 'factory-photo')
    expect((imgBlock?.props as { image?: { assetId?: string } } | undefined)?.image?.assetId).toBe(ASSET_AI_ID)
  })

  it('C3-05: 必需区块锁禁止删除和复制，且 SALES 与 VIEWER 角色调用写接口抛 forbidden', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ownerCtx = makeCtx()
    seedRequiredSitePages(ownerCtx)

    expectAppError(() =>
      engine.applyCommand(ownerCtx, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'DESKTOP',
        command: { kind: 'DELETE_BLOCK', locale: 'en', blockId: 'hero-main' },
      }),
    )

    expectAppError(() =>
      engine.applyCommand(ownerCtx, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'DESKTOP',
        command: { kind: 'DUPLICATE_BLOCK', locale: 'en', blockId: 'hero-main', newBlockId: 'hero-copy' },
      }),
    )

    const salesCtx = makeCtx({ userId: 'user-sales', membershipId: 'mem-sales', role: 'SALES' })
    const viewerCtx = makeCtx({ userId: 'user-viewer', membershipId: 'mem-viewer', role: 'VIEWER' })

    expectAppError(
      () =>
        engine.applyCommand(salesCtx, {
          pageId: PAGE_HOME_ID,
          viewportMode: 'DESKTOP',
          command: {
            kind: 'UPDATE_TEXT_FIELD',
            locale: 'en',
            blockId: 'hero-main',
            propKey: 'headline',
            nextValue: 'Sales attempt',
          },
        }),
      'forbidden',
    )

    expectAppError(
      () =>
        engine.createPage(viewerCtx, {
          pageType: 'CUSTOM',
          route: '/viewer-draft',
          sourceMode: 'BLANK',
          initialData: makeSimplePageData('Viewer Draft'),
        }),
      'forbidden',
    )
    expectAppError(
      () =>
        engine.updateGlobalThemeOverrides(salesCtx, {
          color: { primary: '#1d4ed8' },
        }),
      'forbidden',
    )
  })

  it('C3-06: 自动保存匹配版本号递增 draftVersion，且 <=2000ms 断网重连保留全部增量编辑', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const initial = engine.getPage(ctx, PAGE_HOME_ID)
    const pendingData = makeHomePageData('BrightLum Reconnected Title')

    const res = engine.autosaveDraft(ctx, {
      pageId: PAGE_HOME_ID,
      expectedVersion: initial.draftVersion,
      locale: 'en',
      pendingData,
      offlineElapsedMs: 1850,
    })

    expect(res.saved).toBe(true)
    if (res.saved) {
      expect(res.page.draftVersion).toBe(initial.draftVersion + 1)
      expect(res.page.locales.en?.root.props.title).toBe('BrightLum Reconnected Title')
    }
  })

  it('C3-06: 自动保存 expectedVersion 落后时绝不静默覆盖，返回冲突信息与差异摘要', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const v1 = engine.getPage(ctx, PAGE_HOME_ID)
    const afterCmd = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'headline',
        nextValue: 'Server Version Headline',
      },
    })

    const conflictResult = engine.autosaveDraft(ctx, {
      pageId: PAGE_HOME_ID,
      expectedVersion: v1.draftVersion,
      locale: 'en',
      pendingData: makeHomePageData('Stale Client Overwrite Attempt'),
    })

    expect(conflictResult.saved).toBe(false)
    if (!conflictResult.saved) {
      expect(conflictResult.conflict).toBe(true)
      expect(conflictResult.serverVersion).toBe(afterCmd.draftVersion)
      expect(conflictResult.diff.humanReadableZh.trim().length).toBeGreaterThan(0)
      expect(conflictResult.diff.humanReadableEn.trim().length).toBeGreaterThan(0)
    }

    const latest = engine.getPage(ctx, PAGE_HOME_ID)
    expect(latest.draftVersion).toBe(afterCmd.draftVersion)
    expect((latest.locales.en?.content[0]?.props as Record<string, unknown> | undefined)?.headline).toBe('Server Version Headline')
  })

  it('C3-07: 页面排他编辑锁在未过期时互斥并暴露编辑者姓名，释放或过期后其他人可获锁', () => {
    const { engine, seedRequiredSitePages, advanceMs } = createHarness()
    const ctxA = makeCtx({ userId: 'user-a', membershipId: 'mem-a', role: 'OWNER' })
    const ctxB = makeCtx({ userId: 'user-b', membershipId: 'mem-b', role: 'EDITOR' })
    seedRequiredSitePages(ctxA)

    const lockA = engine.acquirePageLock(ctxA, { pageId: PAGE_HOME_ID, displayName: 'Alice Chen' })
    expect(lockA.granted).toBe(true)
    expect(lockA.readOnly).toBe(false)

    const lockB = engine.acquirePageLock(ctxB, { pageId: PAGE_HOME_ID, displayName: 'Bob Lin' })
    expect(lockB.granted).toBe(false)
    expect(lockB.readOnly).toBe(true)
    if (!lockB.granted) {
      expect(lockB.activeLock.lockedByUserId).toBe('user-a')
      expect(lockB.activeLock.lockedByDisplayName).toBe('Alice Chen')
    }

    expectAppError(() =>
      engine.applyCommand(ctxB, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'DESKTOP',
        command: {
          kind: 'UPDATE_TEXT_FIELD',
          locale: 'en',
          blockId: 'hero-main',
          propKey: 'headline',
          nextValue: 'Unauthorized concurrent edit',
        },
      }),
    )

    engine.releasePageLock(ctxA, PAGE_HOME_ID)
    const lockBAfterRelease = engine.acquirePageLock(ctxB, { pageId: PAGE_HOME_ID, displayName: 'Bob Lin' })
    expect(lockBAfterRelease.granted).toBe(true)
    expect(lockBAfterRelease.readOnly).toBe(false)

    // 锁过期后，用户 A 无需显式释放即可重新接管
    advanceMs(31_000)
    const lockAAfterExpiry = engine.acquirePageLock(ctxA, { pageId: PAGE_HOME_ID, displayName: 'Alice Chen' })
    expect(lockAAfterExpiry.granted).toBe(true)
    expect(lockAAfterExpiry.readOnly).toBe(false)
  })

  it('C3-07: 跨租户隔离 — 租户 2 无法读取、加锁或编辑租户 1 的页面', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const tenant1Ctx = makeCtx({ tenantId: TENANT_1, userId: 'u-t1' })
    const tenant2Ctx = makeCtx({ tenantId: TENANT_2, userId: 'u-t2', membershipId: 'mem-t2' })
    seedRequiredSitePages(tenant1Ctx)

    expectAppError(() => engine.getPage(tenant2Ctx, PAGE_HOME_ID))
    expectAppError(() => engine.acquirePageLock(tenant2Ctx, { pageId: PAGE_HOME_ID, displayName: 'Intruder' }))
    expectAppError(() =>
      engine.applyCommand(tenant2Ctx, {
        pageId: PAGE_HOME_ID,
        viewportMode: 'DESKTOP',
        command: {
          kind: 'UPDATE_TEXT_FIELD',
          locale: 'en',
          blockId: 'hero-main',
          propKey: 'headline',
          nextValue: 'Cross-tenant edit',
        },
      }),
    )
    expectAppError(() => engine.listVersions(tenant2Ctx, PAGE_HOME_ID))
  })

  it('C3-08: 支持 undo / redo、listVersions 历史记录与 restoreVersion 恢复历史版本', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const v1 = engine.getPage(ctx, PAGE_HOME_ID)
    const v2 = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'headline',
        nextValue: 'Headline Step Two',
      },
    })
    const v3 = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'headline',
        nextValue: 'Headline Step Three',
      },
    })

    const undone = engine.undo(ctx, PAGE_HOME_ID)
    expect((undone.locales.en?.content[0]?.props as Record<string, unknown> | undefined)?.headline).toBe('Headline Step Two')

    const redone = engine.redo(ctx, PAGE_HOME_ID)
    expect((redone.locales.en?.content[0]?.props as Record<string, unknown> | undefined)?.headline).toBe('Headline Step Three')

    const versions = engine.listVersions(ctx, PAGE_HOME_ID)
    expect(versions.length).toBeGreaterThanOrEqual(3)
    expect(versions.some((v) => v.version === v1.draftVersion)).toBe(true)
    expect(versions.some((v) => v.version === v2.draftVersion)).toBe(true)
    expect(versions.some((v) => v.version === v3.draftVersion)).toBe(true)

    const restored = engine.restoreVersion(ctx, PAGE_HOME_ID, v1.draftVersion)
    expect((restored.locales.en?.content[0]?.props as Record<string, unknown> | undefined)?.headline).toBe('Industrial LED High Bay')
  })

  it('C3-08: diffVersions 返回新增/修改/删除区块清单及非空中英文人话差异摘要', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const vStart = engine.getPage(ctx, PAGE_HOME_ID).draftVersion

    engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'INSERT_BLOCK',
        locale: 'en',
        index: 1,
        block: { type: 'Spacer', props: { id: 'added-spacer', size: 'lg', divider: true } },
      },
    })
    engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'headline',
        nextValue: 'Updated High Bay Series',
      },
    })
    const finalPage = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: { kind: 'DELETE_BLOCK', locale: 'en', blockId: 'factory-photo' },
    })

    const diff = engine.diffVersions(ctx, PAGE_HOME_ID, vStart, finalPage.draftVersion, 'en')
    expect(diff.fromVersion).toBe(vStart)
    expect(diff.toVersion).toBe(finalPage.draftVersion)
    expect(diff.addedBlockIds).toContain('added-spacer')
    expect(diff.modifiedBlockIds).toContain('hero-main')
    expect(diff.removedBlockIds).toContain('factory-photo')
    expect(diff.humanReadableZh.trim().length).toBeGreaterThan(0)
    expect(diff.humanReadableEn.trim().length).toBeGreaterThan(0)
  })

  it('C3-09: 生成 7 天有效预览链接并经 @platform/renderer 编译产出包含页面标题的 HTML', () => {
    const { engine, seedRequiredSitePages } = createHarness('2026-11-28T00:00:00.000Z')
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const grant = engine.createPreviewLink(ctx)
    expect(grant.tenantId).toBe(TENANT_1)
    expect(grant.token.length).toBeGreaterThan(10)
    const ttlMs = Date.parse(grant.expiresAtIso) - Date.parse('2026-11-28T00:00:00.000Z')
    expect(ttlMs).toBe(7 * 24 * 60 * 60 * 1000)

    const assets = new Map<string, RenderAssetMeta>([
      [
        ASSET_REAL_ID,
        {
          id: ASSET_REAL_ID,
          publicPath: '/assets/factory-real.jpg',
          width: 1200,
          height: 800,
          altText: 'Production line overview',
          contentSha256: 'a'.repeat(64),
        },
      ],
    ])
    const confirmedFacts = new Map<string, FactRecord>([
      [
        FACT_LUMENS_ID,
        {
          id: FACT_LUMENS_ID,
          subjectType: 'PRODUCT',
          subjectId: null,
          attributeKey: 'luminous_flux',
          value: { t: 'number', n: 24000, unit: 'lm' },
          status: 'CONFIRMED',
          riskLevel: 'LOW',
          validUntil: null,
        },
      ],
    ])

    const artifact = engine.renderPreviewByToken({
      token: grant.token,
      industry: 'lighting',
      confirmedFacts,
      assets,
    })

    const homeHtml = artifact.files['index.html']?.content ?? ''
    expect(homeHtml).toContain('BrightLum Industrial Lighting')
    expect(artifact.hashedCssPath.endsWith('.css')).toBe(true)
  })

  it('C3-09: 预览链接超过 7 天有效期后拒绝渲染', () => {
    const { engine, seedRequiredSitePages, advanceMs } = createHarness('2026-11-28T00:00:00.000Z')
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const grant = engine.createPreviewLink(ctx, 7)
    advanceMs(7 * 24 * 60 * 60 * 1000 + 1000)

    expectAppError(() =>
      engine.renderPreviewByToken({
        token: grant.token,
        industry: 'lighting',
      }),
    )
  })

  it('C3-09 & R-112: revokeAllPreviewLinks 递增 previewEpoch 并立即作废既有预览令牌', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const oldGrant = engine.createPreviewLink(ctx)
    const { nextPreviewEpoch } = engine.revokeAllPreviewLinks(ctx)
    expect(nextPreviewEpoch).toBeGreaterThan(oldGrant.previewEpoch)

    expectAppError(() =>
      engine.renderPreviewByToken({
        token: oldGrant.token,
        industry: 'lighting',
      }),
    )

    const newGrant = engine.createPreviewLink(ctx)
    expect(newGrant.previewEpoch).toBe(nextPreviewEpoch)
    const assets = new Map<string, RenderAssetMeta>([
      [
        ASSET_REAL_ID,
        {
          id: ASSET_REAL_ID,
          publicPath: '/assets/factory-real.jpg',
          width: 1200,
          height: 800,
          altText: 'Production line overview',
          contentSha256: 'a'.repeat(64),
        },
      ],
    ])
    const rendered = engine.renderPreviewByToken({ token: newGrant.token, industry: 'lighting', assets })
    expect(rendered.files['index.html']?.content).toContain('BrightLum Industrial Lighting')
  })

  it('C3-10: 支持 TEMPLATE/BLANK/AI_GENERATED 创建、复制、设草稿及改路由自动生成 301 重定向', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const aboutPage = engine.createPage(ctx, {
      pageId: PAGE_ABOUT_ID,
      pageType: 'ABOUT',
      route: '/about',
      sourceMode: 'AI_GENERATED',
      initialData: makeSimplePageData('About BrightLum', 'rt-about'),
    })
    expect(aboutPage.status).toBe('DRAFT')
    expect(aboutPage.hasEverPublished).toBe(false)

    const copied = engine.duplicatePage(ctx, PAGE_ABOUT_ID, '/about-copy')
    expect(copied.route).toBe('/about-copy')
    expect(copied.pageId).not.toBe(PAGE_ABOUT_ID)

    const renamed = engine.renamePageRoute(ctx, PAGE_ABOUT_ID, '/company')
    expect(renamed.page.route).toBe('/company')
    expect(renamed.redirectRule).toMatchObject({
      fromRoute: '/about',
      toRoute: '/company',
      statusCode: 301,
    })

    const redirects = engine.listRedirects(ctx)
    expect(redirects.some((r) => r.fromRoute === '/about' && r.toRoute === '/company' && r.statusCode === 301)).toBe(true)

    const drafted = engine.setPageToDraft(ctx, PAGE_ABOUT_ID)
    expect(drafted.status).toBe('DRAFT')
  })

  it('C3-10 & R-111: 已发布过的页面（即使退回草稿）物理删除抛错拒绝，纯草稿页面可删除', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const pureDraft = engine.createPage(ctx, {
      pageType: 'CUSTOM',
      route: '/promo-draft',
      sourceMode: 'BLANK',
      initialData: makeSimplePageData('Promo Draft', 'rt-promo'),
    })
    engine.deleteDraftPage(ctx, pureDraft.pageId)
    expectAppError(() => engine.getPage(ctx, pureDraft.pageId))

    const about = engine.createPage(ctx, {
      pageId: PAGE_ABOUT_ID,
      pageType: 'ABOUT',
      route: '/about',
      sourceMode: 'TEMPLATE',
      initialData: makeSimplePageData('About Us', 'rt-about-pub'),
    })
    const published = engine.markPagePublished(ctx, about.pageId)
    expect(published.status).toBe('PUBLISHED')
    expect(published.hasEverPublished).toBe(true)

    expectAppError(() => engine.deleteDraftPage(ctx, about.pageId))

    const backToDraft = engine.setPageToDraft(ctx, about.pageId)
    expect(backToDraft.status).toBe('DRAFT')
    expect(backToDraft.hasEverPublished).toBe(true)
    expectAppError(() => engine.deleteDraftPage(ctx, about.pageId))
  })

  it('C3-11: 更新全局主题变量并反映在站点配置与实时预览 CSS 中', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const updatedSettings = engine.updateGlobalThemeOverrides(ctx, {
      color: { primary: '#1e3a8a', accent: '#9a3412' },
      font: { heading: 'manrope', body: 'inter' },
    })
    expect(updatedSettings.theme.overrides?.color?.primary).toBe('#1e3a8a')
    expect(engine.getSiteSettings(ctx).theme.overrides?.font?.heading).toBe('manrope')

    const grant = engine.createPreviewLink(ctx)
    const assets = new Map<string, RenderAssetMeta>([
      [
        ASSET_REAL_ID,
        {
          id: ASSET_REAL_ID,
          publicPath: '/assets/factory-real.jpg',
          width: 1200,
          height: 800,
          altText: 'Production line overview',
          contentSha256: 'a'.repeat(64),
        },
      ],
    ])
    const artifact = engine.renderPreviewByToken({ token: grant.token, industry: 'lighting', assets })
    const css = artifact.files[artifact.hashedCssPath]?.content ?? ''
    expect(css.toLowerCase()).toContain('#1e3a8a')
  })

  it('C3-12: 询价表单配置与读取（字段列表、必填项与中英文提交提示）', () => {
    const { engine } = createHarness()
    const ctx = makeCtx()

    const formConfig: InquiryFormSettings = {
      fields: [
        { key: 'name', labelZh: '姓名', labelEn: 'Full Name', required: true },
        { key: 'email', labelZh: '邮箱', labelEn: 'Work Email', required: true },
        { key: 'company', labelZh: '公司名称', labelEn: 'Company', required: false },
        { key: 'quantity', labelZh: '采购数量', labelEn: 'Order Quantity', required: true },
      ],
      postSubmitMessageZh: '感谢您的询盘，我们将在 1 个工作日内回复。',
      postSubmitMessageEn: 'Thank you for your inquiry. Our engineer will reply within 1 business day.',
    }

    const saved = engine.configureInquiryForm(ctx, formConfig)
    expect(saved.fields).toHaveLength(4)
    expect(saved.fields[3]?.required).toBe(true)

    const loaded = engine.getInquiryFormSettings(ctx)
    expect(loaded).toEqual(formConfig)
  })

  it('C3-13: 实时诊断检出缺 alt、标题 h1->h3 跳级、对比度不足 <4.5 与声明扫描命中', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const lintTarget = engine.createPage(ctx, {
      pageType: 'CUSTOM',
      route: '/lint-check',
      sourceMode: 'BLANK',
      initialData: {
        root: { props: { title: 'Lint Check Page' } },
        content: [
          {
            type: 'Hero',
            props: {
              id: 'lint-hero',
              headline: 'FDA approved cleanroom luminaire with 99.99% sterilization',
              media: { kind: 'none' },
              align: 'start',
            },
          },
          {
            type: 'RichText',
            props: {
              id: 'lint-rt',
              content: {
                blocks: [
                  { type: 'h', level: 3, children: [{ text: 'Skipped Level Two Heading' }] },
                  { type: 'p', children: [{ text: 'Body paragraph.' }] },
                ],
              },
              width: 'normal',
            },
          },
          {
            type: 'Image',
            props: {
              id: 'lint-img-no-alt',
              image: { assetId: ASSET_REAL_ID, alt: '' },
              aspect: '4:3',
            },
          },
        ],
      },
    })

    const diagnostics = engine.lintPageRealtime(ctx, {
      pageId: lintTarget.pageId,
      locale: 'en',
      foregroundHex: '#999999',
      backgroundHex: '#ffffff',
      industry: 'lighting',
    })

    const codes = new Set(diagnostics.map((d) => d.code))
    expect(codes.has('MISSING_ALT_TEXT')).toBe(true)
    expect(codes.has('HEADING_LEVEL_SKIPPED')).toBe(true)
    expect(codes.has('INSUFFICIENT_CONTRAST')).toBe(true)
    expect(codes.has('CLAIM_SCAN_HIT')).toBe(true)
    for (const d of diagnostics) {
      expect(d.messageZh.trim().length).toBeGreaterThan(0)
      expect(d.messageEn.trim().length).toBeGreaterThan(0)
    }
  })

  it('C3-14: 行内 AI 先输出预览提案且不改原稿，触发计量回调，确认后才写入页面', () => {
    const { engine, seedRequiredSitePages, meterCalls } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const proposal = engine.proposeInlineAiEdit(ctx, {
      pageId: PAGE_HOME_ID,
      locale: 'en',
      blockId: 'hero-main',
      propKey: 'headline',
      action: 'SHORTEN',
    })

    expect(proposal.applied).toBe(false)
    expect(proposal.originalText).toBe('Industrial LED High Bay')
    expect(proposal.proposedText.trim().length).toBeGreaterThan(0)
    expect(proposal.meteredTokens).toBeGreaterThan(0)
    expect(proposal.meteredCostMicros).toBeGreaterThan(0)
    expect(meterCalls).toHaveLength(1)
    expect(meterCalls[0]).toMatchObject({
      tenantId: TENANT_1,
      userId: ctx.userId,
      tokens: proposal.meteredTokens,
      costMicros: proposal.meteredCostMicros,
    })

    const beforeConfirm = engine.getPage(ctx, PAGE_HOME_ID)
    expect((beforeConfirm.locales.en?.content[0]?.props as Record<string, unknown> | undefined)?.headline).toBe('Industrial LED High Bay')

    const afterConfirm = engine.applyInlineAiProposal(ctx, proposal.proposalId)
    expect((afterConfirm.locales.en?.content[0]?.props as Record<string, unknown> | undefined)?.headline).toBe(proposal.proposedText)
  })

  it('C3-15: 多语言编辑 — 修改源语言(defaultLocale)后自动将其他已存在译文语言标入 staleLocales', () => {
    const { engine, seedRequiredSitePages } = createHarness()
    const ctx = makeCtx()
    seedRequiredSitePages(ctx)

    const zhData = makeHomePageData('明光工业照明首页')
    const withZh = engine.autosaveDraft(ctx, {
      pageId: PAGE_HOME_ID,
      expectedVersion: engine.getPage(ctx, PAGE_HOME_ID).draftVersion,
      locale: 'zh-CN',
      pendingData: zhData,
    })
    expect(withZh.saved).toBe(true)

    const esData: PageData = makeHomePageData('Inicio BrightLum' as string)
    const expectedAfterZh = engine.getPage(ctx, PAGE_HOME_ID).draftVersion
    const withEs = engine.autosaveDraft(ctx, {
      pageId: PAGE_HOME_ID,
      expectedVersion: expectedAfterZh,
      locale: 'es' satisfies SiteLocale,
      pendingData: esData,
    })
    expect(withEs.saved).toBe(true)

    const afterSourceEdit = engine.applyCommand(ctx, {
      pageId: PAGE_HOME_ID,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'headline',
        nextValue: 'Updated Source English Headline',
      },
    })

    expect(afterSourceEdit.staleLocales).toContain('zh-CN')
    expect(afterSourceEdit.staleLocales).toContain('es')
    expect(afterSourceEdit.staleLocales).not.toContain('en')
  })
})

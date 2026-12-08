// FU-EDITOR-PREVIEW-KEY 独立验收测试（非实现方编写，锁定于 .eng/test-locks/locks-fu-editor-preview-key-tests.json）
// 规格：docs/engineering/fu-editor-preview-key-spec.md
import { createHmac } from 'node:crypto'
import type { AuditSink, SiteLocale, TenantContext } from '@platform/core'
import { AppError } from '@platform/core'
import type { PageData, SiteSettings } from '@platform/sitespec'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorEngineDeps, type VisualEditorEngine } from '../src/index.ts'

// 公开默认键用 join 拼接，避免密钥扫描误报
const PUBLIC_DEFAULT_KEY = ['default', 'editor', 'preview', 'hmac', 'key'].join('-')
const LOCAL_DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const LOCAL_EDITOR_SEED = ['local', 'editor', 'preview', 'seed'].join('-')
const STRONG_SECRET = ['staging', 'editor', 'preview', 'k9Q2xV7mT4pL8wZ3'].join('-')

const TENANT_1 = '10000000-0000-4000-8000-000000000001'
const TENANT_2 = '10000000-0000-4000-8000-000000000002'
const PAGE_HOME_ID = '20000000-0000-4000-8000-0000000000a1'
const PAGE_CONTACT_ID = '20000000-0000-4000-8000-0000000000a2'
const PAGE_PRIVACY_ID = '20000000-0000-4000-8000-0000000000a3'
const PAGE_TERMS_ID = '20000000-0000-4000-8000-0000000000a4'
const PAGE_NOT_FOUND_ID = '20000000-0000-4000-8000-0000000000a5'

const ENV_KEYS = ['APP_PROFILE', 'NODE_ENV', 'ADAPTER_MODE', 'PLATFORM_SIGNING_SECRET'] as const
const ENV_AT_LOAD: Record<string, string | undefined> = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

function restoreEnv(snapshot: Record<string, string | undefined>): void {
  for (const k of ENV_KEYS) {
    const v = snapshot[k]
    if (v === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = v
    }
  }
}

function setProfile(profile: 'local' | 'staging' | 'production'): void {
  process.env.APP_PROFILE = profile
  process.env.NODE_ENV = profile === 'local' ? 'development' : 'production'
  delete process.env.PLATFORM_SIGNING_SECRET
}

function makeCtx(tenantId = TENANT_1): TenantContext {
  return {
    tenantId,
    userId: `user-owner-${tenantId.slice(-1)}`,
    membershipId: `mem-owner-${tenantId.slice(-1)}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T1',
    locale: 'zh-CN',
    timeZone: 'Asia/Shanghai',
    requestId: 'req-preview-key',
    ip: '203.0.113.10',
    country: 'SG',
  }
}

function makeSiteSettings(): SiteSettings {
  return {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: {
      logo: null,
      nav: [],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Contact Us', 'zh-CN': '联系我们' } },
    },
    footer: {
      columns: [],
      legal: { privacyPageId: PAGE_PRIVACY_ID, termsPageId: PAGE_TERMS_ID },
      copyright: { en: 'Copyright Example Ltd.', 'zh-CN': '版权所有 示例' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@example.test' },
    seo: {
      titleTemplate: { en: '%s | Example', 'zh-CN': '%s | 示例' },
      defaultDescription: { en: 'Example manufacturer', 'zh-CN': '示例制造商' },
    },
    analytics: {},
  }
}

function makeSimplePageData(title: string, blockId: string): PageData {
  return {
    root: { props: { title } },
    content: [
      {
        type: 'RichText',
        props: {
          id: blockId,
          content: { blocks: [{ type: 'p', children: [{ text: `${title} content.` }] }] },
          width: 'normal',
        },
      },
    ],
  }
}

function makeDeps(previewSecret?: string): EditorEngineDeps {
  const audit: AuditSink = {
    async record() {},
  }
  const base = { audit, now: () => new Date('2026-12-03T00:00:00.000Z'), lockTtlMs: 30_000 }
  return previewSecret === undefined ? base : { ...base, previewSecret }
}

function seedSite(engine: VisualEditorEngine, ctx: TenantContext, homeTitle: string): void {
  engine.seedSiteSettings(ctx, makeSiteSettings())
  const pages: Array<[string, 'HOME' | 'CONTACT' | 'PRIVACY' | 'TERMS' | 'NOT_FOUND', string, string]> = [
    [PAGE_HOME_ID, 'HOME', '/', homeTitle],
    [PAGE_CONTACT_ID, 'CONTACT', '/contact', 'Contact Us'],
    [PAGE_PRIVACY_ID, 'PRIVACY', '/privacy', 'Privacy Policy'],
    [PAGE_TERMS_ID, 'TERMS', '/terms', 'Terms of Use'],
    [PAGE_NOT_FOUND_ID, 'NOT_FOUND', '/404', 'Page Not Found'],
  ]
  for (const [pageId, pageType, route, title] of pages) {
    engine.createPage(ctx, {
      pageId,
      pageType,
      route,
      sourceMode: 'TEMPLATE',
      initialData: makeSimplePageData(title, `rt-${pageType.toLowerCase()}`),
      locale: 'en' as SiteLocale,
    })
  }
}

/** 按引擎令牌格式（base64url(JSON).HMAC-SHA256 base64url）伪造令牌 */
function forgeToken(key: string, tenantId: string, previewEpoch = 0): string {
  const payloadB64 = Buffer.from(
    JSON.stringify({ tenantId, previewEpoch, expiresAtMs: Date.parse('2026-12-03T00:00:00.000Z') + 24 * 60 * 60 * 1000 }),
    'utf8',
  ).toString('base64url')
  const sig = createHmac('sha256', key).update(payloadB64).digest('base64url')
  return `${payloadB64}.${sig}`
}

function expectAppErrorCode(fn: () => unknown, code: AppError['code']): AppError {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught, `期望抛出 AppError(${code})，实际没有抛错`).toBeDefined()
  expect(caught).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
  return caught as AppError
}

let envSnapshot: Record<string, string | undefined>

beforeEach(() => {
  envSnapshot = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
})

afterEach(() => {
  restoreEnv(envSnapshot)
})

afterAll(() => {
  restoreEnv(ENV_AT_LOAD)
})

describe('FU-EDITOR-PREVIEW-KEY local 档位行为不变', () => {
  it('local 无 previewSecret：能创建编辑器、生成并验证预览令牌，渲染出草稿标题', () => {
    setProfile('local')
    const engine = createVisualEditorEngine(makeDeps())
    const ctx = makeCtx()
    seedSite(engine, ctx, 'Local Draft Home')
    const grant = engine.createPreviewLink(ctx)
    expect(grant.tenantId).toBe(TENANT_1)
    const artifact = engine.renderPreviewByToken({ token: grant.token, industry: 'lighting' })
    expect(artifact.files['index.html']?.content ?? '').toContain('Local Draft Home')
  })

  it('local 无 previewSecret：签名键逐字仍为原默认键（按原默认键算出的签名与引擎签发一致）', () => {
    setProfile('local')
    const engine = createVisualEditorEngine(makeDeps())
    const ctx = makeCtx()
    seedSite(engine, ctx, 'Local Default Key')
    const grant = engine.createPreviewLink(ctx)
    const [payloadB64, sig] = grant.token.split('.')
    expect(createHmac('sha256', PUBLIC_DEFAULT_KEY).update(payloadB64 ?? '').digest('base64url')).toBe(sig)
  })

  it('local 未设 APP_PROFILE 且非 production 构建时按 local 处理，无密钥可创建', () => {
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'test'
    expect(() => createVisualEditorEngine(makeDeps())).not.toThrow()
  })

  it('NODE_ENV=production 且未设 APP_PROFILE、无密钥时失败关闭（precondition_failed），不退回公开默认键', () => {
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'production'
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps()), 'precondition_failed')
  })
})

describe.each(['staging', 'production'] as const)('FU-EDITOR-PREVIEW-KEY %s 档位失败关闭', (profile) => {
  it(`${profile} 未传 previewSecret 时创建编辑器抛 precondition_failed`, () => {
    setProfile(profile)
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps()), 'precondition_failed')
  })

  it(`${profile} previewSecret 为空串或纯空白时抛 precondition_failed`, () => {
    setProfile(profile)
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps('')), 'precondition_failed')
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps('   \t ')), 'precondition_failed')
  })

  it.each([
    ['原样', PUBLIC_DEFAULT_KEY],
    ['全大写', PUBLIC_DEFAULT_KEY.toUpperCase()],
    ['混合大小写', 'Default-Editor-Preview-HMAC-Key'],
    ['前后空白', `  ${PUBLIC_DEFAULT_KEY}\n`],
    ['大写加空白', `\t${PUBLIC_DEFAULT_KEY.toUpperCase()} `],
  ])(`${profile} previewSecret 等于公开默认键（%s）时抛 precondition_failed`, (_label, key) => {
    setProfile(profile)
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps(key)), 'precondition_failed')
  })

  it(`${profile} previewSecret 短于 16 字符时抛 precondition_failed（15 字符拒绝）`, () => {
    setProfile(profile)
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps('a1B2c3D4e5F6g7H')), 'precondition_failed')
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps('short')), 'precondition_failed')
  })

  it.each([
    ['local-dev-hmac-seed', LOCAL_DEV_SEED],
    ['local-editor-preview-seed', LOCAL_EDITOR_SEED],
    ['大写 LOCAL-…-SEED', LOCAL_EDITOR_SEED.toUpperCase()],
  ])(`${profile} previewSecret 为 local-…-seed 形式（%s）时抛 precondition_failed`, (_label, key) => {
    setProfile(profile)
    expectAppErrorCode(() => createVisualEditorEngine(makeDeps(key)), 'precondition_failed')
  })

  it(`${profile} 合法密钥（>=16 字符）可创建编辑器`, () => {
    setProfile(profile)
    expect(() => createVisualEditorEngine(makeDeps(STRONG_SECRET))).not.toThrow()
  })
})

describe('FU-EDITOR-PREVIEW-KEY staging 合法密钥下的令牌校验', () => {
  it('合法令牌可用：渲染出本租户草稿', () => {
    setProfile('staging')
    const engine = createVisualEditorEngine(makeDeps(STRONG_SECRET))
    const ctx = makeCtx(TENANT_1)
    seedSite(engine, ctx, 'Tenant One Draft')
    const grant = engine.createPreviewLink(ctx)
    const artifact = engine.renderPreviewByToken({ token: grant.token, industry: 'lighting' })
    expect(artifact.files['index.html']?.content ?? '').toContain('Tenant One Draft')
  })

  it('跨租户：用公开默认键伪造另一租户的令牌被拒（forbidden），读不到其未发布草稿', () => {
    setProfile('staging')
    const engine = createVisualEditorEngine(makeDeps(STRONG_SECRET))
    const victim = makeCtx(TENANT_2)
    seedSite(engine, victim, 'Tenant Two Secret Draft')
    // 受害租户自己的合法令牌可用，证明草稿确实存在
    const victimGrant = engine.createPreviewLink(victim)
    expect(engine.renderPreviewByToken({ token: victimGrant.token, industry: 'lighting' }).files['index.html']?.content ?? '').toContain(
      'Tenant Two Secret Draft',
    )

    const forged = forgeToken(PUBLIC_DEFAULT_KEY, TENANT_2, victimGrant.previewEpoch)
    expectAppErrorCode(() => engine.renderPreviewByToken({ token: forged, industry: 'lighting' }), 'forbidden')
  })

  it('用公开默认键伪造本租户令牌同样被拒（forbidden）；多次重放结果一致', () => {
    setProfile('staging')
    const engine = createVisualEditorEngine(makeDeps(STRONG_SECRET))
    const ctx = makeCtx(TENANT_1)
    seedSite(engine, ctx, 'Tenant One Draft')
    const forged = forgeToken(PUBLIC_DEFAULT_KEY, TENANT_1, 0)
    for (let i = 0; i < 3; i += 1) {
      expectAppErrorCode(() => engine.renderPreviewByToken({ token: forged, industry: 'lighting' }), 'forbidden')
    }
    const grant = engine.createPreviewLink(ctx)
    expect(engine.renderPreviewByToken({ token: grant.token, industry: 'lighting' }).files['index.html']?.content ?? '').toContain('Tenant One Draft')
  })

  it('另一把合法密钥签发的令牌在本引擎被拒（forbidden）', () => {
    setProfile('staging')
    const engineA = createVisualEditorEngine(makeDeps(STRONG_SECRET))
    const engineB = createVisualEditorEngine(makeDeps(`${STRONG_SECRET}-other`))
    const ctx = makeCtx(TENANT_1)
    seedSite(engineA, ctx, 'Engine A Draft')
    seedSite(engineB, ctx, 'Engine B Draft')
    const grantB = engineB.createPreviewLink(ctx)
    expectAppErrorCode(() => engineA.renderPreviewByToken({ token: grantB.token, industry: 'lighting' }), 'forbidden')
  })
})

describe('FU-EDITOR-PREVIEW-KEY 环境恢复', () => {
  it('前面用例改过的 process.env 已恢复为文件加载时的值', () => {
    for (const k of ENV_KEYS) {
      expect(process.env[k], k).toBe(ENV_AT_LOAD[k])
    }
  })
})

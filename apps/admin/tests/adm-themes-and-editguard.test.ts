// @vitest-environment happy-dom
// ADM-THEMES-EDITGUARD（J2-03 TDD 独立验收测试）：
// 1. 后台主题读写与预览全面接入 ALL_BUILTIN_THEMES（T01–T10 全部 14 套内置主题）且保留原 6 套默认行为；
// 2. /site/theme 主题目录页诚实展示全部 14 套内置行业主题，标注行业与主题模式，无硬编码 hex 色值；
// 3. 编辑器产品实拍位素材守卫（Figma 116:254 editGuard / mobGuard）在桌面端与手机简易模式均生效，
//    实拍位拦截 AI 生成素材并展示清晰行内守卫提示，允许商户上传实拍图，装饰位不误拦。
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Db } from '@platform/db'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { ALL_BUILTIN_THEMES, BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadThemeAction, themeEditAction } from '@/app/editor/actions'
import { SimpleMode } from '@/app/editor/simple-mode'
import { ThemeCatalog } from '@/app/site/theme/theme-catalog'
import { defaultBaseTheme } from '@/editor/block-preview'
import { type EditorMediaAsset, evaluateFactualPhotoSelection, isFactualPhotoSlot } from '@/editor/factual-photo-guard'
import { makeHeroMediaField, makeImageField } from '@/editor/fields'
import { fieldsForBlock } from '@/editor/puck-config'
import { loadSiteTheme, saveThemeOverrides } from '@/server/site-theme'

const { mockRequireSession, mockGetDb } = vi.hoisted(() => ({
  mockRequireSession: vi.fn(),
  mockGetDb: vi.fn(),
}))

vi.mock('@/server/session', () => ({ requireSession: (...a: unknown[]) => mockRequireSession(...a) }))
vi.mock('@/server/db', () => ({ getDb: (...a: unknown[]) => mockGetDb(...a) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'zh-CN' }))

const here = dirname(fileURLToPath(import.meta.url))
const adminSrc = resolve(here, '../src')

const TENANT_ID = '00000000-0000-4000-8000-000000000001'
const USER_ID = '00000000-0000-4000-8000-000000000002'
const SITE_ID = '00000000-0000-4000-8000-000000000010'
const REAL_ASSET_ID = '00000000-0000-4000-8000-00000000a201'
const AI_ASSET_ID = '00000000-0000-4000-8000-00000000a202'
const STOCK_ASSET_ID = '00000000-0000-4000-8000-00000000a203'

const SAMPLE_ASSETS: readonly EditorMediaAsset[] = [
  {
    assetId: REAL_ASSET_ID,
    alt: 'CNC lathe real factory shot',
    label: 'SKU-800 主轴实拍',
    origin: 'MERCHANT_UPLOAD',
    isFactualDepiction: true,
    skuCode: 'SKU-800',
  },
  {
    assetId: AI_ASSET_ID,
    alt: 'AI synthetic showroom scene',
    label: 'AI 展厅氛围图',
    origin: 'AI_GENERATED',
    isFactualDepiction: false,
  },
  {
    assetId: STOCK_ASSET_ID,
    alt: 'Licensed stock workshop',
    label: '商业图库背景',
    origin: 'LICENSED_STOCK',
    isFactualDepiction: false,
  },
]

function makeMockSiteDb(themeId: string, overrides: Record<string, unknown> = {}): { db: Db; updatedPayloads: unknown[] } {
  const revision = '2026-12-14T02:00:00.000000Z'
  const nextRevision = '2026-12-14T02:01:00.000000Z'
  const updatedPayloads: unknown[] = []
  const baseSettings = structuredClone(buildDemoCompileInput().site.settings)
  const settings = {
    ...baseSettings,
    theme: { id: themeId, ...(Object.keys(overrides).length > 0 ? { overrides } : {}) },
  }
  const db = {
    asTenant: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
      fn({
        query: async (sql: string, params?: unknown[]) => {
          if (sql.includes('app_member_can') && sql.includes('AS allowed')) {
            return { rows: [{ allowed: true }] }
          }
          if (sql.includes('FROM site')) {
            return { rows: [{ id: SITE_ID, settings, revision, writable: true }] }
          }
          if (sql.includes('UPDATE site')) {
            updatedPayloads.push(params)
            return { rows: [{ revision: nextRevision }] }
          }
          if (sql.includes('INSERT INTO audit_log')) {
            return { rows: [] }
          }
          return { rows: [] }
        },
      }),
  } as unknown as Db
  return { db, updatedPayloads }
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mockRequireSession.mockReset().mockResolvedValue({ tenantId: TENANT_ID, userId: USER_ID })
  mockGetDb.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function mount(locale: EnabledAdminLocale, children: ReactElement) {
  await act(async () => {
    root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC', children }))
  })
}

describe('ADM-THEMES-EDITGUARD · 后台主题接入 ALL_BUILTIN_THEMES（T01–T10 全部 14 套）', () => {
  it('loadSiteTheme 与 saveThemeOverrides 支持 T03 machinery-midnight 与 T10 beauty-ruby，同时保留原 6 套并拒绝未知主题', async () => {
    const session = { tenantId: TENANT_ID, userId: USER_ID }

    for (const themeId of ['lighting-studio', 'machinery-midnight', 'beauty-ruby'] as const) {
      const { db } = makeMockSiteDb(themeId)
      const loaded = await loadSiteTheme(db, session, SITE_ID)
      expect(loaded.ok, `应允许加载内置主题 ${themeId}`).toBe(true)
      if (loaded.ok) {
        expect(loaded.themeId).toBe(themeId)
      }
      const saved = await saveThemeOverrides(db, session, {
        siteId: SITE_ID,
        overrides: { font: { heading: 'manrope' } },
        baseUpdatedAt: '2026-12-14T02:00:00.000000Z',
      })
      expect(saved.ok, `应允许保存 ${themeId} 的合规覆盖项`).toBe(true)
    }

    const unknown = makeMockSiteDb('nonexistent-theme-id')
    const rejected = await loadSiteTheme(unknown.db, session, SITE_ID)
    expect(rejected.ok).toBe(false)
  })

  it('defaultBaseTheme 缺省仍返回原首套主题，并支持按 id 解析 T03–T10 主题', () => {
    expect(defaultBaseTheme().id).toBe(BUILTIN_THEMES[0]?.id)
    expect(defaultBaseTheme('machinery-midnight').id).toBe('machinery-midnight')
    expect(defaultBaseTheme('beauty-ruby').id).toBe('beauty-ruby')
    expect(defaultBaseTheme('unknown-id').id).toBe(ALL_BUILTIN_THEMES[0]?.id)
  })

  it('loadThemeAction 与 themeEditAction 基于 getBuiltinThemeById 准确返回 T03/T10 真实色板', async () => {
    const machinery = getBuiltinThemeById('machinery-midnight')
    expect(machinery).toBeDefined()
    const { db } = makeMockSiteDb('machinery-midnight')
    mockGetDb.mockResolvedValue(db)

    const loaded = await loadThemeAction()
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.themeId).toBe('machinery-midnight')
      expect(loaded.colors.primary).toBe(machinery?.tokens.color.primary)
      expect(loaded.colors.background).toBe(machinery?.tokens.color.background)
    }

    const edited = await themeEditAction({}, { font: { body: 'ibm-plex-sans' } })
    expect(edited.ok).toBe(true)
    if (edited.ok) {
      expect(edited.colors.primary).toBe(machinery?.tokens.color.primary)
      expect(edited.fonts.body).toBe('ibm-plex-sans')
    }
  })

  it('ThemeCatalog 诚实展示全部 14 套内置行业主题（含 T03 工业机械 Midnight 到 T10 美妆个护 Ruby），且 page.tsx 无硬编码 hex', async () => {
    expect(ALL_BUILTIN_THEMES.length).toBe(14)

    await mount('zh-CN', h(ThemeCatalog, { locale: 'zh-CN', openEditorLabel: '进入编辑器整站样式面板' }))
    const cards = host.querySelectorAll('[data-theme-id]')
    expect(cards.length).toBe(14)

    const ids = Array.from(cards).map((el) => el.getAttribute('data-theme-id'))
    for (const theme of ALL_BUILTIN_THEMES) {
      expect(ids).toContain(theme.id)
    }
    const textZh = host.textContent ?? ''
    expect(textZh).toContain('机械 · 午夜')
    expect(textZh).toContain('美妆 · 宝石红')
    expect(textZh).toContain('工业机械')
    expect(textZh).toContain('美妆个护')

    await mount('en', h(ThemeCatalog, { locale: 'en', openEditorLabel: 'Open Editor Global Styles' }))
    const textEn = host.textContent ?? ''
    expect(textEn).toContain('Machinery Midnight')
    expect(textEn).toContain('Beauty Ruby')
    expect(textEn).not.toMatch(/[\u4e00-\u9fff]/)

    const pageSrc = readFileSync(resolve(adminSrc, 'app/site/theme/page.tsx'), 'utf8')
    expect(pageSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})

describe('ADM-THEMES-EDITGUARD · 编辑器产品实拍位素材守卫（Figma 116:254 editGuard / mobGuard）', () => {
  it('实拍图位识别规则准确区分产品/工厂/首屏实拍位与装饰位，且正确拦截 AI 生成图', () => {
    expect(isFactualPhotoSlot({ blockType: 'Hero', fieldName: 'media' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'Image', fieldName: 'image' })).toBe(true)
    expect(isFactualPhotoSlot({ fieldName: 'productImage' })).toBe(true)
    expect(isFactualPhotoSlot({ fieldName: 'gallery' })).toBe(true)
    expect(isFactualPhotoSlot({ fieldName: 'factoryPhoto' })).toBe(true)
    expect(isFactualPhotoSlot({ blockType: 'RichText', fieldName: 'decorativeBanner' })).toBe(false)

    const blockedDesktop = evaluateFactualPhotoSelection({
      factualPhotoSlot: true,
      asset: SAMPLE_ASSETS[1] as EditorMediaAsset,
      locale: 'zh-CN',
      surface: 'desktop',
    })
    expect(blockedDesktop.allowed).toBe(false)
    if (!blockedDesktop.allowed) {
      expect(blockedDesktop.badge).toBe('阻断')
      expect(blockedDesktop.detail).toContain('不当作产品实拍')
    }

    const blockedMobile = evaluateFactualPhotoSelection({
      factualPhotoSlot: true,
      asset: SAMPLE_ASSETS[1] as EditorMediaAsset,
      locale: 'zh-CN',
      surface: 'mobile',
    })
    expect(blockedMobile.allowed).toBe(false)
    if (!blockedMobile.allowed) {
      expect(blockedMobile.badge).toBe('不可选')
      expect(blockedMobile.detail).toContain('不能代替商品实拍')
    }

    const allowedReal = evaluateFactualPhotoSelection({
      factualPhotoSlot: true,
      asset: SAMPLE_ASSETS[0] as EditorMediaAsset,
      locale: 'zh-CN',
      surface: 'desktop',
    })
    expect(allowedReal.allowed).toBe(true)

    const allowedDecorative = evaluateFactualPhotoSelection({
      factualPhotoSlot: false,
      asset: SAMPLE_ASSETS[1] as EditorMediaAsset,
      locale: 'zh-CN',
      surface: 'desktop',
    })
    expect(allowedDecorative.allowed).toBe(true)
  })

  it('桌面端编辑器（editGuard）：标注 factualPhotoSlot，点击 AI 合成图拦截 onChange 并显示行内告警，点击实拍图放行', async () => {
    const onChange = vi.fn()
    const field = makeImageField('zh-CN', { factualPhotoSlot: true, mediaAssets: SAMPLE_ASSETS })
    const render = field.render as unknown as (p: Record<string, unknown>) => ReactElement

    await mount(
      'zh-CN',
      render({
        field,
        name: 'productImage',
        id: 'product-img',
        value: { assetId: REAL_ASSET_ID, alt: 'SKU-800' },
        onChange,
        readOnly: false,
      }),
    )

    const wrapper = host.querySelector('[data-factual-photo-slot="true"]')
    expect(wrapper, '实拍图字段应标注 data-factual-photo-slot="true"').not.toBeNull()
    expect(host.textContent).toContain('产品实拍位 · 选择素材')
    expect(host.textContent).toContain('素材来源直接决定这个位置能否使用。')

    const aiBtn = host.querySelector<HTMLButtonElement>(`[data-asset-option="${AI_ASSET_ID}"]`)
    expect(aiBtn, '应渲染 AI 素材选项').not.toBeNull()
    await act(async () => {
      aiBtn?.click()
    })

    expect(onChange).not.toHaveBeenCalled()
    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('不当作产品实拍，不以合成图冒充型号或工厂。')

    const realBtn = host.querySelector<HTMLButtonElement>(`[data-asset-option="${REAL_ASSET_ID}"]`)
    expect(realBtn, '应渲染实拍图选项').not.toBeNull()
    await act(async () => {
      realBtn?.click()
    })

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith({ assetId: REAL_ASSET_ID, alt: 'CNC lathe real factory shot' })
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })

  it('桌面端 puck-config 为 Hero.media 与 Image.image 自动注入 factualPhotoSlot', async () => {
    const heroDef = coreRegistry.get('Hero')
    const imageDef = coreRegistry.get('Image')
    if (!heroDef || !imageDef) throw new Error('Hero/Image block definitions missing')

    const heroFields = fieldsForBlock(heroDef, 'zh-CN')
    const imageFields = fieldsForBlock(imageDef, 'zh-CN')
    const heroMediaRender = (heroFields.media as unknown as { render: (p: Record<string, unknown>) => ReactElement }).render
    const imageRender = (imageFields.image as unknown as { render: (p: Record<string, unknown>) => ReactElement }).render

    await mount(
      'zh-CN',
      h('div', null, [
        h(
          'div',
          { key: 'h' },
          heroMediaRender({ name: 'media', id: 'hm', value: { kind: 'image', image: { assetId: REAL_ASSET_ID, alt: '' } }, onChange: () => {} }),
        ),
        h('div', { key: 'i' }, imageRender({ name: 'image', id: 'im', value: { assetId: REAL_ASSET_ID, alt: '' }, onChange: () => {} })),
      ]),
    )
    expect(host.querySelectorAll('[data-factual-photo-slot="true"]').length).toBeGreaterThanOrEqual(2)

    const heroStandalone = makeHeroMediaField('zh-CN', { factualPhotoSlot: true, mediaAssets: SAMPLE_ASSETS })
    expect((heroStandalone as unknown as { editorKind?: string }).editorKind).toBe('media')
  })

  it('手机简易模式（mobGuard）：展开 Hero 区块可更换主图，选 AI 合成图被拦截并给出行内提示，选实拍图正常更新', async () => {
    const onChange = vi.fn()
    const page: PageData = {
      root: { props: { title: 'Home' } },
      content: [
        {
          type: 'Hero',
          props: {
            id: 'hero-1',
            _v: 1,
            headline: 'Industrial CNC Lathe',
            media: { kind: 'image', image: { assetId: REAL_ASSET_ID, alt: 'Initial' } },
            align: 'start',
          },
        },
      ],
    }

    await mount(
      'zh-CN',
      h(SimpleMode, {
        page,
        locale: 'zh-CN',
        requiredBlockIds: [],
        mediaAssets: SAMPLE_ASSETS,
        onChange,
      }),
    )

    const expandBtn = Array.from(host.querySelectorAll('button')).find((b) => b.getAttribute('aria-controls') === 'edit-hero-1')
    expect(expandBtn).toBeTruthy()
    await act(async () => {
      expandBtn?.click()
    })

    const mobGuard = host.querySelector('[data-mob-guard="true"][data-factual-photo-slot="true"]')
    expect(mobGuard, '手机简易模式应渲染 mobGuard 实拍守卫区').not.toBeNull()
    expect(mobGuard?.textContent).toContain('更换主图')
    expect(mobGuard?.textContent).toContain('实拍位不允许使用 AI 合成图。')

    const aiBtn = mobGuard?.querySelector<HTMLButtonElement>(`[data-asset-option="${AI_ASSET_ID}"]`)
    expect(aiBtn).not.toBeNull()
    await act(async () => {
      aiBtn?.click()
    })

    expect(onChange).not.toHaveBeenCalled()
    expect(mobGuard?.querySelector('[role="alert"]')?.textContent).toContain('只用于允许的场景位，不能代替商品实拍。')

    const realBtn = mobGuard?.querySelector<HTMLButtonElement>(`[data-asset-option="${REAL_ASSET_ID}"]`)
    expect(realBtn).not.toBeNull()
    await act(async () => {
      realBtn?.click()
    })

    expect(onChange).toHaveBeenCalledTimes(1)
    const nextPage = onChange.mock.calls[0]?.[0] as PageData
    const heroProps = (nextPage.content[0] as unknown as { props: { media: { kind: string; image: { assetId: string } } } }).props
    expect(heroProps.media.image.assetId).toBe(REAL_ASSET_ID)
  })
})

// @vitest-environment happy-dom
// OPS-NAV-FIGMA-ALIGN (UI-OP-17) 独立验收测试（J2-03 测试先行）：
// 覆盖：
//   1. OPS_NAV 保留 12 个核心入口（兼容既有锁测）且全部 code 与 Figma 权威 O 编号严格对齐（kyb=O06 / audit=O12 / model-gateway=O04 / staff=O14 等）
//   2. 新增 5 个 Figma 占位路由（appeals=O31 / chargebacks=O32 / dsar=O36 / offboarding=O17 / notices=O35），支持 [section] 诚实空态渲染与唯一标题
//   3. OpsShell 导航链接升级至 min-h-11（>=44px 触控目标）且保留深紫黑 #1a0f29 与 UTC+8 声明
//   4. O00 研发验收状态页（/dev-status）仅在 APP_PROFILE=local 下可访问（非 local 档位返回 notFound），诚实列出每个模块是真实接口还是只读占位
//   5. 双语文案键集对称、英文零中文残留、无模拟/假数/受禁画板号括号

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { findOpsExtendedSection, findOpsSection, isOpsDevStatusEnabled, OPS_EXTENDED_SECTIONS, OPS_MODULE_STATUS_MATRIX, OPS_NAV } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'

const { notFoundMock, localeRef } = vi.hoisted(() => ({
  notFoundMock: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
  localeRef: { value: 'zh-CN' as 'zh-CN' | 'en' },
}))

vi.mock('next/navigation', () => ({ notFound: notFoundMock }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.value,
  getTranslations: async () => (key: string) => (key === 'common.skipToContent' ? (localeRef.value === 'en' ? 'Skip to content' : '跳到正文') : key),
}))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const here = dirname(fileURLToPath(import.meta.url))
const OPS_SRC = join(here, '../src')

const EXPECTED_CORE_FIGMA_CODES: Record<string, string> = {
  overview: 'O01',
  tenants: 'O02',
  'trust-safety': 'O03',
  kyb: 'O06',
  audit: 'O12',
  metering: 'O38',
  'model-gateway': 'O04',
  compliance: 'O41',
  knowledge: 'O42',
  observability: 'O44',
  'feature-flags': 'O40',
  staff: 'O14',
}

const EXPECTED_EXTENDED_FIGMA_CODES: Record<string, string> = {
  appeals: 'O31',
  chargebacks: 'O32',
  dsar: 'O36',
  offboarding: 'O17',
  notices: 'O35',
}

describe('OPS-NAV-FIGMA-ALIGN · Figma O 编号权威对齐与扩展路由', () => {
  it('OPS_NAV 保持 12 项兼容既有锁测，且全部 code 与 Figma O 编号严格一致', () => {
    expect(OPS_NAV).toHaveLength(12)
    for (const item of OPS_NAV) {
      expect(item.code, `${item.slug} Figma code 应匹配`).toBe(EXPECTED_CORE_FIGMA_CODES[item.slug])
      expect(item.figmaNodeId, `${item.slug} 缺少 figmaNodeId`).toMatch(/^\d+:\d+$/)
    }
    expect(findOpsSection('kyb')?.code).toBe('O06')
    expect(findOpsSection('audit')?.code).toBe('O12')
    expect(findOpsSection('model-gateway')?.code).toBe('O04')
    expect(findOpsSection('staff')?.code).toBe('O14')
    expect(findOpsSection('non-existent')).toBeUndefined()
  })

  it('OPS_EXTENDED_SECTIONS 包含 appeals/chargebacks/dsar/offboarding/notices 五个扩展 slug 及对应 Figma 编号', () => {
    expect(OPS_EXTENDED_SECTIONS).toHaveLength(5)
    for (const item of OPS_EXTENDED_SECTIONS) {
      expect(item.code, `${item.slug} 扩展路由 Figma code 应匹配`).toBe(EXPECTED_EXTENDED_FIGMA_CODES[item.slug])
      expect(item.href).toBe(`/${item.slug}`)
      expect(item.figmaNodeId).toMatch(/^\d+:\d+$/)
      expect(findOpsExtendedSection(item.slug)).toEqual(item)
    }
    expect(findOpsExtendedSection('unknown-slug')).toBeUndefined()
  })

  it('OpsShell 全部导航链接具备 min-h-11（>=44px 触控目标）且保留 #1a0f29 与 12 个导航链接', () => {
    const html = renderToStaticMarkup(
      h(
        OpsShell,
        {
          current: '/tenants',
          locale: 'zh-CN',
          title: '租户管理',
          skipToContentLabel: '跳到正文',
          languageSwitcher: null,
        },
        h('p', null, 'BODY'),
      ),
    )
    expect(html).toContain('bg-[#1a0f29]')
    const navMatches = html.match(/<a[^>]*min-h-11[^>]*>/g) ?? []
    expect(navMatches.length).toBe(12)
  })
})

describe('OPS-NAV-FIGMA-ALIGN · 扩展占位路由与 O00 仅本机研发验收状态页', () => {
  it('isOpsDevStatusEnabled 仅在 APP_PROFILE=local 时返回 true，生产/预发/未设置一律返回 false', () => {
    expect(isOpsDevStatusEnabled({ APP_PROFILE: 'local', NODE_ENV: 'production' })).toBe(true)
    expect(isOpsDevStatusEnabled({ APP_PROFILE: 'LOCAL' })).toBe(true)
    expect(isOpsDevStatusEnabled({ APP_PROFILE: 'prod', NODE_ENV: 'production' })).toBe(false)
    expect(isOpsDevStatusEnabled({ APP_PROFILE: 'staging' })).toBe(false)
    expect(isOpsDevStatusEnabled({ APP_PROFILE: 'selfhosted' })).toBe(false)
    expect(isOpsDevStatusEnabled({ NODE_ENV: 'development' })).toBe(false)
    expect(isOpsDevStatusEnabled({})).toBe(false)
  })

  it('O00 /dev-status 页面非 local 档位调用 notFound()；APP_PROFILE=local 下诚实列出全部模块接入状态（中英文）', async () => {
    const devStatusMod = await import('@/app/dev-status/page')
    const prevProfile = process.env.APP_PROFILE

    try {
      process.env.APP_PROFILE = 'prod'
      notFoundMock.mockClear()
      await expect(devStatusMod.default()).rejects.toThrow('NEXT_NOT_FOUND')
      expect(notFoundMock).toHaveBeenCalledTimes(1)

      process.env.APP_PROFILE = 'local'
      localeRef.value = 'zh-CN'
      const zhEl = await devStatusMod.default()
      const zhHtml = renderToStaticMarkup(zhEl)
      expect(zhHtml).toContain('<table')
      expect(zhHtml).toContain('<caption')
      expect(zhHtml).toContain('scope="col"')
      expect(zhHtml).toContain('/tenants')
      expect(zhHtml).toContain('/appeals')
      expect(zhHtml).toContain('/api/health')
      expect(zhHtml).toContain('O06')
      expect(zhHtml).toContain('O12')
      expect(zhHtml).toContain('O31')
      expect(zhHtml).not.toMatch(/模拟|prototype only/i)

      localeRef.value = 'en'
      const enEl = await devStatusMod.default()
      const enHtml = renderToStaticMarkup(enEl)
      expect(enHtml).toContain('<table')
      expect(enHtml).toContain('/appeals')
      expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/)
    } finally {
      if (prevProfile === undefined) delete process.env.APP_PROFILE
      else process.env.APP_PROFILE = prevProfile
    }
  })

  it('[section] 路由支持 5 个扩展占位 slug 诚实渲染空态与唯一标题，未知路由仍调用 notFound()', async () => {
    const sectionMod = await import('@/app/[section]/page')

    for (const item of OPS_EXTENDED_SECTIONS) {
      localeRef.value = 'zh-CN'
      const metaZh = await sectionMod.generateMetadata({ params: Promise.resolve({ section: item.slug }) })
      expect(typeof metaZh.title === 'string' && metaZh.title.length > 0).toBe(true)

      const elZh = await sectionMod.default({ params: Promise.resolve({ section: item.slug }) })
      const htmlZh = renderToStaticMarkup(elZh)
      expect(htmlZh).toContain(`data-ops-extended-section="${item.slug}"`)
      expect(htmlZh).toContain('href="/"')

      localeRef.value = 'en'
      const elEn = await sectionMod.default({ params: Promise.resolve({ section: item.slug }) })
      const htmlEn = renderToStaticMarkup(elEn)
      expect(htmlEn).not.toMatch(/[\u4e00-\u9fff]/)
    }

    notFoundMock.mockClear()
    await expect(sectionMod.default({ params: Promise.resolve({ section: 'does-not-exist' }) })).rejects.toThrow('NEXT_NOT_FOUND')
    expect(notFoundMock).toHaveBeenCalledTimes(1)
  })

  it('OPS_MODULE_STATUS_MATRIX 覆盖全部核心与扩展模块且双语扩展文案键集严格对称', () => {
    const slugs = new Set(OPS_MODULE_STATUS_MATRIX.map((m) => m.slug))
    for (const item of OPS_NAV) expect(slugs.has(item.slug), `矩阵缺少 ${item.slug}`).toBe(true)
    for (const item of OPS_EXTENDED_SECTIONS) expect(slugs.has(item.slug), `矩阵缺少 ${item.slug}`).toBe(true)
    expect(slugs.has('api-health')).toBe(true)

    const zhPath = join(OPS_SRC, 'components/messages/ops-extended.zh-CN.json')
    const enPath = join(OPS_SRC, 'components/messages/ops-extended.en.json')
    expect(existsSync(zhPath)).toBe(true)
    expect(existsSync(enPath)).toBe(true)

    const zh = JSON.parse(readFileSync(zhPath, 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(enPath, 'utf8')) as Record<string, unknown>
    const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'string') out[key] = v
        else if (v && typeof v === 'object') Object.assign(out, flatten(v as Record<string, unknown>, key))
      }
      return out
    }
    const fz = flatten(zh)
    const fe = flatten(en)
    expect(Object.keys(fz).sort()).toEqual(Object.keys(fe).sort())
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
    }
    for (const [k, v] of [...Object.entries(fz), ...Object.entries(fe)]) {
      expect(v, `${k} 不得含括号画板号`).not.toMatch(/[（(]O\d+(?:\.\d+)?(?:\s*\/\s*O\d+)?[）)]/)
    }
  })
})

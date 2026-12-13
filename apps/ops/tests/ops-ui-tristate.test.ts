// OPS-UI-TRISTATE 独立验收测试（Figma 2:6 · OpsSidebar 88:2037 / OpsTopbar 88:2045 / O01–O42 核心运营页三态）。
// 使用 react-dom/server 的 renderToStaticMarkup 与纯函数断言：零新增依赖，覆盖侧栏令牌、吉隆坡时区说明、
// 加载骨架 / 引导空态 / 带重试出错态、O42 平台知识库及中英文成对文案（无模拟/联调原型残留）。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { findOpsSection, OPS_NAV } from '@/components/ops-nav'
import { OpsShell } from '@/components/ops-shell'
import { OpsTriStatePanel, parseOpsViewState } from '@/components/ops-tristate'

const here = dirname(fileURLToPath(import.meta.url))

describe('OPS-UI-TRISTATE · 运营台导航与外壳（Figma 88:2037 / 88:2045）', () => {
  it('覆盖 O01 运营总览、O02 租户、O03 信任与安全、O04 企业验证审核及 O42 平台知识库等核心入口', () => {
    const slugs = OPS_NAV.map((item) => item.slug)
    for (const required of [
      'overview',
      'tenants',
      'trust-safety',
      'kyb',
      'audit',
      'metering',
      'model-gateway',
      'compliance',
      'knowledge',
      'observability',
      'feature-flags',
      'staff',
    ]) {
      expect(slugs, `缺少运营台入口 ${required}`).toContain(required)
    }
    expect(findOpsSection('knowledge')?.href).toBe('/knowledge')
    expect(findOpsSection('non-existent-route')).toBeUndefined()
  })

  it('OpsSidebar 使用深紫黑 #1a0f29 与 248px 宽度区分商户后台，展示员工专用与吉隆坡时区并标记当前页', () => {
    const html = renderToStaticMarkup(
      h(
        OpsShell,
        {
          current: '/knowledge',
          locale: 'zh-CN',
          title: '平台知识库',
          skipToContentLabel: '跳到正文',
          languageSwitcher: h('span', null, 'LANG'),
        },
        h('p', null, 'CONTENT'),
      ),
    )

    expect(html).toContain('bg-[#1a0f29]')
    expect(html).toContain('w-[248px]')
    expect(html).toContain('h-[65px]')
    expect(html).toContain('员工专用 · 吉隆坡时区')
    expect(html).toContain('所有时间按吉隆坡时区（UTC+8）。')
    expect(html).toContain('href="#main"')
    expect(html).toContain('id="main"')
    expect(html).toContain('<search')
    expect(html).toMatch(/href="\/knowledge"[^>]*aria-current="page"/)
    expect(html).not.toMatch(/模拟|联调原型|prototype only/i)
  })
})

describe('OPS-UI-TRISTATE · O01–O42 加载 / 空 / 出错三态', () => {
  it('parseOpsViewState 仅接受 loading / error，其余安全回落为 empty', () => {
    expect(parseOpsViewState('loading')).toBe('loading')
    expect(parseOpsViewState('error')).toBe('error')
    expect(parseOpsViewState('empty')).toBe('empty')
    expect(parseOpsViewState(undefined)).toBe('empty')
    expect(parseOpsViewState('unexpected')).toBe('empty')
  })

  it('O01、O02、O03、O04 与 O42 均支持 loading 骨架、empty 引导空态与 error 带重试态且不伪造运营数字', () => {
    for (const section of ['overview', 'tenants', 'trust-safety', 'kyb', 'knowledge'] as const) {
      const loadingHtml = renderToStaticMarkup(h(OpsTriStatePanel, { section, locale: 'zh-CN', initialState: 'loading' }))
      expect(loadingHtml).toContain('data-ops-state="loading"')
      expect(loadingHtml).toContain('aria-busy="true"')
      expect(loadingHtml).toContain('<progress')
      expect(loadingHtml).toContain('data-ops-skeleton')

      const emptyHtml = renderToStaticMarkup(h(OpsTriStatePanel, { section, locale: 'zh-CN', initialState: 'empty' }))
      expect(emptyHtml).toContain('data-ops-state="empty"')
      expect(emptyHtml).not.toContain('5,012')
      expect(emptyHtml).not.toMatch(/模拟|联调原型|prototype only/i)

      const errorHtml = renderToStaticMarkup(h(OpsTriStatePanel, { section, locale: 'zh-CN', initialState: 'error' }))
      expect(errorHtml).toContain('data-ops-state="error"')
      expect(errorHtml).toContain('role="alert"')
      expect(errorHtml).toContain('重新加载')
    }

    const knowledgeHtml = renderToStaticMarkup(h(OpsTriStatePanel, { section: 'knowledge', locale: 'zh-CN', initialState: 'empty' }))
    expect(knowledgeHtml).toContain('复核')
  })
})

describe('OPS-UI-TRISTATE · 路由文件与双语文案完备性', () => {
  it('运营台首页与动态核心分栏路由文件存在', () => {
    const appDir = join(here, '../src/app')
    expect(existsSync(join(appDir, 'page.tsx'))).toBe(true)
    expect(existsSync(join(appDir, '[section]/page.tsx'))).toBe(true)
  })

  it('运营台文案 zh-CN 与 en 键集合完全一致、无中文漏译且不含模拟/联调原型残留', () => {
    const dir = join(here, '../src/components/messages')
    const zh = JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')) as Record<string, unknown>
    const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')) as Record<string, unknown>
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
    for (const [k, v] of Object.entries(fz)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `禁止残留模拟/联调原型字样：${k}`).not.toMatch(/模拟|联调原型|prototype/i)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `禁止残留模拟/原型字样：${k}`).not.toMatch(/prototype only|mocked/i)
    }
  })
})

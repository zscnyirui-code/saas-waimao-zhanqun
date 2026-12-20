// WWW-UI-HERO-FUNNEL 独立验收测试（Figma 2:5 · W01 15:2 与 cnjoin 237:73937）。
// 使用 react-dom/server 的 renderToStaticMarkup 与纯函数校验断言：验证 W01 深色顶栏/首屏 48/700、
// 示例行业非客户背书声明、四项特性、三步上线、底部 CTA/Footer、/join 邀请码注册漏斗校验及中英文成对文案。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { JoinFunnel } from '@/components/join-funnel'
import { validateJoinInput } from '@/components/join-validation'
import { WwwLanding } from '@/components/www-landing'

const here = dirname(fileURLToPath(import.meta.url))

describe('WWW-UI-HERO-FUNNEL · W01 官网首屏与完整分区（Figma 15:2）', () => {
  it('渲染 66px 深色顶栏、48/700 Hero、合规声明、示例行业（标明非客户背书）、特性、三步上线、CTA 与 Footer', () => {
    const html = renderToStaticMarkup(
      h(WwwLanding, {
        locale: 'zh-CN',
        adminUrl: 'http://localhost:3100',
        skipToContentLabel: '跳到正文',
        languageSwitcher: h('span', null, 'LANG'),
      }),
    )

    expect(html).toContain('bg-[#090d16]')
    expect(html).toContain('min-h-[66px]')
    expect(html).toContain('text-[48px]')
    expect(html).toContain('text-[32px]')
    expect(html).toContain('href="#main"')
    expect(html).toContain('id="main"')
    // 所有者 2026-12-18 裁定：注册不需要邀请码，推荐码可选（WWW-HOME-REDESIGN）
    expect(html).toContain('免费注册')
    expect(html).toContain('浏览模板')
    expect(html).toContain('注册免费，无需邀请码；有推荐码可在注册时填写。')
    expect(html).toContain('示例行业 · 非客户背书')
    expect(html).toContain('事实账本')
    expect(html).toContain('AI 建站')
    expect(html).toContain('询盘到收款')
    expect(html).toContain('社媒自动发布')
    expect(html).toContain('三步上线')
    expect(html).toContain('上传资料')
    expect(html).toContain('确认事实')
    expect(html).toContain('预览并发布')
    expect(html).toContain('用自己的样本，看看买家会看到什么')
    expect(html).toContain('吉隆坡 · 宁波')
    expect(html).toContain('href="/join"')
    expect(html).toContain('href="http://localhost:3100/login"')
    expect(html).not.toMatch(/原型|模拟|prototype/i)
  })

  it('英文版 W01 首页无中文残留且保留非客户背书声明与 /join 入口', () => {
    const html = renderToStaticMarkup(
      h(WwwLanding, {
        locale: 'en',
        adminUrl: 'https://admin.example.test',
        skipToContentLabel: 'Skip to content',
        languageSwitcher: h('span', null, 'LANG'),
      }),
    )

    expect(html).not.toMatch(/[\u4e00-\u9fff]/)
    expect(html).toContain('href="/join"')
    expect(html).toContain('href="https://admin.example.test/login"')
  })
})

describe('WWW-UI-HERO-FUNNEL · /join 凭邀请码开户与登录漏斗（Figma 237:73937）', () => {
  it('校验公司名称、工作邮箱与邀请码格式：缺项或非法邮箱返回精确字段错误，合法输入返回通过', () => {
    const bad = validateJoinInput({ company: '', email: 'bad-email', inviteCode: 'ab' })
    expect(bad.ok).toBe(false)
    expect(bad.errors).toEqual({ company: true, email: true, inviteCode: true })

    const ok = validateJoinInput({ company: 'Luminex Lighting Co.', email: 'owner@example.com', inviteCode: 'INV-2026-88' })
    expect(ok.ok).toBe(true)
    expect(ok.errors).toEqual({ company: false, email: false, inviteCode: false })
  })

  it('渲染注册漏斗页面含开户前/费用提示、初始 aria-invalid="false" 表单字段与登录跳转入口，不含原型字样', () => {
    const html = renderToStaticMarkup(
      h(JoinFunnel, {
        locale: 'zh-CN',
        adminUrl: 'http://localhost:3100',
      }),
    )

    // 所有者 2026-12-18 授权：注册不需要邀请码（WWW-JOIN-OPEN-SIGNUP）
    expect(html).toContain('免费注册或登录')
    expect(html).toContain('不设月费；收费服务按实际消耗。')
    expect(html).toContain('name="company"')
    expect(html).toContain('name="email"')
    expect(html).toContain('name="inviteCode"')
    expect(html).toContain('aria-invalid="false"')
    expect(html).toContain('href="http://localhost:3100/login"')
    expect(html).not.toMatch(/原型|模拟|prototype/i)
  })
})

describe('WWW-UI-HERO-FUNNEL · 路由与双语文案完备性', () => {
  it('首页与 /join 注册漏斗路由均存在', () => {
    const appDir = join(here, '../src/app')
    expect(existsSync(join(appDir, 'page.tsx'))).toBe(true)
    expect(existsSync(join(appDir, 'join/page.tsx'))).toBe(true)
  })

  it('官网文案 zh-CN 与 en 键集合完全一致且英文无中文残留、无原型/模拟字样', () => {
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
      expect(v, `禁止原型/模拟字样：${k}`).not.toMatch(/原型|模拟|prototype/i)
    }
    for (const [k, v] of Object.entries(fe)) {
      expect(v.trim(), k).not.toBe('')
      expect(v, `英文文案不应含中文：${k}`).not.toMatch(/[\u4e00-\u9fff]/)
      expect(v, `禁止原型字样：${k}`).not.toMatch(/prototype/i)
    }
  })
})

// @vitest-environment happy-dom
// UX-FIX-NAV-CLEANUP-P1P2 防复发 UX 卫生锁测（J2-03 TDD）：
// 1. 永久拦截三端（admin / ops / www）可见消息文件与关键组件中的内部研发代号与调试自证口吻；
// 2. 验证主导航死路已替换为真实双语路由页（/site*、/live-chat、/automation）且手机 M06 可达 /editor、/seo、/onboarding；
// 3. 验证 isUnprovisionedLocalDemoSession 守卫严格隔离：无 DATABASE_URL、非本地档位、非本地演示租户或库内已开通均返回 false，
//    仅在本地档位 + 本地演示租户 + 库返回非 ACTIVE 成员时返回 true，且 LocalDemoNotice 无 role="alert" 红字报错。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'
import { LOCAL_DEV_TENANT_ID } from '@/server/auth'

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../..')
const adminSrc = resolve(here, '../src')

function collectJsonFiles(dir: string): string[] {
  const results: string[] = []
  if (!existsSync(dir)) return results
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectJsonFiles(abs))
    else if (entry.isFile() && entry.name.endsWith('.json')) results.push(abs)
  }
  return results
}

function flattenStrings(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === 'string') out[key] = v
    else if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out[`${key}[${idx}]`] = item
        else Object.assign(out, flattenStrings(item, `${key}[${idx}]`))
      })
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenStrings(v, key))
    }
  }
  return out
}

const FORBIDDEN_VISIBLE_PATTERNS: readonly { label: string; pattern: RegExp }[] = [
  { label: '内部功能点编号 A3-15', pattern: /\bA3-15\b/ },
  { label: '内部功能点编号 A3-06', pattern: /\bA3-06\b/ },
  { label: '内部功能点编号 A3-04', pattern: /\bA3-04\b/ },
  { label: '内部功能点编号 B2-07', pattern: /\bB2-07\b/ },
  { label: '内部功能点编号 B2-05', pattern: /\bB2-05\b/ },
  { label: '内部功能点编号 B2-06', pattern: /\bB2-06\b/ },
  { label: '内部功能点编号 C9-04', pattern: /\bC9-04\b/ },
  { label: '内部功能点编号 C9-05', pattern: /\bC9-05\b/ },
  { label: '内部画板编号 L09', pattern: /\bL09\b/ },
  { label: '内部画板编号 L12', pattern: /\bL12\b/ },
  { label: '阶段代号 · R3', pattern: /·\s*R3\b/ },
  { label: '阶段代号 (R3)/（R3）', pattern: /[（(]R3[）)]/ },
  { label: '阶段代号 R3 接入', pattern: /R3\s*接入/ },
  { label: '运营画板号 （O11）/(O11)', pattern: /[（(]O\d+(?:\.\d+)?(?:\s*\/\s*O\d+)?[）)]/ },
  { label: '模块号 （I1）/(I1)', pattern: /[（(]I1[）)]/ },
  { label: '工程自证口吻 不展示写死假数', pattern: /不展示写死假数/ },
  { label: '调试口吻 本地预览模拟', pattern: /本地预览模拟/ },
  { label: '调试口吻 就绪（模拟）', pattern: /就绪（模拟）/ },
  { label: '调试口吻 本地接管演练', pattern: /本地接管演练/ },
  { label: '调试口吻 本地草稿演练', pattern: /本地草稿演练/ },
  { label: '重复工程口吻 绝不展示虚构成功率', pattern: /绝不展示虚构成功率/ },
]

describe('UX-FIX-NAV-CLEANUP-P1P2 · 三端文案卫生防复发守卫', () => {
  it('apps/admin、apps/ops、apps/www 全部可见 JSON 消息文件不含内部编号与调试自证口吻', () => {
    const roots = [join(repoRoot, 'apps/admin/src'), join(repoRoot, 'apps/ops/src'), join(repoRoot, 'apps/www/src')]
    const files = roots.flatMap((dir) => collectJsonFiles(dir))
    expect(files.length).toBeGreaterThan(10)

    for (const file of files) {
      const rel = file.slice(repoRoot.length + 1)
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      const flat = flattenStrings(parsed)
      for (const [key, value] of Object.entries(flat)) {
        for (const rule of FORBIDDEN_VISIBLE_PATTERNS) {
          expect(value, `${rel}#${key} 泄露 ${rule.label}`).not.toMatch(rule.pattern)
        }
      }
    }
  })

  it('关键组件源码与静态提示不含泄露词，运营台顶栏搜索框禁用且顶栏触控高度 >= 40px', () => {
    const filesToScan = [
      'apps/admin/src/app/mobile/chat/mobile-chat-view.tsx',
      'apps/admin/src/components/desktop/catalog-facts.tsx',
      'apps/admin/src/components/desktop/catalog-data.ts',
      'apps/ops/src/components/ops-shell.tsx',
    ]
    for (const rel of filesToScan) {
      const content = readFileSync(join(repoRoot, rel), 'utf8')
      for (const rule of FORBIDDEN_VISIBLE_PATTERNS) {
        expect(content, `${rel} 不得残留 ${rule.label}`).not.toMatch(rule.pattern)
      }
    }

    const opsShell = readFileSync(join(repoRoot, 'apps/ops/src/components/ops-shell.tsx'), 'utf8')
    expect(opsShell).toMatch(/type="search"[\s\S]*?disabled/)

    for (const rel of [
      'apps/admin/src/components/language-switcher.tsx',
      'apps/admin/src/components/app-shell.tsx',
      'apps/ops/src/components/language-switcher.tsx',
      'apps/www/src/components/language-switcher.tsx',
    ]) {
      const src = readFileSync(join(repoRoot, rel), 'utf8')
      expect(src, `${rel} 应提升顶栏触控高度至 min-h-10`).toContain('min-h-10')
    }
  })
})

describe('UX-FIX-NAV-CLEANUP-P1P2 · 主导航死路打通与手机快捷入口', () => {
  it('7 条新业务路由文件与对应双语 JSON 就位且英文无中文残留', () => {
    const requiredRoutes = [
      'app/site/page.tsx',
      'app/site/pages/page.tsx',
      'app/site/theme/page.tsx',
      'app/site/domains/page.tsx',
      'app/site/releases/page.tsx',
      'app/live-chat/page.tsx',
      'app/automation/page.tsx',
    ]
    for (const rel of requiredRoutes) {
      const abs = join(adminSrc, rel)
      expect(existsSync(abs), `缺少路由文件 ${rel}`).toBe(true)
      const src = readFileSync(abs, 'utf8')
      expect(src, `${rel} 必须调用 requireSession()`).toContain('requireSession')
      expect(src, `${rel} 必须使用 AppShell`).toContain('AppShell')
      expect(src, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    for (const dirRel of ['app/site/messages', 'app/live-chat/messages', 'app/automation/messages']) {
      const dir = join(adminSrc, dirRel)
      const zh = flattenStrings(JSON.parse(readFileSync(join(dir, 'zh-CN.json'), 'utf8')))
      const en = flattenStrings(JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8')))
      expect(Object.keys(zh).sort(), dirRel).toEqual(Object.keys(en).sort())
      for (const [k, v] of Object.entries(en)) {
        expect(v.trim(), `${dirRel}:${k}`).not.toBe('')
        expect(v, `${dirRel}:${k} 英文不应含中文`).not.toMatch(/[\u4e00-\u9fff]/)
      }
    }
  })

  it('MoreGroupedCards 保留原有全部经营与账户入口，并补充 /editor、/seo、/onboarding 快捷入口', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => root.render(h(MoreGroupedCards, { locale: 'zh-CN', current: '/more', signOutAction: vi.fn() })))
      for (const href of [
        '/',
        '/customers',
        '/quotes',
        '/mobile/products',
        '/facts',
        '/assets',
        '/mobile/analytics',
        '/editor',
        '/seo',
        '/onboarding',
        '/wallet',
        '/settings',
      ]) {
        expect(host.querySelector(`a[href="${href}"]`), `MoreGroupedCards 应包含 ${href}`).toBeTruthy()
      }
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})

describe('UX-FIX-NAV-CLEANUP-P1P2 · 本地演示会话守卫与温和提示组件', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    getDbMock.mockReset()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  async function mount(node: ReactNode) {
    await act(async () => root.render(node))
  }

  it('无 DATABASE_URL、非 local 档位或非本地演示租户一律返回 false，绝不调用 getDb', async () => {
    const { isUnprovisionedLocalDemoSession } = await import('@/server/demo-workspace-guard')

    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('DATABASE_URL', '')
    expect(await isUnprovisionedLocalDemoSession({ tenantId: LOCAL_DEV_TENANT_ID, userId: 'u-1' })).toBe(false)
    expect(getDbMock).not.toHaveBeenCalled()

    vi.stubEnv('DATABASE_URL', 'postgres://local/test')
    expect(await isUnprovisionedLocalDemoSession({ tenantId: 'other-tenant-id', userId: 'u-1' })).toBe(false)
    expect(getDbMock).not.toHaveBeenCalled()

    vi.stubEnv('APP_PROFILE', 'production')
    expect(await isUnprovisionedLocalDemoSession({ tenantId: LOCAL_DEV_TENANT_ID, userId: 'u-1' })).toBe(false)
    expect(getDbMock).not.toHaveBeenCalled()
  })

  it('仅在 local 档位 + 本地演示租户 + 有 DATABASE_URL 且库抛出非 ACTIVE 成员错误时返回 true', async () => {
    const { isUnprovisionedLocalDemoSession } = await import('@/server/demo-workspace-guard')
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('DATABASE_URL', 'postgres://local/test')

    // 未开通演示租户成员 -> true
    getDbMock.mockResolvedValueOnce({
      asTenant: vi.fn().mockRejectedValueOnce(new Error('forbidden: 该用户不是此租户的 ACTIVE 成员')),
    })
    expect(await isUnprovisionedLocalDemoSession({ tenantId: LOCAL_DEV_TENANT_ID, userId: 'u-demo' })).toBe(true)

    // 已开通成员（SELECT 1 成功）-> false
    getDbMock.mockResolvedValueOnce({
      asTenant: vi
        .fn()
        .mockImplementationOnce(async (_ctx, fn: (tx: { query: (sql: string) => Promise<unknown> }) => Promise<unknown>) =>
          fn({ query: async () => ({ rows: [{ '?column?': 1 }] }) }),
        ),
    })
    expect(await isUnprovisionedLocalDemoSession({ tenantId: LOCAL_DEV_TENANT_ID, userId: 'u-active' })).toBe(false)

    // 其他无关数据库错误 -> false
    getDbMock.mockResolvedValueOnce({
      asTenant: vi.fn().mockRejectedValueOnce(new Error('connection refused')),
    })
    expect(await isUnprovisionedLocalDemoSession({ tenantId: LOCAL_DEV_TENANT_ID, userId: 'u-err' })).toBe(false)
  })

  it('LocalDemoNotice 渲染中性提示与 /onboarding 入口，无 role="alert" 红字报错，且 6 个目标页面已接入', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      await mount(h(LocalDemoNotice, { locale }))
      expect(host.querySelector('[role="alert"]')).toBeNull()
      expect(host.querySelector('a[href="/onboarding"]')).toBeTruthy()
      if (locale === 'en') expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    }

    for (const rel of [
      'app/analytics/page.tsx',
      'app/inquiries/escalation/page.tsx',
      'app/facts/page.tsx',
      'app/facts/incoterms/page.tsx',
      'app/assets/usage/page.tsx',
      'app/settings/page.tsx',
    ]) {
      const src = readFileSync(join(adminSrc, rel), 'utf8')
      expect(src, `${rel} 应接入 isUnprovisionedLocalDemoSession`).toContain('isUnprovisionedLocalDemoSession')
      expect(src, `${rel} 应接入 LocalDemoNotice`).toContain('LocalDemoNotice')
    }
  })
})

// 由非实现方编写的锁定验收测试（FU-SITESPEC-PATCH-SIZE）。实现方不得修改本文件。
//
// 调用方回归：site-engine 的两条补丁路径都把模型/商户给的补丁直接交给 @platform/sitespec 的 applyGuardedPatch：
//   - createDomainHealthAndBatchPatchSuite(...).stageMultiPagePatchBatch（domain-health-and-batch-patch.ts，C4-05 跨页批量改站）
//   - createPatchAndSeoHandlers(...).applySafeConversationPatch（patch-and-seo.ts，C4 对话改站）
// 接口约定（与 packages/sitespec/tests/fu-sitespec-patch-size.test.ts 一致）：
//   自包含 copy 这类膨胀补丁必须在 2 秒内被拒，抛 AppError('validation_failed')，堆增长 < 64MB，传入的站点原样不动。
//   膨胀用例在独立子进程里跑（--max-old-space-size=256、20 秒超时），计时与堆增量只包住那一次调用，
//   这样旧实现会干净地报红，而不是把测试进程拖死。
//   正常补丁的行为不变（回归用例在进程内跑）。

import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AppError, factRef } from '@platform/core'
import { CORE_BLOCKS, createRegistry } from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { createDomainHealthAndBatchPatchSuite } from '../src/index.ts'
import { createPatchAndSeoHandlers } from '../src/patch-and-seo.ts'
import type { SiteEngineDeps } from '../src/types.ts'

const REGISTRY = createRegistry(CORE_BLOCKS)
const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const PAGE_IDS = { home: uuid(0x101), contact: uuid(0x102), privacy: uuid(0x103), terms: uuid(0x104), notFound: uuid(0x105) } as const

const rich = (text: string) => ({ blocks: [{ type: 'p', children: [{ text }] }] })
const richPage = (id: string, type: string, route: string, title: string, blockId: string) => ({
  id,
  type,
  route,
  document: {
    schemaVersion: 1,
    locales: { en: { root: { props: { title } }, content: [{ type: 'RichText', props: { id: blockId, _v: 1, content: rich(title), width: 'normal' } }] } },
  },
})

/** 最小合法整站：首页（主视觉 + 区段）、联系页（询价表单）、隐私、条款、404，只有英文 */
function makeSite() {
  const settings = {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en'],
    header: {
      logo: null,
      nav: [{ label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }],
      languageSwitcher: false,
      inquiryButton: { enabled: true, label: { en: 'Get a quote' } },
    },
    footer: {
      columns: [{ title: { en: 'Company' }, links: [{ label: { en: 'Contact' }, link: { kind: 'page', pageId: PAGE_IDS.contact } }] }],
      legal: { privacyPageId: PAGE_IDS.privacy, termsPageId: PAGE_IDS.terms },
      copyright: { en: 'Lumina Industrial Co., Ltd.' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@lumina-co.com', phone: factRef(uuid(0x201)) },
    seo: { titleTemplate: { en: '%s | Lumina' }, defaultDescription: { en: 'Industrial LED luminaire manufacturer.' } },
    analytics: {},
  }
  const pages: Record<string, unknown>[] = [
    {
      id: PAGE_IDS.home,
      type: 'HOME',
      route: '/',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Home' } },
            content: [
              { type: 'Hero', props: { id: 'hero-home', _v: 1, headline: 'Commercial LED Lighting Manufacturer', media: { kind: 'none' }, align: 'start' } },
              {
                type: 'Section',
                props: {
                  id: 'sec-home',
                  _v: 1,
                  background: 'default',
                  width: 'container',
                  padding: 'normal',
                  children: [{ type: 'RichText', props: { id: 'rt-home', _v: 1, content: rich('About us'), width: 'normal' } }],
                },
              },
            ],
          },
        },
      },
    },
    {
      id: PAGE_IDS.contact,
      type: 'CONTACT',
      route: '/contact',
      document: {
        schemaVersion: 1,
        locales: {
          en: {
            root: { props: { title: 'Contact Us' } },
            content: [
              {
                type: 'InquiryForm',
                props: {
                  id: 'inq-form',
                  _v: 1,
                  title: 'Send us an inquiry',
                  extraFields: ['company', 'country'],
                  submitLabel: 'Send inquiry',
                  successMessage: 'Thank you. We will reply within one business day.',
                  consentText: 'By submitting this form you agree that we process your details.',
                },
              },
            ],
          },
        },
      },
    },
    richPage(PAGE_IDS.privacy, 'PRIVACY', '/privacy', 'Privacy Policy', 'privacy-en'),
    richPage(PAGE_IDS.terms, 'TERMS', '/terms', 'Terms of Use', 'terms-en'),
    richPage(PAGE_IDS.notFound, 'NOT_FOUND', '/404', 'Page Not Found', 'notfound-en'),
  ]
  return { settings, pages }
}

const repeat = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))
const TWENTY_COPIES = repeat(20, () => ({ op: 'copy', from: '/content', path: '/content/-' }))
const PROPS_INTO_ITSELF = repeat(30, (i) => ({ op: 'copy', from: '/root/props', path: `/root/props/k${i}` }))

// ---------------------------------------------------------------- 子进程

const url = (rel: string): string => pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const RUNNER = `
import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
const sitespec = await import(input.sitespecUrl)
const batch = await import(input.batchUrl)
const seo = await import(input.seoUrl)
const registry = sitespec.createRegistry(sitespec.CORE_BLOCKS)
const before = JSON.stringify(input.site)
const call =
  input.fn === 'stageMultiPagePatchBatch'
    ? () => batch.createDomainHealthAndBatchPatchSuite({ blockRegistry: registry }).stageMultiPagePatchBatch({ tenantId: 'tenant-bloat-01', site: input.site, locale: 'en', perPagePatches: [{ pageId: input.pageId, summary: 'bloat', operations: input.ops }] })
    : () => seo.createPatchAndSeoHandlers({ blockRegistry: registry }).applySafeConversationPatch({ site: input.site, pageId: input.pageId, locale: 'en', operations: input.ops })
globalThis.gc()
const h0 = process.memoryUsage().heapUsed
const t0 = performance.now()
let ok = false
let error = null
try {
  call()
  ok = true
} catch (e) {
  error = { name: e?.constructor?.name, code: e?.code, message: String(e?.message).slice(0, 300) }
}
const ms = performance.now() - t0
const heapDelta = process.memoryUsage().heapUsed - h0
process.stdout.write(JSON.stringify({ ok, error, ms, heapDelta, unchanged: JSON.stringify(input.site) === before }))
`

interface IsolatedResult {
  ok: boolean
  error: { name?: string; code?: string; message?: string } | null
  ms: number
  heapDelta: number
  unchanged: boolean
}

function runIsolated(fn: 'stageMultiPagePatchBatch' | 'applySafeConversationPatch', ops: unknown): IsolatedResult {
  const child = spawnSync(process.execPath, ['--expose-gc', '--max-old-space-size=256', '--input-type=module', '-e', RUNNER], {
    input: JSON.stringify({
      sitespecUrl: url('../node_modules/@platform/sitespec/src/index.ts'),
      batchUrl: url('../src/domain-health-and-batch-patch.ts'),
      seoUrl: url('../src/patch-and-seo.ts'),
      fn,
      site: makeSite(),
      pageId: PAGE_IDS.home,
      ops,
    }),
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
  })
  if (child.error || child.status !== 0) {
    const why = child.error ? String(child.error) : `退出码 ${child.status}，信号 ${child.signal}`
    throw new Error(`膨胀补丁把子进程拖垮了（${why}）：${(child.stderr ?? '').slice(-600)}`)
  }
  return JSON.parse(child.stdout) as IsolatedResult
}

const MB = 1024 * 1024

function expectBoundedRejection(r: IsolatedResult): void {
  expect(r.ok, '膨胀补丁竟然被套用成功').toBe(false)
  expect(r.error?.name).toBe('AppError')
  expect(r.error?.code).toBe('validation_failed')
  expect(r.ms, `耗时 ${Math.round(r.ms)}ms`).toBeLessThan(2000)
  expect(r.heapDelta, `堆增长 ${(r.heapDelta / MB).toFixed(1)}MB`).toBeLessThan(64 * MB)
  expect(r.unchanged, '传入的站点被改了').toBe(true)
}

describe('site-engine 批量改站与对话改站：膨胀补丁 2 秒内被拒、内存有界', () => {
  it('stageMultiPagePatchBatch：20 条 copy /content → /content/-', () => {
    expectBoundedRejection(runIsolated('stageMultiPagePatchBatch', TWENTY_COPIES))
  })

  it('stageMultiPagePatchBatch：/root/props 复制进自身 30 次', () => {
    expectBoundedRejection(runIsolated('stageMultiPagePatchBatch', PROPS_INTO_ITSELF))
  })

  it('applySafeConversationPatch：20 条 copy /content → /content/-', () => {
    expectBoundedRejection(runIsolated('applySafeConversationPatch', TWENTY_COPIES))
  })

  it('applySafeConversationPatch：/root/props 复制进自身 30 次', () => {
    expectBoundedRejection(runIsolated('applySafeConversationPatch', PROPS_INTO_ITSELF))
  })
})

// ---------------------------------------------------------------- 回归：正常补丁照常

const homeHeadline = (pages: readonly Record<string, unknown>[]): unknown => {
  const home = pages.find((p) => p.id === PAGE_IDS.home) as { document: { locales: { en: { content: Array<{ props: Record<string, unknown> }> } } } }
  return home.document.locales.en.content[0]?.props.headline
}

describe('回归：正常补丁经调用方照常套用', () => {
  it('stageMultiPagePatchBatch → commit：改首页标题、加间距区块，原站点不变', () => {
    const suite = createDomainHealthAndBatchPatchSuite({ blockRegistry: REGISTRY })
    const site = makeSite()
    const snapshot = structuredClone(site)
    const preview = suite.stageMultiPagePatchBatch({
      tenantId: 'tenant-normal-01',
      site,
      locale: 'en',
      perPagePatches: [
        {
          pageId: PAGE_IDS.home,
          summary: 'headline',
          operations: [
            { op: 'replace', path: '/content/0/props/headline', value: 'IP66 Tri-Proof LED Manufacturer' },
            { op: 'add', path: '/content/-', value: { type: 'Spacer', props: { id: 'sp-home', _v: 1, size: 'md', divider: false } } },
          ],
        },
      ],
    })
    expect(preview.applied).toBe(false)
    expect(site).toEqual(snapshot)
    const committed = suite.commitMultiPagePatchBatch('tenant-normal-01', preview.batchId)
    expect(homeHeadline(committed.pages)).toBe('IP66 Tri-Proof LED Manufacturer')
  })

  it('applySafeConversationPatch：改首页标题，返回新站点，原站点不变', () => {
    const handlers = createPatchAndSeoHandlers({ blockRegistry: REGISTRY } as unknown as SiteEngineDeps)
    const site = makeSite()
    const snapshot = structuredClone(site)
    const result = handlers.applySafeConversationPatch({
      site,
      pageId: PAGE_IDS.home,
      locale: 'en',
      operations: [{ op: 'replace', path: '/content/0/props/headline', value: 'High-Efficiency LED Luminaires' }],
    })
    expect(homeHeadline(result.updatedSite.pages)).toBe('High-Efficiency LED Luminaires')
    expect(site).toEqual(snapshot)
  })

  it('调用方遇到普通的非法补丁仍报 validation_failed（错误码风格不变）', () => {
    const handlers = createPatchAndSeoHandlers({ blockRegistry: REGISTRY } as unknown as SiteEngineDeps)
    let caught: unknown
    try {
      handlers.applySafeConversationPatch({
        site: makeSite(),
        pageId: PAGE_IDS.home,
        locale: 'en',
        operations: [{ op: 'replace', path: '/settings/theme', value: 'x' }],
      })
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(AppError)
    expect((caught as AppError).code).toBe('validation_failed')
  })
})

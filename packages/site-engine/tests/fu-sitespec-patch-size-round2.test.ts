// 由非实现方编写的锁定验收测试（FU-SITESPEC-PATCH-SIZE 第二轮，独立审查发现）。实现方不得修改本文件。
//
// 调用方回归（与 packages/sitespec/tests/fu-sitespec-patch-size-round2.test.ts 同一组约定）：
//   M1（中）applyGuardedPatch 每条操作之后全量遍历整份文档，O(操作数 × 文档大小)。stageMultiPagePatchBatch 对每一页都调用它，
//   多页批量时耗时成倍放大。
// 接口约定：
//   一次 stageMultiPagePatchBatch 覆盖整站 5 页，每页 200 条操作（op0 往 /root/props/x 加 12 万个 {a:0}、约 971KB，
//   中间 198 条 replace /root/props/title，最后 remove /root/props/x），结果是合法站点，必须暂存成功；
//   在子进程里只计这一次调用，总耗时 < 3000ms；随后 commit 得到的每页标题是最后一条 replace 的值、x 已不存在；
//   传入的站点原样不动。子进程 --max-old-space-size=1024、60 秒超时。

import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { factRef } from '@platform/core'
import { describe, expect, it } from 'vitest'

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

const url = (rel: string): string => pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const RUNNER = `
import { readFileSync } from 'node:fs'
const input = JSON.parse(readFileSync(0, 'utf8'))
const sitespec = await import(input.sitespecUrl)
const batch = await import(input.batchUrl)
const registry = sitespec.createRegistry(sitespec.CORE_BLOCKS)
const suite = batch.createDomainHealthAndBatchPatchSuite({ blockRegistry: registry })
const before = JSON.stringify(input.site)
const t0 = performance.now()
let preview = null
let error = null
try {
  preview = suite.stageMultiPagePatchBatch({ tenantId: 'tenant-perf-01', site: input.site, locale: 'en', perPagePatches: input.perPagePatches })
} catch (e) {
  error = { name: e?.constructor?.name, code: e?.code, message: String(e?.message).slice(0, 300) }
}
const ms = performance.now() - t0
let pages = null
if (preview) {
  const committed = suite.commitMultiPagePatchBatch('tenant-perf-01', preview.batchId)
  pages = committed.pages.map((p) => ({ id: p.id, title: p.document.locales.en.root.props.title, hasX: Object.hasOwn(p.document.locales.en.root.props, 'x') }))
}
process.stdout.write(JSON.stringify({ ok: preview !== null, error, ms, affected: preview ? preview.affectedPages.length : 0, pages, unchanged: JSON.stringify(input.site) === before }))
`

interface BatchResult {
  ok: boolean
  error: { name?: string; code?: string; message?: string } | null
  ms: number
  affected: number
  pages: { id: string; title: unknown; hasX: boolean }[] | null
  unchanged: boolean
}

const ALL_PAGES = Object.values(PAGE_IDS)

/** 一页的最坏补丁：先撑到约 971KB，再做 198 条小改动，最后删掉大值 */
function worstPagePatch(pageId: string) {
  const operations: { op: 'add' | 'replace' | 'remove'; path: string; value?: unknown }[] = [
    { op: 'add', path: '/root/props/x', value: repeat(120_000, () => ({ a: 0 })) },
  ]
  for (let i = 0; i < 198; i++) operations.push({ op: 'replace', path: '/root/props/title', value: `Title ${i}` })
  operations.push({ op: 'remove', path: '/root/props/x' })
  return { pageId, summary: 'worst case', operations }
}

function runBatch(): BatchResult {
  const child = spawnSync(process.execPath, ['--max-old-space-size=1024', '--input-type=module', '-e', RUNNER], {
    input: JSON.stringify({
      sitespecUrl: url('../node_modules/@platform/sitespec/src/index.ts'),
      batchUrl: url('../src/domain-health-and-batch-patch.ts'),
      site: makeSite(),
      perPagePatches: ALL_PAGES.map(worstPagePatch),
    }),
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  })
  if (child.error || child.status !== 0) {
    const why = child.error ? String(child.error) : `退出码 ${child.status}，信号 ${child.signal}`
    throw new Error(`子进程没有正常结束（${why}）：${(child.stderr ?? '').slice(-600)}`)
  }
  return JSON.parse(child.stdout) as BatchResult
}

describe('M1：stageMultiPagePatchBatch 多页最坏构造总耗时有界', () => {
  it('前提：整站 5 页、每页 200 条操作', () => {
    expect(ALL_PAGES).toHaveLength(5)
    for (const id of ALL_PAGES) expect(worstPagePatch(id).operations).toHaveLength(200)
  })

  it('5 页 × 200 条（每页中途约 971KB）：暂存成功、总耗时 < 3000ms，commit 后标题已改、x 已删，原站点不变', () => {
    const r = runBatch()
    expect(r.error, '应当暂存成功').toBeNull()
    expect(r.ok).toBe(true)
    expect(r.ms, `stageMultiPagePatchBatch 耗时 ${Math.round(r.ms)}ms，约定 < 3000ms`).toBeLessThan(3000)
    expect(r.affected).toBe(5)
    expect(r.unchanged, '传入的站点被改了').toBe(true)
    expect(r.pages?.map((p) => p.id).sort()).toEqual([...ALL_PAGES].sort())
    for (const p of r.pages ?? []) expect(p, p.id).toEqual({ id: p.id, title: 'Title 197', hasX: false })
  }, 120_000)
})

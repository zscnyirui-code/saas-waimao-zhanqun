// B1-03: the asset library says for every upload whether the safety check is still to come, passed or refused it, in English and
// Chinese, on the phone list and the desktop workbench. The real page is rendered with real rows; nothing is "passed" while PENDING.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn(), locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => env.locale, getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  usePathname: () => '/assets',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))

import AssetsPage from '@/app/assets/page'
import { storeUpload } from '@/server/asset-upload'

const png = (label: string) =>
  new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16), Buffer.from(label)]))
const TEXT = {
  en: {
    waiting: 'Waiting for the safety check',
    passed: 'Passed the safety check',
    virus: 'Refused: a virus was found (Eicar-Test-Signature)',
    disguised: 'Refused: the content does not match the file type',
    other: 'Refused by the safety check',
  },
  'zh-CN': {
    waiting: '等待安全检查',
    passed: '已通过安全检查',
    virus: '已拒绝：发现病毒（Eicar-Test-Signature）',
    disguised: '已拒绝：文件内容与类型不符',
    other: '已拒绝：未通过安全检查',
  },
} as const

describe('safety check state in the asset library', () => {
  let tdb: TestDb
  let root = ''
  const sql = <T>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })
  const setScan = (status: string, reason: string | null) => sql('UPDATE source_file SET scan_status = $1, scan_reason = $2', [status, reason])
  /** the phone list and the desktop workbench of the page, as text */
  const views = async (locale: keyof typeof TEXT) => {
    env.locale = locale
    const html = renderToStaticMarkup(await AssetsPage({ searchParams: Promise.resolve({}) }))
    const list = /<ul data-mobile-stored-assets[\s\S]*?<\/ul>/.exec(html)?.[0] ?? ''
    expect(list).toContain('lamp.png')
    const desktop = html.replace(list, '')
    expect(desktop).toContain('lamp.png')
    return { phone: list, desktop }
  }
  const expectOnly = async (which: keyof (typeof TEXT)['en']) => {
    for (const locale of ['en', 'zh-CN'] as const) {
      for (const [view, html] of Object.entries(await views(locale))) {
        for (const [key, words] of Object.entries(TEXT[locale])) {
          expect(html.includes(words), `${locale} ${view}: "${words}"`).toBe(key === which)
        }
      }
    }
  }

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'scan-ui-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
    const [t] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('acme', 'Acme', '甲', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const [u] = await sql<{ id: string }>("INSERT INTO user_account (email, display_name) VALUES ('owner@acme.test', 'Owner') RETURNING id")
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
    env.session = { tenantId: String(t?.id), userId: String(u?.id) }
    const body = png('lamp')
    const meta = { fileName: 'lamp.png', mimeType: 'image/png', sizeBytes: body.byteLength, group: 'product', originKind: 'uploaded' } as const
    await storeUpload(db, env.session as never, root, meta, body)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('says a fresh upload is waiting', () => expectOnly('waiting'))
  it('says passed only for a file marked clean', async () => {
    await setScan('CLEAN', null)
    await expectOnly('passed')
  })
  it('says why a file was refused, in the language of the page', async () => {
    await setScan('REJECTED', 'virus found: Eicar-Test-Signature')
    await expectOnly('virus')
    await setScan('REJECTED', 'the content does not match the file extension')
    await expectOnly('disguised')
  })
  it('keeps an unknown reason out of the page instead of showing an internal text', async () => {
    await setScan('REJECTED', 'E_INTERNAL_17')
    await expectOnly('other')
    expect((await views('zh-CN')).phone).not.toContain('E_INTERNAL_17')
  })
  it('claims no check for a picture that has no uploaded file behind it', async () => {
    await sql('UPDATE asset SET source_file_id = NULL')
    env.locale = 'en'
    const html = renderToStaticMarkup(await AssetsPage({ searchParams: Promise.resolve({}) }))
    expect(html).toContain('data-mobile-stored-assets')
    for (const words of Object.values(TEXT.en)) expect(html).not.toContain(words)
  })
})

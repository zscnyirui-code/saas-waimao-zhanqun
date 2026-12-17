// @vitest-environment happy-dom
// ADM-EDITOR-PUBLISH-RELEASE（Wave-1 P0 · 编辑器顶栏发布按钮直连 #1215 publishSiteReleaseInDb + STOREFRONT_STATIC_ROOT 原子静态落盘锁测）：
// 1) 配置 STOREFRONT_STATIC_ROOT 时，EditorClient 点击顶栏「发布」直连原子静态落盘管线，写入 objects/ + routes/ + releases/*.manifest.json，
//    独立冷启动边缘运行时从磁盘逐字节读回一致，且弹窗以 zh-CN / en 双语展示真实版本号、发布编号、落盘路径前缀、静态落盘状态与生效域名，零静态占位提示、零宿主机绝对路径泄露；
// 2) 静态落盘中途故障时数据库发布事务与磁盘路由指针原子回滚，线上完整保留旧版，双语 UI 明确提示发布失败与旧版保留回滚状态，故障恢复后重试发布推进新版本；
// 3) 同源 HTTP 路由 POST /api/editor/publish 强制会话鉴权、Origin 校验与严格请求体白名单（拒绝伪造 tenantId），直连同一原子静态落盘管线；
// 4) publishAction 预检只读不落库不落盘，且 expectedDraftVersion / 未存画布 / 异站版本守卫行为 100% 保持兼容。
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { EdgeRoutePointer, StoredObjectMeta } from '@platform/adapters'
import { createAdapterSuite } from '@platform/adapters'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import type { StaticReleaseDiskManifest } from '@platform/renderer/release-writer'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishAction, saveDraftAction } from '@/app/editor/actions'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { configureStorefrontPublishTarget, getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'
import type { AdminSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createSiteEngine } from '../../../packages/site-engine/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const { sessionRef, getDbMock, uiLocaleRef } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
  uiLocaleRef: { current: 'zh-CN' as EnabledAdminLocale },
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => uiLocaleRef.current }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))

const FORBIDDEN_PLACEHOLDER_RE = /第一版仅校验|仅校验，不入库|first version only validates|nothing is saved|本地演示|\bdemo\b/i

/** 模拟跨进程只读挂载 STOREFRONT_STATIC_ROOT 的买家站边缘 Worker（零内存共享，全部从磁盘 routes/ + releases/*.manifest.json + objects/ 读取） */
function createColdDiskStorefrontWorker(staticRootDir: string) {
  const rootDir = path.resolve(staticRootDir)
  const baseRuntime = createPlatformBackendRuntime()
  const localSuite = createAdapterSuite({ profile: 'local' })

  const diskStorage: typeof localSuite.storage = {
    ...localSuite.storage,
    async getObject(input) {
      const objFile = path.resolve(rootDir, 'objects', ...input.path.replace(/^\/+/, '').split('/').filter(Boolean))
      const metaFile = `${objFile}.__meta__.json`
      try {
        const [rawBody, rawMeta] = await Promise.all([readFile(objFile), readFile(metaFile, 'utf8')])
        const parsedMeta = JSON.parse(rawMeta) as StoredObjectMeta
        if (parsedMeta.tenantId !== input.tenantId) return null
        return { meta: parsedMeta, body: new Uint8Array(rawBody) }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
  }

  const diskEdgeKv: typeof localSuite.edgeKv = {
    ...localSuite.edgeKv,
    async resolveHost(hostname) {
      const normalized = hostname.trim().toLowerCase().replace(/\.+$/, '')
      if (!normalized) return null
      try {
        const raw = await readFile(path.resolve(rootDir, 'routes', `${encodeURIComponent(normalized)}.json`), 'utf8')
        return JSON.parse(raw) as EdgeRoutePointer
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
  }

  const rawSiteEngine = createSiteEngine({
    edgeKv: diskEdgeKv,
    storage: diskStorage,
    customDomain: localSuite.customDomain,
    blockRegistry: coreRegistry,
    platformSiteRootDomain: 'sites.neutral-host.test',
    adminControlPlaneDomain: 'admin.neutral-host.test',
  })

  const hydrated = new Map<string, string>()
  const siteEngine: typeof rawSiteEngine = {
    ...rawSiteEngine,
    async handleStorefrontRequest(req, nowMs) {
      const normalizedHost = req.hostname.trim().toLowerCase().replace(/\.+$/, '')
      const ptr = normalizedHost ? await diskEdgeKv.resolveHost(normalizedHost) : null
      if (ptr?.tenantId && ptr.releaseId) {
        try {
          const manifestRaw = await readFile(path.resolve(rootDir, 'releases', ptr.tenantId, `${ptr.releaseId}.manifest.json`), 'utf8')
          const manifest = JSON.parse(manifestRaw) as StaticReleaseDiskManifest
          const stamp = `${manifest.trustLevel}::${manifest.servingState}::${manifest.writtenAtIso}`
          const key = `${ptr.tenantId}::${ptr.releaseId}`
          if (hydrated.get(key) !== stamp) {
            await rawSiteEngine.publishStaticRelease({
              tenantId: ptr.tenantId,
              releaseId: ptr.releaseId,
              trustLevel: manifest.trustLevel,
              servingState: manifest.servingState,
              redirectMap: manifest.redirectMap,
              files: {},
            })
            hydrated.set(key, stamp)
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
        }
      }
      return rawSiteEngine.handleStorefrontRequest(req, nowMs)
    },
  }

  return createStorefrontWorker({
    runtime: {
      ...baseRuntime,
      adapters: {
        ...baseRuntime.adapters,
        storage: diskStorage,
        edgeKv: diskEdgeKv,
      },
      siteEngine,
    },
  })
}

function buildVerifiedHomePage(headline: string, staffFactId: string, locale: 'zh-CN' | 'en'): PageData {
  const zh = locale === 'zh-CN'
  return {
    root: {
      props: {
        title: headline,
        description: zh ? `${headline} 外贸制造官方站点` : `${headline} official export manufacturing storefront`,
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-editor-atomic-1',
          _v: 1,
          headline,
          subheadline: zh ? '工厂直供工业照明设备' : 'Factory-direct industrial lighting solutions',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-editor-atomic-1',
          _v: 1,
          title: zh ? '工厂规模' : 'Factory Scale',
          items: [{ label: zh ? '员工人数' : 'Team Size', value: { $fact: staffFactId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-editor-atomic-1',
          _v: 1,
          title: zh ? '获取报价' : 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: zh ? '发送询盘' : 'Send Inquiry',
          consentText: zh ? '我们仅在回复本次商务询盘范围内处理您的联系信息。' : 'We process contact details solely to reply to your inquiry.',
          successMessage: zh ? '感谢您的询盘，我们将尽快回复。' : 'Thank you. Our team will respond shortly.',
        },
      },
    ],
  }
}

describe('ADM-EDITOR-PUBLISH-RELEASE — 编辑器顶栏发布直连 #1215 STOREFRONT_STATIC_ROOT 原子静态落盘闭环', () => {
  let fixture: TestDb
  let db: Db
  let hostEl: HTMLDivElement | null = null
  let root: Root | null = null
  const tempDirs: string[] = []
  const outboundFetchGuard = vi.fn(() => {
    throw new Error('Outbound network requests must not be called')
  })

  async function makeTempStaticRoot(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  async function seedMerchantWorkspace(slugPrefix: string) {
    const tenantId = randomUUID()
    const siteId = randomUUID()
    const ownerId = randomUUID()
    const salesId = randomUUID()
    const slug = `${slugPrefix}-${tenantId.slice(0, 8)}`
    const hostname = `${slug}.sites.neutral-host.test`

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Editor Atomic Luminaire Co Ltd', '瑞光照明制造有限公司', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, $2, 'Workspace Owner'), ($3::uuid, $4, 'Workspace Sales')`,
        [ownerId, `owner-${slug}@example.test`, salesId, `sales-${slug}@example.test`],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'), ($1::uuid, $3::uuid, 'SALES', 'ACTIVE')`,
        [tenantId, ownerId, salesId],
      )
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[])`, [
        siteId,
        tenantId,
      ])
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [hostname, tenantId, siteId],
      )
    })

    const owner: AdminSession = { tenantId, userId: ownerId }
    const sales: AdminSession = { tenantId, userId: salesId }
    const repos = createPgDatabaseRepositories(db)
    const draftFact = await repos.createDraftFactInDb({
      tenantId,
      userId: ownerId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 185 },
    })
    const factId = (await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: ownerId }, factId: draftFact.id })).confirmed.id

    const enHomeV1 = buildVerifiedHomePage('Raylight Export Home V1', factId, 'en')
    const zhHomeV1 = buildVerifiedHomePage('瑞光外贸首页 V1', factId, 'zh-CN')
    const created = await createHomeDraft(db, owner, siteId, 'en', enHomeV1)
    const savedZh = await saveDraft(db, owner, {
      pageId: created.pageId,
      locale: 'zh-CN',
      baseVersion: 1,
      data: toPuckData(zhHomeV1),
      requiredBlockIds: requiredBlockIdsOf(enHomeV1),
      uiLocale: 'zh-CN',
    })
    if (!savedZh.ok) throw new Error('Failed to seed zh-CN home draft')

    return {
      tenantId,
      siteId,
      pageId: created.pageId,
      draftVersion: savedZh.draftVersion,
      hostname,
      factId,
      owner,
      sales,
      enHomeV1,
      zhHomeV1,
    }
  }

  async function queryReleaseTruth(siteId: string, hostname: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const site = (await tx.query<{ current_release_id: string | null }>('SELECT current_release_id FROM site WHERE id = $1::uuid', [siteId])).rows[0]
      const route = (await tx.query<{ release_id: string | null }>('SELECT release_id FROM edge_route WHERE hostname = $1', [hostname])).rows[0]
      const releases = (
        await tx.query<{ id: string; status: string; storage_prefix: string | null; spec_version_id: string }>(
          'SELECT id, status, storage_prefix, spec_version_id FROM site_release WHERE site_id = $1::uuid ORDER BY created_at ASC, id ASC',
          [siteId],
        )
      ).rows
      const specs = (
        await tx.query<{ id: string; version: number }>('SELECT id, version FROM site_spec_version WHERE site_id = $1::uuid ORDER BY version ASC', [siteId])
      ).rows
      return {
        currentReleaseId: site?.current_release_id ?? null,
        edgeRouteReleaseId: route?.release_id ?? null,
        releases,
        specs,
      }
    })
  }

  async function mountEditorClient(params: { locale: EnabledAdminLocale; initialPage: PageData; siteId: string; pageId: string; draftVersion: number }) {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    hostEl?.remove()
    hostEl = document.createElement('div')
    document.body.append(hostEl)
    root = createRoot(hostEl)
    uiLocaleRef.current = params.locale

    const children = h(EditorClient, {
      initialPage: params.initialPage,
      locale: params.locale,
      requiredBlockIds: requiredBlockIdsOf(params.initialPage),
      persisted: {
        siteId: params.siteId,
        pageId: params.pageId,
        draftVersion: params.draftVersion,
      },
      currentRoute: '/',
    })
    await act(async () => {
      root?.render(h(NextIntlClientProvider, { locale: params.locale, messages: MESSAGES[params.locale], timeZone: 'UTC', children }))
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40))
    })
    return hostEl
  }

  function findButton(container: HTMLElement, label: string): HTMLButtonElement {
    const btn = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.trim() === label)
    if (!btn) throw new Error(`Button not found: ${label}`)
    return btn
  }

  async function clickPublishAndWait(container: HTMLElement, label: string): Promise<HTMLElement> {
    await act(async () => {
      findButton(container, label).click()
    })
    return vi.waitFor(
      async () => {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15))
        })
        const busy = container.getAttribute('aria-busy') === 'true' || container.querySelector('[aria-busy="true"]') !== null
        if (busy) throw new Error('Publish still busy')
        const statusEl = container.querySelector<HTMLElement>('[data-publish-status]')
        if (!statusEl) throw new Error('Publish status element not rendered yet')
        return statusEl
      },
      { timeout: 15_000, interval: 20 },
    )
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: true })
    db = createEntryDb(fixture.appDriver, 'admin')
  }, 120_000)

  beforeEach(() => {
    const display = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
    display.happyDOM.setViewport({ width: 390, height: 844 })
    getDbMock.mockReset().mockResolvedValue(db)
    sessionRef.current = null
    uiLocaleRef.current = 'zh-CN'
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('fetch', outboundFetchGuard.mockClear())
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    hostEl?.remove()
    hostEl = null
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    sessionRef.current = null
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    expect(outboundFetchGuard).not.toHaveBeenCalled()
  })

  afterAll(async () => {
    await fixture?.close()
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('1. EditorClient 顶栏发布按钮直连 STOREFRONT_STATIC_ROOT 原子静态落盘：写入 objects/routes/manifest，冷启动 Worker 读回一致，zh-CN 与 en 双语展示真实版本与路径状态且无静态占位提示', async () => {
    const staticRoot = await makeTempStaticRoot('adm-editor-publish-root-1-')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()

    const ws = await seedMerchantWorkspace('editor-atomic-ok')
    sessionRef.current = ws.owner

    // (a) zh-CN 编辑器点击顶栏「发布」-> 真实落库 + 原子落盘 v1
    const containerZh = await mountEditorClient({
      locale: 'zh-CN',
      initialPage: ws.zhHomeV1,
      siteId: ws.siteId,
      pageId: ws.pageId,
      draftVersion: ws.draftVersion,
    })

    await clickPublishAndWait(containerZh, MESSAGES['zh-CN'].editor.publish)

    const okBoxZh = containerZh.querySelector<HTMLElement>('[data-publish-status="ok"]')
    expect(okBoxZh, 'zh-CN 发布成功状态面板').not.toBeNull()
    expect(okBoxZh?.getAttribute('role')).toBe('status')
    expect(okBoxZh?.textContent).toContain('版本 v1 已上线')
    expect(containerZh.textContent ?? '').not.toMatch(FORBIDDEN_PLACEHOLDER_RE)
    // 绝不向前端 DOM 泄露服务器宿主机 STOREFRONT_STATIC_ROOT 绝对目录路径
    expect(containerZh.textContent ?? '').not.toContain(staticRoot)

    const prefixElZh = okBoxZh?.querySelector<HTMLElement>('[data-publish-storage-prefix]')
    expect(prefixElZh).not.toBeNull()
    const v1Prefix = prefixElZh?.getAttribute('data-publish-storage-prefix') ?? ''
    expect(v1Prefix).toMatch(new RegExp(`^releases/${ws.tenantId}/[0-9a-f-]+/$`))
    expect(prefixElZh?.textContent).toContain(`落盘路径前缀：${v1Prefix}`)

    const modeElZh = okBoxZh?.querySelector<HTMLElement>('[data-publish-artifact-mode]')
    expect(modeElZh?.getAttribute('data-publish-artifact-mode')).toBe('static_root')
    expect(modeElZh?.textContent).toContain('静态落盘状态')

    const hostElZh = okBoxZh?.querySelector<HTMLElement>('[data-publish-hostname]')
    expect(hostElZh?.getAttribute('data-publish-hostname')).toBe(ws.hostname)
    expect(hostElZh?.textContent).toContain(ws.hostname)

    const truthV1 = await queryReleaseTruth(ws.siteId, ws.hostname)
    const v1ReleaseId = truthV1.currentReleaseId ?? ''
    expect(v1ReleaseId).not.toBe('')
    expect(v1Prefix).toBe(`releases/${ws.tenantId}/${v1ReleaseId}/`)
    expect(okBoxZh?.textContent).toContain(v1ReleaseId)

    // 核对 STOREFRONT_STATIC_ROOT 磁盘三件套：routes/<hostname>.json + releases/<tenantId>/<releaseId>.manifest.json + objects/...
    const routeJsonRaw = await readFile(path.join(staticRoot, 'routes', `${encodeURIComponent(ws.hostname)}.json`), 'utf8')
    expect(JSON.parse(routeJsonRaw)).toEqual({
      hostname: ws.hostname,
      tenantId: ws.tenantId,
      releaseId: v1ReleaseId,
      storagePrefix: `releases/${ws.tenantId}/${v1ReleaseId}`,
    })

    const manifestRaw = await readFile(path.join(staticRoot, 'releases', ws.tenantId, `${v1ReleaseId}.manifest.json`), 'utf8')
    const manifestV1 = JSON.parse(manifestRaw) as StaticReleaseDiskManifest
    expect(manifestV1).toMatchObject({
      schemaVersion: 1,
      tenantId: ws.tenantId,
      releaseId: v1ReleaseId,
      hostname: ws.hostname,
      storagePrefix: `releases/${ws.tenantId}/${v1ReleaseId}`,
      trustLevel: 'T0',
      servingState: 'NORMAL',
    })
    expect(manifestV1.filePaths).toContain('index.html')

    // 独立冷启动买家站边缘 Worker 只读挂载同一 STOREFRONT_STATIC_ROOT，按真实 Host 头读回页面与磁盘字节一致，且 T0 清单水合生效
    const coldWorker = createColdDiskStorefrontWorker(staticRoot)
    const workerResV1 = await coldWorker.fetch(new Request(`https://${ws.hostname}/zh-CN/`))
    expect(workerResV1.status).toBe(200)
    expect(workerResV1.headers.get('x-robots-tag')).toContain('noindex')
    const workerBytesZhV1 = Buffer.from(await workerResV1.arrayBuffer())
    expect(workerBytesZhV1.toString('utf8')).toContain('瑞光外贸首页 V1')
    const diskBytesZhV1 = await readFile(path.join(staticRoot, 'objects', 'releases', ws.tenantId, v1ReleaseId, 'zh-CN', 'index.html'))
    expect(Buffer.compare(workerBytesZhV1, diskBytesZhV1)).toBe(0)

    // (b) 保存英文草稿 v2 后，在 en 语种下通过 EditorClient 点击顶栏「Publish」发布 v2
    const enHomeV2 = buildVerifiedHomePage('Raylight Export Home V2', ws.factId, 'en')
    const savedEnV2 = await saveDraftAction(ws.pageId, 'en', ws.draftVersion, toPuckData(enHomeV2))
    expect(savedEnV2).toEqual({ ok: true, draftVersion: ws.draftVersion + 1 })

    const containerEn = await mountEditorClient({
      locale: 'en',
      initialPage: enHomeV2,
      siteId: ws.siteId,
      pageId: ws.pageId,
      draftVersion: ws.draftVersion + 1,
    })

    await clickPublishAndWait(containerEn, MESSAGES.en.editor.publish)

    const okBoxEn = containerEn.querySelector<HTMLElement>('[data-publish-status="ok"]')
    expect(okBoxEn, 'en 发布成功状态面板').not.toBeNull()
    expect(okBoxEn?.textContent).toContain('Version v2 is live')
    expect(okBoxEn?.querySelector('[data-publish-artifact-mode]')?.getAttribute('data-publish-artifact-mode')).toBe('static_root')
    expect(okBoxEn?.querySelector('[data-publish-artifact-mode]')?.textContent).toContain('Static disk status:')
    expect(okBoxEn?.querySelector('[data-publish-storage-prefix]')?.textContent).toContain('Artifact path prefix:')
    expect(okBoxEn?.querySelector('[data-publish-hostname]')?.textContent).toContain(`Active host: ${ws.hostname}`)
    expect(containerEn.textContent ?? '').not.toMatch(FORBIDDEN_PLACEHOLDER_RE)
    expect(containerEn.textContent ?? '').not.toContain(staticRoot)

    // 不重启 coldWorker 热读同一域名，立即读到新发布的 V2 英文首页
    const workerResV2 = await coldWorker.fetch(new Request(`https://${ws.hostname}/`))
    expect(workerResV2.status).toBe(200)
    expect(await workerResV2.text()).toContain('Raylight Export Home V2')
  }, 120_000)

  it('2. 落盘中途中断时回滚 DB 与路由并完整保留旧版 V1，EditorClient 双语准确反馈失败与旧版保留状态；恢复后重试 V2 上线成功', async () => {
    const staticRoot = await makeTempStaticRoot('adm-editor-publish-root-2-')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()

    const ws = await seedMerchantWorkspace('editor-atomic-abort')
    sessionRef.current = ws.owner

    // 先在 EditorClient（zh-CN）完成 V1 正式上线，建立稳定线上版本基线
    const containerZh = await mountEditorClient({
      locale: 'zh-CN',
      initialPage: ws.zhHomeV1,
      siteId: ws.siteId,
      pageId: ws.pageId,
      draftVersion: ws.draftVersion,
    })
    await clickPublishAndWait(containerZh, MESSAGES['zh-CN'].editor.publish)
    expect(containerZh.querySelector('[data-publish-status="ok"]')?.textContent).toContain('版本 v1 已上线')

    const truthV1 = await queryReleaseTruth(ws.siteId, ws.hostname)
    const v1ReleaseId = truthV1.currentReleaseId ?? ''
    expect(v1ReleaseId).not.toBe('')

    const coldWorker = createColdDiskStorefrontWorker(staticRoot)
    const v1LiveZhHtml = await (await coldWorker.fetch(new Request(`https://${ws.hostname}/zh-CN/`))).text()
    expect(v1LiveZhHtml).toContain('瑞光外贸首页 V1')

    // 保存第 3 版中文草稿（准备发布 V2）
    const zhHomeV2 = buildVerifiedHomePage('瑞光外贸首页 V2（待发布）', ws.factId, 'zh-CN')
    const savedV2 = await saveDraftAction(ws.pageId, 'zh-CN', ws.draftVersion, toPuckData(zhHomeV2))
    expect(savedV2).toEqual({ ok: true, draftVersion: ws.draftVersion + 1 })

    // 在静态落盘管线的第 2 个对象写入时注入磁盘中断故障（含宿主机路径文本，验证错误清洗不泄露路径）
    const bundle = getDefaultStorefrontPublishBundle()
    if (!bundle) throw new Error('Expected active STOREFRONT_STATIC_ROOT bundle')
    const origPutObject = bundle.storage.putObject.bind(bundle.storage)
    let putCalls = 0
    let failAtCall: number | null = 2
    bundle.storage.putObject = async (input) => {
      putCalls += 1
      if (failAtCall !== null && putCalls >= failAtCall) {
        throw new Error(`EIO: disk write interrupted at ${path.join(staticRoot, 'objects', input.path)}`)
      }
      return origPutObject(input)
    }

    const containerZhAbort = await mountEditorClient({
      locale: 'zh-CN',
      initialPage: zhHomeV2,
      siteId: ws.siteId,
      pageId: ws.pageId,
      draftVersion: ws.draftVersion + 1,
    })

    await clickPublishAndWait(containerZhAbort, MESSAGES['zh-CN'].editor.publish)

    const failedBoxZh = containerZhAbort.querySelector<HTMLElement>('[data-publish-status="failed"]')
    expect(failedBoxZh, 'zh-CN 发布中断告警面板').not.toBeNull()
    expect(failedBoxZh?.getAttribute('role')).toBe('alert')
    expect(failedBoxZh?.textContent).toContain('发布失败')
    expect(failedBoxZh?.textContent).toContain('已保留')
    expect(failedBoxZh?.querySelector('[data-publish-rollback-note]')?.textContent).toContain('原子回滚')
    expect(containerZhAbort.textContent ?? '').not.toContain(staticRoot)

    // 同步核验英文（en）界面在落盘中断时的双语回滚保留反馈
    const enHomeV2 = buildVerifiedHomePage('Raylight Export Home V2 Pending', ws.factId, 'en')
    const savedEnV2 = await saveDraftAction(ws.pageId, 'en', ws.draftVersion + 1, toPuckData(enHomeV2))
    expect(savedEnV2).toEqual({ ok: true, draftVersion: ws.draftVersion + 2 })

    putCalls = 0
    const containerEnAbort = await mountEditorClient({
      locale: 'en',
      initialPage: enHomeV2,
      siteId: ws.siteId,
      pageId: ws.pageId,
      draftVersion: ws.draftVersion + 2,
    })
    await clickPublishAndWait(containerEnAbort, MESSAGES.en.editor.publish)

    const failedBoxEn = containerEnAbort.querySelector<HTMLElement>('[data-publish-status="failed"]')
    expect(failedBoxEn, 'en 发布中断告警面板').not.toBeNull()
    expect(failedBoxEn?.getAttribute('role')).toBe('alert')
    expect(failedBoxEn?.textContent).toMatch(/Publish failed/i)
    expect(failedBoxEn?.textContent).toMatch(/preserved|remains live/i)
    expect(failedBoxEn?.querySelector('[data-publish-rollback-note]')?.textContent).toContain('rolled back atomically')
    expect(containerEnAbort.textContent ?? '').not.toContain(staticRoot)

    // 核验数据库、磁盘 routes/<hostname>.json 与买家端响应 100% 完整保留 V1，零脏版本残留
    const truthAfterAbort = await queryReleaseTruth(ws.siteId, ws.hostname)
    expect(truthAfterAbort.currentReleaseId).toBe(v1ReleaseId)
    expect(truthAfterAbort.edgeRouteReleaseId).toBe(v1ReleaseId)
    expect(truthAfterAbort.releases).toHaveLength(1)
    expect(truthAfterAbort.releases[0]?.id).toBe(v1ReleaseId)
    expect(truthAfterAbort.specs).toHaveLength(1)

    const routeAfterAbort = JSON.parse(await readFile(path.join(staticRoot, 'routes', `${encodeURIComponent(ws.hostname)}.json`), 'utf8')) as {
      releaseId: string
    }
    expect(routeAfterAbort.releaseId).toBe(v1ReleaseId)
    expect(await (await coldWorker.fetch(new Request(`https://${ws.hostname}/zh-CN/`))).text()).toBe(v1LiveZhHtml)

    // 解除磁盘故障后在当前 en 编辑器中点击「Publish」重试 -> 推进至 v2 并原子切换线上路由
    failAtCall = null
    putCalls = 0
    await clickPublishAndWait(containerEnAbort, MESSAGES.en.editor.publish)

    const okAfterRetry = containerEnAbort.querySelector<HTMLElement>('[data-publish-status="ok"]')
    expect(okAfterRetry).not.toBeNull()
    expect(okAfterRetry?.textContent).toContain('Version v2 is live')
    expect(await (await coldWorker.fetch(new Request(`https://${ws.hostname}/`))).text()).toContain('Raylight Export Home V2 Pending')
  }, 120_000)

  it('3. 同源 HTTP 路由 POST /api/editor/publish 强制鉴权、同源校验与严格请求体白名单，直连同一 STOREFRONT_STATIC_ROOT 原子静态落盘管线', async () => {
    const staticRoot = await makeTempStaticRoot('adm-editor-publish-root-3-')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()

    const ws = await seedMerchantWorkspace('editor-api-route')
    const { POST: postEditorPublish } = await import('@/app/api/editor/publish/route')

    const makeReq = (body: unknown, origin = 'https://admin.neutral-host.test') => {
      const req = new Request('https://admin.neutral-host.test/api/editor/publish', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      const baseHeaders = req.headers
      Object.defineProperty(req, 'headers', {
        value: {
          get: (name: string) => (name.toLowerCase() === 'origin' ? origin : baseHeaders.get(name)),
        },
      })
      return req
    }

    // (a) 未登录会话 -> 401
    sessionRef.current = null
    const unauthRes = await postEditorPublish(
      makeReq({
        data: toPuckData(ws.enHomeV1),
        locale: 'en',
        target: { siteId: ws.siteId, pageId: ws.pageId, expectedDraftVersion: ws.draftVersion },
      }),
    )
    expect(unauthRes.status).toBe(401)

    // (b) 跨源 Origin -> 403；请求体夹带伪造 tenantId -> 400 invalid_input
    sessionRef.current = ws.owner
    const crossOriginRes = await postEditorPublish(
      makeReq(
        {
          data: toPuckData(ws.enHomeV1),
          locale: 'en',
          target: { siteId: ws.siteId, pageId: ws.pageId, expectedDraftVersion: ws.draftVersion },
        },
        'https://evil.example.test',
      ),
    )
    expect(crossOriginRes.status).toBe(403)

    const forgedTenantRes = await postEditorPublish(
      makeReq({
        tenantId: randomUUID(),
        data: toPuckData(ws.enHomeV1),
        locale: 'en',
        target: { siteId: ws.siteId, pageId: ws.pageId, expectedDraftVersion: ws.draftVersion },
      }),
    )
    expect(forgedTenantRes.status).toBe(400)

    // (c) 无 site.publish 权限的 SALES 成员 -> 403 forbidden
    sessionRef.current = ws.sales
    const salesRes = await postEditorPublish(
      makeReq({
        data: toPuckData(ws.enHomeV1),
        locale: 'en',
        target: { siteId: ws.siteId, pageId: ws.pageId, expectedDraftVersion: ws.draftVersion },
      }),
    )
    expect(salesRes.status).toBe(403)

    // (d) 授权 OWNER 正常调用 -> 200 ok + 真实落盘回执
    sessionRef.current = ws.owner
    const okRes = await postEditorPublish(
      makeReq({
        data: toPuckData(ws.enHomeV1),
        locale: 'en',
        target: { siteId: ws.siteId, pageId: ws.pageId, expectedDraftVersion: ws.draftVersion },
      }),
    )
    expect(okRes.status).toBe(200)
    const body = (await okRes.json()) as {
      ok: boolean
      version: number
      releaseId: string
      status: string
      storagePrefix: string
      artifactMode: string
      hostname: string
      artifactFileCount: number
    }
    expect(body).toMatchObject({
      ok: true,
      version: 1,
      status: 'LIVE',
      artifactMode: 'static_root',
      hostname: ws.hostname,
    })
    expect(body.storagePrefix).toBe(`releases/${ws.tenantId}/${body.releaseId}/`)
    expect(body.artifactFileCount).toBeGreaterThan(0)

    const manifestOnDisk = JSON.parse(
      await readFile(path.join(staticRoot, 'releases', ws.tenantId, `${body.releaseId}.manifest.json`), 'utf8'),
    ) as StaticReleaseDiskManifest
    expect(manifestOnDisk.releaseId).toBe(body.releaseId)
  }, 90_000)

  it('4. 既有兼容契约：publishAction 预检只读不落库不写静态目录，且草稿版本守卫（过期版本/未存画布/异站）拒绝时零磁盘与数据库副作用', async () => {
    const staticRoot = await makeTempStaticRoot('adm-editor-publish-root-4-')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()

    const ws = await seedMerchantWorkspace('editor-compat-guard')
    sessionRef.current = ws.owner
    uiLocaleRef.current = 'en'

    // (a) publishAction 预检通过：仅返回 { ok: true }，数据库与 STOREFRONT_STATIC_ROOT 均保持空白
    expect(await publishAction(toPuckData(ws.enHomeV1), 'en')).toEqual({ ok: true })
    expect((await queryReleaseTruth(ws.siteId, ws.hostname)).releases).toHaveLength(0)
    expect(await readdir(staticRoot)).toEqual([])

    // (b) 过期草稿版本号 -> conflict，零落库零落盘
    const staleRes = await publishReleaseAction(toPuckData(ws.enHomeV1), 'en', {
      siteId: ws.siteId,
      pageId: ws.pageId,
      expectedDraftVersion: 1,
    })
    expect(staleRes).toMatchObject({ ok: false, code: 'conflict' })

    // (c) 未保存画布偏离当前已存草稿 -> conflict，零落库零落盘
    const dirtyCanvas = buildVerifiedHomePage('Unsaved Local Headline', ws.factId, 'en')
    const dirtyRes = await publishReleaseAction(toPuckData(dirtyCanvas), 'en', {
      siteId: ws.siteId,
      pageId: ws.pageId,
      expectedDraftVersion: ws.draftVersion,
    })
    expect(dirtyRes).toMatchObject({ ok: false, code: 'conflict' })

    // (d) 异站 siteId -> validation_failed，零落库零落盘
    const wrongSiteRes = await publishReleaseAction(toPuckData(ws.enHomeV1), 'en', {
      siteId: randomUUID(),
      pageId: ws.pageId,
      expectedDraftVersion: ws.draftVersion,
    })
    expect(wrongSiteRes).toMatchObject({ ok: false, code: 'validation_failed' })

    expect((await queryReleaseTruth(ws.siteId, ws.hostname)).releases).toHaveLength(0)
    expect(await readdir(staticRoot)).toEqual([])
  }, 90_000)
})

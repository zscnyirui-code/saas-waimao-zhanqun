// @vitest-environment happy-dom
// ADM-ASSETS-STORAGE-LIVE 独立验收锁测（J2-03 TDD 先行 · UI-CT-05a / P1）：
// 1. /assets 页面默认开启实时存储模式，直连 GET /api/merchant/assets/storage-usage（cache: 'no-store'），覆盖加载/成功/401/500 重试三态（失败诚实告警绝不伪造 0 B）；
// 2. 上传预检白名单（JPG/PNG/WebP/PDF/MP4）与单文件大小上限拦截；
// 3. 内容指纹（SHA-256）与同名同大小双重去重检测（提示“已存在相同素材，无需重复上传”并提供一键定位）；
// 4. 上传队列展示单项进度、失败原因与“仅重试失败项”闭环；
// 5. 外部对象存储未配置（B-006）时诚实降级提示“对象存储未接入，当前仅完成本地预检，尚未写入云端”，绝不伪造上传成功或云端 URL；
// 6. 素材分组筛选（全部/产品图/工厂实景/认证文档/视频）、文件名/大小/时间排序与详情抽屉来源标注；
// 7. Tokens v2 零硬编码色值、全控件 min-h-11（>=44px）、中英双语零混排且零内部编号泄漏。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AssetsPage from '@/app/assets/page'
import { AppShell } from '@/components/app-shell'
import { AssetsDesktopWorkbench } from '@/components/desktop/catalog-assets'

const { readSession } = vi.hoisted(() => ({ readSession: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/server/auth', () => ({
  readSession,
  SESSION_COOKIE: 'admin_session',
  LOCAL_DEV_TENANT_ID: '00000000-0000-4000-8000-00000000a001',
}))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))

let mockLocale: EnabledAdminLocale = 'zh-CN'
vi.mock('next-intl/server', () => ({
  getLocale: async () => mockLocale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: mockLocale, messages: MESSAGES[mockLocale], namespace }),
}))

const here = dirname(fileURLToPath(import.meta.url))
const adminSrc = resolve(here, '../src')
const STORAGE_ENDPOINT = '/api/merchant/assets/storage-usage'
const UUID_SESSION = {
  tenantId: '00000000-0000-4000-8000-000000000101',
  userId: '00000000-0000-4000-8000-000000000202',
}

interface LiveAssetFixture {
  id: string
  name: string
  group: 'product' | 'factory' | 'certificate' | 'video'
  mimeType: string
  sizeBytes: number
  updatedAt: string
  origin?: 'UPLOADED' | 'AI_GENERATED' | 'LICENSED_STOCK'
}

interface UploadResultFixture {
  ok: boolean
  reason?: string
  storageUnconnected?: boolean
  persistedId?: string
}

const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  mockLocale = 'zh-CN'
  readSession.mockReset().mockResolvedValue(UUID_SESSION)
  network.mockReset().mockResolvedValue(Response.json({ assetBytes: '0', renditionBytes: '0', totalBytes: '0' }, { status: 200 }))
  vi.stubGlobal('fetch', network)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function flushAsync() {
  await act(async () => {
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 15))
  })
}

async function mountWorkbench(props: {
  locale: 'zh-CN' | 'en'
  usageTitle?: string
  liveStorage?: boolean
  maxFileSizeBytes?: number
  initialAssets?: readonly LiveAssetFixture[]
  onUploadFile?: (file: File, meta: { fingerprint: string; group: 'product' | 'factory' | 'certificate' | 'video' }) => Promise<UploadResultFixture>
}) {
  const node = h(AssetsDesktopWorkbench as unknown as (p: Record<string, unknown>) => ReactNode, {
    usageTitle: props.usageTitle ?? (props.locale === 'en' ? 'Storage usage' : '存储用量'),
    ...props,
  })
  await act(async () => root.render(node))
  await flushAsync()
}

async function selectFiles(files: readonly File[]) {
  const input = host.querySelector<HTMLInputElement>('[data-slot="upload-dropzone"] input[type="file"]')
  if (!input) throw new Error('Missing upload dropzone file input')
  const list = Object.assign([...files], {
    item: (index: number) => files[index] ?? null,
  }) as unknown as FileList
  Object.defineProperty(input, 'files', { configurable: true, value: list })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await flushAsync()
}

async function dropFiles(files: readonly File[]) {
  const zone = host.querySelector<HTMLElement>('[data-slot="upload-dropzone"]')
  if (!zone) throw new Error('Missing upload dropzone')
  const list = Object.assign([...files], {
    item: (index: number) => files[index] ?? null,
  }) as unknown as FileList
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: list } })
  await act(async () => {
    zone.dispatchEvent(event)
  })
  await flushAsync()
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectSourceFiles(abs))
    else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) out.push(abs)
  }
  return out
}

describe('ADM-ASSETS-STORAGE-LIVE · UI-CT-05a 素材工作台直连存储、上传预检去重、失败重试与分组排序闭环', () => {
  it('AssetsPage 默认开启 liveStorage 并直连 GET /api/merchant/assets/storage-usage（no-store），完整覆盖加载、成功、401 与 500 重试三态且失败绝不伪造 0 B', async () => {
    // 1) 验证 /assets 服务端页面对真实 UUID 会话默认开启 liveStorage 并触发 no-store 请求
    const page: ReactElement<Parameters<typeof AppShell>[0]> = await AssetsPage({ searchParams: Promise.resolve({}) })
    const shell = await AppShell(page.props)
    await act(async () => root.render(h(NextIntlClientProvider, { locale: 'zh-CN', messages: MESSAGES['zh-CN'], timeZone: 'UTC' }, shell)))
    await flushAsync()

    expect(network).toHaveBeenCalledTimes(1)
    const [firstInput, firstInit] = network.mock.calls[0] ?? []
    const firstReq = firstInput instanceof Request ? firstInput : null
    expect(new URL(firstReq?.url ?? String(firstInput), location.href).pathname).toBe(STORAGE_ENDPOINT)
    expect((firstInit?.method ?? firstReq?.method ?? 'GET').toUpperCase()).toBe('GET')
    expect(firstInit?.cache ?? firstReq?.cache).toBe('no-store')

    await act(async () => root.unmount())
    root = createRoot(host)
    network.mockReset()

    // 2) 验证加载态 -> 成功态 -> 401 未登录 -> 500 故障 -> 重试恢复三态闭环
    let resolveInitial!: (res: Response) => void
    network.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveInitial = resolve
      }),
    )

    const node = h(AssetsDesktopWorkbench as unknown as (p: Record<string, unknown>) => ReactNode, {
      locale: 'zh-CN',
      usageTitle: '存储用量',
      liveStorage: true,
    })
    await act(async () => root.render(node))

    expect(host.querySelector('[data-storage-state="loading"]')).not.toBeNull()
    expect(host.querySelector('[data-storage-state="loading"] [role="status"], [role="status"][data-storage-state="loading"]')).not.toBeNull()
    expect(host.querySelector('header')?.textContent).not.toContain('0 B')

    await act(async () => {
      resolveInitial(Response.json({ assetBytes: '2097152', renditionBytes: '524288', totalBytes: '2621440' }, { status: 200 }))
    })
    await flushAsync()

    const readyPanel = host.querySelector('[data-storage-state="ready"]')
    expect(readyPanel).not.toBeNull()
    expect(host.textContent).toContain('2.5 MB')
    expect(readyPanel?.querySelector('[data-storage-asset-count]')).not.toBeNull()

    // 刷新命中 401：诚实告警、提供 /login 入口、不泄漏私有错误且绝不伪造 0 B
    network.mockResolvedValueOnce(Response.json({ error: 'unauthenticated', detail: 'secret-token-canary' }, { status: 401 }))
    const refreshBtn = host.querySelector<HTMLButtonElement>('[data-live-storage-action="refresh"]')
    expect(refreshBtn).not.toBeNull()
    await act(async () => refreshBtn?.click())
    await flushAsync()

    const err401 = host.querySelector('[data-storage-state="error"]')
    expect(err401).not.toBeNull()
    expect(err401?.querySelector('[role="alert"]')?.textContent).toMatch(/登录/)
    expect(err401?.querySelector('a[href="/login"]')).not.toBeNull()
    expect(host.textContent).not.toContain('secret-token-canary')
    expect(host.querySelector('header')?.textContent).not.toContain('0 B')
    expect(err401?.textContent).not.toContain('0 B')

    // 重试命中 500：诚实告警、无 /login 入口、不伪造 0 B
    network.mockResolvedValueOnce(Response.json({ error: 'external_unavailable', detail: 'pg-socket-canary' }, { status: 500 }))
    const retryBtn1 = host.querySelector<HTMLButtonElement>('[data-live-storage-action="retry"]')
    expect(retryBtn1).not.toBeNull()
    await act(async () => retryBtn1?.click())
    await flushAsync()

    const err500 = host.querySelector('[data-storage-state="error"]')
    expect(err500).not.toBeNull()
    expect(err500?.querySelector('[role="alert"]')).not.toBeNull()
    expect(err500?.querySelector('a[href="/login"]')).toBeNull()
    expect(host.textContent).not.toContain('pg-socket-canary')
    expect(host.querySelector('header')?.textContent).not.toContain('0 B')
    expect(err500?.textContent).not.toContain('0 B')

    // 再次点击重试恢复成功态
    network.mockResolvedValueOnce(Response.json({ assetBytes: '1536', renditionBytes: '512', totalBytes: '2048' }, { status: 200 }))
    const retryBtn2 = host.querySelector<HTMLButtonElement>('[data-live-storage-action="retry"]')
    expect(retryBtn2).not.toBeNull()
    await act(async () => retryBtn2?.click())
    await flushAsync()

    expect(host.querySelector('[data-storage-state="ready"]')).not.toBeNull()
    expect(host.textContent).toContain('2.0 KB')
  })

  it('执行客户端上传格式白名单（JPG/PNG/WebP/PDF/MP4）与单文件大小上限预检，非法项绝不触发上传请求', async () => {
    const uploadSpy = vi.fn().mockResolvedValue({ ok: true, persistedId: 'persisted-pdf-1' })
    await mountWorkbench({
      locale: 'zh-CN',
      liveStorage: true,
      maxFileSizeBytes: 5 * 1024 * 1024,
      onUploadFile: uploadSpy,
    })

    const badExe = new File(['MZ-payload'], 'installer.exe', { type: 'application/x-msdownload' })
    const badSvg = new File(['<svg></svg>'], 'diagram.svg', { type: 'image/svg+xml' })
    const oversizedVideo = new File(['mp4-header'], 'factory-4k.mp4', { type: 'video/mp4' })
    Object.defineProperty(oversizedVideo, 'size', { value: 6 * 1024 * 1024 })
    const validPdf = new File(['%PDF-1.7 TUV'], 'tuv-certificate.pdf', { type: 'application/pdf' })

    await selectFiles([badExe, badSvg, oversizedVideo, validPdf])

    const queueItems = Array.from(host.querySelectorAll<HTMLElement>('[data-upload-item]'))
    expect(queueItems).toHaveLength(4)

    const exeRow = host.querySelector('[data-upload-item="installer.exe"]')
    const svgRow = host.querySelector('[data-upload-item="diagram.svg"]')
    const bigRow = host.querySelector('[data-upload-item="factory-4k.mp4"]')
    const pdfRow = host.querySelector('[data-upload-item="tuv-certificate.pdf"]')

    expect(exeRow?.getAttribute('data-upload-status')).toBe('rejected')
    expect(exeRow?.textContent).toMatch(/JPG.*PNG.*WebP.*PDF.*MP4/i)
    expect(svgRow?.getAttribute('data-upload-status')).toBe('rejected')
    expect(bigRow?.getAttribute('data-upload-status')).toBe('rejected')
    expect(bigRow?.textContent).toMatch(/5\.0 MB/)
    expect(pdfRow?.getAttribute('data-upload-status')).toBe('uploaded')

    expect(uploadSpy).toHaveBeenCalledTimes(1)
    expect(uploadSpy.mock.calls[0]?.[0]?.name).toBe('tuv-certificate.pdf')
  })

  it('支持同名同大小与内容指纹（SHA-256）双重重复素材拦截，提示“已存在相同素材，无需重复上传”并提供一键定位', async () => {
    const uploadSpy = vi.fn().mockResolvedValue({ ok: true, persistedId: 'persisted-new-1' })
    await mountWorkbench({
      locale: 'zh-CN',
      liveStorage: true,
      initialAssets: [
        {
          id: 'existing-hero-1',
          name: 'lamp-hero.webp',
          group: 'product',
          mimeType: 'image/webp',
          sizeBytes: 16,
          updatedAt: '2026-12-14T08:00:00.000Z',
          origin: 'UPLOADED',
        },
      ],
      onUploadFile: uploadSpy,
    })

    // 切换到“视频”分组使 existing-hero-1 暂时不在当前筛选结果中
    const videoFilter = host.querySelector<HTMLButtonElement>('[data-asset-filter="video"]')
    expect(videoFilter).not.toBeNull()
    await act(async () => videoFilter?.click())
    expect(host.querySelector('[data-asset-id="existing-hero-1"]')).toBeNull()

    // 1) 同名同大小去重拦截 + 一键定位
    const sameNameSameSize = new File(['0123456789abcdef'], 'lamp-hero.webp', { type: 'image/webp' })
    await selectFiles([sameNameSameSize])

    expect(uploadSpy).not.toHaveBeenCalled()
    const dupRow1 = host.querySelector('[data-upload-item="lamp-hero.webp"]')
    expect(dupRow1?.getAttribute('data-upload-status')).toBe('duplicate')
    expect(dupRow1?.textContent).toContain('已存在相同素材，无需重复上传')

    const locateBtn = dupRow1?.querySelector<HTMLButtonElement>('[data-queue-action="locate"]')
    expect(locateBtn).not.toBeNull()
    await act(async () => locateBtn?.click())

    const locatedAsset = host.querySelector<HTMLElement>('[data-asset-id="existing-hero-1"]')
    expect(locatedAsset).not.toBeNull()
    expect(locatedAsset?.getAttribute('data-asset-highlighted')).toBe('true')

    // 2) 不同文件名但内容指纹完全一致 -> 同样拦截，绝不发起第二次上传
    const freshFile = new File(['identical-binary-stream-2026'], 'workshop-line-a.jpg', { type: 'image/jpeg' })
    await selectFiles([freshFile])
    expect(uploadSpy).toHaveBeenCalledTimes(1)

    const renamedClone = new File(['identical-binary-stream-2026'], 'workshop-line-copy.jpg', { type: 'image/jpeg' })
    await dropFiles([renamedClone])
    expect(uploadSpy).toHaveBeenCalledTimes(1)

    const dupRow2 = host.querySelector('[data-upload-item="workshop-line-copy.jpg"]')
    expect(dupRow2?.getAttribute('data-upload-status')).toBe('duplicate')
    expect(dupRow2?.textContent).toContain('已存在相同素材，无需重复上传')
  })

  it('上传队列展示单项进度与失败原因，点击“仅重试失败项”只重传失败文件而不重传已成功项', async () => {
    let flakyAttempts = 0
    const uploadSpy = vi.fn().mockImplementation(async (file: File) => {
      if (file.name === 'flaky-tour.mp4') {
        flakyAttempts += 1
        if (flakyAttempts === 1) {
          return { ok: false, reason: '上传传输中断，请稍后重试' }
        }
        return { ok: true, persistedId: 'persisted-flaky' }
      }
      return { ok: true, persistedId: 'persisted-ok' }
    })

    await mountWorkbench({
      locale: 'zh-CN',
      liveStorage: true,
      onUploadFile: uploadSpy,
    })

    const okPng = new File(['png-binary-ok'], 'fixture-main.png', { type: 'image/png' })
    const flakyMp4 = new File(['mp4-binary-flaky'], 'flaky-tour.mp4', { type: 'video/mp4' })

    await selectFiles([okPng, flakyMp4])

    expect(uploadSpy).toHaveBeenCalledTimes(2)
    const okRow = host.querySelector('[data-upload-item="fixture-main.png"]')
    const failedRow = host.querySelector('[data-upload-item="flaky-tour.mp4"]')

    expect(okRow?.querySelector('progress')).not.toBeNull()
    expect(failedRow?.querySelector('progress')).not.toBeNull()
    expect(okRow?.getAttribute('data-upload-status')).toBe('uploaded')
    expect(failedRow?.getAttribute('data-upload-status')).toBe('failed')
    expect(failedRow?.textContent).toContain('上传传输中断，请稍后重试')

    const retryFailedBtn = host.querySelector<HTMLButtonElement>('[data-upload-action="retry-failed"]')
    expect(retryFailedBtn).not.toBeNull()
    expect(retryFailedBtn?.textContent).toContain('仅重试失败项')

    await act(async () => retryFailedBtn?.click())
    await flushAsync()

    // 仅重试 flaky-tour.mp4，总调用次数从 2 变为 3，fixture-main.png 不被重复上传
    expect(uploadSpy).toHaveBeenCalledTimes(3)
    expect(uploadSpy.mock.calls[2]?.[0]?.name).toBe('flaky-tour.mp4')
    expect(host.querySelector('[data-upload-item="flaky-tour.mp4"]')?.getAttribute('data-upload-status')).toBe('uploaded')
  })

  it('外部对象存储凭据未配置（B-006）时诚实降级提示“对象存储未接入，当前仅完成本地预检，尚未写入云端”，绝不伪造已上传或云端 URL', async () => {
    await mountWorkbench({
      locale: 'zh-CN',
      liveStorage: true,
    })

    const photo = new File(['jpeg-local-preflight'], 'cnc-machine.jpg', { type: 'image/jpeg' })
    const cert = new File(['pdf-local-preflight'], 'iso-14001.pdf', { type: 'application/pdf' })
    await selectFiles([photo, cert])

    const row1 = host.querySelector('[data-upload-item="cnc-machine.jpg"]')
    const row2 = host.querySelector('[data-upload-item="iso-14001.pdf"]')
    expect(row1?.getAttribute('data-upload-status')).toBe('staged_local')
    expect(row2?.getAttribute('data-upload-status')).toBe('staged_local')

    expect(host.textContent).toContain('对象存储未接入，当前仅完成本地预检，尚未写入云端')
    expect(host.textContent).not.toMatch(/已上传至云端|上传成功/)
    expect(host.innerHTML).not.toMatch(/https?:\/\/[^\s"'<>]+|s3:\/\/|r2:\/\//i)
  })

  it('支持按素材分组（全部/产品图/工厂实景/认证文档/视频）筛选、按文件名/大小/时间排序，并在详情抽屉展示来源标注', async () => {
    const fixtures: LiveAssetFixture[] = [
      {
        id: 'asset-prod',
        name: 'zeta-lamp.jpg',
        group: 'product',
        mimeType: 'image/jpeg',
        sizeBytes: 2048,
        updatedAt: '2026-12-12T10:00:00.000Z',
        origin: 'UPLOADED',
      },
      {
        id: 'asset-fac',
        name: 'alpha-plant.webp',
        group: 'factory',
        mimeType: 'image/webp',
        sizeBytes: 8192,
        updatedAt: '2026-12-15T08:00:00.000Z',
        origin: 'UPLOADED',
      },
      {
        id: 'asset-cert',
        name: 'ce-2026.pdf',
        group: 'certificate',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
        updatedAt: '2026-12-10T10:00:00.000Z',
        origin: 'UPLOADED',
      },
      {
        id: 'asset-vid',
        name: 'demo-tour.mp4',
        group: 'video',
        mimeType: 'video/mp4',
        sizeBytes: 16384,
        updatedAt: '2026-12-14T10:00:00.000Z',
        origin: 'AI_GENERATED',
      },
    ]

    await mountWorkbench({
      locale: 'zh-CN',
      liveStorage: true,
      initialAssets: fixtures,
    })

    const filterBtns = Array.from(host.querySelectorAll<HTMLButtonElement>('[data-asset-filter]'))
    expect(filterBtns.map((b) => b.dataset.assetFilter)).toEqual(['all', 'product', 'factory', 'certificate', 'video'])
    expect(filterBtns.map((b) => b.textContent)).toEqual([
      expect.stringContaining('全部'),
      expect.stringContaining('产品图'),
      expect.stringContaining('工厂实景'),
      expect.stringContaining('认证文档'),
      expect.stringContaining('视频'),
    ])

    const visibleNames = () => Array.from(host.querySelectorAll<HTMLElement>('[data-asset-name]'), (el) => el.dataset.assetName)
    expect(visibleNames()).toHaveLength(4)

    for (const [groupKey, expectedName] of [
      ['product', 'zeta-lamp.jpg'],
      ['factory', 'alpha-plant.webp'],
      ['certificate', 'ce-2026.pdf'],
      ['video', 'demo-tour.mp4'],
    ] as const) {
      const btn = host.querySelector<HTMLButtonElement>(`[data-asset-filter="${groupKey}"]`)
      await act(async () => btn?.click())
      expect(visibleNames()).toEqual([expectedName])
    }

    await act(async () => host.querySelector<HTMLButtonElement>('[data-asset-filter="all"]')?.click())
    expect(visibleNames()).toHaveLength(4)

    // 按文件名、大小、时间排序
    const sortSelect = host.querySelector<HTMLSelectElement>('[data-asset-sort-select]')
    const sortDirBtn = host.querySelector<HTMLButtonElement>('[data-asset-sort-dir]')
    if (!sortSelect || !sortDirBtn) throw new Error('Missing sort controls')

    const changeSort = async (value: string) => {
      sortSelect.value = value
      await act(async () => {
        sortSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }

    await changeSort('name')
    expect(visibleNames()).toEqual(['alpha-plant.webp', 'ce-2026.pdf', 'demo-tour.mp4', 'zeta-lamp.jpg'])

    await act(async () => sortDirBtn.click())
    expect(visibleNames()).toEqual(['zeta-lamp.jpg', 'demo-tour.mp4', 'ce-2026.pdf', 'alpha-plant.webp'])

    await changeSort('size')
    expect(visibleNames()).toEqual(['ce-2026.pdf', 'zeta-lamp.jpg', 'alpha-plant.webp', 'demo-tour.mp4'])

    await changeSort('updatedAt')
    await act(async () => sortDirBtn.click())
    expect(visibleNames()).toEqual(['alpha-plant.webp', 'demo-tour.mp4', 'zeta-lamp.jpg', 'ce-2026.pdf'])

    // 查看详情抽屉显示真实来源标注
    const inspectVid = host.querySelector<HTMLButtonElement>('[data-asset-inspect="asset-vid"]')
    expect(inspectVid).not.toBeNull()
    await act(async () => inspectVid?.click())

    const sheet = document.body.querySelector('[data-slot="sheet-content"]')
    expect(sheet).not.toBeNull()
    expect(sheet?.textContent).toContain('demo-tour.mp4')
    expect(sheet?.textContent).toContain('AI 生成')
  })

  it('满足中英双语零混排、零内部编号泄漏、全交互控件 min-h-11（>=44px）与 Tokens v2 零硬编码色值', async () => {
    network.mockResolvedValueOnce(Response.json({ error: 'external_unavailable' }, { status: 503 }))
    await mountWorkbench({
      locale: 'en',
      liveStorage: true,
      initialAssets: [
        {
          id: 'en-asset-1',
          name: 'solar-panel.png',
          group: 'product',
          mimeType: 'image/png',
          sizeBytes: 15,
          updatedAt: '2026-12-15T06:00:00.000Z',
          origin: 'UPLOADED',
        },
      ],
    })

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).not.toMatch(/\b(?:B-006|UI-CT-05a|ADM-ASSETS-STORAGE-LIVE|B5-01|B5-09|D11)\b/)

    // 重试恢复英文成功态 + 触发格式拦截、去重与未接入本地预检提示
    network.mockResolvedValueOnce(Response.json({ assetBytes: '4096', renditionBytes: '1024', totalBytes: '5120' }, { status: 200 }))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-live-storage-action="retry"]')?.click())
    await flushAsync()

    await selectFiles([
      new File(['bad'], 'legacy.gif', { type: 'image/gif' }),
      new File(['0123456789abcde'], 'solar-panel.png', { type: 'image/png' }),
      new File(['webp-data-en'], 'factory-floor.webp', { type: 'image/webp' }),
    ])

    expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
    expect(host.textContent).not.toMatch(/\b(?:B-006|UI-CT-05a|ADM-ASSETS-STORAGE-LIVE|B5-01|B5-09|D11)\b/)

    // 切换到列表视图一并核查所有可见控件 min-h-11（>=44px）
    const listModeBtn = host.querySelectorAll<HTMLButtonElement>('[data-slot="segmented-control-item"]')[1]
    await act(async () => listModeBtn?.click())

    const workbench = host.querySelector('[data-catalog-page="assets-workbench"]')
    if (!workbench) throw new Error('Missing assets workbench root')
    const controls = Array.from(workbench.querySelectorAll<HTMLElement>('button, select, input:not([type="file"]), a'))
    expect(controls.length).toBeGreaterThan(6)
    for (const el of controls) {
      const cls = el.className
      const parentSortable = el.closest('[data-slot="sortable-header"]')?.className ?? ''
      const hasMinHeight = cls.includes('min-h-11') || cls.includes('size-11') || parentSortable.includes('[&_button]:min-h-11')
      expect(hasMinHeight, `控件 <${el.tagName.toLowerCase()}> (${el.textContent?.trim()}) 缺少 min-h-11: ${cls}`).toBe(true)
    }

    // 静态扫描独占路径源码：Tokens v2 零硬编码 hex / rgb / hsl 及非标字号，且已直连 storage-usage API
    const filesToScan = [resolve(adminSrc, 'components/desktop/catalog-assets.tsx'), ...collectSourceFiles(resolve(adminSrc, 'app/assets'))]
    let combinedLiveSource = ''
    for (const abs of filesToScan) {
      const rel = abs.slice(adminSrc.length + 1)
      const src = readFileSync(abs, 'utf8')
      combinedLiveSource += `\n${src}`
      expect(src, `${rel} 禁止硬编码 hex 色值`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, `${rel} 禁止硬编码 rgb/hsl 色值`).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
      expect(src, `${rel} 禁止任意非标字号`).not.toMatch(/\btext-\[[0-9.]+(?:px|rem|em)\]/)
      expect(src, `${rel} 禁止在可见字符串泄露内部任务号 B-006 / UI-CT-05a`).not.toMatch(
        /['"`][^'"`\n]*(?:B-006|UI-CT-05a|ADM-ASSETS-STORAGE-LIVE)[^'"`\n]*['"`]/,
      )
    }
    expect(combinedLiveSource).toContain('/api/merchant/assets/storage-usage')
    expect(combinedLiveSource).toContain('no-store')
  })
})

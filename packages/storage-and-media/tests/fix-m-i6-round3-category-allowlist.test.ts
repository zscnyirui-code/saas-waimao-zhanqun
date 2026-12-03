// FIX-M-I6 第三轮独立验收测试（J2-03，非实现方编写）：存储网关按目录类别做 MIME 白名单（N2），对象写入带 Content-Disposition 元数据。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“上传文件在沙箱里处理”；B1-01 支持的进件格式
// （PDF、Word、Excel 与 CSV、PPT、JPG/PNG/HEIC/WebP、MP4/MOV、压缩包）；B5-02 素材派生 WebP、AVIF；
// 第二轮修复后独立审查 N2：网关仍是类型黑名单，rss+xml、atom+xml、mathml+xml、vnd.wap.xhtml+xml、image/svg-xml、
// multipart/x-mixed-replace 等可被浏览器当主动内容渲染的类型照样写进存储。
// 约定（接口）：
//   1. 白名单按目录类别：每个目录只放行下表“必须放行”的类型（可以更宽，但不得比下表窄；比较时忽略大小写与 ; 之后的参数）；
//      白名单外的类型在 createPresignedUpload 或 executePresignedUpload 抛 AppError('invalid_input')，不写存储、不占配额。
//        assets      ：image/png、image/jpeg、image/webp、image/gif、image/avif、application/pdf、application/octet-stream、video/mp4
//        intake      ：application/pdf、text/csv、image/png、image/jpeg、image/webp、image/heic、video/mp4、video/quicktime、
//                      application/zip、application/msword、application/vnd.ms-excel、application/vnd.ms-powerpoint、
//                      Office Open XML 的 docx / xlsx / pptx 三种类型
//        releases    ：application/json
//        exports     ：text/csv
//        kyb_private ：application/pdf、image/png、image/jpeg
//      （来源：storage-and-media.test.ts、fix-m-i6-upload-sandbox.test.ts、fix-m-i6-round2-mime-allowlist.test.ts 的业务用法，加 B1-01、B5-02。）
//   2. 对象元数据带 Content-Disposition：
//      - packages/adapters 的 ObjectStorageAdapter.putObject 入参新增可选字段 contentDisposition?: string；
//      - StoredObjectMeta 新增可选字段 contentDisposition?: string，内置（local / sandbox）存储实现原样保存，
//        getObject 返回的 meta 里带回该字段；不传时可以缺省（site-engine 直接写的发布页面不受影响）。
//      - 存储网关 executePresignedUpload 调 putObject 时一律传 contentDisposition，值以 attachment 开头（可带 filename 参数）。
// 合成夹具，内存对象存储，不连数据库。

import { createAdapterSuite, type ObjectStorageAdapter } from '@platform/adapters'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, type StorageCategory } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'round3', 'storage', 'signing'].join('-')
const TENANT_A = 'tenant-r3-alpha'
const TENANT_B = 'tenant-r3-beta'
const enc = (s: string) => new TextEncoder().encode(s)
const bytes = (...parts: Array<number[] | string>) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...enc(p)] : p)))

const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const WEBP = bytes('RIFF', [0x24, 0x00, 0x00, 0x00], 'WEBPVP8 ', [0x18, 0x00, 0x00, 0x00])
const GIF = bytes('GIF89a', [0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b])
const ftyp = (brand: string) => bytes([0x00, 0x00, 0x00, 0x18], 'ftyp', brand, [0x00, 0x00, 0x00, 0x00], brand, 'mif1')
const AVIF = ftyp('avif')
const HEIC = ftyp('heic')
const MP4 = ftyp('isom')
const MOV = bytes([0x00, 0x00, 0x00, 0x14], 'ftypqt  ', [0x00, 0x00, 0x00, 0x00], 'qt  ')
const ZIP = bytes([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00], '[Content_Types].xml')
const OLE = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00])
const PDF = enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF')
const CSV = enc('sku,qty\nA1,10\n')
const JSON_BODY = enc('{"v":1}')
const BIN = new Uint8Array(64).fill(0x41)

const OOXML = 'application/vnd.openxmlformats-officedocument'

// [目录, 类型, 文件名, 内容]
const MUST_ALLOW: Array<[StorageCategory, string, string, Uint8Array]> = [
  ['assets', 'image/png', 'a.png', PNG],
  ['assets', 'image/jpeg', 'a.jpg', JPEG],
  ['assets', 'image/webp', 'a.webp', WEBP],
  ['assets', 'image/gif', 'a.gif', GIF],
  ['assets', 'image/avif', 'a.avif', AVIF],
  ['assets', 'application/pdf', 'a.pdf', PDF],
  ['assets', 'application/octet-stream', 'a.bin', BIN],
  ['assets', 'video/mp4', 'a.mp4', MP4],
  ['assets', 'Image/PNG', 'b.png', PNG],
  ['intake', 'application/pdf', 'b.pdf', PDF],
  ['intake', 'text/csv', 'b.csv', CSV],
  ['intake', 'text/csv; charset=utf-8', 'c.csv', CSV],
  ['intake', 'image/png', 'b.png', PNG],
  ['intake', 'image/jpeg', 'b.jpg', JPEG],
  ['intake', 'image/webp', 'b.webp', WEBP],
  ['intake', 'image/heic', 'b.heic', HEIC],
  ['intake', 'video/mp4', 'b.mp4', MP4],
  ['intake', 'video/quicktime', 'b.mov', MOV],
  ['intake', 'application/zip', 'b.zip', ZIP],
  ['intake', 'application/msword', 'b.doc', OLE],
  ['intake', 'application/vnd.ms-excel', 'b.xls', OLE],
  ['intake', 'application/vnd.ms-powerpoint', 'b.ppt', OLE],
  ['intake', `${OOXML}.wordprocessingml.document`, 'b.docx', ZIP],
  ['intake', `${OOXML}.spreadsheetml.sheet`, 'b.xlsx', ZIP],
  ['intake', `${OOXML}.presentationml.presentation`, 'b.pptx', ZIP],
  ['releases', 'application/json', 'c.json', JSON_BODY],
  ['exports', 'text/csv', 'd.csv', CSV],
  ['kyb_private', 'application/pdf', 'e.pdf', PDF],
  ['kyb_private', 'image/png', 'e.png', PNG],
  ['kyb_private', 'image/jpeg', 'e.jpg', JPEG],
]

/** 白名单外、可被浏览器当主动内容渲染或语义含糊的类型：五个目录一律拒绝（内容都是干净的，必须按类型拦） */
const ALWAYS_REJECT: string[] = [
  'application/rss+xml',
  'application/atom+xml',
  'application/mathml+xml',
  'application/rdf+xml',
  'application/xslt+xml',
  'application/vnd.wap.xhtml+xml',
  'text/xml-external-parsed-entity',
  'application/xml-external-parsed-entity',
  'image/svg-xml',
  'multipart/x-mixed-replace',
  'application/x-r3-custom+xml',
  'application/vnd.r3.widget+xml',
  'APPLICATION/RSS+XML; charset=utf-8',
  'text/javascript',
  'application/javascript',
  'application/ecmascript',
  'text/ecmascript',
  'application/x-javascript',
  'application/wasm',
  'text/cache-manifest',
  'application/x-shockwave-flash',
  '*/*',
  'image/*',
  'image/png, text/html',
  'image/png text/html',
  'application/json+xml',
]

/** 跨目录误用：别的目录的业务类型在本目录也不放行 */
const CROSS_CATEGORY_REJECT: Array<[StorageCategory, string, string, Uint8Array]> = [
  ['releases', 'application/octet-stream', 'x.bin', BIN],
  ['releases', 'text/csv', 'x.csv', CSV],
  ['releases', 'application/zip', 'x.zip', ZIP],
  ['exports', 'application/octet-stream', 'x.bin', BIN],
  ['exports', 'image/png', 'x.png', PNG],
  ['kyb_private', 'application/octet-stream', 'x.bin', BIN],
  ['kyb_private', 'application/json', 'x.json', JSON_BODY],
  ['kyb_private', 'video/mp4', 'x.mp4', MP4],
]

interface PutCall {
  readonly tenantId: string
  readonly path: string
  readonly contentType: string
  readonly contentDisposition?: string
}

function harness() {
  const suite = createAdapterSuite({ profile: 'local' })
  const putCalls: PutCall[] = []
  const storage: ObjectStorageAdapter = {
    ...suite.storage,
    async putObject(input) {
      const disp = (input as { contentDisposition?: unknown }).contentDisposition
      putCalls.push({
        tenantId: input.tenantId,
        path: input.path,
        contentType: input.contentType,
        contentDisposition: typeof disp === 'string' ? disp : undefined,
      })
      return suite.storage.putObject(input)
    },
  }
  const gateway = createTenantStorageAndMediaGateway({
    storage,
    audit: { async record() {} },
    signingKeyMaterial: SIGNING,
    now: () => new Date('2026-12-03T09:00:00.000Z'),
  })
  return { gateway, putCalls, raw: suite.storage }
}

type H = ReturnType<typeof harness>
interface UploadInput {
  tenantId: string
  category: StorageCategory
  fileName: string
  contentType: string
  body: Uint8Array
}

async function upload(h: H, input: UploadInput) {
  const grant = h.gateway.createPresignedUpload({
    tenantId: input.tenantId,
    category: input.category,
    fileName: input.fileName,
    contentType: input.contentType,
    maxBytes: 1024 * 1024,
  })
  return h.gateway.executePresignedUpload({ url: grant.url, contentType: input.contentType, body: input.body })
}

async function captureUpload(h: H, input: UploadInput): Promise<unknown> {
  try {
    await upload(h, input)
    return undefined
  } catch (err) {
    return err
  }
}

function sampleFor(contentType: string): [string, Uint8Array] {
  const t = contentType.toLowerCase()
  if (t.includes('javascript') || t.includes('ecmascript')) return ['x.dat', enc('console.log(1)\n')]
  if (t.includes('xml') || t.includes('svg')) return ['x.dat', enc('<?xml version="1.0"?><root><item>1</item></root>')]
  if (t.includes('multipart')) return ['x.dat', enc('--frame\r\nContent-Type: text/plain\r\n\r\nhi\r\n--frame--\r\n')]
  if (t.includes('wasm')) return ['x.dat', bytes([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])]
  if (t.startsWith('image/png')) return ['x.dat', PNG]
  return ['x.dat', enc('plain bytes only\n')]
}

const CATEGORIES: StorageCategory[] = ['assets', 'intake', 'releases', 'exports', 'kyb_private']

describe('FIX-M-I6 第三轮 · N2 白名单外类型一律 invalid_input', () => {
  for (const category of CATEGORIES) {
    for (const contentType of ALWAYS_REJECT) {
      it(`${category} 拒绝 ${JSON.stringify(contentType)}：AppError(invalid_input)，不写存储、不占配额`, async () => {
        const h = harness()
        const [fileName, body] = sampleFor(contentType)
        const err = await captureUpload(h, { tenantId: TENANT_A, category, fileName, contentType, body })
        expect(err, `${category} ${contentType} 被放行了`).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('invalid_input')
        expect(h.putCalls).toHaveLength(0)
        expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
      })
    }
  }

  for (const [category, contentType, fileName, body] of CROSS_CATEGORY_REJECT) {
    it(`跨目录误用：${category} 不收 ${contentType}（invalid_input）`, async () => {
      const h = harness()
      const err = await captureUpload(h, { tenantId: TENANT_A, category, fileName, contentType, body })
      expect(err, `${category} ${contentType} 被放行了`).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('invalid_input')
      expect(h.putCalls).toHaveLength(0)
    })
  }
})

describe('FIX-M-I6 第三轮 · N2 各目录必须放行的业务类型（白名单不得比业务窄）', () => {
  for (const [category, contentType, fileName, body] of MUST_ALLOW) {
    it(`${category} 放行 ${contentType}`, async () => {
      const h = harness()
      await expect(upload(h, { tenantId: TENANT_A, category, fileName, contentType, body })).resolves.toMatchObject({ category })
      expect(h.putCalls).toHaveLength(1)
    })
  }
})

describe('FIX-M-I6 第三轮 · 对象元数据带 Content-Disposition: attachment', () => {
  it('内置存储适配器：putObject 传入的 contentDisposition 原样存进元数据，getObject 读回', async () => {
    const suite = createAdapterSuite({ profile: 'local' })
    const disposition = 'attachment; filename="r3.pdf"'
    const put = (suite.storage.putObject as (i: Record<string, unknown>) => Promise<unknown>)({
      tenantId: TENANT_A,
      path: 'tenants/r3/manual/r3.pdf',
      body: PDF,
      contentType: 'application/pdf',
      contentDisposition: disposition,
    })
    await put
    const got = await suite.storage.getObject({ tenantId: TENANT_A, path: 'tenants/r3/manual/r3.pdf' })
    expect(got).not.toBeNull()
    expect((got?.meta as { contentDisposition?: string }).contentDisposition).toBe(disposition)
  })

  it('网关上传的每个对象都以 attachment 写入：putObject 入参与读回的元数据都带 attachment', async () => {
    const h = harness()
    const samples: UploadInput[] = [
      { tenantId: TENANT_A, category: 'assets', fileName: 'm.png', contentType: 'image/png', body: PNG },
      { tenantId: TENANT_A, category: 'intake', fileName: 'm.pdf', contentType: 'application/pdf', body: PDF },
      { tenantId: TENANT_A, category: 'releases', fileName: 'm.json', contentType: 'application/json', body: JSON_BODY },
      { tenantId: TENANT_A, category: 'exports', fileName: 'm.csv', contentType: 'text/csv', body: CSV },
      { tenantId: TENANT_A, category: 'kyb_private', fileName: 'm.jpg', contentType: 'image/jpeg', body: JPEG },
    ]
    for (const s of samples) {
      const stored = await upload(h, s)
      const call = h.putCalls.at(-1)
      expect(call?.contentDisposition ?? '', `${s.category} 写入时没带 contentDisposition`).toMatch(/^\s*attachment\b/i)
      const got = await h.raw.getObject({ tenantId: TENANT_A, path: stored.objectKey })
      expect(got, `${s.category} 读不回对象`).not.toBeNull()
      const disp = (got?.meta as { contentDisposition?: string }).contentDisposition ?? ''
      expect(disp, `${s.category} 元数据缺少 attachment`).toMatch(/^\s*attachment\b/i)
    }
  })

  it('重放：同一预签名上传重放 3 次，存储里只有一个对象、配额只计一次，元数据仍是 attachment', async () => {
    const h = harness()
    const grant = h.gateway.createPresignedUpload({
      tenantId: TENANT_A,
      category: 'assets',
      fileName: 'replay.png',
      contentType: 'image/png',
      maxBytes: 4096,
    })
    let objectKey = ''
    for (let i = 0; i < 3; i += 1) {
      try {
        const r = await h.gateway.executePresignedUpload({ url: grant.url, contentType: 'image/png', body: PNG })
        objectKey = r.objectKey
      } catch (e) {
        // 重放被拒也可以，但只能是 conflict / forbidden 之类的明确错误
        expect(e).toBeInstanceOf(AppError)
      }
    }
    expect(objectKey).not.toBe('')
    const snap = h.gateway.getTenantQuotaSnapshot(TENANT_A)
    expect(snap.objectCount).toBe(1)
    expect(snap.usedBytes).toBe(PNG.byteLength)
    for (const call of h.putCalls) expect(call.contentDisposition ?? '').toMatch(/^\s*attachment\b/i)
    const got = await h.raw.getObject({ tenantId: TENANT_A, path: objectKey })
    expect((got?.meta as { contentDisposition?: string }).contentDisposition ?? '').toMatch(/^\s*attachment\b/i)
  })

  it('跨租户：B 租户用 A 的对象路径读不到对象与元数据；A 的白名单外类型被拒不影响 B 的配额', async () => {
    const h = harness()
    const stored = await upload(h, { tenantId: TENANT_A, category: 'kyb_private', fileName: 'lic.pdf', contentType: 'application/pdf', body: PDF })
    expect(await h.raw.getObject({ tenantId: TENANT_B, path: stored.objectKey })).toBeNull()

    const err = await captureUpload(h, {
      tenantId: TENANT_A,
      category: 'assets',
      fileName: 'feed.dat',
      contentType: 'application/atom+xml',
      body: enc('<feed xmlns="http://www.w3.org/2005/Atom"/>'),
    })
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('invalid_input')
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_B).usedBytes).toBe(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).objectCount).toBe(1)
  })
})

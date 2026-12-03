// FIX-M-I6 第四轮独立验收测试（J2-03，非实现方编写）：存储网关的 MIME 参数走私（C1）。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“上传文件在沙箱里处理”；第三轮修复后独立审查 C1（中）：
// 白名单只比较分号之前的部分，原串整串存进对象元数据。'image/png;x,text/html' 这类值能过白名单，
// 但下游（对象存储 / CDN / 浏览器）把逗号后的 text/html 当作类型，等于绕过第三轮的按目录白名单；
// 含 CR/LF、NUL、DEL 的值还能在写响应头时注入头部。
// 约定（接口）：
//   1. 下列 contentType 在 createPresignedUpload 或 executePresignedUpload 抛 AppError('invalid_input')，不写存储、不占配额：
//      参数里带逗号（'image/png;x,text/html'、'application/octet-stream;x,text/html'、'application/json;x,text/html'、
//      'text/csv;,text/html'），以及含 \r、\n、\x00、\x7f 等控制字符的值。
//   2. 合法带参数或大小写不同的值（'text/csv; charset=utf-8'、'IMAGE/PNG'、'image/png; name="a.png"'）照常放行；
//      写进对象元数据的 meta.contentType（以及下载返回的 contentType）是规范化后的值：
//      小写 essence（type/subtype），参数最多保留 charset，其余参数一律丢弃，不含逗号与控制字符。
// 与已锁定测试的关系：已锁定测试只在“无参数、全小写”的值上断言 grant / 下载返回的 contentType 等于原值
// （storage-and-media.test.ts、fix-m-i6-round2-mime-allowlist.test.ts），规范化后与原值相同，互不冲突；
// 第三轮的 'Image/PNG'、'text/csv; charset=utf-8' 只要求放行，不约束存储值。
// 合成夹具，内存对象存储，不连数据库。

import { createAdapterSuite, type ObjectStorageAdapter } from '@platform/adapters'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, type StorageCategory } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'round4', 'storage', 'signing'].join('-')
const TENANT_A = 'tenant-r4-alpha'
const TENANT_B = 'tenant-r4-beta'
const enc = (s: string) => new TextEncoder().encode(s)
const bytes = (...parts: Array<number[] | string>) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...enc(p)] : p)))

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]
const PNG = bytes(PNG_SIG)
const PNG_WITH_SCRIPT = bytes(PNG_SIG, '<script>alert(1)</script>')
const CSV = enc('sku,qty\nA1,10\n')
const JSON_BODY = enc('{"v":1}')
const HTML = enc('<p><script>alert(1)</script></p>')

/** 测试标题里把控制字符转义成可见形式 */
const show = (v: string) => JSON.stringify(v).replace(/\u007f/g, '\\u007f')

interface PutCall {
  readonly tenantId: string
  readonly path: string
  readonly contentType: string
}

function harness() {
  const suite = createAdapterSuite({ profile: 'local' })
  const putCalls: PutCall[] = []
  const storage: ObjectStorageAdapter = {
    ...suite.storage,
    async putObject(input) {
      putCalls.push({ tenantId: input.tenantId, path: input.path, contentType: input.contentType })
      return suite.storage.putObject(input)
    },
  }
  const gateway = createTenantStorageAndMediaGateway({
    storage,
    audit: { async record() {} },
    signingKeyMaterial: SIGNING,
    now: () => new Date('2026-12-03T10:00:00.000Z'),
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

// [目录, contentType, 文件名, 内容]
const SMUGGLED: Array<[StorageCategory, string, string, Uint8Array]> = [
  ['assets', 'image/png;x,text/html', 'a.png', PNG_WITH_SCRIPT],
  ['assets', 'image/png; x, text/html', 'a2.png', PNG_WITH_SCRIPT],
  ['assets', 'application/octet-stream;x,text/html', 'a.bin', HTML],
  ['releases', 'application/json;x,text/html', 'r.json', enc('{"a":"<script>alert(1)</script>"}')],
  ['exports', 'text/csv;,text/html', 'e.csv', HTML],
  ['intake', 'text/csv; charset=utf-8,text/html', 'i.csv', HTML],
  ['kyb_private', 'application/pdf;a=b,text/html', 'k.pdf', enc('%PDF-1.7\n%%EOF')],
  ['assets', 'image/png;\r\nX-Evil: 1', 'b.png', PNG],
  ['assets', 'image/png;\nX-Evil: 1', 'c.png', PNG],
  ['assets', 'image/png;\rX-Evil: 1', 'd.png', PNG],
  ['assets', 'image/png\r\nContent-Type: text/html', 'e.png', PNG],
  ['assets', 'image/png;x=\u0000', 'f.png', PNG],
  ['assets', 'image/png\u0000', 'g.png', PNG],
  ['assets', 'image/png;x=\u007f', 'h.png', PNG],
  ['exports', 'text/csv; charset=\u007futf-8', 'i.csv', CSV],
  ['releases', 'application/json\u0000;x', 'j.json', JSON_BODY],
]

describe('FIX-M-I6 第四轮 · C1 参数里的逗号与控制字符一律 invalid_input', () => {
  for (const [category, contentType, fileName, body] of SMUGGLED) {
    it(`${category} 拒绝 ${show(contentType)}：AppError(invalid_input)，不写存储、不占配额`, async () => {
      const h = harness()
      const err = await captureUpload(h, { tenantId: TENANT_A, category, fileName, contentType, body })
      expect(err, `${category} ${show(contentType)} 被放行了`).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('invalid_input')
      expect(h.putCalls).toHaveLength(0)
      const snap = h.gateway.getTenantQuotaSnapshot(TENANT_A)
      expect(snap.usedBytes).toBe(0)
      expect(snap.objectCount).toBe(0)
    })
  }
})

const hasCommaOrControl = (v: string) => [...v].some((c) => c === ',' || c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)

/** 规范化值：小写 essence，参数最多一个 charset；不含逗号与控制字符 */
function expectNormalized(label: string, stored: string, essence: string, charset?: string) {
  expect(hasCommaOrControl(stored), `${label} 存储值含逗号或控制字符：${JSON.stringify(stored)}`).toBe(false)
  const [head, ...params] = stored.split(';')
  expect(head, `${label} essence 未规范化：${JSON.stringify(stored)}`).toBe(essence)
  expect(params.length, `${label} 保留了多余参数：${JSON.stringify(stored)}`).toBeLessThanOrEqual(1)
  if (params.length === 1) {
    const p = (params[0] ?? '').trim().toLowerCase()
    expect(charset, `${label} 不应保留参数：${JSON.stringify(stored)}`).toBeDefined()
    expect(p, `${label} 参数不是 charset：${JSON.stringify(stored)}`).toBe(`charset=${charset}`)
  }
}

// [目录, 声明值, 文件名, 内容, 期望 essence, 允许保留的 charset]
const LEGIT: Array<[StorageCategory, string, string, Uint8Array, string, string | undefined]> = [
  ['exports', 'text/csv; charset=utf-8', 'a.csv', CSV, 'text/csv', 'utf-8'],
  ['intake', 'TEXT/CSV; Charset=UTF-8', 'b.csv', CSV, 'text/csv', 'utf-8'],
  ['assets', 'IMAGE/PNG', 'c.png', PNG, 'image/png', undefined],
  ['assets', 'Image/Png ; name="c.png"', 'd.png', PNG, 'image/png', undefined],
  ['releases', 'application/json; charset=utf-8; profile=x', 'e.json', JSON_BODY, 'application/json', 'utf-8'],
  ['exports', 'text/csv;header=present', 'f.csv', CSV, 'text/csv', undefined],
]

describe('FIX-M-I6 第四轮 · C1 合法带参数的值放行，存储值规范化', () => {
  for (const [category, contentType, fileName, body, essence, charset] of LEGIT) {
    it(`${category} 放行 ${JSON.stringify(contentType)}，meta.contentType 与下载 contentType 为规范化值`, async () => {
      const h = harness()
      const stored = await upload(h, { tenantId: TENANT_A, category, fileName, contentType, body })
      expect(stored.category).toBe(category)
      expect(h.putCalls).toHaveLength(1)
      expectNormalized('putObject 入参', h.putCalls[0]?.contentType ?? '', essence, charset)
      const got = await h.raw.getObject({ tenantId: TENANT_A, path: stored.objectKey })
      expect(got, '读不回对象').not.toBeNull()
      expectNormalized('meta.contentType', got?.meta.contentType ?? '', essence, charset)
      const dl = await h.gateway.createPresignedDownload({ tenantId: TENANT_A, objectKey: stored.objectKey, actorUserId: 'user-r4-a' })
      const read = await h.gateway.verifyAndReadByPresignedDownload(dl.url)
      expectNormalized('下载 contentType', read.contentType, essence, charset)
    })
  }

  it('无参数的小写值存储后与原值一致（与已锁定测试兼容）', async () => {
    const h = harness()
    const stored = await upload(h, { tenantId: TENANT_A, category: 'releases', fileName: 'p.json', contentType: 'application/json', body: JSON_BODY })
    const got = await h.raw.getObject({ tenantId: TENANT_A, path: stored.objectKey })
    expect(got?.meta.contentType).toBe('application/json')
  })
})

describe('FIX-M-I6 第四轮 · C1 重放与跨租户', () => {
  it('重放：同一预签名上传（声明 IMAGE/PNG）重放 3 次，只有一个对象、配额只计一次，存储值始终规范化', async () => {
    const h = harness()
    const grant = h.gateway.createPresignedUpload({
      tenantId: TENANT_A,
      category: 'assets',
      fileName: 'replay.png',
      contentType: 'IMAGE/PNG',
      maxBytes: 4096,
    })
    let objectKey = ''
    for (let i = 0; i < 3; i += 1) {
      try {
        const r = await h.gateway.executePresignedUpload({ url: grant.url, contentType: 'IMAGE/PNG', body: PNG })
        objectKey = r.objectKey
      } catch (e) {
        expect(e).toBeInstanceOf(AppError)
      }
    }
    expect(objectKey).not.toBe('')
    const snap = h.gateway.getTenantQuotaSnapshot(TENANT_A)
    expect(snap.objectCount).toBe(1)
    expect(snap.usedBytes).toBe(PNG.byteLength)
    for (const call of h.putCalls) expectNormalized('重放 putObject', call.contentType, 'image/png')
    const got = await h.raw.getObject({ tenantId: TENANT_A, path: objectKey })
    expectNormalized('重放 meta', got?.meta.contentType ?? '', 'image/png')
  })

  it('重放：走私值被拒后重放 3 次，每次都是 invalid_input，始终不写存储', async () => {
    const h = harness()
    for (let i = 0; i < 3; i += 1) {
      const err = await captureUpload(h, {
        tenantId: TENANT_A,
        category: 'assets',
        fileName: 'x.png',
        contentType: 'image/png;x,text/html',
        body: PNG_WITH_SCRIPT,
      })
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).code).toBe('invalid_input')
    }
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
  })

  it('跨租户：A 的走私上传被拒不影响 B；B 读不到 A 的对象，也不能为其签下载链接（forbidden）', async () => {
    const h = harness()
    const err = await captureUpload(h, {
      tenantId: TENANT_A,
      category: 'releases',
      fileName: 'x.json',
      contentType: 'application/json;x,text/html',
      body: JSON_BODY,
    })
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('invalid_input')

    const stored = await upload(h, { tenantId: TENANT_A, category: 'exports', fileName: 'ok.csv', contentType: 'text/csv; charset=utf-8', body: CSV })
    expect(await h.raw.getObject({ tenantId: TENANT_B, path: stored.objectKey })).toBeNull()
    let dlErr: unknown
    try {
      await h.gateway.createPresignedDownload({ tenantId: TENANT_B, objectKey: stored.objectKey, actorUserId: 'user-r4-b' })
    } catch (e) {
      dlErr = e
    }
    expect(dlErr).toBeInstanceOf(AppError)
    expect((dlErr as AppError).code).toBe('forbidden')
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_B).usedBytes).toBe(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).objectCount).toBe(1)
  })
})

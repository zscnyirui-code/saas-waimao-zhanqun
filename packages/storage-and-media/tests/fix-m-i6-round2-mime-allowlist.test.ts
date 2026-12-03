// FIX-M-I6 第二轮独立验收测试（J2-03，非实现方编写）：预签名上传按目录类别做 MIME 白名单，下载响应强制附件与 nosniff。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“上传文件在沙箱里处理”；修复后独立安全审查 M1：
// SVG/XML/XSL/XHTML 可携带主动内容，内容嗅探总有绕过（命名空间前缀、内部实体、UTF-16、64KB 之后），
// 所以在存储入口按目录类别只放行业务需要的类型，并让下载永远以附件形式、禁止浏览器嗅探。
// 约定（接口）：
//   1. 上传：声明 image/svg+xml、application/xml、text/xml、text/xsl、application/xhtml+xml、text/html（含大小写、charset 参数变体）
//      在任何目录类别都被拒：createPresignedUpload 或 executePresignedUpload 抛 AppError('invalid_input')，不写存储、不占配额。
//      即使内容本身是干净的（白名单按类型，不依赖内容嗅探）。
//   2. 现有业务类型继续放行：assets 收 PNG、JPEG、PDF、application/octet-stream；intake 收 PDF、text/csv；
//      releases 收 application/json；exports 收 text/csv；kyb_private 收 PDF（与 storage-and-media.test.ts、fix-m-i6-upload-sandbox.test.ts 一致）。
//   3. 下载：verifyAndReadByPresignedDownload 的返回值新增 headers 字段（键名大小写不敏感），
//      其中 Content-Disposition 以 attachment 开头、X-Content-Type-Options 为 nosniff；body、contentType 保持原样。
// 合成夹具，内存对象存储，不连数据库。

import { createAdapterSuite, type ObjectStorageAdapter } from '@platform/adapters'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, type StorageCategory } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'round2', 'storage', 'signing'].join('-')
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]
const TENANT_A = 'tenant-r2-alpha'
const TENANT_B = 'tenant-r2-beta'
const enc = (s: string) => new TextEncoder().encode(s)

function harness() {
  const suite = createAdapterSuite({ profile: 'local' })
  const putCalls: Array<{ tenantId: string; path: string; contentType: string }> = []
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
    now: () => new Date('2026-12-03T08:00:00.000Z'),
  })
  return { gateway, putCalls }
}

type H = ReturnType<typeof harness>

async function upload(h: H, input: { tenantId: string; category: StorageCategory; fileName: string; contentType: string; body: Uint8Array }) {
  const grant = h.gateway.createPresignedUpload({
    tenantId: input.tenantId,
    category: input.category,
    fileName: input.fileName,
    contentType: input.contentType,
    maxBytes: 1024 * 1024,
  })
  return h.gateway.executePresignedUpload({ url: grant.url, contentType: input.contentType, body: input.body })
}

async function captureUpload(h: H, input: Parameters<typeof upload>[1]): Promise<unknown> {
  try {
    await upload(h, input)
    return undefined
  } catch (err) {
    return err
  }
}

/** 干净、不含任何脚本的样本：白名单必须按类型拦，不能依赖内容嗅探 */
const BLOCKED_TYPES: Array<[string, string, Uint8Array]> = [
  ['image/svg+xml', 'logo.svg', enc('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>')],
  ['IMAGE/SVG+XML; charset=utf-8', 'logo.svg', enc('<svg xmlns="http://www.w3.org/2000/svg"/>')],
  ['application/xml', 'feed.xml', enc('<?xml version="1.0"?><root><item>1</item></root>')],
  ['text/xml', 'feed.xml', enc('<?xml version="1.0"?><root/>')],
  ['text/xml;charset=UTF-8', 'feed.dat', enc('<root/>')],
  ['text/xsl', 'style.xsl', enc('<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"/>')],
  ['application/xhtml+xml', 'page.dat', enc('<html xmlns="http://www.w3.org/1999/xhtml"><body>hi</body></html>')],
  ['text/html', 'page.txt', enc('<p>hello</p>')],
  ['Text/HTML; charset=utf-8', 'page.txt', enc('<p>hello</p>')],
]

const CATEGORIES: StorageCategory[] = ['assets', 'intake', 'releases', 'exports', 'kyb_private']

describe('FIX-M-I6 第二轮 · M1 预签名上传按目录类别的 MIME 白名单', () => {
  for (const category of CATEGORIES) {
    for (const [contentType, fileName, body] of BLOCKED_TYPES) {
      it(`${category} 目录拒绝 ${contentType}：AppError(invalid_input)，不写存储、不占配额`, async () => {
        const h = harness()
        const err = await captureUpload(h, { tenantId: TENANT_A, category, fileName, contentType, body })
        expect(err, `${category} ${contentType} 被放行了`).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('invalid_input')
        expect(h.putCalls).toHaveLength(0)
        expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
      })
    }
  }

  it('对照组：各目录现有业务类型继续放行（PNG/JPEG/PDF/octet-stream 进 assets，PDF/CSV 进 intake，JSON 进 releases，CSV 进 exports，PDF 进 kyb_private）', async () => {
    const h = harness()
    const pdf = enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF')
    const ok: Array<Parameters<typeof upload>[1]> = [
      { tenantId: TENANT_A, category: 'assets', fileName: 'a.png', contentType: 'image/png', body: new Uint8Array(PNG_HEAD) },
      { tenantId: TENANT_A, category: 'assets', fileName: 'a.jpg', contentType: 'image/jpeg', body: new Uint8Array(JPEG_HEAD) },
      { tenantId: TENANT_A, category: 'assets', fileName: 'a.pdf', contentType: 'application/pdf', body: pdf },
      { tenantId: TENANT_A, category: 'assets', fileName: 'a.bin', contentType: 'application/octet-stream', body: new Uint8Array(64).fill(0x41) },
      { tenantId: TENANT_A, category: 'intake', fileName: 'b.pdf', contentType: 'application/pdf', body: pdf },
      { tenantId: TENANT_A, category: 'intake', fileName: 'b.csv', contentType: 'text/csv', body: enc('sku,qty\nA1,10\n') },
      { tenantId: TENANT_A, category: 'releases', fileName: 'c.json', contentType: 'application/json', body: enc('{"v":1}') },
      { tenantId: TENANT_A, category: 'exports', fileName: 'd.csv', contentType: 'text/csv', body: enc('a,b\n1,2\n') },
      { tenantId: TENANT_A, category: 'kyb_private', fileName: 'e.pdf', contentType: 'application/pdf', body: pdf },
    ]
    for (const item of ok) {
      await expect(upload(h, item), `${item.category} ${item.contentType} 应被放行`).resolves.toMatchObject({ category: item.category })
    }
    expect(h.putCalls).toHaveLength(ok.length)
  })

  it('跨租户：A 租户被拒的 SVG 不影响 B 租户配额；把 A 的预签名 URL 改成 B 的 tenantId 也写不进去', async () => {
    const h = harness()
    const svg = enc('<svg xmlns="http://www.w3.org/2000/svg"/>')
    const err = await captureUpload(h, { tenantId: TENANT_A, category: 'assets', fileName: 'x.svg', contentType: 'image/svg+xml', body: svg })
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('invalid_input')

    const grantA = h.gateway.createPresignedUpload({ tenantId: TENANT_A, category: 'assets', fileName: 'y.png', contentType: 'image/png', maxBytes: 4096 })
    const tampered = new URL(grantA.url)
    tampered.searchParams.set('tenantId', TENANT_B)
    tampered.searchParams.set('objectKey', `tenants/${TENANT_B}/assets/y.png`)
    let tamperErr: unknown
    try {
      await h.gateway.executePresignedUpload({ url: tampered.toString(), contentType: 'image/png', body: new Uint8Array(PNG_HEAD) })
    } catch (e) {
      tamperErr = e
    }
    expect(tamperErr).toBeInstanceOf(AppError)
    expect(['forbidden', 'invalid_input']).toContain((tamperErr as AppError).code)
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_B).usedBytes).toBe(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
  })

  it('重放：同一 SVG 预签名上传重放 3 次，每次都被拒，存储与配额始终为空', async () => {
    const h = harness()
    const grant = (() => {
      try {
        return h.gateway.createPresignedUpload({ tenantId: TENANT_A, category: 'assets', fileName: 'r.svg', contentType: 'image/svg+xml', maxBytes: 4096 })
      } catch (e) {
        return e
      }
    })()
    for (let i = 0; i < 3; i += 1) {
      let caught: unknown = grant instanceof Error ? grant : undefined
      if (!caught) {
        try {
          await h.gateway.executePresignedUpload({
            url: (grant as { url: string }).url,
            contentType: 'image/svg+xml',
            body: enc('<svg xmlns="http://www.w3.org/2000/svg"/>'),
          })
        } catch (e) {
          caught = e
        }
      }
      expect(caught, `第 ${i + 1} 次重放被放行`).toBeInstanceOf(AppError)
      expect((caught as AppError).code).toBe('invalid_input')
    }
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).objectCount).toBe(0)
  })
})

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  if (typeof (headers as { get?: unknown }).get === 'function' && !(headers instanceof Map)) {
    const v = (headers as { get(n: string): string | null }).get(name)
    return v ?? undefined
  }
  const entries = headers instanceof Map ? [...headers.entries()] : Object.entries(headers as Record<string, unknown>)
  const hit = entries.find(([k]) => String(k).toLowerCase() === name.toLowerCase())
  return hit ? String(hit[1]) : undefined
}

describe('FIX-M-I6 第二轮 · M1 预签名下载强制附件与禁止嗅探', () => {
  const cases: Array<[StorageCategory, string, string, Uint8Array]> = [
    ['assets', 'logo.png', 'image/png', new Uint8Array(PNG_HEAD)],
    ['assets', 'blob.bin', 'application/octet-stream', new Uint8Array(32).fill(0x41)],
    ['releases', 'site.json', 'application/json', enc('{"ok":true}')],
    ['kyb_private', 'license.pdf', 'application/pdf', enc('%PDF-1.7\n%%EOF')],
  ]
  for (const [category, fileName, contentType, body] of cases) {
    it(`${category}/${fileName} 下载返回 Content-Disposition: attachment 与 X-Content-Type-Options: nosniff`, async () => {
      const h = harness()
      const stored = await upload(h, { tenantId: TENANT_A, category, fileName, contentType, body })
      const dl = await h.gateway.createPresignedDownload({ tenantId: TENANT_A, objectKey: stored.objectKey, actorUserId: 'user-r2-a' })
      const read = (await h.gateway.verifyAndReadByPresignedDownload(dl.url)) as { body: Uint8Array; contentType: string; headers?: unknown }
      expect(read.contentType).toBe(contentType)
      expect(read.body.byteLength).toBeGreaterThan(0)
      expect(read.headers, '下载返回值缺少 headers').toBeDefined()
      const disposition = headerValue(read.headers, 'Content-Disposition') ?? ''
      expect(disposition.trim().toLowerCase().startsWith('attachment'), `Content-Disposition 为 ${JSON.stringify(disposition)}`).toBe(true)
      expect((headerValue(read.headers, 'X-Content-Type-Options') ?? '').trim().toLowerCase()).toBe('nosniff')
    })
  }

  it('跨租户：B 租户不能为 A 租户的对象签发下载链接（forbidden）', async () => {
    const h = harness()
    const stored = await upload(h, { tenantId: TENANT_A, category: 'assets', fileName: 'p.png', contentType: 'image/png', body: new Uint8Array(PNG_HEAD) })
    let err: unknown
    try {
      await h.gateway.createPresignedDownload({ tenantId: TENANT_B, objectKey: stored.objectKey, actorUserId: 'user-r2-b' })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('forbidden')
  })
})

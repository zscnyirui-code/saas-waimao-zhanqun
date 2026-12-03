// FIX-M-I6 独立验收测试（J2-03，非实现方编写）：I6-06 上传沙箱检查接入真实上传入口——预签名上传 executePresignedUpload。
// 调用方：packages/storage-and-media/src/gateway.ts executePresignedUpload（商户经预签名 URL 上传素材与进件文件）。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“上传文件在沙箱里处理”，
// 交叉评审 docs/engineering/reviews/M-I6-cross-review.md“I6-06 未接入调用方 / MIME 伪装可绕过”。
// 约定：声明的 Content-Type 与文件魔数不符、或内容是可执行/HTML/含脚本 SVG 时，抛 AppError('invalid_input')，且不写入底层存储、不占配额。
// 预签名授权里的 Content-Type 与上传时一致（签名本身合法），被拦的只能是内容伪装。合成夹具，内存对象存储，不连数据库。

import { createAdapterSuite, type ObjectStorageAdapter } from '@platform/adapters'
import { AppError, type AuditEntry, type AuditSink } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, type StorageCategory } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'storage', 'signing', 'material'].join('-')
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]

const enc = (s: string) => new TextEncoder().encode(s)

function harness() {
  const suite = createAdapterSuite({ profile: 'local' })
  const putCalls: Array<{ tenantId: string; path: string }> = []
  const storage: ObjectStorageAdapter = {
    ...suite.storage,
    async putObject(input) {
      putCalls.push({ tenantId: input.tenantId, path: input.path })
      return suite.storage.putObject(input)
    },
  }
  const auditEntries: AuditEntry[] = []
  const audit: AuditSink = {
    async record(entry) {
      auditEntries.push(entry)
    },
  }
  const gateway = createTenantStorageAndMediaGateway({
    storage,
    audit,
    signingKeyMaterial: SIGNING,
    now: () => new Date('2026-11-28T08:00:00.000Z'),
  })
  return { gateway, putCalls }
}

async function upload(
  h: ReturnType<typeof harness>,
  input: { tenantId: string; category: StorageCategory; fileName: string; contentType: string; body: Uint8Array },
) {
  const grant = h.gateway.createPresignedUpload({
    tenantId: input.tenantId,
    category: input.category,
    fileName: input.fileName,
    contentType: input.contentType,
    maxBytes: 1024 * 1024,
  })
  return h.gateway.executePresignedUpload({ url: grant.url, contentType: input.contentType, body: input.body })
}

const DISGUISED: Array<[string, { category: StorageCategory; fileName: string; contentType: string; body: Uint8Array }]> = [
  [
    '声明 image/png 实为 HTML 脚本',
    { category: 'assets', fileName: 'hero.png', contentType: 'image/png', body: enc('<html><script>alert(1)</script></html>') },
  ],
  [
    '声明 image/jpeg 实为 HTML 脚本',
    { category: 'assets', fileName: 'hero.jpg', contentType: 'image/jpeg', body: enc('<!doctype html><script>alert(1)</script>') },
  ],
  ['声明 image/jpeg 实为 PNG', { category: 'assets', fileName: 'hero.jpg', contentType: 'image/jpeg', body: new Uint8Array(PNG_HEAD) }],
  [
    '声明 image/png 实为 PE 可执行（MZ）',
    { category: 'assets', fileName: 'logo.png', contentType: 'image/png', body: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]) },
  ],
  [
    '声明 image/png 实为 ELF 可执行',
    { category: 'assets', fileName: 'logo.png', contentType: 'image/png', body: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]) },
  ],
  [
    '声明 application/pdf 实为 PE 可执行',
    { category: 'intake', fileName: 'catalog.pdf', contentType: 'application/pdf', body: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]) },
  ],
  [
    '声明 application/pdf 实为 HTML',
    { category: 'intake', fileName: 'catalog.pdf', contentType: 'application/pdf', body: enc('<html><script>alert(1)</script></html>') },
  ],
  [
    '声明 image/svg+xml 内嵌脚本',
    {
      category: 'assets',
      fileName: 'badge.svg',
      contentType: 'image/svg+xml',
      body: enc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    },
  ],
  [
    '声明 image/png 内容是含脚本 SVG',
    { category: 'assets', fileName: 'badge.png', contentType: 'image/png', body: enc('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>') },
  ],
  ['声明 text/html 上传到素材目录', { category: 'assets', fileName: 'page.txt', contentType: 'text/html', body: enc('<script>alert(1)</script>') }],
]

describe('FIX-M-I6 · I6-06 接入：预签名上传对内容做魔数与主动内容检查', () => {
  for (const [label, input] of DISGUISED) {
    it(`拒绝：${label}，AppError(invalid_input) 且不写入存储`, async () => {
      const h = harness()
      let caught: unknown
      try {
        await upload(h, { tenantId: 'tenant-fix-i6', ...input })
      } catch (err) {
        caught = err
      }
      expect(caught, label).toBeInstanceOf(AppError)
      expect((caught as AppError).code, label).toBe('invalid_input')
      expect(h.putCalls, label).toHaveLength(0)
      expect(h.gateway.getTenantQuotaSnapshot('tenant-fix-i6').usedBytes, label).toBe(0)
    })
  }

  it('对照组：魔数与声明一致的 PNG、JPEG、PDF 正常写入', async () => {
    const h = harness()
    await upload(h, { tenantId: 'tenant-fix-i6', category: 'assets', fileName: 'a.png', contentType: 'image/png', body: new Uint8Array(PNG_HEAD) })
    await upload(h, { tenantId: 'tenant-fix-i6', category: 'assets', fileName: 'a.jpg', contentType: 'image/jpeg', body: new Uint8Array(JPEG_HEAD) })
    await upload(h, {
      tenantId: 'tenant-fix-i6',
      category: 'intake',
      fileName: 'a.pdf',
      contentType: 'application/pdf',
      body: enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'),
    })
    expect(h.putCalls).toHaveLength(3)
  })

  it('同一伪装文件重放上传多次，每次都被拒，配额与存储始终不变', async () => {
    const h = harness()
    for (let i = 0; i < 3; i += 1) {
      let caught: unknown
      try {
        await upload(h, {
          tenantId: 'tenant-fix-i6',
          category: 'assets',
          fileName: 'hero.png',
          contentType: 'image/png',
          body: enc('<html><script>x</script>'),
        })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AppError)
      expect((caught as AppError).code).toBe('invalid_input')
    }
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot('tenant-fix-i6').objectCount).toBe(0)
  })
})

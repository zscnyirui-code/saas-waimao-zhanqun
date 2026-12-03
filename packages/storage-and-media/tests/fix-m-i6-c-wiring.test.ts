// FIX-M-I6-C 独立验收测试（J2-03，非实现方编写）：预签名上传入口 executePresignedUpload 接入 PDF 压缩流检查。
// 依据：docs/engineering/fix-m-i6-c-spec.md A.5“storage-and-media 网关调 inspectUploadContent 时注入基于 node:zlib inflateSync 的实现”。
// 约定：压缩流（FlateDecode，含对象流 ObjStm）里藏 /JS、/JavaScript、/Launch 的 PDF 抛 AppError('invalid_input')，
// 不写入底层存储、不占配额；正常压缩 PDF 照常写入。合成夹具，内存对象存储，不连数据库。

import { deflateSync } from 'node:zlib'
import { createAdapterSuite, type ObjectStorageAdapter } from '@platform/adapters'
import { AppError, type AuditSink } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, type StorageCategory } from '../src/index.ts'

const SIGNING = ['fix', 'm', 'i6', 'c', 'storage', 'signing', 'material'].join('-')
const TENANT_A = 'tenant-fix-i6c-a'
const TENANT_B = 'tenant-fix-i6c-b'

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
  const audit: AuditSink = { async record() {} }
  const gateway = createTenantStorageAndMediaGateway({
    storage,
    audit,
    signingKeyMaterial: SIGNING,
    now: () => new Date('2026-12-03T08:00:00.000Z'),
  })
  return { gateway, putCalls }
}

async function upload(h: ReturnType<typeof harness>, tenantId: string, category: StorageCategory, fileName: string, body: Uint8Array) {
  const grant = h.gateway.createPresignedUpload({ tenantId, category, fileName, contentType: 'application/pdf', maxBytes: 1024 * 1024 })
  return h.gateway.executePresignedUpload({ url: grant.url, contentType: 'application/pdf', body })
}

function pdfWithFlate(content: string, dict = '/Filter /FlateDecode'): Uint8Array {
  const data = deflateSync(Buffer.from(content))
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Length ${data.byteLength} ${dict} >>\nstream\n`),
      data,
      Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n'),
    ]),
  )
}

const HIDDEN: Array<[string, StorageCategory, Uint8Array]> = [
  ['素材目录：FlateDecode 流里藏 /JS', 'assets', pdfWithFlate('<< /S /JavaScript /JS (app.alert(1)) >>')],
  ['资料目录：FlateDecode 流里藏 /Launch', 'intake', pdfWithFlate('<< /S /Launch /F (cmd.exe) >>')],
  ['KYB 目录：ObjStm 对象流里藏 /J#53', 'kyb_private', pdfWithFlate('10 0 << /S /Foo /J#53 (x) >>', '/Type /ObjStm /N 1 /First 5 /Filter /FlateDecode')],
]

async function expectRejected(h: ReturnType<typeof harness>, tenantId: string, category: StorageCategory, body: Uint8Array, label: string) {
  let caught: unknown
  try {
    await upload(h, tenantId, category, 'catalog.pdf', body)
  } catch (err) {
    caught = err
  }
  expect(caught, label).toBeInstanceOf(AppError)
  expect((caught as AppError).code, label).toBe('invalid_input')
}

describe('FIX-M-I6-C · 预签名上传拦截压缩流里藏主动动作的 PDF', () => {
  for (const [label, category, body] of HIDDEN) {
    it(`拒绝：${label}，AppError(invalid_input)，不写入存储、不占配额`, async () => {
      const h = harness()
      await expectRejected(h, TENANT_A, category, body, label)
      expect(h.putCalls).toHaveLength(0)
      expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
    })
  }

  it('同一恶意 PDF 重放上传 3 次：每次都拒，存储与配额始终为零', async () => {
    const h = harness()
    for (let i = 0; i < 3; i += 1) await expectRejected(h, TENANT_A, 'assets', HIDDEN[0]?.[2] as Uint8Array, `第 ${i + 1} 次`)
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
  })

  it('租户 A 被拒不影响租户 B 正常上传，B 的对象只记在 B 名下', async () => {
    const h = harness()
    await expectRejected(h, TENANT_A, 'assets', HIDDEN[0]?.[2] as Uint8Array, '租户 A')
    await upload(h, TENANT_B, 'assets', 'catalog.pdf', pdfWithFlate('BT /F1 12 Tf (Valve catalog) Tj ET'))
    expect(h.putCalls).toHaveLength(1)
    expect(h.putCalls[0]?.tenantId).toBe(TENANT_B)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
  })

  it('对照组：压缩流里只有正常内容（含 /JSON 名字）的 PDF 正常写入', async () => {
    const h = harness()
    await upload(h, TENANT_A, 'intake', 'catalog.pdf', pdfWithFlate('BT /F1 12 Tf (Valve catalog) Tj ET << /JSON (x) >>'))
    expect(h.putCalls).toHaveLength(1)
  })
})

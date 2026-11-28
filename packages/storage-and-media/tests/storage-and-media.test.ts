import { createHash } from 'node:crypto'
import { createAdapterSuite, type ObjectStorageAdapter } from '@platform/adapters'
import { type AppError, type AuditEntry, type AuditSink, isAppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, DEFAULT_TENANT_STORAGE_QUOTA_BYTES, type TenantStorageAndMediaGateway } from '../src/index.ts'

const SIGNING_KEY_MATERIAL = 'test-signing-key'

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function asciiBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function bytesToLatin1(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('latin1')
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, item) => acc + item.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const item of chunks) {
    out.set(item, offset)
    offset += item.byteLength
  }
  return out
}

function buildJpegSegment(markerSecondByte: number, payload: Uint8Array): Uint8Array {
  const segLen = payload.byteLength + 2
  const header = Uint8Array.from([0xff, markerSecondByte, (segLen >> 8) & 0xff, segLen & 0xff])
  return concatBytes([header, payload])
}

/** 构造带 SOI + APP0(JFIF) + APP1(EXIF+GPS) + COM(注释) + DQT + SOF0 + SOS + 扫描帧 + EOI 的合法二进制 JPEG */
function buildSampleJpegWithExifAndCom(): Uint8Array {
  const soi = Uint8Array.from([0xff, 0xd8])
  const app0Jfif = buildJpegSegment(0xe0, Uint8Array.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]))
  const app1ExifGps = buildJpegSegment(0xe1, asciiBytes('Exif\0\0GPS-LAT:22.5431N;LON:114.0579E;ALT:18M'))
  const comSegment = buildJpegSegment(0xfe, asciiBytes('Author:WorkshopFloor3Cam07'))
  const dqtSegment = buildJpegSegment(0xdb, Uint8Array.from([0x00, 0x10, 0x10]))
  const sof0Segment = buildJpegSegment(0xc0, Uint8Array.from([0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00]))
  const sosHeader = buildJpegSegment(0xda, Uint8Array.from([0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]))
  const entropyScanData = Uint8Array.from([0x7f, 0x8a, 0x00, 0x3c])
  const eoi = Uint8Array.from([0xff, 0xd9])
  return concatBytes([soi, app0Jfif, app1ExifGps, comSegment, dqtSegment, sof0Segment, sosHeader, entropyScanData, eoi])
}

function crc32Png(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc ^= bytes[i] ?? 0
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildPngChunk(chunkType: string, data: Uint8Array): Uint8Array {
  const typeBytes = asciiBytes(chunkType)
  const len = data.byteLength
  const lenBytes = Uint8Array.from([(len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff])
  const crcInput = concatBytes([typeBytes, data])
  const crc = crc32Png(crcInput)
  const crcBytes = Uint8Array.from([(crc >>> 24) & 0xff, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff])
  return concatBytes([lenBytes, typeBytes, data, crcBytes])
}

/** 构造带标准 PNG 签名 + IHDR + eXIf + tEXt + IDAT + IEND 的合法二进制 PNG */
function buildSamplePngWithPrivacyChunks(): Uint8Array {
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = buildPngChunk('IHDR', Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00]))
  const exifChunk = buildPngChunk('eXIf', asciiBytes('MM\0*GPS-COORD:22.5431N,114.0579E'))
  const textChunk = buildPngChunk('tEXt', asciiBytes('Comment\0DeviceSerial-SN998877'))
  const idat = buildPngChunk('IDAT', Uint8Array.from([0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00, 0x00, 0x00, 0x04, 0x00, 0x01]))
  const iend = buildPngChunk('IEND', new Uint8Array(0))
  return concatBytes([signature, ihdr, exifChunk, textChunk, idat, iend])
}

function tamperUrlSignature(rawUrl: string): string {
  const parsed = new URL(rawUrl)
  const sigKeys = ['sig', 'signature', 'hmac']
  for (const key of sigKeys) {
    const current = parsed.searchParams.get(key)
    if (current && current.length > 0) {
      const flipped = `${current.slice(0, -1)}${current.endsWith('a') ? 'b' : 'a'}`
      parsed.searchParams.set(key, flipped)
      return parsed.toString()
    }
  }
  const entries = [...parsed.searchParams.entries()]
  if (entries.length > 0) {
    const lastEntry = entries[entries.length - 1]
    if (lastEntry) {
      const [k, v] = lastEntry
      parsed.searchParams.set(k, `${v.slice(0, -1)}${v.endsWith('0') ? '1' : '0'}`)
      return parsed.toString()
    }
  }
  return `${rawUrl}${rawUrl.endsWith('a') ? 'b' : 'a'}`
}

interface Harness {
  readonly gateway: TenantStorageAndMediaGateway
  readonly storage: ObjectStorageAdapter
  readonly putCalls: Array<{ readonly tenantId: string; readonly path: string; readonly sizeBytes: number; readonly contentType: string }>
  readonly auditEntries: AuditEntry[]
  advanceSeconds(sec: number): void
}

function createTestHarness(defaultQuotaBytes?: number): Harness {
  const suite = createAdapterSuite({ profile: 'local' })
  const putCalls: Array<{ readonly tenantId: string; readonly path: string; readonly sizeBytes: number; readonly contentType: string }> = []
  const auditEntries: AuditEntry[] = []
  let nowMs = Date.parse('2026-11-28T08:00:00.000Z')

  const trackedStorage: ObjectStorageAdapter = {
    ...suite.storage,
    async putObject(input) {
      const byteLength = typeof input.body === 'string' ? Buffer.byteLength(input.body) : input.body.byteLength
      putCalls.push({
        tenantId: input.tenantId,
        path: input.path,
        sizeBytes: byteLength,
        contentType: input.contentType,
      })
      return suite.storage.putObject(input)
    },
  }

  const audit: AuditSink = {
    async record(entry: AuditEntry) {
      auditEntries.push(entry)
    },
  }

  const gateway = createTenantStorageAndMediaGateway({
    storage: trackedStorage,
    audit,
    signingKeyMaterial: SIGNING_KEY_MATERIAL,
    ...(defaultQuotaBytes !== undefined ? { defaultQuotaBytes } : {}),
    now: () => new Date(nowMs),
  })

  return {
    gateway,
    storage: trackedStorage,
    putCalls,
    auditEntries,
    advanceSeconds(sec: number) {
      nowMs += sec * 1000
    },
  }
}

async function expectAppError(fn: () => Promise<unknown> | unknown, expectedCodes?: readonly string[]): Promise<AppError> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(isAppError(caught)).toBe(true)
  const appErr = caught as AppError
  if (expectedCodes && expectedCodes.length > 0) {
    expect(expectedCodes).toContain(String(appErr.code))
  }
  return appErr
}

describe('PKG-26 @platform/storage-and-media 租户隔离对象存储、EXIF脱敏、R-061配额与C2PA溯源验收', () => {
  // ---------------------------------------------------------------- 1. 租户路径前缀强隔离
  it('1. buildSafeTenantObjectKey 强制生成 tenants/<tenantId>/<category>/... 安全路径', () => {
    const { gateway } = createTestHarness()
    const key = gateway.buildSafeTenantObjectKey('tenant-alpha', 'assets', 'catalog-banner.webp')

    expect(key.startsWith('tenants/tenant-alpha/assets/')).toBe(true)
    expect(key.endsWith('catalog-banner.webp')).toBe(true)
    expect(() => gateway.assertObjectKeyBelongsToTenant('tenant-alpha', key)).not.toThrow()
  })

  it('2. buildSafeTenantObjectKey 拦截 ../ 路径穿越、反斜杠、空字节 \\0 与空文件名并抛 invalid_input', async () => {
    const { gateway } = createTestHarness()

    await expectAppError(() => gateway.buildSafeTenantObjectKey('tenant-1', 'assets', '../other/file.png'), ['invalid_input'])
    await expectAppError(() => gateway.buildSafeTenantObjectKey('tenant-1', 'assets', '..\\tenant-2\\file.png'), ['invalid_input'])
    await expectAppError(() => gateway.buildSafeTenantObjectKey('tenant-1', 'intake', 'spec\0evil.pdf'), ['invalid_input'])
    await expectAppError(() => gateway.buildSafeTenantObjectKey('tenant-1', 'exports', '   '), ['invalid_input'])
    await expectAppError(() => gateway.buildSafeTenantObjectKey('../tenant-2', 'assets', 'a.jpg'), ['invalid_input'])
  })

  it('3. assertObjectKeyBelongsToTenant 对跨租户前缀及前缀碰撞（tenant-1 vs tenant-10）抛 forbidden', async () => {
    const { gateway } = createTestHarness()

    await expectAppError(() => gateway.assertObjectKeyBelongsToTenant('tenant-2', 'tenants/tenant-1/assets/a.jpg'), ['forbidden'])
    await expectAppError(() => gateway.assertObjectKeyBelongsToTenant('tenant-1', 'tenants/tenant-10/assets/a.jpg'), ['forbidden'])
    await expectAppError(
      () => gateway.assertObjectKeyBelongsToTenant('tenant-2', 'tenants/tenant-2/assets/../../tenant-1/assets/a.jpg'),
      ['forbidden', 'invalid_input'],
    )
  })

  // ---------------------------------------------------------------- 2. 短期预签名上传与下载（方法/MIME/最大字节/租户强绑定）
  it('4. createPresignedUpload -> executePresignedUpload 正常写入底层 storage 且可完整读回', async () => {
    const { gateway, putCalls } = createTestHarness()
    const body = asciiBytes('{"release":"v1.0.0","pages":12}')

    const grant = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'releases',
      fileName: 'site-manifest.json',
      contentType: 'application/json',
      maxBytes: 2048,
      ttlSec: 300,
    })

    expect(grant.tenantId).toBe('tenant-1')
    expect(grant.objectKey.startsWith('tenants/tenant-1/releases/')).toBe(true)
    expect(grant.contentType).toBe('application/json')
    expect(grant.maxBytes).toBe(2048)

    const stored = await gateway.executePresignedUpload({
      url: grant.url,
      contentType: 'application/json',
      body,
    })

    expect(putCalls.length).toBeGreaterThanOrEqual(1)
    expect(stored.objectKey).toBe(grant.objectKey)
    expect(stored.tenantId).toBe('tenant-1')
    expect(stored.category).toBe('releases')
    expect(stored.sizeBytes).toBe(body.byteLength)
    expect(stored.sha256).toBe(sha256Hex(body))
    expect(stored.exifScrubbed).toBe(false)

    const dl = await gateway.createPresignedDownload({
      tenantId: 'tenant-1',
      objectKey: stored.objectKey,
      actorUserId: 'user-owner-1',
      ttlSec: 120,
    })
    const loaded = await gateway.verifyAndReadByPresignedDownload(dl.url)
    expect(loaded.contentType).toBe('application/json')
    expect(Buffer.from(loaded.body).equals(Buffer.from(body))).toBe(true)
  })

  it('5. executePresignedUpload 在签名被篡改时抛错拒绝写入', async () => {
    const { gateway, putCalls } = createTestHarness()
    const grant = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'assets',
      fileName: 'brochure.pdf',
      contentType: 'application/pdf',
      maxBytes: 4096,
      ttlSec: 300,
    })

    const tamperedUrl = tamperUrlSignature(grant.url)
    await expectAppError(
      () =>
        gateway.executePresignedUpload({
          url: tamperedUrl,
          contentType: 'application/pdf',
          body: asciiBytes('%PDF-1.7 sample'),
        }),
      ['forbidden', 'unauthenticated', 'invalid_input'],
    )
    expect(putCalls).toHaveLength(0)
  })

  it('6. executePresignedUpload 在预签名链接过期、超 maxBytes 或 contentType 不一致时一律拒绝', async () => {
    const { gateway, putCalls, advanceSeconds } = createTestHarness()
    const grant = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'intake',
      fileName: 'catalog.csv',
      contentType: 'text/csv',
      maxBytes: 16,
      ttlSec: 60,
    })

    // MIME 与预签名不一致
    await expectAppError(
      () =>
        gateway.executePresignedUpload({
          url: grant.url,
          contentType: 'text/html',
          body: asciiBytes('sku,price\nA1,10'),
        }),
      ['invalid_input', 'validation_failed', 'forbidden'],
    )

    // 上传字节数超过 maxBytes (16)
    await expectAppError(
      () =>
        gateway.executePresignedUpload({
          url: grant.url,
          contentType: 'text/csv',
          body: asciiBytes('sku,price,moq\nLAMP-001,19.90,500\n'),
        }),
      ['invalid_input', 'validation_failed', 'forbidden'],
    )

    // 预签名过期
    advanceSeconds(61)
    await expectAppError(
      () =>
        gateway.executePresignedUpload({
          url: grant.url,
          contentType: 'text/csv',
          body: asciiBytes('a,b'),
        }),
      ['forbidden', 'unauthenticated', 'invalid_input', 'precondition_failed'],
    )
    expect(putCalls).toHaveLength(0)
  })

  it('7. createPresignedDownload 跨租户 objectKey 抛 forbidden，无法签发他人对象读取链接', async () => {
    const { gateway } = createTestHarness()
    const grant = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'exports',
      fileName: 'leads.csv',
      contentType: 'text/csv',
      maxBytes: 1024,
    })
    await gateway.executePresignedUpload({
      url: grant.url,
      contentType: 'text/csv',
      body: asciiBytes('id,company\n1,Acme'),
    })

    await expectAppError(
      () =>
        gateway.createPresignedDownload({
          tenantId: 'tenant-2',
          objectKey: grant.objectKey,
          actorUserId: 'user-attacker-2',
        }),
      ['forbidden'],
    )
  })

  it('8. kyb_private 受控证照签发下载必须写入审计日志，且过期或篡改下载链接在 verifyAndReadByPresignedDownload 中被拒绝', async () => {
    const { gateway, auditEntries, advanceSeconds } = createTestHarness()
    const kybGrant = gateway.createPresignedUpload({
      tenantId: 'tenant-kyb',
      category: 'kyb_private',
      fileName: 'business-registration.pdf',
      contentType: 'application/pdf',
      maxBytes: 8192,
      ttlSec: 120,
    })
    const certBytes = asciiBytes('%PDF-1.7 KYB LICENSE DOC')
    await gateway.executePresignedUpload({
      url: kybGrant.url,
      contentType: 'application/pdf',
      body: certBytes,
    })

    const auditCountBefore = auditEntries.length
    const dl = await gateway.createPresignedDownload({
      tenantId: 'tenant-kyb',
      objectKey: kybGrant.objectKey,
      actorUserId: 'member-auditor-9',
      ttlSec: 30,
    })

    expect(auditEntries.length).toBeGreaterThan(auditCountBefore)
    const latestAudit = auditEntries[auditEntries.length - 1]
    expect(latestAudit?.tenantId).toBe('tenant-kyb')

    // 未过期前可正常读取，篡改签名被拒
    const validRead = await gateway.verifyAndReadByPresignedDownload(dl.url)
    expect(Buffer.from(validRead.body).equals(Buffer.from(certBytes))).toBe(true)

    await expectAppError(() => gateway.verifyAndReadByPresignedDownload(tamperUrlSignature(dl.url)), ['forbidden', 'unauthenticated', 'invalid_input'])

    // 过期后拒绝读取
    advanceSeconds(35)
    await expectAppError(() => gateway.verifyAndReadByPresignedDownload(dl.url), ['forbidden', 'unauthenticated', 'invalid_input', 'precondition_failed'])
  })

  // ---------------------------------------------------------------- 3. 图像二进制 EXIF / GPS / 文本块隐私剥离
  it('9. scrubImagePrivacyMetadata 剥离 JPEG 的 APP1(EXIF/GPS) 与 COM 注释段，保留有效 FF D8 ... FF D9 图像帧', () => {
    const { gateway } = createTestHarness()
    const rawJpeg = buildSampleJpegWithExifAndCom()

    const result = gateway.scrubImagePrivacyMetadata(rawJpeg, 'image/jpeg')
    expect(result.exifScrubbed).toBe(true)
    expect(result.removedSegments).toBeGreaterThanOrEqual(2)
    expect(result.cleanedBytes.byteLength).toBeLessThan(rawJpeg.byteLength)

    // 保留合法的 SOI (FF D8) 与 EOI (FF D9)
    expect(result.cleanedBytes[0]).toBe(0xff)
    expect(result.cleanedBytes[1]).toBe(0xd8)
    expect(result.cleanedBytes[result.cleanedBytes.byteLength - 2]).toBe(0xff)
    expect(result.cleanedBytes[result.cleanedBytes.byteLength - 1]).toBe(0xd9)

    // 隐私 GPS 与注释特征串已彻底清除，且 JFIF 头仍在
    const cleanedLatin1 = bytesToLatin1(result.cleanedBytes)
    expect(cleanedLatin1).not.toContain('GPS-LAT:22.5431N')
    expect(cleanedLatin1).not.toContain('114.0579E')
    expect(cleanedLatin1).not.toContain('WorkshopFloor3Cam07')
    expect(cleanedLatin1).toContain('JFIF')
  })

  it('10. executePresignedUpload 上传 JPEG 时自动执行 EXIF/GPS 隐私剥离并落盘脱敏后字节', async () => {
    const { gateway } = createTestHarness()
    const rawJpeg = buildSampleJpegWithExifAndCom()

    const grant = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'assets',
      fileName: 'factory-photo.jpg',
      contentType: 'image/jpeg',
      maxBytes: 65536,
    })
    const artifact = await gateway.executePresignedUpload({
      url: grant.url,
      contentType: 'image/jpeg',
      body: rawJpeg,
    })

    expect(artifact.exifScrubbed).toBe(true)
    expect(artifact.removedMetadataSegments).toBeGreaterThanOrEqual(2)
    expect(artifact.sizeBytes).toBeLessThan(rawJpeg.byteLength)

    const dl = await gateway.createPresignedDownload({
      tenantId: 'tenant-1',
      objectKey: artifact.objectKey,
      actorUserId: 'user-1',
    })
    const storedRead = await gateway.verifyAndReadByPresignedDownload(dl.url)
    expect(bytesToLatin1(storedRead.body)).not.toContain('GPS-LAT:22.5431N')
    expect(storedRead.body[0]).toBe(0xff)
    expect(storedRead.body[1]).toBe(0xd8)
    expect(sha256Hex(storedRead.body)).toBe(artifact.sha256)
  })

  it('11. scrubImagePrivacyMetadata 剥离 PNG 的 eXIf 与 tEXt 非关键隐私块并保留 IHDR/IDAT/IEND', () => {
    const { gateway } = createTestHarness()
    const rawPng = buildSamplePngWithPrivacyChunks()

    const result = gateway.scrubImagePrivacyMetadata(rawPng, 'image/png')
    expect(result.exifScrubbed).toBe(true)
    expect(result.removedSegments).toBeGreaterThanOrEqual(2)
    expect(result.cleanedBytes.byteLength).toBeLessThan(rawPng.byteLength)

    // PNG 8 字节魔数完整保留
    expect([...result.cleanedBytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

    const cleanedLatin1 = bytesToLatin1(result.cleanedBytes)
    expect(cleanedLatin1).toContain('IHDR')
    expect(cleanedLatin1).toContain('IDAT')
    expect(cleanedLatin1).toContain('IEND')
    expect(cleanedLatin1).not.toContain('eXIf')
    expect(cleanedLatin1).not.toContain('tEXt')
    expect(cleanedLatin1).not.toContain('GPS-COORD:22.5431N')
    expect(cleanedLatin1).not.toContain('DeviceSerial-SN998877')
  })

  // ---------------------------------------------------------------- 4. R-061 10 GB 配额守卫与删除释放
  it('12. 默认租户存储配额等于 DEFAULT_TENANT_STORAGE_QUOTA_BYTES（10 GB）', () => {
    const { gateway } = createTestHarness()
    expect(DEFAULT_TENANT_STORAGE_QUOTA_BYTES).toBe(10 * 1024 * 1024 * 1024)

    const snap = gateway.getTenantQuotaSnapshot('tenant-fresh')
    expect(snap.tenantId).toBe('tenant-fresh')
    expect(snap.quotaBytes).toBe(DEFAULT_TENANT_STORAGE_QUOTA_BYTES)
    expect(snap.usedBytes).toBe(0)
    expect(snap.objectCount).toBe(0)
  })

  it('13. R-061 调小配额后超额上传被 AppError 拦截，且不影响其他租户独立配额', async () => {
    const { gateway } = createTestHarness()
    gateway.setTenantQuotaBytes('tenant-1', 1024)

    const grant1 = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'assets',
      fileName: 'part-1.bin',
      contentType: 'application/octet-stream',
      maxBytes: 2048,
    })
    await gateway.executePresignedUpload({
      url: grant1.url,
      contentType: 'application/octet-stream',
      body: new Uint8Array(700).fill(0x41),
    })

    const snapAfterFirst = gateway.getTenantQuotaSnapshot('tenant-1')
    expect(snapAfterFirst.usedBytes).toBe(700)
    expect(snapAfterFirst.quotaBytes).toBe(1024)
    expect(snapAfterFirst.objectCount).toBe(1)

    // 再传 500 字节（700 + 500 > 1024）触发配额超限
    const grantOver = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'assets',
      fileName: 'part-2.bin',
      contentType: 'application/octet-stream',
      maxBytes: 2048,
    })
    await expectAppError(
      () =>
        gateway.executePresignedUpload({
          url: grantOver.url,
          contentType: 'application/octet-stream',
          body: new Uint8Array(500).fill(0x42),
        }),
      ['quota_exceeded', 'budget_exceeded', 'precondition_failed', 'gate_blocked'],
    )

    // 失败上传不污染已用字节，且另一租户不受影响
    expect(gateway.getTenantQuotaSnapshot('tenant-1').usedBytes).toBe(700)
    const grantTenant2 = gateway.createPresignedUpload({
      tenantId: 'tenant-2',
      category: 'assets',
      fileName: 'tenant2-ok.bin',
      contentType: 'application/octet-stream',
      maxBytes: 2048,
    })
    const storedT2 = await gateway.executePresignedUpload({
      url: grantTenant2.url,
      contentType: 'application/octet-stream',
      body: new Uint8Array(900).fill(0x43),
    })
    expect(storedT2.sizeBytes).toBe(900)
  })

  it('14. deleteTenantObject 准确扣减释放配额（跨租户删除抛 forbidden），释放后再次上传成功', async () => {
    const { gateway } = createTestHarness()
    gateway.setTenantQuotaBytes('tenant-1', 1024)

    const grant1 = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'assets',
      fileName: 'first.bin',
      contentType: 'application/octet-stream',
      maxBytes: 2048,
    })
    const firstObj = await gateway.executePresignedUpload({
      url: grant1.url,
      contentType: 'application/octet-stream',
      body: new Uint8Array(800).fill(0x11),
    })

    // 跨租户删除必须抛 forbidden
    await expectAppError(() => gateway.deleteTenantObject('tenant-2', firstObj.objectKey), ['forbidden'])

    // 本租户删除释放 800 字节
    const delRes = await gateway.deleteTenantObject('tenant-1', firstObj.objectKey)
    expect(delRes.freedBytes).toBe(800)

    const snapAfterDelete = gateway.getTenantQuotaSnapshot('tenant-1')
    expect(snapAfterDelete.usedBytes).toBe(0)
    expect(snapAfterDelete.objectCount).toBe(0)

    // 释放配额后上传 600 字节成功
    const grant2 = gateway.createPresignedUpload({
      tenantId: 'tenant-1',
      category: 'assets',
      fileName: 'second.bin',
      contentType: 'application/octet-stream',
      maxBytes: 2048,
    })
    const secondObj = await gateway.executePresignedUpload({
      url: grant2.url,
      contentType: 'application/octet-stream',
      body: new Uint8Array(600).fill(0x22),
    })
    expect(secondObj.sizeBytes).toBe(600)
    expect(gateway.getTenantQuotaSnapshot('tenant-1').usedBytes).toBe(600)
  })

  // ---------------------------------------------------------------- 5. F4 / C10 C2PA 溯源清单与防篡改验签
  it('15. C2PA 清单：trainedAlgorithmicMedia 与合成媒体强制 aiGeneratedDisclosureRequired=true，digitalCapture 为 false', () => {
    const { gateway } = createTestHarness()
    const mediaBytes = asciiBytes('synthetic-rendered-chandelier-scene')
    const objectKey = gateway.buildSafeTenantObjectKey('tenant-1', 'assets', 'ai-scene.webp')

    const aiManifest = gateway.issueC2paProvenanceManifest({
      tenantId: 'tenant-1',
      objectKey,
      contentBytes: mediaBytes,
      digitalSourceType: 'trainedAlgorithmicMedia',
    })
    expect(aiManifest.aiGeneratedDisclosureRequired).toBe(true)
    expect(aiManifest.contentSha256).toBe(sha256Hex(mediaBytes))
    expect(gateway.verifyC2paProvenanceManifest(aiManifest, mediaBytes)).toBe(true)

    const compositeManifest = gateway.issueC2paProvenanceManifest({
      tenantId: 'tenant-1',
      objectKey,
      contentBytes: mediaBytes,
      digitalSourceType: 'compositeWithTrainedAlgorithmicMedia',
    })
    expect(compositeManifest.aiGeneratedDisclosureRequired).toBe(true)
    expect(gateway.verifyC2paProvenanceManifest(compositeManifest, mediaBytes)).toBe(true)

    const captureManifest = gateway.issueC2paProvenanceManifest({
      tenantId: 'tenant-1',
      objectKey,
      contentBytes: mediaBytes,
      digitalSourceType: 'digitalCapture',
    })
    expect(captureManifest.aiGeneratedDisclosureRequired).toBe(false)
    expect(gateway.verifyC2paProvenanceManifest(captureManifest, mediaBytes)).toBe(true)
  })

  it('16. C2PA 防篡改验签：内容篡改 1 个字节、篡改 hmacSignature 或伪造披露字段时 verifyC2paProvenanceManifest 返回 false', () => {
    const { gateway } = createTestHarness()
    const originalBytes = Uint8Array.from([0x10, 0x20, 0x30, 0x40, 0x50])
    const objectKey = gateway.buildSafeTenantObjectKey('tenant-1', 'assets', 'render.png')

    const manifest = gateway.issueC2paProvenanceManifest({
      tenantId: 'tenant-1',
      objectKey,
      contentBytes: originalBytes,
      digitalSourceType: 'trainedAlgorithmicMedia',
    })

    // 篡改内容 1 个字节
    const mutatedBytes = new Uint8Array(originalBytes)
    mutatedBytes[2] = (mutatedBytes[2] ?? 0) ^ 0xff
    expect(gateway.verifyC2paProvenanceManifest(manifest, mutatedBytes)).toBe(false)

    // 篡改签名 1 个字符
    const mutatedSig = `${manifest.hmacSignature.slice(0, -1)}${manifest.hmacSignature.endsWith('a') ? 'b' : 'a'}`
    expect(gateway.verifyC2paProvenanceManifest({ ...manifest, hmacSignature: mutatedSig }, originalBytes)).toBe(false)

    // 篡改元数据（将 AI 生成伪造为实拍）
    expect(
      gateway.verifyC2paProvenanceManifest(
        {
          ...manifest,
          digitalSourceType: 'digitalCapture',
          aiGeneratedDisclosureRequired: false,
        },
        originalBytes,
      ),
    ).toBe(false)
  })

  // ---------------------------------------------------------------- 6. 缓存键 / 队列键 / 向量键强制租户前缀守卫（ARCHITECTURE §5.7）
  it('17. formatTenantScopedKey 为 cache / queue / vector 强制附加租户与命名空间前缀且互不碰撞', () => {
    const { gateway } = createTestHarness()

    const cacheT1 = gateway.formatTenantScopedKey('cache', 't-1', 'site:home')
    const cacheT2 = gateway.formatTenantScopedKey('cache', 't-2', 'site:home')
    const queueT1 = gateway.formatTenantScopedKey('queue', 't-1', 'site:home')
    const vectorT1 = gateway.formatTenantScopedKey('vector', 't-1', 'product:emb:42')

    expect(cacheT1).toContain('t-1')
    expect(cacheT1).toContain('site:home')
    expect(cacheT1).not.toBe(cacheT2)
    expect(cacheT1).not.toBe(queueT1)
    expect(vectorT1).toContain('t-1')
    expect(gateway.assertKeyMatchesTenant('cache', 't-1', cacheT1)).toContain('site:home')
    expect(gateway.assertKeyMatchesTenant('vector', 't-1', vectorT1)).toContain('product:emb:42')
  })

  it('18. assertKeyMatchesTenant 对跨租户键抛 forbidden，对跨类型或无前缀裸键抛错拦截', async () => {
    const { gateway } = createTestHarness()
    const scopedQueueForT1 = gateway.formatTenantScopedKey('queue', 't-1', 'inquiry:dispatch:99')

    await expectAppError(() => gateway.assertKeyMatchesTenant('queue', 't-2', scopedQueueForT1), ['forbidden'])
    await expectAppError(() => gateway.assertKeyMatchesTenant('queue', 't-10', scopedQueueForT1), ['forbidden'])
    await expectAppError(() => gateway.assertKeyMatchesTenant('cache', 't-1', scopedQueueForT1), ['forbidden', 'invalid_input'])
    await expectAppError(() => gateway.assertKeyMatchesTenant('queue', 't-1', 'inquiry:dispatch:99'), ['forbidden', 'invalid_input'])
    await expectAppError(() => gateway.formatTenantScopedKey('cache', '../t-2', 'site:home'), ['invalid_input'])
  })
})

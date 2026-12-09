// FU-FRZ-06-SEEDS 独立验收测试 · B 节 storage-and-media（J2-03，由非实现方编写，实现方不得修改）。
// 规格：docs/engineering/fu-frz-06-seeds-spec.md。createTenantStorageAndMediaGateway 的签名键改用
// resolvePackageSigningKey(signingKeyMaterial, 本地种子)：local 无密钥仍可用，staging 无密钥/公开种子/短密钥失败关闭，
// 用公开种子伪造的预签名链接在 staging 被拒。

import { createHmac, randomBytes } from 'node:crypto'
import { createAdapterSuite } from '@platform/adapters'
import type { AuditEntry, AuditSink } from '@platform/core'
import { AppError } from '@platform/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, type TenantStorageAndMediaGateway } from '../src/index.ts'

const STORAGE_SEED = ['local', 'storage', 'signing', 'seed'].join('-')
const DEV_SEED = ['local', 'dev', 'hmac', 'seed'].join('-')
const TENANT_A = 'tenant-seeds-1'
const TENANT_B = 'tenant-seeds-2'

const ENV_KEYS = ['APP_PROFILE', 'NODE_ENV', 'PLATFORM_SIGNING_SECRET', 'ADAPTER_MODE'] as const
let envSnap: Record<string, string | undefined> = {}
beforeEach(() => {
  envSnap = {}
  for (const k of ENV_KEYS) envSnap[k] = Object.hasOwn(process.env, k) ? process.env[k] : undefined
})
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (envSnap[k] === undefined) delete process.env[k]
    else process.env[k] = envSnap[k]
  }
})

function useLocal(): void {
  delete process.env.APP_PROFILE
  delete process.env.PLATFORM_SIGNING_SECRET
  process.env.NODE_ENV = 'test'
}
function useStaging(): void {
  process.env.APP_PROFILE = 'staging'
  delete process.env.PLATFORM_SIGNING_SECRET
}

function createGateway(signingKeyMaterial: string | undefined): TenantStorageAndMediaGateway {
  // 底层存储适配器显式用 local 档位创建，只让被测包自身的签名键受 process.env 档位影响
  const suite = createAdapterSuite({ profile: 'local', signingSecret: randomBytes(16).toString('hex') })
  const audit: AuditSink & { entries: AuditEntry[] } = {
    entries: [],
    async record(entry: AuditEntry) {
      this.entries.push(entry)
    },
  }
  return createTenantStorageAndMediaGateway({
    storage: suite.storage,
    audit,
    ...(signingKeyMaterial !== undefined ? { signingKeyMaterial } : {}),
    now: () => new Date(Date.parse('2026-12-03T08:00:00.000Z')),
  })
}

function grantUpload(gateway: TenantStorageAndMediaGateway, tenantId = TENANT_A) {
  return gateway.createPresignedUpload({
    tenantId,
    category: 'releases',
    fileName: 'manifest.json',
    contentType: 'application/json',
    maxBytes: 2048,
    ttlSec: 300,
  })
}

/** 按预签名上传载荷格式用指定密钥重签 URL（模拟攻击者拿公开种子伪造） */
function resignUploadUrl(rawUrl: string, key: string): string {
  const url = new URL(rawUrl)
  const p = (k: string) => url.searchParams.get(k) ?? ''
  const payload = ['PUT', p('tenantId'), p('objectKey'), p('category'), p('contentType'), p('maxBytes'), p('exp')].join('\n')
  url.searchParams.set('sig', createHmac('sha256', key).update(payload).digest('hex'))
  return url.toString()
}

const BODY = new TextEncoder().encode('{"ok":true}')

async function expectCode(fn: () => unknown, code: AppError['code']): Promise<void> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught, `应抛 AppError(${code})`).toBeInstanceOf(AppError)
  expect((caught as AppError).code).toBe(code)
}

/** 创建网关或签发预签名链接任一步抛 precondition_failed 即视为失败关闭 */
async function expectFailClosed(signingKeyMaterial: string | undefined): Promise<void> {
  await expectCode(() => grantUpload(createGateway(signingKeyMaterial)), 'precondition_failed')
}

describe('B storage-and-media：local 档位行为不变', () => {
  it('未设 APP_PROFILE、不传 signingKeyMaterial：预签名上传与下载能被同一实例验证', async () => {
    useLocal()
    const gateway = createGateway(undefined)
    const grant = grantUpload(gateway)
    const stored = await gateway.executePresignedUpload({ url: grant.url, contentType: 'application/json', body: BODY })
    expect(stored.objectKey).toBe(grant.objectKey)
    const dl = await gateway.createPresignedDownload({ tenantId: TENANT_A, objectKey: stored.objectKey, actorUserId: 'user-seeds', ttlSec: 120 })
    const loaded = await gateway.verifyAndReadByPresignedDownload(dl.url)
    expect(Buffer.from(loaded.body).equals(Buffer.from(BODY))).toBe(true)
  })

  it('local 无密钥时签名键仍是原来的本地种子（逐字一致）', () => {
    useLocal()
    const grant = grantUpload(createGateway(undefined))
    expect(resignUploadUrl(grant.url, STORAGE_SEED)).toBe(grant.url)
  })

  it('local 传短密钥仍可用', async () => {
    useLocal()
    const gateway = createGateway('short')
    const grant = grantUpload(gateway)
    await expect(gateway.executePresignedUpload({ url: grant.url, contentType: 'application/json', body: BODY })).resolves.toMatchObject({
      objectKey: grant.objectKey,
    })
  })
})

describe('B storage-and-media：staging 档位失败关闭', () => {
  it('不传 signingKeyMaterial 抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed(undefined)
  })

  it('signingKeyMaterial 为空白抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed(' \t ')
  })

  it('signingKeyMaterial 为公开种子（本包种子、开发种子、大小写/空白变体）抛 precondition_failed', async () => {
    useStaging()
    for (const seed of [STORAGE_SEED, DEV_SEED, ` ${STORAGE_SEED.toUpperCase()} `, ['local', 'site', 'hmac', 'seed'].join('-')]) {
      await expectFailClosed(seed)
    }
  })

  it('signingKeyMaterial 短于 16 字符抛 precondition_failed', async () => {
    useStaging()
    await expectFailClosed('0123456789abcde')
  })

  it('production 档位与未设档位但 NODE_ENV=production 同样失败关闭', async () => {
    process.env.APP_PROFILE = 'production'
    await expectFailClosed(undefined)
    await expectFailClosed(STORAGE_SEED)
    delete process.env.APP_PROFILE
    process.env.NODE_ENV = 'production'
    await expectFailClosed(undefined)
  })
})

describe('B storage-and-media：staging 档位合法密钥可用', () => {
  it('16 字符以上密钥：预签名上传可用；用公开种子重签的链接抛 forbidden', async () => {
    useStaging()
    const gateway = createGateway(randomBytes(24).toString('hex'))
    const grant = grantUpload(gateway)
    await expectCode(
      () => gateway.executePresignedUpload({ url: resignUploadUrl(grant.url, STORAGE_SEED), contentType: 'application/json', body: BODY }),
      'forbidden',
    )
    await expectCode(
      () => gateway.executePresignedUpload({ url: resignUploadUrl(grant.url, DEV_SEED), contentType: 'application/json', body: BODY }),
      'forbidden',
    )
    const stored = await gateway.executePresignedUpload({ url: grant.url, contentType: 'application/json', body: BODY })
    expect(stored.tenantId).toBe(TENANT_A)
  })

  it('跨租户：A 租户的合法链接改成 B 租户后签名失效（forbidden）', async () => {
    useStaging()
    const gateway = createGateway(randomBytes(24).toString('hex'))
    const grant = grantUpload(gateway)
    const url = new URL(grant.url)
    url.searchParams.set('tenantId', TENANT_B)
    url.searchParams.set('objectKey', grant.objectKey.replace(`tenants/${TENANT_A}/`, `tenants/${TENANT_B}/`))
    await expectCode(() => gateway.executePresignedUpload({ url: url.toString(), contentType: 'application/json', body: BODY }), 'forbidden')
  })

  it('恰好 16 字符的密钥可用', async () => {
    useStaging()
    const gateway = createGateway('0123456789abcdef')
    const grant = grantUpload(gateway)
    await expect(gateway.executePresignedUpload({ url: grant.url, contentType: 'application/json', body: BODY })).resolves.toMatchObject({
      objectKey: grant.objectKey,
    })
  })
})

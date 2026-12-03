// FIX-M-I6-CI-GCM 独立验收测试（非实现方编写）：I6-05 信封加密的 AES-256-GCM 认证标签必须恰好 16 字节。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md（I6-05 信封加密、I6-08 篡改即拒），
// 审查实测：createDecipheriv('aes-256-gcm') 未指定 authTagLength 且不校验标签长度时，
// Node 接受截短到 4 字节的认证标签（正确标签的前缀）照样解密成功，伪造难度从 2^128 降到 2^32。
//
// 约定（沿用现有失败形状，不新增错误码）：
//   - 解包 DEK 路径（decryptField / rewrapCiphertext 内部 unwrapDekOrThrow）：wrapTagBase64 解码后不是 16 字节
//     一律抛 AppError，code = 'forbidden'（HTTP 403），message 含“解包失败”。
//   - 解数据路径（decryptField）：dataTagBase64 解码后不是 16 字节一律抛 AppError，code = 'forbidden'，message 含“解密失败”。
//   - 截短（12、8、4、0 字节，都是正确标签的前缀）与超长（17 字节）都拒；正常 16 字节照常解密。
// 纯内存测试，不连数据库，不联网。

import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createEnvelopeCryptoVault } from '../src/index.ts'

const TENANT_A = '11111111-1111-4111-8111-111111111111'
const TENANT_B = '22222222-2222-4222-8222-222222222222'
const FIELD = 'payout_bank_iban'
const PLAIN = 'GCM-TAG-LENGTH-PLAINTEXT-0042'
const KEK_V1 = 'gcm-tag-length-kek-material-one'
const KEK_V2 = 'gcm-tag-length-kek-material-two'

type Cipher = ReturnType<ReturnType<typeof createEnvelopeCryptoVault>['encryptField']>

function setup() {
  const vault = createEnvelopeCryptoVault({ v1: KEK_V1 }, 'v1')
  const ciphertext = vault.encryptField({ tenantId: TENANT_A, fieldName: FIELD, plaintext: PLAIN })
  return { vault, ciphertext }
}

function withTag(c: Cipher, key: 'wrapTagBase64' | 'dataTagBase64', bytes: Buffer): Cipher {
  return { ...c, [key]: bytes.toString('base64') }
}

function tagBytes(c: Cipher, key: 'wrapTagBase64' | 'dataTagBase64'): Buffer {
  return Buffer.from(c[key], 'base64')
}

function expectForbidden(fn: () => unknown, messagePart: string): void {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught, '应当抛错，但调用成功了').toBeInstanceOf(AppError)
  const e = caught as AppError
  expect(e.code).toBe('forbidden')
  expect(e.status).toBe(403)
  expect(e.message).toContain(messagePart)
  // 失败信息不得回显明文或主密钥材料
  expect(e.message).not.toContain(PLAIN)
  expect(e.message).not.toContain(KEK_V1)
}

const TRUNCATED_LENGTHS = [15, 12, 8, 4, 1, 0]

describe('FIX-M-I6-CI-GCM：信封加密 GCM 认证标签长度必须恰好 16 字节', () => {
  it('基线：encryptField 产出的两个标签都是 16 字节，原样解密成功', () => {
    const { vault, ciphertext } = setup()
    expect(tagBytes(ciphertext, 'wrapTagBase64').length).toBe(16)
    expect(tagBytes(ciphertext, 'dataTagBase64').length).toBe(16)
    expect(vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext })).toBe(PLAIN)
    // 同一密文重复解密结果一致（纯函数、无副作用）
    expect(vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext })).toBe(PLAIN)
  })

  describe('解包 DEK 路径（wrapTagBase64）', () => {
    for (const len of TRUNCATED_LENGTHS) {
      it(`wrap 标签截短为正确标签的前 ${len} 字节：decryptField 拒绝（forbidden，解包失败）`, () => {
        const { vault, ciphertext } = setup()
        const bad = withTag(ciphertext, 'wrapTagBase64', tagBytes(ciphertext, 'wrapTagBase64').subarray(0, len))
        expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解包失败')
      })
    }

    it('wrap 标签超长为 17 字节（正确标签后追加 1 字节）：decryptField 拒绝', () => {
      const { vault, ciphertext } = setup()
      const long = Buffer.concat([tagBytes(ciphertext, 'wrapTagBase64'), Buffer.from([0x00])])
      const bad = withTag(ciphertext, 'wrapTagBase64', long)
      expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解包失败')
    })

    it('wrap 标签 32 字节（正确标签重复两遍）：decryptField 拒绝', () => {
      const { vault, ciphertext } = setup()
      const t = tagBytes(ciphertext, 'wrapTagBase64')
      const bad = withTag(ciphertext, 'wrapTagBase64', Buffer.concat([t, t]))
      expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解包失败')
    })

    it('wrap 标签 16 字节但被篡改 1 位：decryptField 拒绝', () => {
      const { vault, ciphertext } = setup()
      const t = Buffer.from(tagBytes(ciphertext, 'wrapTagBase64'))
      t[0] = (t[0] ?? 0) ^ 0x01
      const bad = withTag(ciphertext, 'wrapTagBase64', t)
      expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解包失败')
    })

    for (const len of [12, 8, 4, 0]) {
      it(`wrap 标签截短为 ${len} 字节：rewrapCiphertext 也拒绝，不产出新密文`, () => {
        const { vault, ciphertext } = setup()
        vault.addMasterKeyAndActivate('v2', KEK_V2)
        const bad = withTag(ciphertext, 'wrapTagBase64', tagBytes(ciphertext, 'wrapTagBase64').subarray(0, len))
        expectForbidden(() => vault.rewrapCiphertext({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解包失败')
      })
    }

    it('wrap 标签截短为 4 字节且换成别的租户：仍拒绝（跨租户）', () => {
      const { vault, ciphertext } = setup()
      const bad = withTag(ciphertext, 'wrapTagBase64', tagBytes(ciphertext, 'wrapTagBase64').subarray(0, 4))
      expectForbidden(() => vault.decryptField({ tenantId: TENANT_B, fieldName: FIELD, ciphertext: bad }), '解包失败')
    })
  })

  describe('解数据路径（dataTagBase64）', () => {
    for (const len of TRUNCATED_LENGTHS) {
      it(`data 标签截短为正确标签的前 ${len} 字节：decryptField 拒绝（forbidden，解密失败）`, () => {
        const { vault, ciphertext } = setup()
        const bad = withTag(ciphertext, 'dataTagBase64', tagBytes(ciphertext, 'dataTagBase64').subarray(0, len))
        expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解密失败')
      })
    }

    it('data 标签超长为 17 字节（正确标签后追加 1 字节）：decryptField 拒绝', () => {
      const { vault, ciphertext } = setup()
      const long = Buffer.concat([tagBytes(ciphertext, 'dataTagBase64'), Buffer.from([0x00])])
      const bad = withTag(ciphertext, 'dataTagBase64', long)
      expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解密失败')
    })

    it('data 标签 16 字节但被篡改 1 位：decryptField 拒绝', () => {
      const { vault, ciphertext } = setup()
      const t = Buffer.from(tagBytes(ciphertext, 'dataTagBase64'))
      t[15] = (t[15] ?? 0) ^ 0x80
      const bad = withTag(ciphertext, 'dataTagBase64', t)
      expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad }), '解密失败')
    })

    it('rewrap 原样搬运的截短 data 标签：轮换后的密文解密仍拒绝', () => {
      const { vault, ciphertext } = setup()
      const bad = withTag(ciphertext, 'dataTagBase64', tagBytes(ciphertext, 'dataTagBase64').subarray(0, 4))
      vault.addMasterKeyAndActivate('v2', KEK_V2)
      let rewrapped: Cipher | undefined
      try {
        rewrapped = vault.rewrapCiphertext({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: bad })
      } catch (err) {
        // 轮换时就拒绝也可接受，但必须是 forbidden
        expect(err).toBeInstanceOf(AppError)
        expect((err as AppError).code).toBe('forbidden')
        return
      }
      expect(rewrapped.keyVersion).toBe('v2')
      expectForbidden(() => vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: rewrapped as Cipher }), '解密失败')
    })
  })

  it('正常 16 字节标签在主密钥轮换后照常解密（不误伤合法密文）', () => {
    const { vault, ciphertext } = setup()
    vault.addMasterKeyAndActivate('v2', KEK_V2)
    const v2 = vault.rewrapCiphertext({ tenantId: TENANT_A, fieldName: FIELD, ciphertext })
    expect(tagBytes(v2, 'wrapTagBase64').length).toBe(16)
    expect(tagBytes(v2, 'dataTagBase64').length).toBe(16)
    expect(vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext: v2 })).toBe(PLAIN)
    // 旧版本密文在 v1 仍在时也照常解密
    expect(vault.decryptField({ tenantId: TENANT_A, fieldName: FIELD, ciphertext })).toBe(PLAIN)
  })
})

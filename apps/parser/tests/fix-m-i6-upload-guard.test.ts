// FIX-M-I6 独立验收测试（J2-03，非实现方编写）：I6-06 上传检查在真实进件入口 inspectAndRegisterUpload 上生效（回归护栏）。
// 调用方：apps/parser/src/upload-inspector.ts（商户上传资料进件）。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“上传文件在沙箱里处理”；该入口现有自己的魔数/MIME 双检，本文件锁定其拒绝行为，
// 防止 FIX-M-I6 统一上传检查时把它改松。约定：伪装文件抛 AppError('invalid_input')，被拒文件不入库、不占同租户去重索引。
// 合成夹具，不连数据库。

import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createIntakeParserEngine } from '../src/index.ts'

const enc = (s: string) => new TextEncoder().encode(s)
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])

function base(overrides: Record<string, unknown>) {
  return {
    tenantId: 'tenant-fix-i6-parser',
    fileName: 'product.png',
    declaredMime: 'image/png',
    sizeBytes: 1024,
    headerBytes: PNG_HEAD,
    bodyTextOrBytes: PNG_HEAD,
    ...overrides,
  } as Parameters<ReturnType<typeof createIntakeParserEngine>['inspectAndRegisterUpload']>[0]
}

const DISGUISED: Array<[string, Record<string, unknown>]> = [
  ['.png + image/png，内容是 HTML 脚本', { headerBytes: enc('<html><script>'), bodyTextOrBytes: '<html><script>alert(1)</script></html>' }],
  ['.png + image/png，内容是含脚本 SVG', { headerBytes: enc('<svg onload='), bodyTextOrBytes: '<svg onload="alert(1)"/>' }],
  ['.jpg + image/jpeg，内容是 PE 可执行', { fileName: 'a.jpg', declaredMime: 'image/jpeg', headerBytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]) }],
  ['.pdf + application/pdf，内容是 ELF 可执行', { fileName: 'a.pdf', declaredMime: 'application/pdf', headerBytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46]) }],
  ['.png 真 PNG 魔数，但声明 text/html', { declaredMime: 'text/html' }],
  ['.png 真 PNG 魔数，但声明 image/svg+xml', { declaredMime: 'image/svg+xml' }],
  ['.svg 扩展名', { fileName: 'logo.svg', declaredMime: 'image/svg+xml', headerBytes: enc('<svg'), bodyTextOrBytes: '<svg/>' }],
  ['.html 扩展名', { fileName: 'page.html', declaredMime: 'text/html', headerBytes: enc('<html'), bodyTextOrBytes: '<html></html>' }],
  ['.exe 扩展名', { fileName: 'setup.exe', declaredMime: 'application/octet-stream', headerBytes: new Uint8Array([0x4d, 0x5a]) }],
  ['.csv 内容是 PE 可执行', { fileName: 'list.csv', declaredMime: 'text/csv', headerBytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]) }],
]

describe('FIX-M-I6 · I6-06 接入：进件上传入口拒绝 MIME 伪装与主动内容', () => {
  for (const [label, patch] of DISGUISED) {
    it(`拒绝：${label}，AppError(invalid_input)`, () => {
      const engine = createIntakeParserEngine()
      let caught: unknown
      try {
        engine.inspectAndRegisterUpload(base(patch))
      } catch (err) {
        caught = err
      }
      expect(caught, label).toBeInstanceOf(AppError)
      expect((caught as AppError).code, label).toBe('invalid_input')
    })
  }

  it('被拒的伪装文件不占去重索引：同内容的真 PNG 随后上传不被标为重复', () => {
    const engine = createIntakeParserEngine()
    expect(() => engine.inspectAndRegisterUpload(base({ headerBytes: enc('<html>'), bodyTextOrBytes: PNG_HEAD }))).toThrow(AppError)
    const ok = engine.inspectAndRegisterUpload(base({}))
    expect(ok.deduplicatedOfFileId).toBeNull()
  })

  it('对照组：魔数、扩展名、声明 MIME 一致的 PNG 正常登记', () => {
    const engine = createIntakeParserEngine()
    const rec = engine.inspectAndRegisterUpload(base({}))
    expect(rec.detectedFormat).toBe('png')
    expect(rec.status).toBe('COMPLETED')
  })
})

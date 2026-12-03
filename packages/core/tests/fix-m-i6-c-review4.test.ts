// FIX-M-I6-C 第四轮复审变异测试（J2-03，非实现方编写）：注释剥离与阅读器不一致、伪造的 BI 内联图像段。
// 依据：docs/engineering/fix-m-i6-c-spec.md 第 A⁗ 节：
//   1 失败关闭类检查（非图像过滤器长短名、/Crypt、/Encrypt、/Filter /F /DecodeParms /DP 的间接引用）在剥离注释前的原文上也执行，
//     剥离前后任一处命中即拦（防止前一流数据末尾的 % 把后面一行抹掉）；
//   2 缩写过滤器名的 BI … ID 内联图像豁免只用于解出的内容，原文里不豁免。
// PoC：scratchpad/poc/r4.mjs 的 A、C、D 项。注入的 inflate：inflateSync(d, { maxOutputLength: max, finishFlush: Z_SYNC_FLUSH })。
// 纯函数测试，不连库、不联网。

import { constants, deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/index.ts'

type Inflate = (data: Uint8Array, maxOutputBytes: number) => Uint8Array
const inflate: Inflate = (d, max) => inflateSync(d, { maxOutputLength: max, finishFlush: constants.Z_SYNC_FLUSH })

const enc = (s: string) => Buffer.from(s, 'latin1')
const RAW = enc('1 0 << /S /JavaScript /JS (app.alert(1)) >>')
const pdf = (parts: Array<string | Uint8Array>) =>
  new Uint8Array(Buffer.concat([enc('%PDF-1.7\n'), ...parts.map((p) => (typeof p === 'string' ? enc(p) : Buffer.from(p)))]))

function inspect(bytes: Uint8Array) {
  return inspectUploadContent({ fileName: 'a.pdf', declaredMime: 'application/pdf', bytes, inflate } as Parameters<typeof inspectUploadContent>[0])
}

function a85(b: Buffer): string {
  let s = ''
  for (let i = 0; i < b.length; i += 4) {
    const ch = Buffer.alloc(4)
    b.copy(ch, 0, i, i + 4)
    let n = ch.readUInt32BE(0)
    const n2 = Math.min(4, b.length - i)
    const d: string[] = []
    for (let k = 0; k < 5; k += 1) {
      d.unshift(String.fromCharCode(33 + (n % 85)))
      n = Math.floor(n / 85)
    }
    s += d.join('').slice(0, n2 + 1)
  }
  return `${s}~>`
}

/** Flate 包着 ASCII85 编码的 /JS：只解 Flate 看不出，必须靠过滤器名失败关闭 */
const ZA85 = deflateSync(enc(a85(RAW)))

describe('FIX-M-I6-C 复审四 A⁗ · 注入 inflate 时 safe:false', () => {
  const cases: Array<[string, Uint8Array]> = [
    [
      'A 前一未压缩流数据末尾是 %，同一行后接 [/FlateDecode /ASCII85Decode] 的 ObjStm',
      pdf([
        `4 0 obj\n<< /Length 1 >>\nstream\n%endstream endobj 5 0 obj << /Type /ObjStm /N 1 /First 4 /Filter [/FlateDecode /ASCII85Decode] /Length ${ZA85.length} >> stream\n`,
        ZA85,
        '\nendstream\nendobj\n',
      ]),
    ],
    [
      'A2 同上，过滤器用缩写 [/FlateDecode /A85]',
      pdf([
        `4 0 obj\n<< /Length 1 >>\nstream\n%endstream endobj 5 0 obj << /Type /ObjStm /N 1 /First 4 /Filter [/FlateDecode /A85] /Length ${ZA85.length} >> stream\n`,
        ZA85,
        '\nendstream\nendobj\n',
      ]),
    ],
    [
      'C 字典里字符串 /T ( BI ) 加 [/FlateDecode /A85]',
      pdf([`5 0 obj\n<< /T ( BI ) /Type /ObjStm /N 1 /First 4 /Filter [/FlateDecode /A85] /Length ${ZA85.length} >>\nstream\n`, ZA85, '\nendstream\nendobj\n']),
    ],
    [
      'D 字典里裸 BI 记号加 [/Fl /A85]',
      pdf([`5 0 obj\n<< BI /Type /ObjStm /N 1 /First 4 /Filter [/Fl /A85] /Length ${ZA85.length} >>\nstream\n`, ZA85, '\nendstream\nendobj\n']),
    ],
    [
      'D2 原文里 BI … 后接 /AHx（无 ID），普通流',
      pdf([`5 0 obj\n<< BI /Filter /AHx /Length ${RAW.length * 2 + 1} >>\nstream\n`, enc(`${RAW.toString('hex')}>`), '\nendstream\nendobj\n']),
    ],
  ]
  for (const [label, bytes] of cases) {
    it(label, () => {
      const v = inspect(bytes)
      expect(v.safe, `${label}：${v.reason ?? ''}`).toBe(false)
    })
  }

  it('同一样本重复检查 3 次结果一致', () => {
    const bytes = (cases[0] as [string, Uint8Array])[1]
    for (let i = 0; i < 3; i += 1) expect(inspect(bytes).safe).toBe(false)
  })
})

describe('FIX-M-I6-C 复审四 · 不误杀', () => {
  it('压缩内容流里的内联图像 BI … /F /AHx ID … EI 仍 safe:true', () => {
    const content = deflateSync(enc('q BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 00> EI Q'))
    const bytes = pdf([`4 0 obj\n<< /Filter /FlateDecode /Length ${content.length} >>\nstream\n`, content, '\nendstream\nendobj\n'])
    expect(inspect(bytes)).toEqual({ safe: true })
  })

  it('压缩内容流里的内联图像 BI … /F /A85 ID … EI 仍 safe:true', () => {
    const content = deflateSync(enc('q BI /W 1 /H 1 /BPC 8 /CS /G /F /A85 ID !!~> EI Q'))
    const bytes = pdf([`4 0 obj\n<< /Filter /FlateDecode /Length ${content.length} >>\nstream\n`, content, '\nendstream\nendobj\n'])
    expect(inspect(bytes)).toEqual({ safe: true })
  })
})

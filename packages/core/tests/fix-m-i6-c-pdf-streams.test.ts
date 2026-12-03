// FIX-M-I6-C 独立验收测试（J2-03，非实现方编写）：PDF 压缩流（FlateDecode，含 /Type /ObjStm 对象流）里的主动动作。
// 依据：docs/engineering/fix-m-i6-c-spec.md 第 A 节；来源为 FIX-M-I6-B 留下的“PDF 压缩对象流里的 /JS”。
// 约定（接口）：inspectUploadContent({ fileName, declaredMime, bytes, inflate? })，inflate(data, maxOutputBytes) 由调用方注入，
// 超过 maxOutputBytes 时抛错。上限：单流解出 8 MiB、整份累计 32 MiB、流个数 1000，超过任一上限失败关闭（safe:false）。
// 每个“藏在压缩流里”的夹具都先断言：不传 inflate 时原文检查看不出（safe:true），证明命中来自解压而不是原文。
// 纯函数测试，不连数据库，不访问网络。

import { deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/index.ts'

type Inflate = (data: Uint8Array, maxOutputBytes: number) => Uint8Array

const MiB = 1024 * 1024
const enc = (s: string) => new TextEncoder().encode(s)
const realInflate: Inflate = (d, max) => inflateSync(d, { maxOutputLength: max })

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.byteLength, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

interface StreamSpec {
  /** 流字典里除 /Length 以外的内容，例如 '/Filter /FlateDecode' */
  dict: string
  /** 流的原始字节（已压缩或未压缩） */
  data: Uint8Array
}

/** 造一份 %PDF-1.7 文件：每个流一个间接对象，最后 %%EOF */
function buildPdf(streams: StreamSpec[], extra = ''): Uint8Array {
  const parts: Uint8Array[] = [enc('%PDF-1.7\n'), enc('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')]
  streams.forEach((s, i) => {
    parts.push(enc(`${i + 3} 0 obj\n<< /Length ${s.data.byteLength} ${s.dict} >>\nstream\n`))
    parts.push(s.data)
    parts.push(enc('\nendstream\nendobj\n'))
  })
  parts.push(enc(`${extra}trailer\n<< /Root 1 0 R >>\n%%EOF\n`))
  return concat(parts)
}

const flate = (text: string | Uint8Array) => deflateSync(typeof text === 'string' ? enc(text) : text)
const flatePdf = (content: string, dict = '/Filter /FlateDecode') => buildPdf([{ dict, data: flate(content) }])
/** 对象流：前面是 “对象号 偏移” 对，后面是对象正文 */
const objStmPdf = (objects: string) => buildPdf([{ dict: '/Type /ObjStm /N 1 /First 5 /Filter /FlateDecode', data: flate(`10 0 ${objects}`) }])

function inspect(bytes: Uint8Array, inflate?: Inflate) {
  const input: Record<string, unknown> = { fileName: 'catalog.pdf', declaredMime: 'application/pdf', bytes }
  if (inflate) input.inflate = inflate
  return inspectUploadContent(input as Parameters<typeof inspectUploadContent>[0])
}

/** 先证明原文检查看不出，再证明传了 inflate 后被拦，且原因写明压缩流 */
function expectHiddenButCaught(bytes: Uint8Array, label: string) {
  expect(inspect(bytes).safe, `${label}：不传 inflate 时原文里看不出（夹具自检）`).toBe(true)
  const verdict = inspect(bytes, realInflate)
  expect(verdict.safe, `${label}：传 inflate 后应拦截`).toBe(false)
  expect(verdict.reason ?? '', `${label}：原因应写明压缩流`).toMatch(/压缩流/)
}

const ACTIVE_ACTION_PAYLOADS: Array<[string, string]> = [
  ['/JS 动作', '<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>'],
  ['/JS 仅有 /JS 名字', '<< /S /Foo /JS (app.alert(1)) >>'],
  ['/JavaScript 名字树', '<< /Names << /JavaScript 9 0 R >> >>'],
  ['/Launch 动作', '<< /Type /Action /S /Launch /F (cmd.exe) >>'],
  ['/J#53 转义写法（即 /JS）', '<< /S /Foo /J#53 (app.alert(1)) >>'],
  ['/#4a#61vaScript 全转义写法', '<< /Names << /#4a#61vaScript 9 0 R >> >>'],
  ['/L#61unch 转义写法', '<< /S /L#61unch /F (calc) >>'],
  ['大小写变体 /javascript', '<< /S /javascript /js (x) >>'],
]

describe('FIX-M-I6-C · 普通 FlateDecode 流里藏主动动作 → safe:false', () => {
  for (const [label, payload] of ACTIVE_ACTION_PAYLOADS) {
    it(`拦截：${label}`, () => {
      expectHiddenButCaught(flatePdf(`q 1 0 0 1 0 0 cm\n${payload}\nQ\n`), label)
    })
  }

  it('拦截：流字典里过滤器名用 #xx 转义写法 /Fl#61teDecode', () => {
    expectHiddenButCaught(flatePdf('<< /S /JavaScript /JS (app.alert(1)) >>', '/Filter /Fl#61teDecode'), '/Fl#61teDecode')
  })

  it('拦截：过滤器放在数组里 /Filter [/FlateDecode]', () => {
    expectHiddenButCaught(flatePdf('<< /JS (app.alert(1)) >>', '/Filter [/FlateDecode]'), '/Filter [/FlateDecode]')
  })

  it('拦截：压缩流里夹带 <script> 标记', () => {
    expectHiddenButCaught(flatePdf('BT /F1 12 Tf (hello) Tj ET\n<script>alert(1)</script>\n'), '<script>')
  })

  it('拦截：压缩流里夹带 <iframe> 标记', () => {
    expectHiddenButCaught(flatePdf('BT (x) Tj ET <iframe src=x>'), '<iframe>')
  })

  it('多个流中只有第二个藏 /JS 也要拦', () => {
    const bytes = buildPdf([
      { dict: '/Filter /FlateDecode', data: flate('BT /F1 12 Tf (page one) Tj ET') },
      { dict: '/Filter /FlateDecode', data: flate('<< /S /JavaScript /JS (app.alert(1)) >>') },
    ])
    expectHiddenButCaught(bytes, '第二个流')
  })
})

describe('FIX-M-I6-C · 对象流 /Type /ObjStm 里藏主动动作 → safe:false', () => {
  for (const [label, payload] of ACTIVE_ACTION_PAYLOADS) {
    it(`拦截：ObjStm 内 ${label}`, () => {
      expectHiddenButCaught(objStmPdf(payload), `ObjStm ${label}`)
    })
  }

  it('拦截：ObjStm 且过滤器名转义 /Fl#61teDecode', () => {
    const bytes = buildPdf([{ dict: '/Type /ObjStm /N 1 /First 5 /Filter /Fl#61teDecode', data: flate('10 0 << /S /Launch /F (cmd) >>') }])
    expectHiddenButCaught(bytes, 'ObjStm /Fl#61teDecode')
  })
})

describe('FIX-M-I6-C · 不误杀：压缩流里没有主动动作 → safe:true', () => {
  it('正常文字内容的压缩流', () => {
    const bytes = flatePdf('BT /F1 24 Tf 72 720 Td (Stainless steel valve, ISO 9001) Tj ET\n')
    expect(inspect(bytes, realInflate)).toEqual({ safe: true })
  })

  it('压缩流里只有 /JSON、/JSONData、/Launcher 这类前缀相同的名字', () => {
    const bytes = flatePdf('<< /JSON (x) /JSONData 3 /Launcher (y) /JavaScriptX 1 >>')
    expect(inspect(bytes, realInflate).safe).toBe(true)
  })

  it('正常对象流（ObjStm）', () => {
    expect(inspect(objStmPdf('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'), realInflate).safe).toBe(true)
  })

  it('单流解出 7 MiB（未超 8 MiB 上限）的全零数据', () => {
    expect(inspect(buildPdf([{ dict: '/Filter /FlateDecode', data: flate(new Uint8Array(7 * MiB)) }]), realInflate).safe).toBe(true)
  })

  it('恰好 1000 个压缩流（未超上限）', () => {
    const streams: StreamSpec[] = []
    const data = flate('BT (ok) Tj ET')
    for (let i = 0; i < 1000; i += 1) streams.push({ dict: '/Filter /FlateDecode', data })
    expect(inspect(buildPdf(streams), realInflate).safe).toBe(true)
  })

  it('不含任何流的最小 PDF', () => {
    expect(inspect(enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'), realInflate)).toEqual({ safe: true })
  })

  it('不含 /FlateDecode 的流不调用 inflate，照旧只做原文检查', () => {
    let calls = 0
    const spy: Inflate = (d, max) => {
      calls += 1
      return realInflate(d, max)
    }
    const bytes = buildPdf([{ dict: '', data: enc('BT /F1 12 Tf (plain text) Tj ET') }])
    expect(inspect(bytes, spy).safe).toBe(true)
    expect(calls).toBe(0)
  })

  it('未压缩流里原文就有 /JS：传不传 inflate 都拦（原文检查保持）', () => {
    const bytes = buildPdf([{ dict: '', data: enc('<< /S /JavaScript /JS (app.alert(1)) >>') }])
    expect(inspect(bytes).safe).toBe(false)
    expect(inspect(bytes, realInflate).safe).toBe(false)
  })
})

describe('FIX-M-I6-C · 不传 inflate 时行为与现在一致', () => {
  it('压缩流里的 /JS 不被发现（safe:true）', () => {
    expect(inspect(flatePdf('<< /S /JavaScript /JS (app.alert(1)) >>'))).toEqual({ safe: true })
  })

  it('ObjStm 里的 /Launch 不被发现（safe:true）', () => {
    expect(inspect(objStmPdf('<< /S /Launch /F (cmd) >>'))).toEqual({ safe: true })
  })
})

describe('FIX-M-I6-C · inflate 抛错 → 失败关闭', () => {
  it('注入的 inflate 抛错：safe:false，原因写明压缩流无法解压', () => {
    const boom: Inflate = () => {
      throw new Error('corrupt')
    }
    const verdict = inspect(flatePdf('BT (ok) Tj ET'), boom)
    expect(verdict.safe).toBe(false)
    expect(verdict.reason ?? '').toMatch(/压缩流/)
    expect(verdict.reason ?? '').toMatch(/解压/)
  })

  it('标了 /FlateDecode 但数据损坏，真实 inflateSync 抛错：safe:false', () => {
    const corrupt = enc('this is not zlib data at all, just text')
    const verdict = inspect(buildPdf([{ dict: '/Filter /FlateDecode', data: corrupt }]), realInflate)
    expect(verdict.safe).toBe(false)
    expect(verdict.reason ?? '').toMatch(/解压/)
  })

  it('inflate 收到的上限参数不超过 8 MiB', () => {
    const seen: number[] = []
    const spy: Inflate = (d, max) => {
      seen.push(max)
      return realInflate(d, max)
    }
    inspect(flatePdf('BT (ok) Tj ET'), spy)
    expect(seen.length).toBeGreaterThan(0)
    for (const max of seen) expect(max).toBeLessThanOrEqual(8 * MiB)
  })
})

describe('FIX-M-I6-C · 解压炸弹上限 → 失败关闭', () => {
  it('单流解出超过 8 MiB（9 MiB 全零，高压缩比）：safe:false', () => {
    const bomb = flate(new Uint8Array(9 * MiB))
    expect(bomb.byteLength).toBeLessThan(64 * 1024)
    expect(inspect(buildPdf([{ dict: '/Filter /FlateDecode', data: bomb }]), realInflate).safe).toBe(false)
  })

  it('压缩流个数超过 1000（1001 个）：safe:false', () => {
    const streams: StreamSpec[] = []
    const data = flate('BT (ok) Tj ET')
    for (let i = 0; i < 1001; i += 1) streams.push({ dict: '/Filter /FlateDecode', data })
    expect(inspect(buildPdf(streams), realInflate).safe).toBe(false)
  })

  it('累计解出超过 32 MiB（5 个各 7 MiB 的流，单个都未超限）：safe:false', () => {
    const data = flate(new Uint8Array(7 * MiB))
    const streams: StreamSpec[] = []
    for (let i = 0; i < 5; i += 1) streams.push({ dict: '/Filter /FlateDecode', data })
    expect(inspect(buildPdf(streams), realInflate).safe).toBe(false)
  })

  it('重复检查同一份炸弹多次，结果一致都是 safe:false（无跨调用状态）', () => {
    const bytes = buildPdf([{ dict: '/Filter /FlateDecode', data: flate(new Uint8Array(9 * MiB)) }])
    for (let i = 0; i < 3; i += 1) expect(inspect(bytes, realInflate).safe).toBe(false)
  })
})

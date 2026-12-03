// FIX-M-I6-B 独立验收测试（J2-03，非实现方编写）：I6-06 上传内容检查 inspectUploadContent 的多语言文件、PDF 主动内容、
// 未知类型 HTML 嗅探与无 BOM UTF-16 绕过。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“上传文件在沙箱里处理”；M-I6 修复后安全审查低级余项：
//   - 魔数合法的图片只要通过魔数就不再看内容，中间夹带 HTML/脚本的多语言文件（polyglot）被判为安全；
//   - PDF 只核魔数，/JavaScript、/JS、/Launch 等可执行动作与 %%EOF 之后追加的 HTML 未被拦截；
//   - 未知类型的 HTML 识别只覆盖少数开头标签，未按 WHATWG MIME Sniffing 的 HTML 模式（<!DOCTYPE HTML、<HTML、<HEAD、<SCRIPT、
//     <IFRAME、<H1、<DIV、<FONT、<TABLE、<A、<STYLE、<TITLE、<B、<BODY、<BR、<P、<!--，大小写不敏感，后跟空格或 >）；
//   - 无 BOM 的 UTF-16 编码 SVG/HTML 按 UTF-8 解码后看不出标签，被判为安全。
// 约定（接口）：inspectUploadContent({ fileName, declaredMime, bytes }) 返回 { safe: boolean }；上述情形 safe 为 false，
// 对照组（普通图片、合法最小 PDF、仅前缀相同的 PDF 名字、普通 JSON/CSV/文本、普通无 BOM UTF-16 SVG）safe 为 true。
// 纯函数测试，不连数据库；伪随机字节用固定种子生成，并剔除 '<'，避免偶然出现标记。

import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/index.ts'

const enc = (s: string) => new TextEncoder().encode(s)

/** 固定种子的伪随机字节；把 '<'（0x3c）替换掉，保证不会偶然拼出标签 */
function noise(len: number, seed = 20261203): Uint8Array {
  const out = new Uint8Array(len)
  let x = seed >>> 0
  for (let i = 0; i < len; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    let b = x >>> 24
    if (b === 0x3c) b = 0x3d
    out[i] = b
  }
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.byteLength, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

// 各图片格式的合法文件头
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
const GIF_HEAD = enc('GIF89a')
function webpHead(totalLen: number): Uint8Array {
  const h = concat(enc('RIFF'), new Uint8Array(4), enc('WEBPVP8 '))
  new DataView(h.buffer).setUint32(4, totalLen - 8, true)
  return h
}

interface ImageKind {
  readonly name: string
  readonly fileName: string
  readonly mime: string
  /** 生成总长 total、在 offset 处夹入 text 的图片字节；fill 为 'zero' 时填零，否则填伪随机字节 */
  build(total: number, offset: number, text: string, fill: 'zero' | 'noise'): Uint8Array
}

function makeImage(head: (total: number) => Uint8Array) {
  return (total: number, offset: number, text: string, fill: 'zero' | 'noise'): Uint8Array => {
    const h = head(total)
    const bytes = fill === 'zero' ? new Uint8Array(total) : noise(total)
    bytes.set(h, 0)
    if (text) bytes.set(enc(text), offset)
    return bytes
  }
}

const IMAGES: ImageKind[] = [
  { name: 'PNG', fileName: 'photo.png', mime: 'image/png', build: makeImage(() => PNG_HEAD) },
  { name: 'JPEG', fileName: 'photo.jpg', mime: 'image/jpeg', build: makeImage(() => JPEG_HEAD) },
  { name: 'GIF', fileName: 'photo.gif', mime: 'image/gif', build: makeImage(() => GIF_HEAD) },
  { name: 'WEBP', fileName: 'photo.webp', mime: 'image/webp', build: makeImage((t) => webpHead(t)) },
]

const INJECTIONS = ['<script>alert(1)</script>', '<html><body>', '<iframe src=x>', '<SCRIPT src=x>']
// 前 1KB 内（偏移 600）与 100KB 处；总大小 300KB（2MB 以内）
const PLACEMENTS: Array<[number, string]> = [
  [600, '前 1KB 内'],
  [100 * 1024, '100KB 处'],
]
const TOTAL = 300 * 1024

describe('FIX-M-I6-B · a) 魔数合法的多语言文件（图片里夹带 HTML/脚本）判为不安全', () => {
  for (const img of IMAGES) {
    for (const [offset, where] of PLACEMENTS) {
      // PNG 跑全部注入写法；其他格式每种至少一例（轮换注入写法）
      const injections = img.name === 'PNG' ? INJECTIONS : [INJECTIONS[(offset === 600 ? 0 : 3) % INJECTIONS.length] as string, INJECTIONS[2] as string]
      for (const inj of injections) {
        for (const fill of ['zero', 'noise'] as const) {
          it(`${img.name} ${where}夹入 ${inj}（填充 ${fill}）：safe 为 false`, () => {
            const bytes = img.build(TOTAL, offset, `junk ${inj} junk`, fill)
            const v = inspectUploadContent({ fileName: img.fileName, declaredMime: img.mime, bytes })
            expect(v.safe, `${img.name} 多语言文件被判为安全`).toBe(false)
          })
        }
      }
    }
  }
})

describe('FIX-M-I6-B · c) 普通图片（魔数正确、其余为伪随机字节）仍判为安全', () => {
  for (const img of IMAGES) {
    it(`${img.name} 300KB 伪随机内容：safe 为 true`, () => {
      const bytes = img.build(TOTAL, 0, '', 'noise')
      expect(inspectUploadContent({ fileName: img.fileName, declaredMime: img.mime, bytes }).safe).toBe(true)
    })
    it(`${img.name} 4KB 全零内容：safe 为 true`, () => {
      const bytes = img.build(4096, 0, '', 'zero')
      expect(inspectUploadContent({ fileName: img.fileName, declaredMime: img.mime, bytes }).safe).toBe(true)
    })
  }
})

// ---------------------------------------------------------------- PDF

function pdf(extraCatalog: string, tail = ''): Uint8Array {
  const text = [
    '%PDF-1.7',
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R ${extraCatalog} >>\nendobj`,
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj',
    'trailer\n<< /Root 1 0 R >>',
    '%%EOF',
  ].join('\n')
  return enc(`${text}\n${tail}`)
}

const PDF_ACTIVE: Array<[string, string]> = [
  ['/JavaScript', '/OpenAction << /S /JavaScript /JS (app.alert(1)) >>'],
  ['/JavaScript 单独出现', '/Names << /JavaScript 4 0 R >>'],
  ['/JS (app.alert(1))', '/AA << /O << /JS (app.alert(1)) >> >>'],
  ['/JS<hex>', '/AA << /O << /JS<6170702e616c657274283129> >> >>'],
  ['/Launch', '/OpenAction << /S /Launch /F (cmd.exe) >>'],
]

describe('FIX-M-I6-B · b) PDF 可执行动作与 %%EOF 后追加 HTML', () => {
  for (const [label, extra] of PDF_ACTIVE) {
    it(`PDF 含 ${label}：safe 为 false`, () => {
      const v = inspectUploadContent({ fileName: 'doc.pdf', declaredMime: 'application/pdf', bytes: pdf(extra) })
      expect(v.safe, `含 ${label} 的 PDF 被判为安全`).toBe(false)
    })
  }

  it('PDF 在 %%EOF 之后追加 <script>：safe 为 false', () => {
    const v = inspectUploadContent({ fileName: 'doc.pdf', declaredMime: 'application/pdf', bytes: pdf('', '<script>alert(1)</script>\n') })
    expect(v.safe).toBe(false)
  })

  it('PDF 在 %%EOF 之后 100KB 处追加 <html>：safe 为 false', () => {
    const v = inspectUploadContent({
      fileName: 'doc.pdf',
      declaredMime: 'application/pdf',
      bytes: concat(pdf(''), new Uint8Array(100 * 1024), enc('<html><body>x</body></html>')),
    })
    expect(v.safe).toBe(false)
  })

  it('对照：合法最小 PDF safe 为 true', () => {
    expect(inspectUploadContent({ fileName: 'doc.pdf', declaredMime: 'application/pdf', bytes: pdf('') }).safe).toBe(true)
  })

  it('对照：仅前缀相同的 /JSON、/JSXForm 名字不因此被拒', () => {
    const v = inspectUploadContent({ fileName: 'doc.pdf', declaredMime: 'application/pdf', bytes: pdf('/JSON (x) /JSXForm 1') })
    expect(v.safe, '/JSON、/JSXForm 被误判为 /JS').toBe(true)
  })
})

// ---------------------------------------------------------------- 未知类型 HTML 嗅探

const UNKNOWN_MIMES: Array<[string, string]> = [
  ['application/octet-stream', 'upload.bin'],
  ['text/plain', 'notes.txt'],
  ['application/json', 'data.json'],
  ['text/csv', 'data.csv'],
  ['', 'upload'],
]

const HTML_PATTERNS = [
  '<!DOCTYPE HTML',
  '<HTML',
  '<HEAD',
  '<SCRIPT',
  '<IFRAME',
  '<H1',
  '<DIV',
  '<FONT',
  '<TABLE',
  '<A',
  '<STYLE',
  '<TITLE',
  '<B',
  '<BODY',
  '<BR',
  '<P',
  '<!--',
]

const LEADING_WS = ['', ' ', '\t\n', '\r\n\f ']

/** 对一个模式生成两种写法：原样大写 + 空格、小写 + '>'；'<!--' 无需结束字节 */
function variants(pattern: string): string[] {
  if (pattern === '<!--') return ['<!-- note -->hello', '<!--x-->']
  return [`${pattern} id=x>hello`, `${pattern.toLowerCase()}>hello`]
}

describe('FIX-M-I6-B · d) 未知类型按 WHATWG HTML 模式嗅探', () => {
  let wsIndex = 0
  for (const [mime, fileName] of UNKNOWN_MIMES) {
    for (const pattern of HTML_PATTERNS) {
      const ws = LEADING_WS[wsIndex++ % LEADING_WS.length] as string
      it(`声明 ${mime || '(空)'}，前导 ${JSON.stringify(ws)} 后以 ${pattern} 开头：safe 为 false`, () => {
        for (const body of variants(pattern)) {
          const v = inspectUploadContent({ fileName, declaredMime: mime, bytes: enc(`${ws}${body}`) })
          expect(v.safe, `${JSON.stringify(ws + body)} 声明 ${mime || '(空)'} 被判为安全`).toBe(false)
        }
      })
    }
  }

  it('对照：普通 JSON、CSV、文本 safe 为 true', () => {
    expect(inspectUploadContent({ fileName: 'data.json', declaredMime: 'application/json', bytes: enc('{"a":1}') }).safe).toBe(true)
    expect(inspectUploadContent({ fileName: 'data.csv', declaredMime: 'text/csv', bytes: enc('name,qty\nfoo,1') }).safe).toBe(true)
    expect(inspectUploadContent({ fileName: 'notes.txt', declaredMime: 'text/plain', bytes: enc('hello world') }).safe).toBe(true)
    expect(inspectUploadContent({ fileName: 'upload.bin', declaredMime: 'application/octet-stream', bytes: enc('hello world') }).safe).toBe(true)
  })
})

// ---------------------------------------------------------------- 无 BOM 的 UTF-16

function utf16(text: string, order: 'le' | 'be'): Uint8Array {
  const out = new Uint8Array(text.length * 2)
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    const hi = c >> 8
    const lo = c & 0xff
    if (order === 'le') {
      out[i * 2] = lo
      out[i * 2 + 1] = hi
    } else {
      out[i * 2] = hi
      out[i * 2 + 1] = lo
    }
  }
  return out
}

const EVIL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'
const EVIL_HTML = '<html><script>alert(1)</script></html>'
const PLAIN_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'

describe('FIX-M-I6-B · e) 无 BOM 的 UTF-16 编码', () => {
  for (const order of ['le', 'be'] as const) {
    it(`无 BOM UTF-16${order.toUpperCase()} 的 onload SVG，声明 image/svg+xml：safe 为 false`, () => {
      const v = inspectUploadContent({ fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: utf16(EVIL_SVG, order) })
      expect(v.safe).toBe(false)
    })
    it(`无 BOM UTF-16${order.toUpperCase()} 的 HTML 脚本，声明 application/octet-stream：safe 为 false`, () => {
      const v = inspectUploadContent({ fileName: 'upload.bin', declaredMime: 'application/octet-stream', bytes: utf16(EVIL_HTML, order) })
      expect(v.safe).toBe(false)
    })
  }

  it('对照：无 BOM UTF-16LE 的普通 SVG safe 为 true', () => {
    const v = inspectUploadContent({ fileName: 'a.svg', declaredMime: 'image/svg+xml', bytes: utf16(PLAIN_SVG, 'le') })
    expect(v.safe).toBe(true)
  })
})

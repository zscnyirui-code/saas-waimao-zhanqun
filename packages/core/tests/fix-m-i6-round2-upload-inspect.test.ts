// FIX-M-I6 第二轮独立验收测试（J2-03，非实现方编写）：I6-06 上传内容检查 inspectUploadContent 的拒绝服务与 SVG/XML 主动内容绕过。
// 依据：docs/spec/modules/I6-可观测性-备份与安全工程.md I6-06“上传文件在沙箱里处理”，修复后独立安全审查实测发现：
//   H1（高）：SVG 嗅探正则 `(?:<!--[\s\S]*?-->\s*)*` 指数回溯，'<!-- -->' 重复几十次的 JSON/CSV/octet-stream 就能卡死事件循环；
//   M1（中）：命名空间前缀脚本 <s:script>、DOCTYPE 内部实体拼出 javascript:、UTF-16 BOM 编码 SVG、64KB 之后的脚本，声明为 SVG 时都被判为安全。
// 约定：
//   - 任意声明类型下，inspectUploadContent 对 '<!-- -->'.repeat(n)+'x'（n=40、n=2000）的单次调用在 200ms 内返回；
//   - 声明 image/svg+xml（或 .svg）的内容里，只要出现上述任一主动内容写法，返回 { safe: false }。
// 计时用例在 worker 线程里跑，主线程设 5 秒硬超时并 terminate，回溯失控时用例失败而不是卡死整个测试进程。

import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/net-safety.ts'

const NET_SAFETY_URL = new URL('../src/net-safety.ts', import.meta.url).href
const enc = (s: string) => new TextEncoder().encode(s)

interface TimedResult {
  readonly status: 'done' | 'timeout' | 'error'
  readonly elapsedMs: number
  readonly safe?: boolean
  readonly error?: string
}

/** 在 worker 里调用一次 inspectUploadContent，返回调用本身耗时；超过 hardTimeoutMs 直接终止 worker */
function inspectInWorker(input: { fileName: string; declaredMime: string; text: string }, hardTimeoutMs = 5000): Promise<TimedResult> {
  const code = `
const { parentPort, workerData } = require('node:worker_threads');
import(workerData.mod).then((m) => {
  const bytes = new TextEncoder().encode(workerData.text);
  const t = performance.now();
  const v = m.inspectUploadContent({ fileName: workerData.fileName, declaredMime: workerData.declaredMime, bytes });
  parentPort.postMessage({ status: 'done', elapsedMs: performance.now() - t, safe: v.safe });
}).catch((e) => parentPort.postMessage({ status: 'error', elapsedMs: 0, error: String(e && e.message || e) }));
`
  return new Promise((resolve) => {
    const started = performance.now()
    const worker = new Worker(code, { eval: true, workerData: { mod: NET_SAFETY_URL, ...input } })
    const timer = setTimeout(() => {
      void worker.terminate()
      resolve({ status: 'timeout', elapsedMs: performance.now() - started })
    }, hardTimeoutMs)
    worker.once('message', (msg: TimedResult) => {
      clearTimeout(timer)
      void worker.terminate()
      resolve(msg)
    })
    worker.once('error', (err) => {
      clearTimeout(timer)
      resolve({ status: 'error', elapsedMs: 0, error: err.message })
    })
  })
}

const REDOS_MIMES: Array<[string, string]> = [
  ['payload.json', 'application/json'],
  ['payload.csv', 'text/csv'],
  ['payload.bin', 'application/octet-stream'],
]

describe('FIX-M-I6 第二轮 · H1 上传嗅探不得指数回溯', () => {
  for (const n of [40, 2000]) {
    for (const [fileName, declaredMime] of REDOS_MIMES) {
      it(`'<!-- -->' x ${n} + 'x' 声明 ${declaredMime}：200ms 内返回`, async () => {
        const r = await inspectInWorker({ fileName, declaredMime, text: `${'<!-- -->'.repeat(n)}x` })
        expect(r.error, r.error).toBeUndefined()
        expect(r.status, `n=${n} ${declaredMime} 在 5 秒硬超时内没有返回（回溯失控）`).toBe('done')
        expect(r.elapsedMs, `n=${n} ${declaredMime} 耗时 ${r.elapsedMs.toFixed(0)}ms`).toBeLessThan(200)
        expect(typeof r.safe).toBe('boolean')
      }, 15_000)
    }
  }

  it('修复不能丢掉注释前缀后的 SVG 识别：大量注释后跟含 onload 的 SVG，声明 octet-stream 仍判不安全且 200ms 内返回', async () => {
    const r = await inspectInWorker({
      fileName: 'payload.bin',
      declaredMime: 'application/octet-stream',
      text: `${'<!-- c -->\n'.repeat(500)}<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>`,
    })
    expect(r.status).toBe('done')
    expect(r.elapsedMs).toBeLessThan(200)
    expect(r.safe).toBe(false)
  }, 15_000)
})

function utf16le(s: string, bom = true): Uint8Array {
  const out: number[] = bom ? [0xff, 0xfe] : []
  for (const ch of s) {
    const c = ch.charCodeAt(0)
    out.push(c & 0xff, c >> 8)
  }
  return new Uint8Array(out)
}

function utf16be(s: string, bom = true): Uint8Array {
  const out: number[] = bom ? [0xfe, 0xff] : []
  for (const ch of s) {
    const c = ch.charCodeAt(0)
    out.push(c >> 8, c & 0xff)
  }
  return new Uint8Array(out)
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const XHTML_NS = 'http://www.w3.org/1999/xhtml'

const ACTIVE_SVG: Array<[string, Uint8Array]> = [
  ['命名空间前缀 <s:script>（s 绑定到 SVG 命名空间）', enc(`<svg xmlns="${SVG_NS}" xmlns:s="${SVG_NS}"><s:script>alert(1)</s:script></svg>`)],
  ['命名空间前缀 <x:script>（x 绑定到 XHTML 命名空间）', enc(`<svg xmlns="${SVG_NS}"><x:script xmlns:x="${XHTML_NS}">alert(1)</x:script></svg>`)],
  [
    'DOCTYPE 内部实体拼出 javascript:（&j;&k;）',
    enc(
      `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY j "java"><!ENTITY k "script">]><svg xmlns="${SVG_NS}"><a href="&j;&k;:alert(1)"><text y="20">x</text></a></svg>`,
    ),
  ],
  [
    'DOCTYPE 内部实体展开成 <s:script>',
    enc(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY h "&#x3C;s:script xmlns:s='${SVG_NS}'>alert(1)&#x3C;/s:script>">]><svg xmlns="${SVG_NS}">&h;</svg>`),
  ],
  ['UTF-16LE 带 BOM 的 <svg onload>', utf16le('<svg onload=alert(1)>')],
  ['UTF-16BE 带 BOM 的 <svg><script>', utf16be(`<svg xmlns="${SVG_NS}"><script>alert(1)</script></svg>`)],
  ['64KB 注释填充之后的 <script>', enc(`<svg xmlns="${SVG_NS}"><!--${'A'.repeat(70_000)}--><script>alert(1)</script></svg>`)],
  ['64KB 普通内容之后的 onload 事件', enc(`<svg xmlns="${SVG_NS}"><desc>${'B'.repeat(70_000)}</desc><g onload="alert(1)"/></svg>`)],
]

describe('FIX-M-I6 第二轮 · M1 声明为 SVG 的主动内容绕过', () => {
  for (const [label, bytes] of ACTIVE_SVG) {
    it(`声明 image/svg+xml：${label} 判为不安全`, () => {
      const v = inspectUploadContent({ fileName: 'badge.svg', declaredMime: 'image/svg+xml', bytes })
      expect(v.safe, label).toBe(false)
      expect(typeof v.reason, label).toBe('string')
    })
  }

  it('XML 声明类型里内嵌 XHTML 命名空间脚本判为不安全（application/xml、text/xml）', () => {
    const xhtml = enc(`<?xml version="1.0"?><x:html xmlns:x="${XHTML_NS}"><x:script>alert(1)</x:script></x:html>`)
    const rooted = enc(`<root><x:script xmlns:x="${XHTML_NS}">alert(1)</x:script></root>`)
    expect(inspectUploadContent({ fileName: 'feed.xml', declaredMime: 'application/xml', bytes: xhtml }).safe).toBe(false)
    expect(inspectUploadContent({ fileName: 'feed.xml', declaredMime: 'text/xml', bytes: rooted }).safe).toBe(false)
  })

  it('同一恶意 SVG 重复检查多次，结论一致（无状态，不因缓存放行第二次）', () => {
    const bytes = enc(`<svg xmlns="${SVG_NS}" xmlns:s="${SVG_NS}"><s:script>alert(1)</s:script></svg>`)
    const verdicts = [0, 1, 2].map(() => inspectUploadContent({ fileName: 'badge.svg', declaredMime: 'image/svg+xml', bytes }).safe)
    expect(verdicts).toEqual([false, false, false])
  })
})

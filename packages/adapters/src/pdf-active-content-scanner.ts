// FU-M-I6-PDF-NORMALIZE：基于 pdf.js 的 PDF 主动内容语义扫描（在启发式检查之后的第二道）。
// 解析在 worker_threads 里进行，限制堆、超时即终止；任何异常都失败关闭。只读，不写盘、不联网。

import { Worker } from 'node:worker_threads'

export interface PdfFinding {
  kind:
    | 'javascript'
    | 'launch'
    | 'embedded_file'
    | 'submit_form'
    | 'import_data'
    | 'gotor'
    | 'uri_javascript'
    | 'xfa'
    | 'encrypted'
    | 'parse_error'
    | 'timeout'
    | 'too_large'
  where: string
}

export type PdfScanVerdict = { safe: true; pages: number } | { safe: false; reason: string; findings: readonly PdfFinding[] }

export interface PdfActiveContentScanner {
  scan(bytes: Uint8Array, opts?: { timeoutMs?: number; maxBytes?: number }): Promise<PdfScanVerdict>
}

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024

type WorkerResult = { pages: number } | { findings: PdfFinding[] }

const unsafe = (findings: PdfFinding[]): PdfScanVerdict => ({
  safe: false,
  reason: `PDF 含主动内容或无法完整审查：${[...new Set(findings.map((f) => f.kind))].join(',')}`,
  findings,
})

export function createPdfjsActiveContentScanner(): PdfActiveContentScanner {
  return {
    scan(bytes, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
      if (bytes.byteLength > maxBytes) {
        return Promise.resolve(unsafe([{ kind: 'too_large', where: `document:${bytes.byteLength}` }]))
      }
      // 复制一份，避免转移或被调用方改动
      const copy = new Uint8Array(bytes.byteLength)
      copy.set(bytes)
      return new Promise<PdfScanVerdict>((resolve) => {
        let settled = false
        let worker: Worker | undefined
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = (v: PdfScanVerdict) => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          void worker?.terminate().catch(() => {})
          resolve(v)
        }
        try {
          worker = new Worker(new URL('./pdf-scan-worker.mjs', import.meta.url), {
            workerData: copy,
            resourceLimits: { maxOldGenerationSizeMb: 256 },
            stdout: true,
            stderr: true,
          })
        } catch {
          finish(unsafe([{ kind: 'parse_error', where: 'worker' }]))
          return
        }
        timer = setTimeout(() => finish(unsafe([{ kind: 'timeout', where: 'document' }])), timeoutMs)
        worker.once('message', (r: WorkerResult) => {
          if (r && 'pages' in r && Number.isInteger(r.pages) && r.pages >= 1) finish({ safe: true, pages: r.pages })
          else if (r && 'findings' in r && r.findings.length > 0) finish(unsafe(r.findings))
          else finish(unsafe([{ kind: 'parse_error', where: 'worker' }]))
        })
        worker.once('error', () => finish(unsafe([{ kind: 'parse_error', where: 'worker' }])))
        worker.once('exit', () => finish(unsafe([{ kind: 'parse_error', where: 'worker' }])))
      })
    },
  }
}

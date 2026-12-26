'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import { buyerContactRowFailures } from '@/server/buyer-contact-csv'
import type en from './en.json'

const maxBytes = 65_536
const counts = z
  .strictObject({ imported: z.int().nonnegative(), skipped: z.int().nonnegative() })
  .refine(({ imported, skipped }) => imported + skipped >= 1 && imported + skipped <= 100)
type Outcome = z.infer<typeof counts> | 'invalidFile' | 'invalid' | 'large' | 'login' | 'forbidden' | 'unknown'

// 与 #268 一致：拒绝控制符，按去掉首尾空白后的码点数而非 UTF-16 长度计。
function sourceText(raw: string) {
  if (/[\p{Cc}\uD800-\uDFFF\u202a-\u202e\u2066-\u2069]/u.test(raw)) return ''
  const text = raw.trim()
  return text.length <= 600 && Array.from(text).length <= 300 ? text : ''
}

type RowFailure = ReturnType<typeof buyerContactRowFailures>[number]

async function submitBatch(file: File, dataSource: string, signal: AbortSignal, onRefused: (rows: RowFailure[]) => void): Promise<Outcome> {
  let body: string
  try {
    const bytes = await file.arrayBuffer()
    if (signal.aborted) return 'unknown'
    const csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (!csv.trim()) return 'invalidFile'
    body = JSON.stringify({ csv, dataSource })
    if (new TextEncoder().encode(body).length > maxBytes) return 'large'
  } catch {
    return 'invalidFile'
  }

  if (signal.aborted) return 'unknown'
  try {
    const response = await fetch('/api/crm/contacts/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      body,
      signal,
    })
    const data = await response.json()
    if (response.status === 200) return counts.safeParse(data).data ?? 'unknown'
    if (response.status === 401 && data?.code === 'unauthenticated') return 'login'
    if (response.status === 403 && data?.code === 'forbidden') return 'forbidden'
    if (data?.code === 'invalid_input') {
      if (response.status === 413) return 'large'
      if (response.status === 400 || response.status === 415) {
        // The server refuses the whole file; the same parser says which rows and fields were wrong.
        onRefused(buyerContactRowFailures(JSON.parse(body)))
        return 'invalid'
      }
    }
  } catch {
    // 请求已经发出，断线或异常回包均不能证明事务没有提交。
  }
  return 'unknown'
}

export function ContactImport({ t }: { t: typeof en }) {
  const source = useRef<HTMLTextAreaElement>(null)
  const [sourceValid, setSourceValid] = useState(false)
  const [sourceError, setSourceError] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [pickerKey, setPickerKey] = useState(0)
  const [result, setResult] = useState<Outcome | 'busy' | null>(null)
  const [rowFailures, setRowFailures] = useState<RowFailure[]>([])
  const pending = useRef<AbortController | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const busy = result === 'busy'

  const clearDraft = useCallback(() => {
    setFile(null)
    setPickerKey((key) => key + 1)
    if (source.current) source.current.value = ''
    setSourceValid(false)
    setSourceError(false)
  }, [])

  useEffect(() => {
    function cancel() {
      pending.current?.abort()
      pending.current = null
    }
    function leave() {
      if (pending.current) setResult('unknown')
      cancel()
      clearDraft()
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      cancel()
    }
  }, [clearDraft])

  // 结果可能比“正在导入”多出几行。只在焦点仍在此处时让出手机底栏。
  useEffect(() => {
    const region = feedback.current
    if (result && region && region === document.activeElement) region.scrollIntoView({ block: 'nearest' })
  }, [result])

  function choose(files: FileList) {
    if (pending.current) return
    const selected = files.length === 1 ? files[0] : undefined
    if (!selected?.name.toLowerCase().endsWith('.csv') || !selected.size || selected.size > maxBytes) {
      setFile(null)
      setPickerKey((key) => key + 1)
      setResult(selected && selected.size > maxBytes ? 'large' : 'invalidFile')
      feedback.current?.focus()
      return
    }
    setFile(selected)
    setResult(null)
  }

  async function confirm() {
    const dataSource = sourceText(source.current?.value ?? '')
    if (!file || !dataSource || pending.current) return
    // 不依赖按钮下一帧的 disabled；同一帧只接受一次明确确认。
    const controller = new AbortController()
    pending.current = controller
    clearDraft()
    setRowFailures([])
    setResult('busy')
    feedback.current?.focus()
    const timeout = window.setTimeout(() => {
      if (pending.current !== controller) return
      pending.current = null
      controller.abort()
      setResult('unknown')
    }, 45_000)
    try {
      const next = await submitBatch(file, dataSource, controller.signal, (rows) => {
        if (pending.current === controller) setRowFailures(rows)
      })
      if (pending.current === controller) setResult(next)
    } finally {
      window.clearTimeout(timeout)
      if (pending.current === controller) pending.current = null
    }
  }

  return (
    <div
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink shadow-[var(--shadow-card)] sm:p-6"
      onChange={(event) => {
        // 上传组件已同步交给 choose；清空原生文件名，避免拖入替换后读屏仍报上一份。
        if (event.target instanceof HTMLInputElement && event.target.type === 'file') event.target.value = ''
      }}
    >
      <p>{t.instructions}</p>
      <UploadDropzone
        key={pickerKey}
        inputLabel={file ? t.chosen : t.choose}
        title={file ? t.chosen : t.drop}
        hint={t.limit}
        accept=".csv,text/csv"
        disabled={busy}
        onFilesSelected={choose}
      />
      <Textarea
        ref={source}
        label={t.source}
        hint={t.hint}
        required
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        error={sourceError ? t.sourceError : undefined}
        onInput={(event) => {
          setSourceValid(Boolean(sourceText(event.currentTarget.value)))
          setSourceError(false)
        }}
        onBlur={(event) => setSourceError(Boolean(event.currentTarget.value) && !sourceText(event.currentTarget.value))}
      />
      <p className="text-ink-muted">{t.policy}</p>
      <Button type="button" className="min-h-11 w-full scroll-mb-24 sm:w-auto" disabled={busy || !file || !sourceValid} onClick={() => void confirm()}>
        {t.confirm}
      </Button>
      <div ref={feedback} tabIndex={-1} className="scroll-mb-24">
        <div role="status">
          {busy && t.busy}
          {result && typeof result === 'object' && (
            <p className="font-medium">
              {t.imported} {result.imported}
              {t.separator}
              {t.skipped} {result.skipped}
            </p>
          )}
        </div>
        {typeof result === 'string' && result !== 'busy' && (
          <div role="alert" className="space-y-2 rounded-[var(--radius-control)] bg-danger-soft p-3 text-ink">
            <p>{t[result]}</p>
            {result === 'invalid' && rowFailures.length > 0 && (
              <>
                <p>{t.rowsNote}</p>
                <ul className="list-disc space-y-1 pl-5">
                  {rowFailures.map(({ rowNumber, field, reason }) => (
                    <li key={rowNumber}>
                      {t.rowFailure
                        .replace('{row}', String(rowNumber))
                        .replace('{field}', (t.fields as Record<string, string>)[field] ?? field)
                        .replace('{reason}', (t.reasons as Record<string, string>)[reason] ?? reason)}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
        {result === 'login' && (
          <Button asChild variant="outline" className="mt-3 min-h-11">
            <a href="/login">{t.signIn}</a>
          </Button>
        )}
      </div>
    </div>
  )
}

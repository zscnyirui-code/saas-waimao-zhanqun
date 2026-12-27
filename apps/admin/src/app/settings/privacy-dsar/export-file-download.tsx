'use client'

import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export interface ExportFileCopy {
  readonly codeLabel: string
  readonly button: string
  readonly wrongCode: string
  readonly gone: string
  readonly failed: string
  readonly done: string
}

/** 凭新的验证器动态码下载本人的数据文件 */
export function ExportFileDownload({ requestId, copy, fieldKey = requestId }: { requestId: string; copy: ExportFileCopy; fieldKey?: string }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    setBusy(true)
    setNotice('')
    try {
      const res = await fetch(`/api/privacy/requests/${encodeURIComponent(requestId)}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stepUpCode: String(new FormData(form).get('downloadCode') ?? '') }),
      })
      if (!res.ok) {
        setNotice(res.status === 401 || res.status === 429 ? copy.wrongCode : res.status === 404 ? copy.gone : copy.failed)
        return
      }
      const link = document.createElement('a')
      link.href = URL.createObjectURL(await res.blob())
      link.download = res.headers?.get('content-type')?.includes('csv') ? 'my-data.csv' : 'my-data.json'
      link.click()
      URL.revokeObjectURL(link.href)
      form.reset()
      setNotice(copy.done)
    } catch {
      setNotice(copy.failed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form data-testid="dsar-export-file-form" onSubmit={onSubmit} className="space-y-2">
      <label htmlFor={`download-code-${fieldKey}`} className="block space-y-1">
        <span className="block type-caption text-ink-muted">{copy.codeLabel}</span>
        <Input
          id={`download-code-${fieldKey}`}
          name="downloadCode"
          required
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          className="min-h-11 max-w-40 text-base"
        />
      </label>
      <Button type="submit" disabled={busy} className="ui-press-primary min-h-11">
        {copy.button}
      </Button>
      <p role="status" aria-live="polite" className="type-caption font-medium text-ink">
        {notice}
      </p>
    </form>
  )
}

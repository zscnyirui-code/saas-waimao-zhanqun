'use client'
// D2-10 导出：先给本人邮箱发验证码，再用原生表单 POST 到 /inquiries/export 下载（浏览器直接处理附件，不经 JS 拼文件）。
import { Download } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useActionState, useId } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label } from '@/components/ui/field'
import { sendExportCodeAction, type StepUpState } from './actions'

export function ExportDialog({ filter, badCode }: { filter: Record<string, string>; badCode: boolean }) {
  const t = useTranslations('inquiries')
  const tc = useTranslations('common')
  const uid = useId()
  const [state, sendAction, pending] = useActionState<StepUpState, FormData>(sendExportCodeAction, {})
  return (
    <Dialog defaultOpen={badCode}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Download aria-hidden="true" size={16} />
          {t('exportCsv')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogTitle>{t('exportTitle')}</DialogTitle>
        <DialogDescription>{t('exportDesc')}</DialogDescription>
        <form action={sendAction} className="grid gap-1">
          <Label htmlFor={`${uid}-email`}>{t('email')}</Label>
          <div className="flex gap-2">
            <Input
              id={`${uid}-email`}
              name="email"
              type="email"
              required
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={state.error ? true : undefined}
            />
            <Button type="submit" variant="outline" disabled={pending}>
              {t('exportSendCode')}
            </Button>
          </div>
          <p role="status" aria-live="polite" className="min-h-4 text-xs">
            {state.error === 'invalidEmail' ? <span className="text-danger">{t('exportEmailMismatch')}</span> : null}
            {state.sent ? <span className="text-ok">{t('exportCodeSent')}</span> : null}
            {state.devCode ? <span className="ml-2 text-ink-muted">{t('exportDevCode', { code: state.devCode })}</span> : null}
          </p>
        </form>
        <form method="post" action="/inquiries/export" className="grid gap-1">
          {Object.entries(filter).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <Label htmlFor={`${uid}-code`}>{t('exportCode')}</Label>
          <div className="flex gap-2">
            <Input
              id={`${uid}-code`}
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              aria-describedby={badCode ? `${uid}-bad` : undefined}
            />
            <Button type="submit">{t('exportDownload')}</Button>
          </div>
          {badCode ? (
            <p id={`${uid}-bad`} role="alert" className="text-xs text-danger">
              {t('exportBadCode')}
            </p>
          ) : null}
        </form>
      </DialogContent>
    </Dialog>
  )
}

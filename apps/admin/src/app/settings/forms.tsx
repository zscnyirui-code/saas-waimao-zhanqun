'use client'
// 设置页面的客户端部件：邀请表单（成功后显示一次性邀请链接）。通用动作表单与二次确认复用营销页的 ActForm、ConfirmForm。
import { Check, Copy } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useActionState, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input, Label, Select } from '@/components/ui/field'
import { inviteAction, type SetFormState } from './actions'

export { ActForm, ConfirmForm } from '../marketing/forms'

export function InviteForm({ roles, roleLabels }: { roles: string[]; roleLabels: Record<string, string> }) {
  const t = useTranslations()
  const id = useId()
  const [state, act, pending] = useActionState<SetFormState, FormData>(inviteAction, {})
  const [copied, setCopied] = useState(false)
  const link = state.token && typeof window !== 'undefined' ? `${window.location.origin}/invite/${state.token}` : null
  return (
    <form action={act} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-end">
      <div className="grid gap-1">
        <Label htmlFor={`${id}-email`}>{t('settings.members.inviteEmail')}</Label>
        <Input id={`${id}-email`} name="email" type="email" required autoComplete="off" maxLength={254} />
      </div>
      <div className="grid gap-1">
        <Label htmlFor={`${id}-role`}>{t('settings.members.role')}</Label>
        <Select id={`${id}-role`} name="role" defaultValue={roles.includes('SALES') ? 'SALES' : roles[0]}>
          {roles.map((r) => (
            <option key={r} value={r}>
              {roleLabels[r]}
            </option>
          ))}
        </Select>
      </div>
      <Button type="submit" disabled={pending}>
        {t('settings.members.inviteSubmit')}
      </Button>
      <div role="status" aria-live="polite" className="text-xs sm:col-span-3">
        {state.error ? <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span> : null}
        {link ? (
          <span className="grid gap-1.5">
            <span className="text-ok">{t('settings.members.invited')}</span>
            <span className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 truncate rounded-[var(--radius-control)] bg-surface-muted px-2 py-1">{link}</code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  navigator.clipboard?.writeText(link).then(
                    () => setCopied(true),
                    () => setCopied(false),
                  )
                }
              >
                {copied ? <Check aria-hidden="true" size={14} /> : <Copy aria-hidden="true" size={14} />}
                {copied ? t('settings.copied') : t('settings.copy')}
              </Button>
            </span>
            <span className="text-ink-subtle">{t('settings.members.linkOnce')}</span>
          </span>
        ) : null}
      </div>
    </form>
  )
}

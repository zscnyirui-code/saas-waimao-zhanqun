'use client'
// 钱包页面的客户端部件：通用动作表单（结果 aria-live 播报）、复制附言码
import { Check, Copy } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { type ReactNode, useActionState, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { WalletFormState } from './actions'

type Action = (prev: WalletFormState, fd: FormData) => Promise<WalletFormState>

export function WalletForm({
  action,
  hidden = {},
  label,
  okText,
  children,
  className,
  variant = 'default',
}: {
  action: Action
  hidden?: Record<string, string>
  label: ReactNode
  okText?: string
  children?: ReactNode
  className?: string
  variant?: 'default' | 'outline'
}) {
  const t = useTranslations()
  const [state, act, pending] = useActionState(action, {})
  return (
    <form action={act} className={className ?? 'grid gap-3'}>
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {children}
      <div>
        <Button type="submit" size="sm" variant={variant} disabled={pending}>
          {label}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="min-h-4 text-xs">
        {state.error ? (
          <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
        ) : state.ok ? (
          <span className="text-ok">{okText ?? t('wallet.saved')}</span>
        ) : null}
      </p>
    </form>
  )
}

export function CopyCode({ code }: { code: string }) {
  const t = useTranslations('wallet')
  const [done, setDone] = useState(false)
  return (
    <span className="inline-flex items-center gap-2">
      <code className="rounded-[var(--radius-control)] bg-surface-muted px-2 py-1 font-mono text-base tracking-wider">{code}</code>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          navigator.clipboard?.writeText(code).then(
            () => setDone(true),
            () => setDone(false),
          )
        }}
      >
        {done ? <Check aria-hidden="true" size={14} /> : <Copy aria-hidden="true" size={14} />}
        {done ? t('copied') : t('copy')}
      </Button>
    </span>
  )
}

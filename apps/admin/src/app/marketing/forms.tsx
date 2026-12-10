'use client'
// 营销页面的客户端部件：通用的动作表单（结果用 aria-live 播报）、需要二次确认的动作（Radix Dialog 管焦点），
// 帖子详情抽屉（编辑、确认发布、取消、修改后重新过闸门）。
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { type ReactNode, useActionState, useEffect, useId, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label, Textarea } from '@/components/ui/field'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { cancelPostAction, confirmPostAction, type MktFormState, revisePostAction, updatePostAction } from './actions'

type Action = (prev: MktFormState, fd: FormData) => Promise<MktFormState>
type Variant = 'default' | 'outline' | 'ghost' | 'secondary' | 'danger'
const DANGER = 'border-danger bg-danger text-on-brand hover:bg-danger hover:opacity-90'
const btn = (v: Variant) => (v === 'danger' ? { variant: 'default' as const, className: DANGER } : { variant: v })

export function Result({ state, okText }: { state: MktFormState; okText?: string }) {
  const t = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{okText ?? t('marketing.saved')}</span>
      ) : null}
    </p>
  )
}

function Hidden({ fields }: { fields: Record<string, string> }) {
  return (
    <>
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
    </>
  )
}

/** 一个按钮就能提交的动作（或带少量字段） */
export function ActForm({
  action,
  hidden = {},
  label,
  variant = 'outline',
  size = 'sm',
  okText,
  children,
  className,
}: {
  action: Action
  hidden?: Record<string, string>
  label: ReactNode
  variant?: Variant
  size?: 'sm' | 'default'
  okText?: string
  children?: ReactNode
  className?: string
}) {
  const [state, act, pending] = useActionState(action, {})
  return (
    <form action={act} className={className ?? 'grid gap-1'}>
      <Hidden fields={hidden} />
      {children}
      <div>
        <Button type="submit" size={size} {...btn(variant)} disabled={pending}>
          {label}
        </Button>
      </div>
      <Result state={state} okText={okText} />
    </form>
  )
}

/** 需要先在对话框里看清后果再提交的动作（断开账号、撤销授权、一键停止） */
export function ConfirmForm({
  action,
  hidden = {},
  trigger,
  triggerVariant = 'outline',
  title,
  description,
  submitLabel,
  okText,
  children,
}: {
  action: Action
  hidden?: Record<string, string>
  trigger: ReactNode
  triggerVariant?: Variant
  title: string
  description: string
  submitLabel: string
  /** 成功提示；其中的 {n} 换成被一并取消的帖子数 */
  okText?: string
  children?: ReactNode
}) {
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  const [state, act, pending] = useActionState(action, {})
  useEffect(() => {
    if (state.ok) setOpen(false)
  }, [state])
  return (
    <div className="grid gap-1">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button type="button" size="sm" {...btn(triggerVariant)}>
            {trigger}
          </Button>
        </DialogTrigger>
        <DialogContent closeLabel={tc('close')}>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
          <form action={act} className="grid gap-3">
            <Hidden fields={hidden} />
            {children}
            <Result state={state} />
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {tc('cancel')}
                </Button>
              </DialogClose>
              <Button type="submit" {...btn(triggerVariant === 'danger' ? 'danger' : 'default')} disabled={pending}>
                {submitLabel}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {state.ok ? (
        <p role="status" aria-live="polite" className="text-xs text-ok">
          {okText ? okText.replace('{n}', String(state.count ?? 0)) : null}
        </p>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------- 帖子抽屉

export interface DrawerPost {
  id: string
  heading: string
  status: string
  statusLabel: string
  statusTone: 'brand' | 'ok' | 'warn' | 'danger' | 'info' | 'neutral'
  meta: { label: string; value: string }[]
  caption: string
  hashtags: string[]
  linkUrl: string
  topic: string
  publishAtIso: string
  isPromotional: boolean
  linkAllowed: boolean
  gates: { gate: string; label: string; passed: boolean; reason: string | null }[]
  media: string[]
  facts: string[]
  attempts: string[]
  needsConsent: boolean
  noGrant: boolean
  replacedHref: string | null
  replacesHref: string | null
  caps: { canEdit: boolean; canConfirm: boolean; canCancel: boolean; canRevise: boolean }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-2 border-t border-line pt-3 text-sm">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function PostFields({ post }: { post: DrawerPost }) {
  const t = useTranslations('marketing')
  const id = useId()
  // 发布时间按浏览器时区显示和填写；没改动就不提交，免得把已过去的时间再交一遍
  const [orig, setOrig] = useState('')
  const [at, setAt] = useState('')
  useEffect(() => {
    const d = new Date(post.publishAtIso)
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    setOrig(local)
    setAt(local)
  }, [post.publishAtIso])
  return (
    <>
      <div className="grid gap-1">
        <Label htmlFor={`${id}-topic`}>{t('topic')}</Label>
        <Input id={`${id}-topic`} name="topic" defaultValue={post.topic} maxLength={300} />
      </div>
      <div className="grid gap-1">
        <Label htmlFor={`${id}-caption`}>{t('caption')}</Label>
        <Textarea id={`${id}-caption`} name="caption" defaultValue={post.caption} rows={5} maxLength={5000} />
      </div>
      <div className="grid gap-1">
        <Label htmlFor={`${id}-tags`}>{t('hashtags')}</Label>
        <Input id={`${id}-tags`} name="hashtags" defaultValue={post.hashtags.map((h) => `#${h}`).join(' ')} />
      </div>
      {post.linkAllowed ? (
        <div className="grid gap-1">
          <Label htmlFor={`${id}-link`}>{t('linkUrl')}</Label>
          <Input id={`${id}-link`} name="linkUrl" type="url" inputMode="url" placeholder="https://" defaultValue={post.linkUrl} />
        </div>
      ) : (
        <p className="text-xs text-ink-subtle">{t('noLinkPlatform')}</p>
      )}
      <div className="grid gap-1">
        <Label htmlFor={`${id}-at`}>{t('publishAt')}</Label>
        <Input id={`${id}-at`} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
        {at !== orig ? <input type="hidden" name="publishAt" value={Number.isNaN(Date.parse(at)) ? 'invalid' : new Date(at).toISOString()} /> : null}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="hidden" name="isPromotionalField" value="1" />
        <input type="checkbox" name="isPromotional" defaultChecked={post.isPromotional} className="size-4 accent-[var(--color-brand)]" />
        {t('isPromotional')}
      </label>
    </>
  )
}

function EditForm({ post }: { post: DrawerPost }) {
  const t = useTranslations('marketing')
  const [state, act, pending] = useActionState(updatePostAction, {})
  return (
    <form action={act} className="grid gap-3">
      <input type="hidden" name="id" value={post.id} />
      <PostFields post={post} />
      <p className="text-xs text-ink-subtle">{t('editHint')}</p>
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {t('saveChanges')}
        </Button>
      </div>
      <Result state={state} />
    </form>
  )
}

function ReviseForm({ post, onDone }: { post: DrawerPost; onDone: (id: string) => void }) {
  const t = useTranslations('marketing')
  const [state, act, pending] = useActionState(revisePostAction, {})
  useEffect(() => {
    if (state.ok && state.newId) onDone(state.newId)
  }, [state, onDone])
  return (
    <form action={act} className="grid gap-3">
      <input type="hidden" name="id" value={post.id} />
      <p className="rounded-[var(--radius-control)] bg-warn-soft p-2 text-xs text-warn">{t('reviseHint')}</p>
      <PostFields post={post} />
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {t('reviseSubmit')}
        </Button>
      </div>
      <Result state={state} />
    </form>
  )
}

function ConfirmPostForm({ post }: { post: DrawerPost }) {
  const t = useTranslations('marketing')
  const [state, act, pending] = useActionState(confirmPostAction, {})
  const id = useId()
  return (
    <form action={act} className="grid gap-2">
      <input type="hidden" name="id" value={post.id} />
      {post.needsConsent ? (
        <label htmlFor={`${id}-consent`} className="flex items-start gap-2 rounded-[var(--radius-control)] bg-info-soft p-2 text-xs text-info">
          <input id={`${id}-consent`} type="checkbox" name="consent" required className="mt-0.5 size-4 accent-[var(--color-brand)]" />
          {t('tiktokConsent')}
        </label>
      ) : null}
      {post.noGrant ? <p className="text-xs text-warn">{t('needsGrant')}</p> : null}
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {t('confirmPublish')}
        </Button>
      </div>
      <Result state={state} okText={t('confirmed')} />
    </form>
  )
}

export function PostDrawer({ post, closeHref, postHrefBase }: { post: DrawerPost; closeHref: string; postHrefBase: string }) {
  const t = useTranslations('marketing')
  const tc = useTranslations('common')
  const router = useRouter()
  const [revising, setRevising] = useState(false)
  return (
    <Sheet open onOpenChange={(o) => (o ? null : router.push(closeHref))}>
      <SheetContent closeLabel={tc('close')} className="w-full max-w-none gap-4 overflow-y-auto p-5 sm:max-w-xl">
        <div className="pr-8">
          <SheetTitle className="text-lg font-semibold">{post.heading}</SheetTitle>
          <SheetDescription className="mt-1 flex flex-wrap gap-1.5 text-sm text-ink-muted">
            <Badge tone={post.statusTone}>{post.statusLabel}</Badge>
            {post.isPromotional ? <Badge dot={false}>{t('promotional')}</Badge> : null}
          </SheetDescription>
        </div>
        <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-sm">
          {post.meta.map((m) => (
            <div key={m.label} className="contents">
              <dt className="text-ink-muted">{m.label}</dt>
              <dd className="break-words">{m.value}</dd>
            </div>
          ))}
        </dl>
        {post.replacesHref || post.replacedHref ? (
          <p className="text-xs">
            {post.replacesHref ? (
              <a className="text-brand hover:underline" href={post.replacesHref}>
                {t('replacesLink')}
              </a>
            ) : null}
            {post.replacedHref ? (
              <a className="text-brand hover:underline" href={post.replacedHref}>
                {t('replacedLink')}
              </a>
            ) : null}
          </p>
        ) : null}

        <Section title={t('content')}>
          {post.caps.canEdit ? (
            <EditForm post={post} />
          ) : revising ? (
            <ReviseForm post={post} onDone={(id) => router.push(`${postHrefBase}${id}`)} />
          ) : (
            <>
              <p className="whitespace-pre-wrap break-words">{post.caption || t('noCaption')}</p>
              {post.hashtags.length > 0 ? <p className="break-words text-brand">{post.hashtags.map((h) => `#${h}`).join(' ')}</p> : null}
              {post.linkUrl ? <p className="break-all text-xs text-ink-muted">{post.linkUrl}</p> : null}
            </>
          )}
        </Section>

        <Section title={t('gates')}>
          {post.gates.length === 0 ? (
            <p className="text-xs text-ink-muted">{t('noGates')}</p>
          ) : (
            <ul className="grid gap-1.5">
              {post.gates.map((g) => (
                <li key={g.gate} className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge tone={g.passed ? 'ok' : 'warn'}>{g.passed ? t('gatePassed') : t('gateFix')}</Badge>
                  <span>{g.label}</span>
                  {g.reason ? <code className="text-ink-subtle">{g.reason}</code> : null}
                </li>
              ))}
            </ul>
          )}
        </Section>

        {post.media.length > 0 || post.facts.length > 0 ? (
          <Section title={t('sources')}>
            {post.media.length > 0 ? <p className="text-xs">{t('mediaList', { list: post.media.join('、') })}</p> : null}
            {post.facts.length > 0 ? <p className="text-xs">{t('factList', { list: post.facts.join('、') })}</p> : null}
          </Section>
        ) : null}

        {post.attempts.length > 0 ? (
          <Section title={t('attempts')}>
            <ul className="grid gap-1 text-xs text-ink-muted">
              {post.attempts.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </Section>
        ) : null}

        {post.caps.canConfirm || post.caps.canCancel || post.caps.canRevise ? (
          <Section title={t('actions')}>
            <div className="flex flex-wrap items-start gap-3">
              {post.caps.canConfirm ? <ConfirmPostForm post={post} /> : null}
              {post.caps.canRevise && !revising ? (
                <Button type="button" size="sm" variant="outline" onClick={() => setRevising(true)}>
                  {t('revise')}
                </Button>
              ) : null}
              {post.caps.canCancel ? (
                <ConfirmForm
                  action={cancelPostAction}
                  hidden={{ id: post.id }}
                  trigger={t('cancelPost')}
                  triggerVariant="ghost"
                  title={t('cancelTitle')}
                  description={t('cancelDesc')}
                  submitLabel={t('cancelPost')}
                  okText={t('cancelled')}
                />
              ) : null}
            </div>
          </Section>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

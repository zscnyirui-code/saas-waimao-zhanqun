'use client'
// 事实页面的客户端部件（Figma D10、OT9）：确认抽屉、行内确认与拒绝、全部确认、新增事实、登记证书。
// 结果用 aria-live 播报；抽屉由 Radix Dialog 管焦点，关闭时回到列表地址（?fact= 去掉）。
import { Check, Plus, ShieldPlus, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { type ReactNode, useActionState, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label, Select, Textarea } from '@/components/ui/field'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { confirmAllAction, confirmFactAction, createCertificateAction, createFactAction, type FactFormState, rejectFactAction } from './actions'
import { VALUE_TYPES } from './shared'

function Result({ state, okText }: { state: FactFormState; okText?: string }) {
  const t = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{okText ?? t('facts.saved')}</span>
      ) : null}
    </p>
  )
}

type Value = Record<string, unknown> & { t?: string }

/** 按值类型给出输入框；name 与 actions.ts 的 valueFrom 对应 */
export function ValueFields({ value, uid, onEdit, lockType }: { value?: Value; uid: string; onEdit?: () => void; lockType?: boolean }) {
  const t = useTranslations('facts')
  const [vt, setVt] = useState<string>(value?.t ?? 'text')
  const s = (k: string) => (value && value.t === vt && value[k] !== undefined ? String(value[k]) : '')
  const touch = { onInput: onEdit, onChange: onEdit }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {lockType ? (
        <input type="hidden" name="vt" value={vt} />
      ) : (
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-vt`}>{t('valueType')}</Label>
          <Select id={`${uid}-vt`} name="vt" value={vt} onChange={(e) => setVt(e.currentTarget.value)}>
            {VALUE_TYPES.map((x) => (
              <option key={x} value={x}>
                {t(`valueTypes.${x}`)}
              </option>
            ))}
          </Select>
        </div>
      )}
      {vt === 'text' ? (
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-text`}>{t('value')}</Label>
          <Input id={`${uid}-text`} name="text" required maxLength={4000} defaultValue={s('text')} autoComplete="off" {...touch} />
        </div>
      ) : null}
      {vt === 'number' ? (
        <>
          <div>
            <Label htmlFor={`${uid}-n`}>{t('value')}</Label>
            <Input id={`${uid}-n`} name="n" required inputMode="decimal" defaultValue={s('n')} autoComplete="off" {...touch} />
          </div>
          <div>
            <Label htmlFor={`${uid}-unit`}>{t('unit')}</Label>
            <Input id={`${uid}-unit`} name="unit" maxLength={32} defaultValue={s('unit')} autoComplete="off" spellCheck={false} {...touch} />
          </div>
        </>
      ) : null}
      {vt === 'range' ? (
        <>
          <div>
            <Label htmlFor={`${uid}-min`}>{t('min')}</Label>
            <Input id={`${uid}-min`} name="min" inputMode="decimal" defaultValue={s('min')} autoComplete="off" {...touch} />
          </div>
          <div>
            <Label htmlFor={`${uid}-max`}>{t('max')}</Label>
            <Input id={`${uid}-max`} name="max" inputMode="decimal" defaultValue={s('max')} autoComplete="off" {...touch} />
          </div>
          <div>
            <Label htmlFor={`${uid}-unit`}>{t('unit')}</Label>
            <Input id={`${uid}-unit`} name="unit" maxLength={32} defaultValue={s('unit')} autoComplete="off" spellCheck={false} {...touch} />
          </div>
        </>
      ) : null}
      {vt === 'enum' ? (
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-code`}>{t('enumCode')}</Label>
          <Input
            id={`${uid}-code`}
            name="code"
            required
            pattern="[a-z0-9][a-z0-9_\-]{0,63}"
            defaultValue={s('code')}
            autoComplete="off"
            spellCheck={false}
            {...touch}
          />
        </div>
      ) : null}
      {vt === 'date' ? (
        <div>
          <Label htmlFor={`${uid}-date`}>{t('value')}</Label>
          <Input id={`${uid}-date`} name="date" type="date" required defaultValue={s('date')} {...touch} />
        </div>
      ) : null}
      {vt === 'boolean' ? (
        <div>
          <Label htmlFor={`${uid}-b`}>{t('value')}</Label>
          <Select id={`${uid}-b`} name="b" defaultValue={s('b') || 'true'} {...touch}>
            <option value="true">{t('yes')}</option>
            <option value="false">{t('no')}</option>
          </Select>
        </div>
      ) : null}
      {vt === 'list' ? (
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-items`}>{t('value')}</Label>
          <Textarea
            id={`${uid}-items`}
            name="items"
            rows={3}
            required
            defaultValue={value?.t === 'list' && Array.isArray(value.items) ? value.items.join('\n') : ''}
            aria-describedby={`${uid}-items-hint`}
            {...touch}
          />
          <p id={`${uid}-items-hint`} className="mt-1 text-xs text-ink-subtle">
            {t('onePerLine')}
          </p>
        </div>
      ) : null}
    </div>
  )
}

export interface DrawerFact {
  id: string
  title: string
  subjectLabel: string
  value: Value
  valueText: string
  status: string
  risk: 'LOW' | 'MEDIUM' | 'HIGH'
  confidence: number | null
  sourceLabel: string | null
  sourceQuote: string | null
  validUntil: string | null
  evidence: { id: string; label: string; checkStatus: string }[]
  alternatives: { id: string; valueText: string; status: string; sourceLabel: string | null }[]
  usages: number
  canConfirm: boolean
  blockedReason: string | null
  /** 挂了证据的事实不能改值（证据是对原值做的检查） */
  valueLocked: boolean
}

export function FactDrawer({
  fact,
  closeHref,
  nextHref,
  prevHref,
  remaining,
}: {
  fact: DrawerFact
  closeHref: string
  nextHref: string
  prevHref: string | null
  remaining: number
}) {
  const t = useTranslations('facts')
  const tc = useTranslations('common')
  const router = useRouter()
  const uid = useId()
  const [edited, setEdited] = useState(false)
  const [confirmState, confirmAction, confirming] = useActionState(confirmFactAction, {})
  const [rejectState, rejectAction, rejecting] = useActionState(rejectFactAction, {})
  useEffect(() => {
    if (confirmState.ok || rejectState.ok) router.push(nextHref)
  }, [confirmState, rejectState, nextHref, router])
  return (
    <Sheet open onOpenChange={(o) => (o ? null : router.push(closeHref))}>
      <SheetContent closeLabel={tc('close')} className="w-full max-w-none gap-4 p-5 sm:max-w-xl">
        <div className="pr-8">
          <SheetTitle className="text-lg font-semibold">{t('confirmTitle', { title: fact.title })}</SheetTitle>
          <SheetDescription className="mt-1 text-sm text-ink-muted">{t('drawerHint')}</SheetDescription>
        </div>
        <section aria-label={t('source')} className="rounded-[var(--radius-card)] border border-line bg-surface-muted p-3 text-sm">
          <p className="text-xs text-ink-muted">{fact.sourceLabel ?? t('ownerInput')}</p>
          {fact.sourceQuote ? <blockquote className="mt-1 border-l-2 border-brand pl-2 text-ink">{fact.sourceQuote}</blockquote> : null}
          <p className="mt-2 text-xs text-ink-muted">
            {fact.subjectLabel}
            {fact.confidence !== null ? ` · ${t('confidenceShort', { n: Math.round(fact.confidence * 100) })}` : ''}
          </p>
        </section>

        {fact.canConfirm ? (
          <form action={confirmAction} className="grid gap-3">
            <input type="hidden" name="id" value={fact.id} />
            <input type="hidden" name="edited" value={edited ? '1' : '0'} />
            {fact.valueLocked ? (
              <div className="grid gap-1 text-sm">
                <span className="font-medium">{t('value')}</span>
                <span>{fact.valueText}</span>
                <p className="text-xs text-ink-subtle">{t('valueLockedHint')}</p>
              </div>
            ) : (
              <>
                <ValueFields uid={uid} value={fact.value} lockType onEdit={() => setEdited(true)} />
                <p className="-mt-2 text-xs text-ink-subtle">{t('correctionHint')}</p>
              </>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor={`${uid}-vu`}>{t('validUntil')}</Label>
                <Input id={`${uid}-vu`} name="validUntil" type="date" defaultValue={fact.validUntil ?? ''} aria-describedby={`${uid}-vu-hint`} />
                <p id={`${uid}-vu-hint`} className="mt-1 text-xs text-ink-subtle">
                  {t('validUntilHint')}
                </p>
              </div>
            </div>
            {fact.blockedReason ? <p className="rounded-[var(--radius-control)] bg-warn-soft p-2 text-xs text-warn">{fact.blockedReason}</p> : null}
            <Result state={confirmState} />
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
              {prevHref ? (
                <Button type="button" variant="ghost" onClick={() => router.push(prevHref)}>
                  {t('prevFact')}
                </Button>
              ) : null}
              <Button type="submit" formAction={rejectAction} variant="outline" disabled={rejecting}>
                <X aria-hidden="true" size={16} />
                {t('reject')}
              </Button>
              <Button type="submit" disabled={confirming || fact.blockedReason !== null}>
                <Check aria-hidden="true" size={16} />
                {remaining > 0 ? t('confirmNext', { n: remaining }) : t('confirm')}
              </Button>
            </div>
            <Result state={rejectState} okText={t('rejected')} />
          </form>
        ) : (
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2 text-sm">
            <dt className="text-ink-muted">{t('value')}</dt>
            <dd>{fact.valueText}</dd>
            <dt className="text-ink-muted">{t('colStatus')}</dt>
            <dd>{t(`status.${fact.status}`)}</dd>
            <dt className="text-ink-muted">{t('validUntil')}</dt>
            <dd>{fact.validUntil ?? t('noExpiry')}</dd>
          </dl>
        )}

        <section aria-label={t('evidence')} className="grid gap-1 text-sm">
          <h3 className="text-sm font-semibold">{t('evidence')}</h3>
          {fact.evidence.length === 0 ? (
            <p className="text-xs text-ink-muted">{fact.risk === 'HIGH' ? t('noEvidenceHigh') : t('noEvidence')}</p>
          ) : (
            <ul className="grid gap-1 text-xs">
              {fact.evidence.map((e) => (
                <li key={e.id} className="flex justify-between gap-2">
                  <span className="min-w-0 truncate">{e.label}</span>
                  <span className={e.checkStatus === 'PASSED' ? 'text-ok' : e.checkStatus === 'FAILED' ? 'text-danger' : 'text-ink-muted'}>
                    {t(`check.${e.checkStatus}`)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {fact.alternatives.length ? (
          <section aria-label={t('alternatives')} className="grid gap-1 text-sm">
            <h3 className="text-sm font-semibold">{t('alternatives')}</h3>
            <ul className="grid gap-1.5 text-xs">
              {fact.alternatives.map((a) => (
                <li key={a.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 rounded-[var(--radius-control)] border border-line p-2">
                  <span className="font-medium">{a.valueText}</span>
                  <span className="text-ink-muted">{t(`status.${a.status}`)}</span>
                  <span className="col-span-2 text-ink-muted">{a.sourceLabel ?? t('ownerInput')}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <p className="text-xs text-ink-muted">{t('usedIn', { n: fact.usages })}</p>
      </SheetContent>
    </Sheet>
  )
}

export function RowActions({ id, label }: { id: string; label: string }) {
  const t = useTranslations('facts')
  const [cs, confirm, c1] = useActionState(confirmFactAction, {})
  const [rs, reject, r1] = useActionState(rejectFactAction, {})
  const err = cs.error ?? rs.error
  return (
    <div className="flex items-center justify-end gap-1">
      <form action={confirm}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="ghost" size="sm" disabled={c1} aria-label={`${t('confirm')} ${label}`} className="text-brand">
          <Check aria-hidden="true" size={14} />
          {t('confirm')}
        </Button>
      </form>
      <form action={reject}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant="ghost" size="sm" disabled={r1} aria-label={`${t('reject')} ${label}`} className="text-danger">
          <X aria-hidden="true" size={14} />
          {t('reject')}
        </Button>
      </form>
      {err ? <ErrorText code={err} /> : null}
    </div>
  )
}

function ErrorText({ code }: { code: string }) {
  const t = useTranslations()
  return (
    <span role="status" className="text-xs text-danger">
      {t(`errors.${code === 'unknown' ? 'internal' : code}`)}
    </span>
  )
}

export function ConfirmAllButton({ ids }: { ids: string[] }) {
  const t = useTranslations('facts')
  const [state, action, pending] = useActionState(confirmAllAction, {})
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      {ids.map((id) => (
        <input key={id} type="hidden" name="ids" value={id} />
      ))}
      <Button type="submit" disabled={pending || ids.length === 0}>
        <Check aria-hidden="true" size={16} />
        {t('confirmAll', { n: ids.length })}
      </Button>
      <p role="status" aria-live="polite" className="min-h-4 text-xs">
        {state.ok ? <span className="text-ok">{t('confirmAllResult', { ok: state.confirmed ?? 0, failed: state.failed ?? 0 })}</span> : null}
        {state.error ? <ErrorText code={state.error} /> : null}
      </p>
    </form>
  )
}

function Modal({
  trigger,
  title,
  description,
  children,
}: {
  trigger: ReactNode
  title: string
  description: string
  children: (close: () => void) => ReactNode
}) {
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="text-sm text-ink-muted">{description}</DialogDescription>
        {children(() => setOpen(false))}
      </DialogContent>
    </Dialog>
  )
}

function NewFactForm({
  products,
  certificates,
  attributes,
  close,
}: {
  products: { id: string; label: string }[]
  certificates: { id: string; label: string }[]
  attributes: { key: string; label: string }[]
  close: () => void
}) {
  const t = useTranslations('facts')
  const uid = useId()
  const [state, action, pending] = useActionState(createFactAction, {})
  const [subject, setSubject] = useState('PRODUCT')
  const [attr, setAttr] = useState(attributes[0]?.key ?? '')
  useEffect(() => {
    if (state.ok) close()
  }, [state, close])
  return (
    <form action={action} className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${uid}-st`}>{t('subjectType')}</Label>
          <Select id={`${uid}-st`} name="subjectType" value={subject} onChange={(e) => setSubject(e.currentTarget.value)}>
            {['PRODUCT', 'COMPANY', 'CERTIFICATE'].map((x) => (
              <option key={x} value={x}>
                {t(`subject.${x}`)}
              </option>
            ))}
          </Select>
        </div>
        {subject === 'PRODUCT' ? (
          <div>
            <Label htmlFor={`${uid}-p`}>{t('subject.PRODUCT')}</Label>
            <Select id={`${uid}-p`} name="productId" required defaultValue="">
              <option value="" disabled>
                {t('choose')}
              </option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {subject === 'CERTIFICATE' ? (
          <div>
            <Label htmlFor={`${uid}-c`}>{t('subject.CERTIFICATE')}</Label>
            <Select id={`${uid}-c`} name="certificateId" required defaultValue="">
              <option value="" disabled>
                {t('choose')}
              </option>
              {certificates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        <div>
          <Label htmlFor={`${uid}-a`}>{t('attribute')}</Label>
          <Select id={`${uid}-a`} name="attributeKey" value={attr} onChange={(e) => setAttr(e.currentTarget.value)}>
            {attributes.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label}
              </option>
            ))}
            <option value="">{t('customAttribute')}</option>
          </Select>
        </div>
        {attr === '' ? (
          <div>
            <Label htmlFor={`${uid}-ck`}>{t('customKey')}</Label>
            <Input
              id={`${uid}-ck`}
              name="customKey"
              required
              pattern="[a-z][a-z0-9_]{1,63}"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={`${uid}-ck-hint`}
            />
            <p id={`${uid}-ck-hint`} className="mt-1 text-xs text-ink-subtle">
              {t('customKeyHint')}
            </p>
          </div>
        ) : null}
      </div>
      <ValueFields uid={uid} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${uid}-vu`}>{t('validUntil')}</Label>
          <Input id={`${uid}-vu`} name="validUntil" type="date" />
        </div>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" name="confirm" className="size-4 accent-[var(--color-brand)]" />
          {t('confirmNow')}
        </label>
      </div>
      <Result state={state} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {t('add')}
        </Button>
      </div>
    </form>
  )
}

export function NewFactDialog(props: {
  products: { id: string; label: string }[]
  certificates: { id: string; label: string }[]
  attributes: { key: string; label: string }[]
}) {
  const t = useTranslations('facts')
  return (
    <Modal
      title={t('newFact')}
      description={t('newFactHint')}
      trigger={
        <Button variant="outline">
          <Plus aria-hidden="true" size={16} />
          {t('newFact')}
        </Button>
      }
    >
      {(close) => <NewFactForm {...props} close={close} />}
    </Modal>
  )
}

function CertificateForm({ close }: { close: () => void }) {
  const t = useTranslations('facts')
  const uid = useId()
  const [state, action, pending] = useActionState(createCertificateAction, {})
  const [self, setSelf] = useState(false)
  useEffect(() => {
    if (state.ok) close()
  }, [state, close])
  return (
    <form action={action} className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${uid}-s`}>{t('scheme')}</Label>
          <Input
            id={`${uid}-s`}
            name="schemeCode"
            required
            pattern="[A-Za-z0-9][A-Za-z0-9_]{1,31}"
            placeholder="CE"
            autoCapitalize="characters"
            autoComplete="off"
          />
        </div>
        <div>
          <Label htmlFor={`${uid}-n`}>{t('certNumber')}</Label>
          <Input id={`${uid}-n`} name="certNumber" required maxLength={100} autoComplete="off" spellCheck={false} />
        </div>
        <div>
          <Label htmlFor={`${uid}-std`}>{t('standard')}</Label>
          <Input id={`${uid}-std`} name="standard" maxLength={200} autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={`${uid}-iss`}>{t('issuer')}</Label>
          <Input id={`${uid}-iss`} name="issuer" maxLength={200} autoComplete="off" />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-h`}>{t('holder')}</Label>
          <Input id={`${uid}-h`} name="holderName" required maxLength={200} autoComplete="off" />
        </div>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            type="checkbox"
            name="holderIsSelf"
            checked={self}
            onChange={(e) => setSelf(e.currentTarget.checked)}
            className="size-4 accent-[var(--color-brand)]"
          />
          {t('holderIsSelf')}
        </label>
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-cs`}>{t('claimScope')}</Label>
          <Select id={`${uid}-cs`} name="claimScope" defaultValue="MADE_BY_HOLDER">
            <option value="MADE_BY_HOLDER">{t('claim.MADE_BY_HOLDER')}</option>
            <option value="AS_HOLDER" disabled={!self}>
              {t('claim.AS_HOLDER')}
            </option>
          </Select>
          <p className="mt-1 text-xs text-ink-subtle">{t('claimHint')}</p>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-m`}>{t('models')}</Label>
          <Input id={`${uid}-m`} name="models" autoComplete="off" spellCheck={false} placeholder="DL-12, DL-18" />
        </div>
        <div>
          <Label htmlFor={`${uid}-vf`}>{t('validFrom')}</Label>
          <Input id={`${uid}-vf`} name="validFrom" type="date" />
        </div>
        <div>
          <Label htmlFor={`${uid}-vu`}>{t('validUntil')}</Label>
          <Input id={`${uid}-vu`} name="validUntil" type="date" />
        </div>
      </div>
      <Result state={state} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {t('add')}
        </Button>
      </div>
    </form>
  )
}

export function CertificateDialog() {
  const t = useTranslations('facts')
  return (
    <Modal
      title={t('newCertificate')}
      description={t('newCertificateHint')}
      trigger={
        <Button variant="outline">
          <ShieldPlus aria-hidden="true" size={16} />
          {t('newCertificate')}
        </Button>
      }
    >
      {(close) => <CertificateForm close={close} />}
    </Modal>
  )
}

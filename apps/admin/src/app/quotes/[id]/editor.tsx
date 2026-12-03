'use client'
// 报价编辑页的客户端表单（Figma D23）：基本信息、明细行、批准并发送、换链接、出新版本、删草稿、转订单与订单流转。
// 结果用 aria-live 播报；确认类操作走对话框（mwg: html 的 dialog 与焦点管理由 Radix Dialog 负责）。
import { Copy, Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { type ReactNode, useActionState, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label, Select, Textarea } from '@/components/ui/field'
import {
  addLineAction,
  convertOrderAction,
  deleteDraftAction,
  orderStatusAction,
  type QuoteFormState,
  removeLineAction,
  reviseQuoteAction,
  rotateLinkAction,
  saveQuoteAction,
  sendQuoteAction,
  updateLineAction,
} from '../actions'

const INCOTERMS = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF']

function Result({ state }: { state: QuoteFormState }) {
  const t = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{t('quotes.saved')}</span>
      ) : null}
    </p>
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
  description?: string
  children: (close: () => void) => ReactNode
}) {
  const tc = useTranslations('common')
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent closeLabel={tc('close')}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className={description ? 'text-sm text-ink-muted' : 'sr-only'}>{description ?? title}</DialogDescription>
        {children(() => setOpen(false))}
      </DialogContent>
    </Dialog>
  )
}

export interface BasicValues {
  id: string
  kind: string
  currency: string
  locale: string
  incoterm: string | null
  incotermPlace: string | null
  validUntil: string | null
  paymentTerms: string | null
  leadTime: string | null
  packaging: string | null
  containerLoading: string | null
  notes: string | null
  terms: string | null
  payoutAccountId: string | null
}

export function BasicInfoForm({ v, payoutAccounts }: { v: BasicValues; payoutAccounts: { id: string; label: string }[] }) {
  const t = useTranslations('quotes')
  const uid = useId()
  const [state, action, pending] = useActionState(saveQuoteAction, {})
  const f = (name: keyof BasicValues) => `${uid}-${name}`
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="id" value={v.id} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <Label htmlFor={f('incoterm')}>{t('incoterm')}</Label>
          <Select id={f('incoterm')} name="incoterm" defaultValue={v.incoterm ?? ''}>
            <option value="">{t('incotermNone')}</option>
            {INCOTERMS.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor={f('incotermPlace')}>{t('incotermPlace')}</Label>
          <Input id={f('incotermPlace')} name="incotermPlace" defaultValue={v.incotermPlace ?? ''} maxLength={200} autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={f('validUntil')}>{t('validUntil')}</Label>
          <Input id={f('validUntil')} name="validUntil" type="date" defaultValue={v.validUntil ?? ''} />
        </div>
        <div>
          <Label htmlFor={f('currency')}>{t('currency')}</Label>
          <Input
            id={f('currency')}
            name="currency"
            defaultValue={v.currency}
            maxLength={3}
            pattern="[A-Za-z]{3}"
            autoCapitalize="characters"
            autoComplete="off"
          />
        </div>
        <div>
          <Label htmlFor={f('leadTime')}>{t('leadTime')}</Label>
          <Input id={f('leadTime')} name="leadTime" defaultValue={v.leadTime ?? ''} maxLength={200} autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={f('locale')}>{t('locale')}</Label>
          <Select id={f('locale')} name="locale" defaultValue={v.locale}>
            {['en', 'zh-CN', 'es', 'fr', 'de', 'ar', 'ru', 'pt'].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div>
        <Label htmlFor={f('paymentTerms')}>{t('paymentTerms')}</Label>
        <Input id={f('paymentTerms')} name="paymentTerms" defaultValue={v.paymentTerms ?? ''} maxLength={2000} autoComplete="off" />
      </div>
      {/* 不常改的条目收起来，贴近 D23 的紧凑布局（mwg: html 的 details） */}
      <details
        className="group rounded-[var(--radius-control)] border border-line px-3 py-2"
        open={Boolean(v.packaging || v.containerLoading || v.notes || v.terms)}
      >
        <summary className="ui-interactive cursor-pointer text-sm text-ink-muted">{t('moreTerms')}</summary>
        <div className="mt-3 grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={f('packaging')}>{t('packaging')}</Label>
              <Textarea id={f('packaging')} name="packaging" defaultValue={v.packaging ?? ''} maxLength={2000} rows={2} />
            </div>
            <div>
              <Label htmlFor={f('containerLoading')}>{t('containerLoading')}</Label>
              <Textarea id={f('containerLoading')} name="containerLoading" defaultValue={v.containerLoading ?? ''} maxLength={2000} rows={2} />
            </div>
          </div>
          <div>
            <Label htmlFor={f('notes')}>{t('notes')}</Label>
            <Textarea id={f('notes')} name="notes" defaultValue={v.notes ?? ''} maxLength={5000} rows={2} />
          </div>
          <div>
            <Label htmlFor={f('terms')}>{t('terms')}</Label>
            <Textarea id={f('terms')} name="terms" defaultValue={v.terms ?? ''} maxLength={50000} rows={4} />
          </div>
        </div>
      </details>
      {v.kind === 'PROFORMA' ? (
        <div>
          <Label htmlFor={f('payoutAccountId')}>{t('payout')}</Label>
          <Select id={f('payoutAccountId')} name="payoutAccountId" defaultValue={v.payoutAccountId ?? ''} aria-describedby={`${uid}-ph`}>
            <option value="">{t('payoutNone')}</option>
            {payoutAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </Select>
          <p id={`${uid}-ph`} className="mt-1 text-xs text-ink-subtle">
            {t('payoutHint')}
          </p>
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <Result state={state} />
        <Button type="submit" variant="outline" disabled={pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  )
}

export interface LineValues {
  id?: string
  kind: 'ITEM' | 'SHIPPING'
  productId: string | null
  description: string
  quantity: string
  unit: string | null
  unitPrice: string
}

function LineFields({ v, products, uid }: { v: LineValues; products: { id: string; label: string }[]; uid: string }) {
  const t = useTranslations('quotes')
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${uid}-kind`}>{t('lineKind')}</Label>
          <Select id={`${uid}-kind`} name="kind" defaultValue={v.kind}>
            <option value="ITEM">{t('lineItem')}</option>
            <option value="SHIPPING">{t('lineShipping')}</option>
          </Select>
        </div>
        <div>
          <Label htmlFor={`${uid}-product`}>{t('product')}</Label>
          <Select id={`${uid}-product`} name="productId" defaultValue={v.productId ?? ''}>
            <option value="">{t('customProduct')}</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <div>
        <Label htmlFor={`${uid}-desc`}>
          {t('description')} <span aria-hidden="true">*</span>
        </Label>
        <Textarea id={`${uid}-desc`} name="description" required maxLength={2000} rows={2} defaultValue={v.description} />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <div>
          <Label htmlFor={`${uid}-qty`}>
            {t('quantity')} <span aria-hidden="true">*</span>
          </Label>
          <Input id={`${uid}-qty`} name="quantity" required inputMode="decimal" pattern="\d+(\.\d{1,3})?" defaultValue={v.quantity} autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={`${uid}-unit`}>{t('unit')}</Label>
          <Input id={`${uid}-unit`} name="unit" maxLength={30} defaultValue={v.unit ?? ''} placeholder="pcs" autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={`${uid}-price`}>{t('unitPrice')}</Label>
          <Input id={`${uid}-price`} name="unitPrice" inputMode="decimal" defaultValue={v.unitPrice} aria-describedby={`${uid}-ph`} autoComplete="off" />
        </div>
      </div>
      <p id={`${uid}-ph`} className="-mt-1 text-xs text-ink-subtle">
        {t('unpricedHint')}
      </p>
    </>
  )
}

export function AddLineDialog({ quoteId, currency, products }: { quoteId: string; currency: string; products: { id: string; label: string }[] }) {
  const t = useTranslations('quotes')
  const uid = useId()
  const [state, action, pending] = useActionState(addLineAction, {})
  return (
    <Modal
      title={t('addLine')}
      trigger={
        <Button variant="ghost" size="sm">
          <Plus aria-hidden="true" size={14} />
          {t('addLine')}
        </Button>
      }
    >
      {() => (
        <form action={action} className="grid gap-3" key={state.ok ? state.at : 'add'}>
          <input type="hidden" name="quoteId" value={quoteId} />
          <input type="hidden" name="currency" value={currency} />
          <LineFields uid={uid} products={products} v={{ kind: 'ITEM', productId: null, description: '', quantity: '1', unit: 'pcs', unitPrice: '' }} />
          <div className="flex items-center justify-between gap-2">
            <Result state={state} />
            <Button type="submit" disabled={pending}>
              {t('addLine')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

export function EditLineDialog({
  quoteId,
  currency,
  products,
  v,
}: {
  quoteId: string
  currency: string
  products: { id: string; label: string }[]
  v: LineValues
}) {
  const t = useTranslations('quotes')
  const uid = useId()
  const [state, action, pending] = useActionState(updateLineAction, {})
  return (
    <Modal
      title={t('editLine')}
      trigger={
        <Button variant="ghost" size="icon" className="size-8" aria-label={`${t('edit')}：${v.description.slice(0, 40)}`}>
          <Pencil aria-hidden="true" size={14} />
        </Button>
      }
    >
      {() => (
        <form action={action} className="grid gap-3">
          <input type="hidden" name="quoteId" value={quoteId} />
          <input type="hidden" name="lineId" value={v.id} />
          <input type="hidden" name="currency" value={currency} />
          <LineFields uid={uid} products={products} v={v} />
          <div className="flex items-center justify-between gap-2">
            <Result state={state} />
            <Button type="submit" disabled={pending}>
              {t('save')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

export function RemoveLineButton({ quoteId, lineId, name }: { quoteId: string; lineId: string; name: string }) {
  const t = useTranslations('quotes')
  return (
    <form action={removeLineAction}>
      <input type="hidden" name="quoteId" value={quoteId} />
      <input type="hidden" name="lineId" value={lineId} />
      <Button type="submit" variant="ghost" size="icon" className="size-8 hover:text-danger" aria-label={t('removeLine', { name: name.slice(0, 40) })}>
        <Trash2 aria-hidden="true" size={14} />
      </Button>
    </form>
  )
}

function LinkBox({ path }: { path: string }) {
  const t = useTranslations('quotes')
  const [copied, setCopied] = useState(false)
  const url = typeof window !== 'undefined' && path.startsWith('/') ? `${window.location.origin}${path}` : path
  return (
    <div className="grid gap-2">
      <Input readOnly value={url} aria-label={t('buyerLink')} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard?.writeText(url).then(() => setCopied(true))
          }}
        >
          <Copy aria-hidden="true" size={14} />
          {t('copy')}
        </Button>
        <span role="status" aria-live="polite" className="text-xs text-ok">
          {copied ? t('copied') : ''}
        </span>
      </div>
    </div>
  )
}

export function SendDialog({ id, linkBase, disabled }: { id: string; linkBase: string; disabled: boolean }) {
  const t = useTranslations('quotes')
  const [state, action, pending] = useActionState(sendQuoteAction, {})
  return (
    <Modal
      title={state.ok ? t('sentTitle', { number: state.number ?? '' }) : t('sendTitle')}
      description={state.ok ? undefined : t('sendBody')}
      trigger={
        <Button disabled={disabled}>
          <Send aria-hidden="true" size={16} />
          {t('send')}
        </Button>
      }
    >
      {(close) =>
        state.ok ? (
          <div className="grid gap-3 text-sm">
            {state.token ? (
              <>
                <p>{t('linkOnce')}</p>
                <LinkBox path={`${linkBase}/q/${state.token}`} />
              </>
            ) : (
              <p>{t('linkKept')}</p>
            )}
            <div className="flex justify-end">
              <Button type="button" variant="outline" onClick={close}>
                {t('close')}
              </Button>
            </div>
          </div>
        ) : (
          <form action={action} className="grid gap-3">
            <input type="hidden" name="id" value={id} />
            <Result state={state} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>
                {t('close')}
              </Button>
              <Button type="submit" disabled={pending}>
                {t('confirmSend')}
              </Button>
            </div>
          </form>
        )
      }
    </Modal>
  )
}

export function RotateLinkDialog({ id, linkBase }: { id: string; linkBase: string }) {
  const t = useTranslations('quotes')
  const [state, action, pending] = useActionState(rotateLinkAction, {})
  return (
    <Modal
      title={t('rotateTitle')}
      description={t('rotateBody')}
      trigger={
        <Button variant="outline">
          <RefreshCw aria-hidden="true" size={16} />
          {t('rotate')}
        </Button>
      }
    >
      {(close) =>
        state.ok && state.token ? (
          <div className="grid gap-3 text-sm">
            <p>{t('newLink')}</p>
            <LinkBox path={`${linkBase}/q/${state.token}`} />
            <div className="flex justify-end">
              <Button type="button" variant="outline" onClick={close}>
                {t('close')}
              </Button>
            </div>
          </div>
        ) : (
          <form action={action} className="grid gap-3">
            <input type="hidden" name="id" value={id} />
            <Result state={state} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close}>
                {t('close')}
              </Button>
              <Button type="submit" disabled={pending}>
                {t('confirmRotate')}
              </Button>
            </div>
          </form>
        )
      }
    </Modal>
  )
}

/** 单按钮动作：出新版本、转为订单 */
export function ActionButton({ id, kind, label }: { id: string; kind: 'revise' | 'convert'; label: string }) {
  const [state, action, pending] = useActionState(kind === 'revise' ? reviseQuoteAction : convertOrderAction, {})
  return (
    <form action={action} className="grid gap-1">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant={kind === 'convert' ? 'default' : 'outline'} disabled={pending}>
        {label}
      </Button>
      <Result state={state} />
    </form>
  )
}

export function DeleteDraftDialog({ id }: { id: string }) {
  const t = useTranslations('quotes')
  const [state, action, pending] = useActionState(deleteDraftAction, {})
  return (
    <Modal
      title={t('deleteTitle')}
      description={t('deleteBody')}
      trigger={
        <Button variant="ghost" className="text-danger hover:text-danger">
          <Trash2 aria-hidden="true" size={16} />
          {t('deleteDraft')}
        </Button>
      }
    >
      {(close) => (
        <form action={action} className="grid gap-3">
          <input type="hidden" name="id" value={id} />
          <Result state={state} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              {t('close')}
            </Button>
            <Button type="submit" disabled={pending} className="border-danger bg-danger hover:bg-danger">
              {t('confirmDelete')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

export function OrderForm({ quoteId, orderId, status }: { quoteId: string; orderId: string; status: string }) {
  const t = useTranslations('quotes')
  const uid = useId()
  const [state, action, pending] = useActionState(orderStatusAction, {})
  const [next, setNext] = useState(status === 'IN_PRODUCTION' ? 'SHIPPED' : 'COMPLETED')
  if (status === 'COMPLETED' || status === 'CANCELLED') return null
  return (
    <form action={action} className="mt-3 grid gap-2">
      <input type="hidden" name="quoteId" value={quoteId} />
      <input type="hidden" name="orderId" value={orderId} />
      <Label htmlFor={`${uid}-s`} className="sr-only">
        {t('order')}
      </Label>
      <Select id={`${uid}-s`} name="status" value={next} onChange={(e) => setNext(e.target.value)}>
        {status === 'IN_PRODUCTION' ? (
          <>
            <option value="SHIPPED">{t('ship')}</option>
            <option value="CANCELLED">{t('cancelOrder')}</option>
          </>
        ) : (
          <option value="COMPLETED">{t('complete')}</option>
        )}
      </Select>
      {next === 'SHIPPED' ? (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <Label htmlFor={`${uid}-c`}>{t('carrier')}</Label>
            <Input id={`${uid}-c`} name="carrier" maxLength={100} autoComplete="off" />
          </div>
          <div>
            <Label htmlFor={`${uid}-t`}>{t('tracking')}</Label>
            <Input id={`${uid}-t`} name="trackingNumber" required pattern="[A-Za-z0-9][A-Za-z0-9 ._/\-]{2,63}" autoComplete="off" />
          </div>
        </div>
      ) : null}
      {next === 'CANCELLED' ? (
        <div>
          <Label htmlFor={`${uid}-r`}>{t('cancelReason')}</Label>
          <Input id={`${uid}-r`} name="cancelReason" required maxLength={1000} />
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <Result state={state} />
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  )
}

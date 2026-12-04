'use client'
// 产品编辑页的客户端表单（Figma D24）：基本信息、上下架与删除、价格、变体、多语言文案。
// 结果用 aria-live 播报；确认类操作走对话框（焦点管理由 Radix Dialog 负责）。
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { type ReactNode, useActionState, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label, Select, Textarea } from '@/components/ui/field'
import {
  addPriceAction,
  addVariantAction,
  deleteProductAction,
  type ProductFormState,
  removePriceAction,
  removeVariantAction,
  saveBasicAction,
  saveCopyAction,
  statusAction,
  updateVariantAction,
} from '../actions'

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CNY', 'AED', 'JPY', 'AUD', 'CAD']

function Result({ state }: { state: ProductFormState }) {
  const t = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{t(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{t('products.saved')}</span>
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

/** 成功后关掉对话框 */
function useCloseOnOk(state: ProductFormState, close: () => void) {
  useEffect(() => {
    if (state.ok) close()
  }, [state, close])
}

export interface BasicValues {
  id: string
  nameZh: string
  modelNo: string | null
  sku: string | null
  slug: string
  categoryId: string | null
  priceDisplay: 'AUTO' | 'INQUIRY'
}

export function BasicForm({ v, categories, canWrite }: { v: BasicValues; categories: { id: string; path: string }[]; canWrite: boolean }) {
  const t = useTranslations('products')
  const uid = useId()
  const [state, action, pending] = useActionState(saveBasicAction, {})
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="id" value={v.id} />
      <fieldset disabled={!canWrite} className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-name`}>{t('nameZh')}</Label>
          <Input id={`${uid}-name`} name="nameZh" required maxLength={200} defaultValue={v.nameZh} autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={`${uid}-model`}>{t('modelNo')}</Label>
          <Input id={`${uid}-model`} name="modelNo" maxLength={100} defaultValue={v.modelNo ?? ''} autoComplete="off" spellCheck={false} />
        </div>
        <div>
          <Label htmlFor={`${uid}-sku`}>{t('sku')}</Label>
          <Input id={`${uid}-sku`} name="sku" maxLength={100} defaultValue={v.sku ?? ''} autoComplete="off" spellCheck={false} />
        </div>
        <div>
          <Label htmlFor={`${uid}-cat`}>{t('category')}</Label>
          <Select id={`${uid}-cat`} name="categoryId" defaultValue={v.categoryId ?? ''}>
            <option value="">{t('noCategory')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.path}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor={`${uid}-pd`}>{t('priceDisplay')}</Label>
          <Select id={`${uid}-pd`} name="priceDisplay" defaultValue={v.priceDisplay}>
            <option value="AUTO">{t('priceDisplayAUTO')}</option>
            <option value="INQUIRY">{t('priceDisplayINQUIRY')}</option>
          </Select>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor={`${uid}-slug`}>{t('slug')}</Label>
          <Input
            id={`${uid}-slug`}
            name="slug"
            required
            maxLength={100}
            pattern="[a-z0-9\-]+"
            defaultValue={v.slug}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-describedby={`${uid}-slug-hint`}
            className="font-mono text-xs"
          />
          <p id={`${uid}-slug-hint`} className="mt-1 text-xs text-ink-subtle">
            {t('slugHint')}
          </p>
        </div>
      </fieldset>
      {canWrite ? (
        <div className="flex items-center justify-between gap-2">
          <Result state={state} />
          <Button type="submit" disabled={pending}>
            {t('save')}
          </Button>
        </div>
      ) : null}
    </form>
  )
}

export function StatusButton({ id, to, label, variant = 'outline' }: { id: string; to: string; label: string; variant?: 'outline' | 'default' }) {
  const [state, action, pending] = useActionState(statusAction, {})
  return (
    <form action={action} className="grid gap-1">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={to} />
      <Button type="submit" variant={variant} disabled={pending} className="w-full">
        {label}
      </Button>
      <Result state={state} />
    </form>
  )
}

export function DeleteProductDialog({ id, name }: { id: string; name: string }) {
  const t = useTranslations('products')
  const [state, action, pending] = useActionState(deleteProductAction, {})
  return (
    <Modal
      title={t('deleteTitle')}
      description={t('deleteBody', { name })}
      trigger={
        <Button type="button" variant="ghost" className="w-full text-danger">
          <Trash2 aria-hidden="true" size={16} />
          {t('delete')}
        </Button>
      }
    >
      {(close) => (
        <form action={action} className="grid gap-3">
          <input type="hidden" name="id" value={id} />
          <Result state={state} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={close}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={pending} className="border-danger bg-danger hover:bg-danger">
              {t('delete')}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}

function PriceForm({
  productId,
  variants,
  internal,
  close,
}: {
  productId: string
  variants: { id: string; modelNo: string }[]
  internal: boolean
  close: () => void
}) {
  const t = useTranslations('products')
  const uid = useId()
  const [state, action, pending] = useActionState(addPriceAction, {})
  const [kind, setKind] = useState('TIER')
  useCloseOnOk(state, close)
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="productId" value={productId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${uid}-kind`}>{t('priceKind')}</Label>
          <Select id={`${uid}-kind`} name="kind" value={kind} onChange={(e) => setKind(e.currentTarget.value)}>
            {(internal ? ['TIER', 'RANGE', 'COST', 'FLOOR'] : ['TIER', 'RANGE']).map((k) => (
              <option key={k} value={k}>
                {t(`priceKinds.${k}`)}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor={`${uid}-cur`}>{t('currency')}</Label>
          <Select id={`${uid}-cur`} name="currency" defaultValue="USD">
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        </div>
        {kind === 'TIER' ? (
          <div>
            <Label htmlFor={`${uid}-moq`}>{t('minQty')}</Label>
            <Input id={`${uid}-moq`} name="minQty" type="number" min={1} step={1} required inputMode="numeric" />
          </div>
        ) : null}
        <div>
          <Label htmlFor={`${uid}-price`}>{kind === 'RANGE' ? t('priceFrom') : t('price')}</Label>
          <Input id={`${uid}-price`} name="price" inputMode="decimal" required autoComplete="off" />
        </div>
        {kind === 'RANGE' ? (
          <div>
            <Label htmlFor={`${uid}-max`}>{t('priceTo')}</Label>
            <Input id={`${uid}-max`} name="priceMax" inputMode="decimal" required autoComplete="off" />
          </div>
        ) : null}
        {variants.length ? (
          <div>
            <Label htmlFor={`${uid}-var`}>{t('variant')}</Label>
            <Select id={`${uid}-var`} name="variantId" defaultValue="">
              <option value="">{t('allVariants')}</option>
              {variants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.modelNo}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
      </div>
      {kind === 'COST' || kind === 'FLOOR' ? <p className="text-xs text-warn">{t('internalHint')}</p> : null}
      <Result state={state} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {t('add')}
        </Button>
      </div>
    </form>
  )
}

export function AddPriceDialog(props: { productId: string; variants: { id: string; modelNo: string }[]; internal: boolean }) {
  const t = useTranslations('products')
  return (
    <Modal
      title={t('addPrice')}
      description={t('addPriceHint')}
      trigger={
        <Button type="button" variant="outline">
          <Plus aria-hidden="true" size={16} />
          {t('addPrice')}
        </Button>
      }
    >
      {(close) => <PriceForm {...props} close={close} />}
    </Modal>
  )
}

export function RemoveButton({ kind, productId, id, label }: { kind: 'price' | 'variant'; productId: string; id: string; label: string }) {
  return (
    <form action={kind === 'price' ? removePriceAction : removeVariantAction}>
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name={kind === 'price' ? 'priceId' : 'variantId'} value={id} />
      <Button type="submit" variant="ghost" size="icon" aria-label={label} className="text-ink-muted hover:text-danger">
        <Trash2 aria-hidden="true" size={16} />
      </Button>
    </form>
  )
}

export interface VariantValues {
  id: string
  modelNo: string
  sku: string | null
  optionValues: Record<string, string>
}

function VariantForm({ productId, v, close }: { productId: string; v?: VariantValues; close: () => void }) {
  const t = useTranslations('products')
  const uid = useId()
  const [state, action, pending] = useActionState(v ? updateVariantAction : addVariantAction, {})
  useCloseOnOk(state, close)
  const options = v
    ? Object.entries(v.optionValues)
        .map(([k, x]) => `${k}=${x}`)
        .join('\n')
    : ''
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="productId" value={productId} />
      {v ? <input type="hidden" name="variantId" value={v.id} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${uid}-model`}>{t('modelNo')}</Label>
          <Input id={`${uid}-model`} name="modelNo" required maxLength={100} defaultValue={v?.modelNo ?? ''} autoComplete="off" spellCheck={false} />
        </div>
        <div>
          <Label htmlFor={`${uid}-sku`}>{t('sku')}</Label>
          <Input id={`${uid}-sku`} name="sku" maxLength={100} defaultValue={v?.sku ?? ''} autoComplete="off" spellCheck={false} />
        </div>
      </div>
      <div>
        <Label htmlFor={`${uid}-opt`}>{t('options')}</Label>
        <Textarea
          id={`${uid}-opt`}
          name="options"
          rows={3}
          defaultValue={options}
          aria-describedby={`${uid}-opt-hint`}
          className="font-mono text-xs"
          spellCheck={false}
        />
        <p id={`${uid}-opt-hint`} className="mt-1 text-xs text-ink-subtle">
          {t('optionsHint')}
        </p>
      </div>
      <Result state={state} />
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>
          {v ? t('save') : t('add')}
        </Button>
      </div>
    </form>
  )
}

export function VariantDialog({ productId, v }: { productId: string; v?: VariantValues }) {
  const t = useTranslations('products')
  return (
    <Modal
      title={v ? t('editVariant') : t('addVariant')}
      trigger={
        v ? (
          <Button type="button" variant="ghost" size="icon" aria-label={`${t('editVariant')} ${v.modelNo}`}>
            <Pencil aria-hidden="true" size={16} />
          </Button>
        ) : (
          <Button type="button" variant="outline">
            <Plus aria-hidden="true" size={16} />
            {t('addVariant')}
          </Button>
        )
      }
    >
      {(close) => <VariantForm productId={productId} v={v} close={close} />}
    </Modal>
  )
}

export interface CopyValues {
  locale: string
  title: string
  description: string | null
  sellingPoints: string[]
  applications: string[]
}

export function CopyForm({ productId, v, canWrite }: { productId: string; v: CopyValues; canWrite: boolean }) {
  const t = useTranslations('products')
  const uid = useId()
  const [state, action, pending] = useActionState(saveCopyAction, {})
  return (
    <form action={action} className="grid gap-3">
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="locale" value={v.locale} />
      <fieldset disabled={!canWrite} className="grid gap-3">
        <div>
          <Label htmlFor={`${uid}-title`}>{t('copyTitle')}</Label>
          <Input id={`${uid}-title`} name="title" required maxLength={200} defaultValue={v.title} lang={v.locale} autoComplete="off" />
        </div>
        <div>
          <Label htmlFor={`${uid}-desc`}>{t('copyDescription')}</Label>
          <Textarea id={`${uid}-desc`} name="description" rows={4} maxLength={10000} defaultValue={v.description ?? ''} lang={v.locale} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${uid}-sp`}>{t('sellingPoints')}</Label>
            <Textarea
              id={`${uid}-sp`}
              name="sellingPoints"
              rows={4}
              defaultValue={v.sellingPoints.join('\n')}
              lang={v.locale}
              aria-describedby={`${uid}-lines`}
            />
          </div>
          <div>
            <Label htmlFor={`${uid}-ap`}>{t('applications')}</Label>
            <Textarea
              id={`${uid}-ap`}
              name="applications"
              rows={4}
              defaultValue={v.applications.join('\n')}
              lang={v.locale}
              aria-describedby={`${uid}-lines`}
            />
          </div>
        </div>
        <p id={`${uid}-lines`} className="text-xs text-ink-subtle">
          {t('onePerLine')}
        </p>
      </fieldset>
      {canWrite ? (
        <div className="flex items-center justify-between gap-2">
          <Result state={state} />
          <Button type="submit" disabled={pending}>
            {t('save')}
          </Button>
        </div>
      ) : null}
    </form>
  )
}

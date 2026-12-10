'use client'
// 新建产品（Figma D09 右上“新建产品”）：名称必填，型号、分类可选；建好后进编辑页。另有“新建分类”。
import { FolderPlus, Plus } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useActionState, useId } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input, Label, Select } from '@/components/ui/field'
import { createCategoryAction, createProductAction, type ProductFormState } from './actions'

type Cat = { id: string; path: string; depth: number }

function Err({ state }: { state: ProductFormState }) {
  const tAll = useTranslations()
  return (
    <p role="status" aria-live="polite" className="min-h-4 text-xs">
      {state.error ? (
        <span className="text-danger">{tAll(`errors.${state.error === 'unknown' ? 'internal' : state.error}`)}</span>
      ) : state.ok ? (
        <span className="text-ok">{tAll('products.saved')}</span>
      ) : null}
    </p>
  )
}

export function NewProductDialog({ categories }: { categories: Cat[] }) {
  const t = useTranslations('products')
  const tAll = useTranslations()
  const uid = useId()
  const [state, action, pending] = useActionState<ProductFormState, FormData>(createProductAction, {})
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <Plus aria-hidden="true" size={16} />
          {t('newProduct')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tAll('common.close')}>
        <DialogTitle>{t('newProduct')}</DialogTitle>
        <DialogDescription className="text-sm text-ink-muted">{t('newProductHint')}</DialogDescription>
        <form action={action} className="grid gap-3">
          <div>
            <Label htmlFor={`${uid}-name`}>{t('nameZh')}</Label>
            <Input id={`${uid}-name`} name="nameZh" required maxLength={200} autoComplete="off" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor={`${uid}-model`}>{t('modelNo')}</Label>
              <Input id={`${uid}-model`} name="modelNo" maxLength={100} autoComplete="off" spellCheck={false} />
            </div>
            <div>
              <Label htmlFor={`${uid}-cat`}>{t('category')}</Label>
              <Select id={`${uid}-cat`} name="categoryId" defaultValue="">
                <option value="">{t('noCategory')}</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.path}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <Err state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {t('create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function NewCategoryDialog({ categories }: { categories: Cat[] }) {
  const t = useTranslations('products')
  const tAll = useTranslations()
  const uid = useId()
  const [state, action, pending] = useActionState<ProductFormState, FormData>(createCategoryAction, {})
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">
          <FolderPlus aria-hidden="true" size={16} />
          <span className="sr-only md:not-sr-only">{t('newCategory')}</span>
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={tAll('common.close')}>
        <DialogTitle>{t('newCategory')}</DialogTitle>
        <DialogDescription className="text-sm text-ink-muted">{t('newCategoryHint')}</DialogDescription>
        <form action={action} className="grid gap-3">
          <div>
            <Label htmlFor={`${uid}-name`}>{t('categoryName')}</Label>
            <Input id={`${uid}-name`} name="nameZh" required maxLength={100} autoComplete="off" />
          </div>
          <div>
            <Label htmlFor={`${uid}-parent`}>{t('parentCategory')}</Label>
            <Select id={`${uid}-parent`} name="parentId" defaultValue="">
              <option value="">{t('topLevel')}</option>
              {categories
                .filter((c) => c.depth < 3)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.path}
                  </option>
                ))}
            </Select>
          </div>
          <Err state={state} />
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {t('create')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

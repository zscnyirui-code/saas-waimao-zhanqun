'use server'
// 产品页面的服务端动作：租户与用户只取会话；入参交给 server/products.ts 校验（价格在这里按币种换算成最小货币单位）。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { parseMoney } from '@/app/customers/shared'
import { getDb } from '@/server/db'
import { UUID_RE } from '@/server/member'
import {
  addPrice,
  addVariant,
  createCategory,
  createProduct,
  deleteProduct,
  removePrice,
  removeVariant,
  saveCopy,
  setProductStatus,
  updateProduct,
  updateVariant,
} from '@/server/products'
import { requireSession } from '@/server/session'

export type ProductFormState = { ok?: boolean; error?: ErrorCode | 'unknown'; field?: string; at?: number }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}
const opt = (fd: FormData, k: string): string | null => str(fd, k) || null
const lines = (fd: FormData, k: string): string[] =>
  str(fd, k)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)

function fail(e: unknown): ProductFormState {
  if (e instanceof AppError) return { error: e.code, at: Date.now() }
  console.error('[products] action failed:', e instanceof Error ? e.message : e)
  return { error: 'unknown', at: Date.now() }
}

async function run(id: string, fn: () => Promise<unknown>): Promise<ProductFormState> {
  try {
    await fn()
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/products')
  // 表单里的产品号只用来刷新缓存，不是 uuid 就不拼路径（安全预审 P2）
  if (UUID_RE.test(id)) revalidatePath(`/products/${id}`)
  return { ok: true, at: Date.now() }
}

/** 选项：每行一个“键=值”，键只能是小写字母、数字、下划线 */
function optionsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    const i = s.indexOf('=')
    if (i <= 0) throw new AppError('invalid_input', 'option must be key=value')
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim()
  }
  return out
}

export async function createProductAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  let id: string
  try {
    id = await createProduct(await getDb(), session, { nameZh: str(fd, 'nameZh'), modelNo: opt(fd, 'modelNo'), categoryId: opt(fd, 'categoryId') })
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/products')
  redirect(`/products/${id}`)
}

export async function createCategoryAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  try {
    await createCategory(await getDb(), session, { nameZh: str(fd, 'nameZh'), parentId: opt(fd, 'parentId') })
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/products')
  return { ok: true, at: Date.now() }
}

export async function saveBasicAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  return run(id, async () =>
    updateProduct(await getDb(), session, id, {
      nameZh: str(fd, 'nameZh'),
      modelNo: opt(fd, 'modelNo'),
      sku: opt(fd, 'sku'),
      slug: str(fd, 'slug'),
      categoryId: opt(fd, 'categoryId'),
      priceDisplay: str(fd, 'priceDisplay') || 'AUTO',
    }),
  )
}

export async function statusAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  const id = str(fd, 'id')
  return run(id, async () => setProductStatus(await getDb(), session, id, str(fd, 'status')))
}

export async function deleteProductAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  try {
    await deleteProduct(await getDb(), session, str(fd, 'id'))
  } catch (e) {
    return fail(e)
  }
  revalidatePath('/products')
  redirect('/products')
}

export async function addVariantAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  const id = str(fd, 'productId')
  return run(id, async () =>
    addVariant(await getDb(), session, id, { modelNo: str(fd, 'modelNo'), sku: opt(fd, 'sku'), optionValues: optionsOf(str(fd, 'options')) }),
  )
}

export async function updateVariantAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  const id = str(fd, 'productId')
  return run(id, async () =>
    updateVariant(await getDb(), session, str(fd, 'variantId'), {
      modelNo: str(fd, 'modelNo'),
      sku: opt(fd, 'sku'),
      optionValues: optionsOf(str(fd, 'options')),
    }),
  )
}

export async function removeVariantAction(fd: FormData): Promise<void> {
  const session = await requireSession()
  await run(str(fd, 'productId'), async () => removeVariant(await getDb(), session, str(fd, 'variantId')))
}

export async function addPriceAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  const id = str(fd, 'productId')
  const kind = str(fd, 'kind')
  const currency = str(fd, 'currency').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) return { error: 'invalid_input', field: 'currency', at: Date.now() }
  const priceMinor = parseMoney(str(fd, 'price'), currency)
  if (priceMinor === null) return { error: 'invalid_input', field: 'price', at: Date.now() }
  let priceMaxMinor: number | null = null
  if (kind === 'RANGE') {
    priceMaxMinor = parseMoney(str(fd, 'priceMax'), currency)
    if (priceMaxMinor === null) return { error: 'invalid_input', field: 'priceMax', at: Date.now() }
  }
  const minQtyText = str(fd, 'minQty')
  const minQty = kind === 'TIER' ? Number(minQtyText) : null
  return run(id, async () => addPrice(await getDb(), session, id, { kind, currency, priceMinor, priceMaxMinor, minQty, variantId: opt(fd, 'variantId') }))
}

export async function removePriceAction(fd: FormData): Promise<void> {
  const session = await requireSession()
  await run(str(fd, 'productId'), async () => removePrice(await getDb(), session, str(fd, 'priceId')))
}

export async function saveCopyAction(_prev: ProductFormState, fd: FormData): Promise<ProductFormState> {
  const session = await requireSession()
  const id = str(fd, 'productId')
  return run(id, async () =>
    saveCopy(await getDb(), session, id, str(fd, 'locale'), {
      title: str(fd, 'title'),
      description: opt(fd, 'description'),
      sellingPoints: lines(fd, 'sellingPoints'),
      applications: lines(fd, 'applications'),
    }),
  )
}

'use server'
// 素材库的服务端动作：租户与用户只取会话；入参交给 server/assets.ts 校验。
import { AppError, type ErrorCode } from '@platform/core'
import { revalidatePath } from 'next/cache'
import { attachToProduct, confirmRights, confirmSubtitle, deleteAsset, detachFromProduct, setAssetOrigin, updateAsset } from '@/server/assets'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'

export type AssetFormState = { ok?: boolean; error?: ErrorCode | 'unknown'; at?: number }

const str = (fd: FormData, k: string): string => {
  const v = fd.get(k)
  return typeof v === 'string' ? v.trim() : ''
}
const opt = (fd: FormData, k: string): string | null => str(fd, k) || null

function fail(e: unknown): AssetFormState {
  if (e instanceof AppError) return { error: e.code, at: Date.now() }
  console.error('[assets] action failed:', e instanceof Error ? e.message : e)
  return { error: 'unknown', at: Date.now() }
}

function done(): AssetFormState {
  revalidatePath('/assets')
  return { ok: true, at: Date.now() }
}

async function run(fn: (db: Awaited<ReturnType<typeof getDb>>, session: { tenantId: string; userId: string }) => Promise<unknown>): Promise<AssetFormState> {
  const session = await requireSession()
  try {
    await fn(await getDb(), session)
  } catch (e) {
    return fail(e)
  }
  return done()
}

/** 标签（逗号或换行分隔）、工厂图库分组、权利说明、焦点 */
export async function updateAssetAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) => {
    const fx = str(fd, 'focalX')
    const fy = str(fd, 'focalY')
    return updateAsset(db, s, str(fd, 'id'), {
      tags: str(fd, 'tags')
        .split(/[,，\n]/)
        .map((x) => x.trim())
        .filter(Boolean),
      galleryGroup: opt(fd, 'galleryGroup'),
      rightsNote: opt(fd, 'rightsNote'),
      // 只填一个坐标按非法处理（Number('') 是 0，会被悄悄写成 0）
      focal: fx === '' && fy === '' ? null : { x: fx === '' ? Number.NaN : Number(fx), y: fy === '' ? Number.NaN : Number(fy) },
    })
  })
}

/** 一个语言的替代文本；留空就删除该语言 */
export async function altTextAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) => updateAsset(db, s, str(fd, 'id'), { altText: { [str(fd, 'locale')]: opt(fd, 'text') } }))
}

export async function setOriginAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) => setAssetOrigin(db, s, str(fd, 'id'), { origin: str(fd, 'origin'), aiModel: opt(fd, 'aiModel') }))
}

export async function confirmRightsAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) =>
    confirmRights(db, s, str(fd, 'id'), {
      kind: str(fd, 'kind'),
      licensor: opt(fd, 'licensor'),
      licenseRef: opt(fd, 'licenseRef'),
      scope: opt(fd, 'scope'),
      validUntil: opt(fd, 'validUntil'),
      note: opt(fd, 'note'),
    }),
  )
}

export async function attachAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) => attachToProduct(db, s, str(fd, 'id'), { productId: str(fd, 'productId'), role: str(fd, 'role'), variantId: opt(fd, 'variantId') }))
}

export async function detachAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) => detachFromProduct(db, s, str(fd, 'id'), str(fd, 'productId')))
}

export async function confirmSubtitleAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) => confirmSubtitle(db, s, str(fd, 'renditionId')))
}

export async function deleteAssetAction(_prev: AssetFormState, fd: FormData): Promise<AssetFormState> {
  return run((db, s) => deleteAsset(db, s, str(fd, 'id')))
}

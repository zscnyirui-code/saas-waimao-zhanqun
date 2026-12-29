// The words for the workspace's storage limit (A5-15), shared by the server pages and the upload forms.

export type StorageFull = { readonly usedBytes: string; readonly limitBytes: string }

/** Binary units, as the 10 GB default is counted; two decimals at most, never rounded up. */
export function formatStorage(value: string | bigint): string {
  const bytes = BigInt(value)
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let step = 0
  while (step < units.length - 1 && bytes >= 1024n ** BigInt(step + 1)) step++
  const hundredths = (bytes * 100n) / 1024n ** BigInt(step)
  return `${Number(hundredths) / 100} ${units[step]}`
}

export function storageFullText(locale: string, full: StorageFull): string {
  const used = formatStorage(full.usedBytes)
  const limit = formatStorage(full.limitBytes)
  return locale === 'en'
    ? `Storage is full: ${used} of ${limit} used. Nothing was stored. Delete files you no longer need under Assets > Original files, or ask support for more space.`
    : `存储空间不足：已用 ${used}，上限 ${limit}。本次未保存任何内容。请到“素材库 > 原始资料”删除不再需要的文件，或联系客服增加空间。`
}

const isBytes = (value: unknown): value is string => typeof value === 'string' && /^\d{1,19}$/.test(value)

/** The figures from a refused upload's response body (or from address parameters); null for anything else. */
export function storageFullFrom(body: unknown): StorageFull | null {
  const { reason, usedBytes, limitBytes } = (body ?? {}) as Record<string, unknown>
  return reason === 'storage_full' && isBytes(usedBytes) && isBytes(limitBytes) ? { usedBytes, limitBytes } : null
}

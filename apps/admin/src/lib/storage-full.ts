// The words for the workspace's storage limit (A5-15), shared by the server pages and the upload forms.

export type StorageFull = {
  readonly usedBytes: string
  readonly limitBytes: string
  /** the file itself was kept as a source file; only the library copy was refused */
  readonly keptAsSource?: boolean
}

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
  if (locale === 'en') {
    const what = full.keptAsSource
      ? 'The photo is in your source list, but no library copy was made, so it cannot be used on the website yet.'
      : 'Nothing was stored.'
    return `Storage is full: ${used} of ${limit} used. ${what} You can delete unused files under Assets > Original files (logos and fonts cannot be deleted there), or ask support for more space.`
  }
  const what = full.keptAsSource ? '照片已在资料列表中，但没有生成素材库副本，暂时不能用在网站上。' : '本次未保存任何内容。'
  return `存储空间不足：已用 ${used}，上限 ${limit}。${what}可到“素材库 > 原件管理”删除不再使用的原件（标志和字体不能在那里删除），或联系客服增加空间。`
}

const isBytes = (value: unknown): value is string => typeof value === 'string' && /^\d{1,19}$/.test(value)

/** The figures from a refused upload's response body (or from address parameters); null for anything else. */
export function storageFullFrom(body: unknown): StorageFull | null {
  const { reason, usedBytes, limitBytes } = (body ?? {}) as Record<string, unknown>
  return reason === 'storage_full' && isBytes(usedBytes) && isBytes(limitBytes) ? { usedBytes, limitBytes } : null
}

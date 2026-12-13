import { ERROR_CODES, isAppError } from '@platform/core'
import { getMerchantAssetStorageUsage } from '@platform/db-repositories/merchant-asset-storage-usage'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }

function failure(code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable') {
  return Response.json({ error: code }, { status: ERROR_CODES[code], headers })
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')

    // 逻辑字节汇总可能超过 bigint；保留数据库给出的十进制字符串，不在这里换算或计费。
    const { assetBytes, renditionBytes, totalBytes } = await getMerchantAssetStorageUsage(await getDb(), session)
    return Response.json({ assetBytes, renditionBytes, totalBytes }, { headers })
  } catch (error) {
    if (isAppError(error) && (error.code === 'unauthenticated' || error.code === 'forbidden' || error.code === 'invalid_input')) return failure(error.code)
    return failure('external_unavailable')
  }
}

// GET：价目表与已登记模型；POST：新建草稿、增删价目、按生效时间发布。
import { handleOpsWrite } from '@/server/ops-finance-write'
import { readPriceLists, writePriceList } from '@/server/ops-price-lists'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return readPriceLists()
}

export async function POST(request: Request): Promise<Response> {
  return handleOpsWrite(request, '运营台价目表维护', writePriceList)
}

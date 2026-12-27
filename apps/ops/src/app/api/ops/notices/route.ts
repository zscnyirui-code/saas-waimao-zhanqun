// 运营台 /notices 同源公告接口别名：直接复用 /api/ops/announcements 的 GET 与 POST。
export const dynamic = 'force-dynamic'
export { GET, POST } from '@/app/api/ops/announcements/route'

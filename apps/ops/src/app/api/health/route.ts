// 健康检查：进程活着即可。运营台骨架还不连数据库，不带任何业务数据，不需要登录。
export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  return Response.json({ ok: true, app: 'ops' }, { headers: { 'cache-control': 'no-store' } })
}

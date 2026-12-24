import { GET as stored } from '@/app/api/automation/pause/route'

export const dynamic = 'force-dynamic'

/** The stored switches; a member who may not change them is shown the page as a viewer. */
export async function GET(): Promise<Response> {
  const response = await stored()
  if (!response.ok) return response
  const snapshot = (await response.json()) as { canManage: boolean; role: string }
  return Response.json({ ...snapshot, role: snapshot.canManage ? snapshot.role : 'viewer' }, { headers: response.headers })
}

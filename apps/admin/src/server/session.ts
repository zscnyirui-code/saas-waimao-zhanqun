// 页面与服务端动作读取当前会话。没登录的请求在需要登录的页面上被送去 /login。
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { readSession, SESSION_COOKIE } from './auth'

export type AdminSession = { tenantId: string; userId: string; country?: string | null }

export async function currentSession(): Promise<AdminSession | null> {
  const store = await cookies()
  return readSession(store.get(SESSION_COOKIE)?.value)
}

export async function requireSession(): Promise<AdminSession> {
  const session = await currentSession()
  if (!session) redirect('/login')
  return session
}

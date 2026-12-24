import { NextResponse } from 'next/server'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

// Passkey registration, verification and storage do not exist yet; 501 keeps both settings pages from offering them.
export async function GET(): Promise<Response> {
  if (!(await currentSession())) return NextResponse.json({ code: 'unauthenticated' }, { status: 401 })
  return NextResponse.json({ code: 'not_implemented' }, { status: 501 })
}

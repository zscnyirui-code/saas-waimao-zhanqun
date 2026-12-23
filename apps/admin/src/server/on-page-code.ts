import { ACCESS_GATE_COOKIE, accessGateToken } from '@platform/access-gate'
import { cookies } from 'next/headers'
import { isLocalProfile } from './profile'

/**
 * Whether this visitor may see one-time codes on the page instead of receiving them by email.
 * The test server runs the local profile but is reachable by anyone, so there only a visitor who has
 * entered the shared team password at /__access may. Without a shared password this is a developer machine.
 */
export async function mayShowCodeOnPage(): Promise<boolean> {
  if (!isLocalProfile()) return false
  const password = process.env.ACCESS_GATE_PASSWORD?.trim()
  if (!password) return true
  return (await cookies()).get(ACCESS_GATE_COOKIE)?.value === (await accessGateToken(password))
}

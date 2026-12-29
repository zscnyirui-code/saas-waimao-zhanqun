// The admin's address as configured, for links that leave in a mail. The request is never asked: its Host and
// X-Forwarded-Host are whatever the sender wrote.

/** '' without a public address, and then a mail has no link: a local address is of no use to whoever reads it. */
export function configuredAdminOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const domain = env.ADMIN_CONTROL_PLANE_DOMAIN?.trim().replace(/^https?:\/\//i, '')
  const configured = env.ADMIN_PUBLIC_ORIGIN?.trim() || env.APP_BASE_URL?.trim() || (domain ? `https://${domain}` : '')
  const origin = /^https?:\/\/[^\s/]+/i.exec(configured)?.[0] ?? ''
  return /^https?:\/\/(localhost|[^/:]*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\])(:|$)/i.test(origin) ? '' : origin
}

// The language an API caller reads fact values in. A request that states no preference gets the neutral English form.
import { negotiateAdminLocale } from '@platform/i18n'

export function requestFactLocale(request: Request): string {
  const cookie = /(?:^|;\s*)locale=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
  const accept = request.headers.get('accept-language')
  return cookie || accept ? negotiateAdminLocale(cookie, accept) : 'en'
}

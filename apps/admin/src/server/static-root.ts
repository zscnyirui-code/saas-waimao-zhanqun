// Where the published sites are on disk. The timers run without the admin's environment, so the path is the one
// infra/deploy/run-admin.mjs sets when nothing else is given.

import path from 'node:path'

export const storefrontStaticRoot = (): string => path.resolve((process.env.STOREFRONT_STATIC_ROOT || '/srv/waimao/storefront-static').trim())

// The runner and the admin app run on the same server and both already hold session_secret; the token that lets the
// runner call the internal route is derived from it, so no new secret has to be configured.
import { createHmac } from 'node:crypto'

export const RUNNER_TOKEN_HEADER = 'x-runner-token'

export function scheduledPublishRunnerToken(sessionSecret: string): string {
  return createHmac('sha256', sessionSecret).update('c6:scheduled-publish-runner:v1').digest('base64url')
}

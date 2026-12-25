// deploy.sh: next build clears .next before it writes the new one, so a failed build must put the previous output back.
// pnpm and id are local stand-ins in a throwaway copy; nothing on this machine is changed.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../..')
const box = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-keep-'))
const write = (name: string, body: string, mode = 0o600) => {
  fs.mkdirSync(path.dirname(path.join(box, name)), { recursive: true })
  fs.writeFileSync(path.join(box, name), body, { mode })
}

describe('a failed deploy', () => {
  afterAll(() => fs.rmSync(box, { recursive: true, force: true }))

  it('leaves every app with the build it was serving', () => {
    write('infra/deploy/deploy.sh', fs.readFileSync(path.join(ROOT, 'infra/deploy/deploy.sh'), 'utf8'))
    write('pnpm-workspace.yaml', '')
    write('package.json', '{"packageManager":"pnpm@1.0.0"}')
    write('tools/dev/setup.sh', '')
    write('.tools/pg/bin/postgres', '', 0o700)
    for (const app of ['admin', 'www', 'ops']) write(`apps/${app}/.next/BUILD_ID`, `old-${app}`)
    write('apps/admin/.next/cache/big', 'x')
    write('bin/id', '#!/bin/sh\necho 1000\n', 0o700)
    // admin builds, www clears its output and fails
    write(
      'bin/pnpm',
      `#!/bin/sh
[ "$1" = -v ] && { echo 1.0.0; exit 0; }
app=\${2#@platform/}
rm -rf "apps/$app/.next"; mkdir -p "apps/$app/.next"
[ "$app" = admin ] || exit 1
echo new > apps/admin/.next/BUILD_ID
`,
      0o700,
    )

    const run = spawnSync('bash', ['infra/deploy/deploy.sh', 'a'.repeat(40)], {
      cwd: box,
      env: { NODE_ENV: 'test', HOME: box, PATH: `${box}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin` },
      encoding: 'utf8',
    })

    expect(run.status, run.stderr).not.toBe(0)
    for (const app of ['admin', 'www', 'ops']) {
      expect(fs.readFileSync(path.join(box, `apps/${app}/.next/BUILD_ID`), 'utf8')).toBe(`old-${app}`)
      expect(fs.existsSync(path.join(box, `apps/${app}/.next.previous`))).toBe(false)
    }
  })
})

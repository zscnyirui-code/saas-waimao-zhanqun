// deploy.sh: the running apps read .next while next build clears its output, so the new build goes beside it and is
// swapped in only after the migrations. pnpm, curl, sudo and id are local stand-ins in a throwaway copy.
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

const run = () =>
  spawnSync('bash', ['infra/deploy/deploy.sh', 'a'.repeat(40)], {
    cwd: box,
    env: { NODE_ENV: 'test', HOME: box, PATH: `${box}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin` },
    encoding: 'utf8',
  })
const read = (name: string) => fs.readFileSync(path.join(box, name), 'utf8').trim()
const exists = (name: string) => fs.existsSync(path.join(box, name))

// the layout already on the server: plain .next directories
const server = (failingApp: string) => {
  fs.rmSync(box, { recursive: true, force: true })
  write('infra/deploy/deploy.sh', fs.readFileSync(path.join(ROOT, 'infra/deploy/deploy.sh'), 'utf8'))
  write('pnpm-workspace.yaml', '')
  write('package.json', '{"packageManager":"pnpm@1.0.0"}')
  write('tools/dev/setup.sh', '')
  write('.tools/pg/bin/postgres', '', 0o700)
  for (const app of ['admin', 'www', 'ops']) {
    write(`apps/${app}/.next/BUILD_ID`, `old-${app}`)
    write(`apps/${app}/.next/cache/kept`, app)
  }
  write('bin/id', '#!/bin/sh\necho 1000\n', 0o700)
  // at the application restart, note what the swap has left behind: deleting a build takes long enough for the old
  // process to answer errors, so nothing may be deleted before it
  write('bin/sudo', '#!/bin/sh\ncase "$*" in *waimao-admin*) ls -d apps/*/.next* >at-restart;; esac\n', 0o700)
  write('bin/sleep', '#!/bin/sh\n', 0o700)
  // the database service is ready; every application health check fails, so the run ends after the swap
  const stack = '{"services":[{"name":"postgres","status":"running"},{"name":"migrate","status":"done","detail":"没有待应用的迁移，最新 0001_a.sql"}]}'
  write('bin/curl', `#!/bin/sh\ncase "$*" in *:4000/*) echo '${stack}';; *) exit 7;; esac\n`, 0o700)
  // like next build: clear the output directory first; note what the running apps could still read at that moment
  write(
    'bin/pnpm',
    `#!/bin/sh
[ "$1" = -v ] && { echo 1.0.0; exit 0; }
app=\${2#@platform/}
out="apps/$app/\${NEXT_DIST_DIR:-.next}"
[ ! -f "$out/cache/kept" ] || echo "$app" >>built-with-cache
find "$out" -mindepth 1 -maxdepth 1 ! -name cache -exec rm -rf {} + 2>/dev/null; mkdir -p "$out"
cat "apps/$app/.next/BUILD_ID" >>served-during-build 2>/dev/null || echo "missing-$app" >>served-during-build
echo >>served-during-build
[ "$app" = "${failingApp}" ] && exit 1
echo "new-$app" >"$out/BUILD_ID"
`,
    0o700,
  )
}

describe('a deploy beside the running build', () => {
  afterAll(() => fs.rmSync(box, { recursive: true, force: true }))

  it('a failed build leaves every app with the build it was serving, during and after', () => {
    server('www')
    const result = run()
    expect(result.status, result.stderr).not.toBe(0)
    expect(result.stdout.trim()).toBe('部署停在：build-www')
    expect(read('served-during-build').split(/\n+/)).toEqual(['old-admin', 'old-www'])
    for (const app of ['admin', 'www', 'ops']) {
      expect(read(`apps/${app}/.next/BUILD_ID`)).toBe(`old-${app}`)
      expect(exists(`apps/${app}/.next.build`)).toBe(false)
    }
  })

  it('too little disk space: refuses before anything is touched', () => {
    server('none')
    write('bin/df', '#!/bin/sh\necho h; echo "d 100 99 2000000 99% /"\n', 0o700)
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('磁盘空间不够')
    expect(result.stdout.trim()).toBe('部署停在：disk')
    expect(exists('served-during-build')).toBe(false)
    for (const app of ['admin', 'www', 'ops']) expect(fs.readdirSync(path.join(box, 'apps', app, '.next')).sort()).toEqual(['BUILD_ID', 'cache'])
  })

  it('counts the 1.5 GB of a scanner that is not installed yet', () => {
    server('none')
    // 3 000 000 KB free: enough for the builds (2 GB), not for the builds and the first ClamAV install
    write('bin/df', '#!/bin/sh\necho h; echo "d 100 99 3000000 99% /"\n', 0o700)
    write('infra/deploy/install-clamav.sh', 'VERSION=1.0.0\n')
    expect(run().stderr).toContain('磁盘空间不够')
    write('.tools/clamav/1.0.0/usr/local/sbin/clamd', '', 0o700)
    expect(run().stderr).not.toContain('磁盘空间不够')
  })

  it('after the migrations the new builds replace the old ones and nothing else is left on disk', () => {
    server('none')
    const result = run()
    expect(result.status, result.stderr).not.toBe(0)
    expect(result.stdout.trim()).toBe('部署停在：admin-health')
    expect(read('served-during-build').split(/\n+/)).toEqual(['old-admin', 'old-www', 'old-ops'])
    expect(read('built-with-cache').split(/\n+/)).toEqual(['admin', 'www', 'ops'])
    for (const app of ['admin', 'www', 'ops']) {
      expect(read('at-restart').split('\n')).toContain(`apps/${app}/.next.old`)
      expect(read(`apps/${app}/.next/BUILD_ID`)).toBe(`new-${app}`)
      expect(fs.readdirSync(path.join(box, 'apps', app))).toEqual(['.next'])
      expect(read(`apps/${app}/.next/cache/kept`)).toBe(app)
    }
  })
})

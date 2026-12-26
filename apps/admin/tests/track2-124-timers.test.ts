// #124: the deploy installs the weekly report and analytics rollup timers as the deploy user, without root.
// systemctl and loginctl are local stand-ins; nothing on this machine is changed.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../..')
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'timers-'))
const bin = path.join(home, 'bin')
const units = path.join(home, '.config/systemd/user')

function install(linger: 'yes' | 'no') {
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\necho "$*" >>"$HOME/calls"\n', { mode: 0o700 })
  fs.writeFileSync(path.join(bin, 'loginctl'), `#!/bin/sh\necho ${linger}\n`, { mode: 0o700 })
  return spawnSync('bash', [path.join(ROOT, 'infra/deploy/install-timers.sh')], {
    env: { NODE_ENV: 'test', HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    encoding: 'utf8',
  })
}

describe('#124 scheduled jobs', () => {
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

  it('fails loudly when the deploy user cannot keep timers running', () => {
    expect(install('no').status).toBe(1)
    expect(fs.existsSync(units)).toBe(false)
  })

  it('installs both timers, can run again, and points them at scripts that exist', () => {
    expect(install('yes').status).toBe(0)
    expect(install('yes').status).toBe(0)
    expect(fs.readdirSync(units).sort()).toEqual([
      'waimao-analytics-rollup.service',
      'waimao-analytics-rollup.timer',
      'waimao-scheduled-publish.service',
      'waimao-scheduled-publish.timer',
      'waimao-weekly-report.service',
      'waimao-weekly-report.timer',
    ])
    for (const name of ['analytics-rollup', 'scheduled-publish', 'weekly-report']) {
      const unit = fs.readFileSync(path.join(units, `waimao-${name}.service`), 'utf8')
      expect(unit).toContain(`WorkingDirectory=${ROOT}\n`)
      expect(unit).not.toContain('@ROOT@')
      expect(fs.existsSync(path.join(ROOT, /ExecStart=\/usr\/bin\/env node (\S+)/.exec(unit)?.[1] ?? 'missing'))).toBe(true)
    }
    expect(fs.readFileSync(path.join(home, 'calls'), 'utf8')).toContain('--user enable waimao-weekly-report.timer waimao-analytics-rollup.timer')
    expect(fs.readFileSync(path.join(home, 'calls'), 'utf8')).toContain(
      '--user enable waimao-weekly-report.timer waimao-analytics-rollup.timer waimao-scheduled-publish.timer\n',
    )
    expect(fs.readFileSync(path.join(home, 'calls'), 'utf8')).toContain(
      '--user restart waimao-weekly-report.timer waimao-analytics-rollup.timer waimao-scheduled-publish.timer\n',
    )
    expect(fs.readFileSync(path.join(ROOT, 'infra/deploy/deploy.sh'), 'utf8')).toContain('bash "$ROOT/infra/deploy/install-timers.sh"')
  })
})

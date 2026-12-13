// Git credential protocol: this response is read by Git over a child-process pipe.
// Never persist the short-lived workflow credential or log a derived header.
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const scoped = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REPOSITORY === 'zscnyirui-code/saas-waimao-zhanqun'
if (scoped && args.length === 1 && args[0] === 'get') {
  const input = readFileSync(0, 'utf8')
  const values = new Map(input.trimEnd().split('\n').map((line) => line.split(/=(.*)/s).slice(0, 2)))
  const actor = 'x-access-token'
  const value = process.env.GH_TOKEN
  if (
    values.get('protocol') === 'https' && values.get('host') === 'github.com' &&
    values.get('path') === 'zscnyirui-code/saas-waimao-zhanqun.git' &&
    (values.get('username') === undefined || values.get('username') === actor) &&
    typeof value === 'string' && value.length > 0 && !/[\0\r\n]/.test(value)
  ) {
    const fields = { username: actor, password: value }
    for (const [key, field] of Object.entries(fields)) process.stdout.write([key, field].join('=') + '\n')
  }
}
// The store and erase operations are intentionally ignored.

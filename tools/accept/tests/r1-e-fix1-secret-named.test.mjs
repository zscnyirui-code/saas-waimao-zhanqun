// tools/accept/tests/r1-e-fix1-secret-named.test.mjs
//
// 第一轮复核（E 组修复后）对密钥扫描的补充测试：总控决定 2(2) “名字明确的口令、密钥赋值即使熵低也命中，只放过明显的占位值”。
// 复核指出实现另外放过了六类值（短于 6 个字符、xxx_password 形式、值就是 password 一类字样、带空白或非 ASCII、
// 以 ! { $ % 开头或带括号、同一字符连写 5 次以上），常见的弱口令照样能过门禁。这里覆盖收紧后的规则：
//   - 普通路径里这些值都要报出；
//   - 保留的放宽（占位、引用、类型名、说明文字、不带引号时的结构写法）各有不命中，也各有“差一点就不算”的命中；
//   - 测试路径里的放宽只在测试路径生效。
// 回归测试 r1-e-accept-tools.test.mjs 按 sha256 冻结，补充的测试写在这里。
// 约定同那个文件：所有“像口令”的赋值都在运行时拼出来（键名拆开写），免得真实项目的密钥扫描把这个文件自己报出来。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scanText } from '../secret-scan.mjs'

const j = (...parts) => parts.join('')
/** 名字明确的键名（拆开写） */
const PW = j('pass', 'word')
const PWU = PW.toUpperCase()
const SEC = j('sec', 'ret')
const TOK = j('tok', 'en')
/** 高熵的假口令（拆开写） */
const STRONG = j('Tr0ub4dor', '-3xQz9', '-Lm2Vb')

const CONFIG = 'deploy/settings.yml'
const TEST_FILE = 'packages/db/tests/login.test.ts'

function assertHit(line, file, what = line) {
  const found = scanText(line, file)
  assert.ok(found.length === 1 && found[0].rule === 'assigned-secret', `${what}：应当由 assigned-secret 报出（${file}），实际 ${JSON.stringify(found)}`)
}
function assertClean(line, file, what = line) {
  assert.deepEqual(scanText(line, file), [], `${what}：不应报出（${file}）`)
}

test('复核 1：短口令不论几个字符都报（取消长度下限）', () => {
  for (const line of [
    j('DB_', PWU, '=admin'),
    j(PW, ': "root"'),
    j('SMTP_', 'PASS', '=12345'),
    j(PWU, '=1'),
    j('ADMIN_', TOK.toUpperCase(), '=abc'),
  ]) {
    assertHit(line, CONFIG)
  }
  assertHit(j('const ', PW, " = 'admin'"), 'src/app.ts', '源代码里引号中的短口令')
})

test('复核 1：xxx_password 形式的值、值就是 password 一类字样的，普通路径照报', () => {
  for (const v of [j('dev_', PW), 'admin_pass', j('app-', SEC), j('PG_EDGE_', PWU)]) {
    assertHit(j('      POSTGRES_', PWU, ': ', v), 'docker-compose.yml', `POSTGRES_PASSWORD: ${v}`)
  }
  for (const v of [PW, SEC, TOK, 'Password']) assertHit(j(PW, ': "', v, '"'), CONFIG, `值为 ${v}`)
})

test('复核 1：带引号的值有空白或中文照样报；只有中文、没有 ASCII 字母数字的算说明文字', () => {
  assertHit(j(PW, ': "P@ss w0rd 2024"'), CONFIG, '带空白的口令')
  assertHit(j(PW, ": 'correct horse battery staple'"), CONFIG, '带空白的口令短语')
  assertHit(j(PW, ': "密码Abc12345"'), CONFIG, '中文夹字母数字的口令')
  assertHit(j('{ ', PW, ": '口令 2024' }"), 'src/app.ts', '中文夹数字的口令')
  // 说明文字：不报
  assertClean(j('- 连接串里的口令只换口令，`', PW, '=口令` 只换值。'), 'docs/notes.md', '文档里的说明')
  assertClean(j('{ ', TOK, ": '令牌' }"), 'src/labels.ts', '界面文案')
  assertClean(j(PW, ': 请输入口令'), CONFIG, '不带引号的中文说明')
})

test('复核 1：以 ! $ % 开头、带括号的带引号的值是字面量，照样报', () => {
  assertHit(j(PW, ': "!QAZ2wsx"'), CONFIG)
  assertHit(j('{"', PW, '": "!QAZ2wsx"}'), 'src/config.json')
  assertHit(j('{"', PW, '": "$ecret2024"}'), 'src/config.json')
  assertHit(j(PW, ': "$ecret2024"'), CONFIG, 'YAML 里带引号的 $小写')
  assertHit(j(PW, ': "%Secret123"'), CONFIG)
  assertHit(j(PW, ': "abc(123)Z"'), CONFIG)
  assertHit(j(PW, ': "{noop}Hunter2"'), CONFIG, '带引号的 { 开头')
  assertHit(j(PW, ': "Pass.Word1"'), CONFIG, '大写开头、带点的口令')
  // 不带引号、后面没有参数的 ! 不是 YAML 标签
  assertHit(j(PW, ': !QAZ2wsx'), CONFIG, '不带引号、没有参数的 !')
  // # 前面没有空白时不是注释
  assertHit(j(PWU, '=#Hunter2'), 'scripts/deploy.conf', '紧跟在 = 后面的 #')
})

test('复核 1：同一字符连写 5 次以上的口令普通路径照报，只在测试路径里算占位', () => {
  assertHit(j(PW, ': "aaaaaa1Z"'), CONFIG)
  assertHit(j(PWU, '=000000'), CONFIG)
  assertClean(j(PW, ": 'aaaaaa1Z'"), TEST_FILE)
})

test('保留的放宽：明显的占位值、类型名不报', () => {
  for (const line of [
    j(PWU, '='),
    j(PW, ': ""'),
    j(PWU, '=changeme'),
    j(PW, ': xxx'),
    j(PW, ': "****"'),
    j(PW, ': ...'),
    j(PW, ': <db-', PW, '>'),
    j(PW, ': your-', PW),
    j(TOK, ': example-', TOK),
    j(PW, ': null'),
    j(PW, ': string'),
  ]) {
    assertClean(line, CONFIG)
  }
  assertClean(j('{"', PW, '": "string"}'), 'docs/openapi.json', '接口文档的示例值')
})

test('保留的放宽：引用不报（${…}、$(…)、{{…}}、$大写、%NAME%、%(name)s、小写开头的带点路径、不带引号的 $小写）', () => {
  for (const line of [
    j(PW, ': "${DB_PASSWORD}"'),
    j(PW, ': "${{ secrets.DB }}"'),
    j(PW, ': "$(cat /run/secrets/db)"'),
    j(PW, ': "{{ vault_db_', PW, ' }}"'),
    j(PW, ': "$DB_PASSWORD"'),
    j(PWU, '=$PGPASSWORD'),
    j(PW, ': $db_pass'),
    j(PW, ': "%DB_PASSWORD%"'),
    j(PW, ': "%(', PW, ')s"'),
    j(PW, ': "', SEC, 's.pg_owner_', PW, '"'),
    j(PW, ': config.db.', PW),
    j(PW, ': Config.Db.', PW),
  ]) {
    assertClean(line, CONFIG)
  }
  assertClean(j('{"', PW, '": "$DB_PASSWORD"}'), 'deploy/app.json', 'JSON 里的 $大写环境变量名')
})

test('保留的放宽：不带引号时的结构写法不报（注释、路径、对象、函数调用、YAML 布尔值、块标量、别名、带参数的标签）', () => {
  for (const line of [
    j(PW, ': # 部署时由运维填写'),
    j(PWU, '= # 留空'),
    j(TOK, ': /run/secrets/', TOK),
    j(SEC, ': {from_secret: db}'),
    j(TOK, ': [a, b]'),
    j(PW, ': generate(32)'),
    j('ask_', 'pass', ': yes'),
    j(PW, ': ~'),
    j(PW, ': |'),
    j(PW, ': >-'),
    j(PW, ': *db_', PW),
    j(PW, ': !vault |'),
    j(PW, ': !secret db_', PW),
  ]) {
    assertClean(line, CONFIG)
  }
  assertClean(j('const ', PW, ' = admin'), 'src/app.ts', '源代码里不带引号的是变量')
})

test('键名是“现成的密钥对象”的（existingSecret、from_secret）值是名字，不算名字明确的口令赋值；值很乱时仍按高熵规则报', () => {
  assertClean(j('  existing', 'Secret: my-db-', SEC), 'charts/values.yaml', 'Helm 的 existingSecret')
  assertClean(j('      from_', SEC, ': db_', PW), '.drone.yml', 'Drone CI 的 from_secret')
  assertHit(j('  existing', 'Secret', ': "', STRONG, '"'), 'charts/values.yaml', '高熵的值照样报')
  // 只排除 existing、from 这两个修饰词；其余照常是名字明确的键
  assertHit(j('  admin', 'Secret: app-', SEC), 'charts/values.yaml', 'adminSecret')
})

test('测试路径里的放宽只在测试路径生效：短值、密钥名字、口令字样、带中文标记词的假值', () => {
  const lines = [
    j('{ PG_APP_', PWU, ": 'p0', PG_EDGE_", PWU, ": 'p1' }"),
    j('{ role: ', "'app_login_edge', ", SEC, ": 'pg_edge_", PW, "' }"),
    j('{ ', PW, ": '", PW, "' }"),
    j('{ PG_APP_', PWU, ": 'p0-明文口令' }"),
  ]
  for (const line of lines) {
    assertClean(line, TEST_FILE, `测试路径：${line}`)
    assertHit(line, 'tools/dev/app.mjs', `普通路径：${line}`)
  }
})

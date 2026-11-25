export const meta = {
  name: 're-review-db-layer',
  description: '复审数据访问层：逐条核实上一轮 21 条发现的修复，并找回归与新问题（FRZ-03）',
  phases: [{ title: 'Re-review', detail: '一名独立审查者，只读，实验放在临时目录' }],
}

const SCHEMA = {
  type: 'object',
  required: ['verdict', 'previous_findings', 'new_findings', 'checked'],
  properties: {
    verdict: { type: 'string', description: '是否建议把 FRZ-03 标为通过，以及理由（中文）' },
    recommend_pass: { type: 'boolean' },
    previous_findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['number', 'title', 'status', 'evidence'],
        properties: {
          number: { type: 'integer' },
          title: { type: 'string' },
          status: { type: 'string', enum: ['fixed', 'partially_fixed', 'not_fixed', 'regressed', 'accepted_as_documented'] },
          evidence: { type: 'string', description: '怎么核实的：读了哪段代码、跑了什么实验、变异实验的结果' },
          remaining: { type: 'string', description: '还差什么（没有就留空）' },
        },
      },
    },
    new_findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'file', 'title', 'scenario', 'suggested_fix', 'verified_how'],
        properties: {
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          title: { type: 'string' },
          scenario: { type: 'string' },
          suggested_fix: { type: 'string' },
          verified_how: { type: 'string' },
        },
      },
    },
    checked: { type: 'array', items: { type: 'string' }, description: '核实过、没有发现问题的方面' },
  },
}

const PROMPT = `你是独立的复审者，负责对抗式地复审本项目的数据访问层（任务 FRZ-03）。你没有参与实现，也不要相信实现者的说法——以代码和你自己跑出来的实验为准。全程用简体中文写结论。

## 背景
上一轮独立审查给出 21 条发现（3 条高危），结论是“修复高危三条后复审”。实现者声称已全部修复。上一轮的完整发现在这个文件里（JSON Lines，找 type 为 result 的那一行，字段 result.findings，按顺序编号 1–21）：
/Users/shao/.claude/projects/-Users-shao-----/f2fa22a5-f511-4a29-9fd8-dd3fd1fd11f2/subagents/workflows/wf_fe7c0f82-8ab/journal.jsonl
上一轮审查者留下的实验脚本在 /private/tmp/claude-501/dbreview/（可以参考、复用）。

## 这一轮改了什么（都在 /Users/shao/外贸站群）
- packages/db/src/driver.ts（重写：事务句柄失效、提交标签与连接残留检查、两种驱动取值语义拉齐、咨询锁）
- packages/db/src/client.ts（进程只开放部分角色、嵌套标记随事务结束失效、不再暴露裸驱动）
- packages/db/src/migrations.ts（不读环境变量、编号唯一、拒绝缺失文件、事务控制语句检测、事务内暗号、咨询锁）
- packages/db/src/testing.ts（三种引擎 pglite / bridge / real；夹具身份改为“所有者 + 登录角色”；快照缓存清理）
- packages/db/src/connect.ts（按进程类型的登录角色、启动时核对连接身份）、src/scram.ts（口令摘要）、src/index.ts
- packages/db/scripts/migrate.ts、packages/db/migrations/0005_rls_helpers.sql（登记簿不再强制行级安全）、0006_login_roles.sql（新）
- packages/db/tests/*.test.ts（client、driver、migrations、connect、invariants、baseline）
- tools/dev/stack.mjs、tools/dev/with-db-env.mjs、tools/dev/db-reset.mjs（新）
- 文档：docs/DATABASE.md、docs/ADR/0002-数据库-PostgreSQL18与PGlite.md、docs/ADR/0006-金额的两种单位与应用层的整数表示.md
可以用 git diff / git status 看改动范围（上一次提交是检查点 CP-000009）。

## 你要做的
1. 逐条核实上一轮的 21 条：每一条给出状态（fixed / partially_fixed / not_fixed / regressed / accepted_as_documented）和你自己的证据。不要只读代码就下结论——高危和中危的每一条都要有实验或变异实验支撑。
2. 找这一轮改动引入的新问题和回归。重点怀疑这些地方：
   - driver.ts 里事务的各条出错路径：BEGIN 失败、回调抛错、COMMIT 失败、状态检查查询自己失败、连接在中途断开；句柄失效有没有时间窗（回调返回之后、COMMIT 发出之前）；未 await 的查询与 COMMIT 的先后；ConnectionStateError 发生时事务其实已经提交，这对调用方意味着什么。
   - “COMMIT; SELECT …” 用简单协议一次发两条语句：在真实的 node-postgres 上返回值的形状、出错时的行为；statement_timeout 等设置下的行为。
   - 类型解析：int8 数组、date 数组、多维数组、空数组、NULL、负数、int8 的边界值；pg 与 PGlite 是否真的一致；有没有漏掉的类型（timestamp 数组、numeric 数组、bytea、uuid 数组、jsonb 数组）。
   - testing.ts 的夹具是否真的等价于线上身份：SET SESSION AUTHORIZATION 之后还有没有残余的超级用户能力；bridge 引擎共用一个会话带来的假阳性或假阴性；快照缓存加载后身份是否正确；测试之间有没有状态泄漏。
   - migrations.ts 的事务控制语句检测能不能被绕过（各种引号、注释、美元引号、E 字符串、U& 字符串、嵌套美元引号、DO 块、BEGIN ATOMIC、过程里的 COMMIT）；暗号机制有没有漏洞；咨询锁在 pg 驱动上是否真的互斥（锁在一条连接上、迁移语句走池里别的连接）；allowMissing 的语义。
   - connect.ts 的身份核对能不能被绕过或误拒（角色通过别的角色间接获得权限、列级授权、函数的 SECURITY DEFINER、PUBLIC 的默认权限、schema 级权限）；0006 的授权在“角色由超级用户预先创建”的集群上是否仍然成立。
   - 0005 改成不强制之后，table_registry / schema_migration 对各应用角色是否仍然不可写、不可见（除 app_platform 只读登记簿）。
   - stack.mjs：SCRAM 摘要是否正确、口令是否还会进进程参数或日志、secrets.json 的各条路径、ownPostmasterAlive 的判断能不能被骗、GRANT 语句在各种既有状态下的结果。db-reset.mjs 会不会删错库。
   - 文档与代码是否一致（docs/DATABASE.md 里写的每条规则，代码和测试是否真的做到了）。
3. 对测试做变异实验：把项目复制到临时目录后，逐个弄坏关键逻辑，看测试能不能抓到；抓不到的列为发现。

## 约束
- **不要修改项目目录里的任何文件**（包括不要运行 eng 的写命令、不要提交）。实验脚本和项目副本放在 $TMPDIR 下你自己新建的目录里。
- 沙盒内不能监听端口、不能连 localhost，所以连不了真实数据库；用进程内的 PGlite 和 packages/db/src/testing.ts 里的内存桥（bridge 引擎）做实验。真实库上的行为可以读 node_modules 里 pg / pg-pool 的源码来推断，并写明是推断。
- 运行测试用：cd /Users/shao/外贸站群/packages/db && ./node_modules/.bin/vitest run（不要用 pnpm exec，它会尝试联网）。每个 node 进程在 stderr 打的 “failed to copy trust settings” 是沙盒噪声，忽略。
- 审查范围是数据访问层本身（packages/db/src、packages/db/scripts、packages/db/tests/*.test.ts、迁移 0001–0006 及其断言脚本、tools/dev 里与数据库有关的脚本）。另有几名 Agent 正在同时往 packages/db/migrations 的 0100 以后编号段写新的业务表迁移，这些文件不在本次审查范围内，可能是写了一半的。跑测试时加 PLATFORM_DB_ONLY_RANGE=0090-0099（只会应用 0001–0006 这段基线），或在你的临时副本里只保留基线迁移再跑；看到 0100 以后的文件出错不要算作数据层的发现。
- 上一轮复审做到一半被模型用量上限打断，没有留下结论，这一轮从头做。
- 小步推进：一次只做一个实验、看结果、再做下一个，不要一口气写很长的脚本或很长的思考。每条结论写清楚是“实测”还是“读代码推断”。
- 不确定的不要报成确定；确实核实不了的写进 checked 或对应条目的 evidence 里说明原因。

最后用结构化输出返回：verdict、recommend_pass、previous_findings（21 条都要有）、new_findings（按严重程度排序）、checked。`

phase('Re-review')
const result = await agent(PROMPT, { label: 're-review:packages-db', phase: 'Re-review', schema: SCHEMA, model: 'claude-opus-5-5', effort: 'high' })
return result

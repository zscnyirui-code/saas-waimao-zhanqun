export const meta = {
  name: 'eng-acceptance-tests',
  description: '独立编写工程状态系统（tools/eng）的黑盒验收测试；实现由总控另写，测试作者不看实现',
  phases: [
    { title: 'Helpers', detail: '测试辅助与第一批用例' },
    { title: 'Suites', detail: '其余测试文件，逐个编写' },
  ],
}

const ROOT = '/Users/shao/外贸站群'
const SPEC = ROOT + '/docs/engineering/ENG-STATE-SPEC.md'
const OPTS = { model: 'fable', effort: 'medium' }

const COMMON = [
  '项目根目录：' + ROOT + '（路径含中文，命令里记得加引号）。',
  '你的角色：验收测试作者，独立于实现者。唯一依据是规格文件 ' + SPEC + ' ，先完整读一遍。',
  '工作方式（重要）：不要在脑子里把所有测试一次想完。读完规格后立刻动手，一次只写一个文件，写完用 node --check 检查语法，再写下一个。思考从简，把精力放在写文件上。',
  '硬约束：',
  '1. 只能创建和修改 ' + ROOT + '/tools/eng/tests/ 下的文件。不要读 tools/eng/cli.mjs 与 tools/eng/lib/（实现正在由别人写，可能不存在或不完整；不许按实现来写测试）。',
  '2. 只用 Node.js 22 内置模块（node:test、node:assert/strict、node:fs、node:path、node:os、node:child_process、node:crypto），不许安装依赖。',
  '3. 测试是黑盒：只通过 spawnSync(process.execPath, [cliPath, ...args]) 和临时项目里 .eng/ 的文件、Git 状态来观察行为。cliPath 是 ' + ROOT + '/tools/eng/cli.mjs 。',
  '4. 每个用例在 os.tmpdir() 下建独立的临时项目（需要 Git 时在里面 git init -b main，并设置仓库级 user.name / user.email / commit.gpgsign=false），结束后清理。绝不读写真实项目的 .eng/ 与 .git/；每次调用都带 --root <临时目录>。',
  '5. 用环境变量 ENG_NOW、ENG_SESSION、ENG_BOOT、ENG_ACTOR 控制时间与身份；不依赖真实时钟流逝，不 sleep 等超时。子进程环境里设 NODE_USE_SYSTEM_CA=0。',
  '6. 断言只针对规格明确写出的行为（命令、选项、退出码、错误码、--json 字段、文件效果）；规格没规定的输出文案、事件类型名、内部文件细节不要断言。不要断言 stderr 为空（沙盒里每个 node 进程都会往 stderr 打一行证书告警）。',
  '7. 断言失败的信息要能看出是哪条规格没满足（assert 的 message 写中文，带规格章节号）。',
  '8. 当前 Bash 在沙盒里：不能监听端口；$TMPDIR 可写且其中 git 可用；命令里不要 cd 到别处停留，用绝对路径。',
  '9. 现在实现还不存在，跑测试会失败，这是预期的。你只需保证：测试文件语法正确（node --check 通过）、helpers 自身可用、用例设计正确。不要为了“让测试通过”去写任何实现。',
].join('\n')

const DONE_SCHEMA = {
  type: 'object',
  properties: {
    files: { type: 'array', items: { type: 'string' } },
    test_count: { type: 'integer' },
    unclear_spec_points: { type: 'array', items: { type: 'string' } },
  },
  required: ['files', 'test_count', 'unclear_spec_points'],
}

phase('Helpers')
const first = await agent(COMMON + '\n\n' + [
  '本步任务：写 tests/helpers.mjs 与 tests/recovery-acceptance.test.mjs。',
  'helpers.mjs 提供：',
  '- makeProject({git = true, init = true} = {})：在 os.tmpdir() 下建临时项目；git 为真时初始化仓库并做一次初始提交（放一个 README.md）；init 为真时执行 eng init --project-id test-proj --name 测试项目 --baseline-version V1 --arch-version A1。返回 {root, run, runText, git, write, read, exists, cleanup}。',
  '- run(args, {env, input} = {})：追加 --root <root> 与 --json，执行后返回 {code, json, stdout, stderr}；json 是解析后的对象（解析失败为 null）。runText 同理但不加 --json。',
  '- git(args) 在临时项目里执行 git；write(rel, text)、read(rel)、exists(rel) 操作临时项目里的文件。',
  '- 默认环境：ENG_NOW=2026-01-01T00:00:00.000Z、ENG_SESSION=sess-a、ENG_BOOT=boot-1、ENG_ACTOR=tester，可被单次调用覆盖。再导出一个 at(minutes) 帮助函数，返回基准时间加若干分钟的 ISO 字符串。',
  'recovery-acceptance.test.mjs —— 十二个恢复验收场景，用例名以编号开头：',
  '  R01 正常结束会话后的恢复：session end 产生检查点；之后 recover 给出就绪队列与 next_actions。',
  '  R02 新会话读取项目状态：换一个 ENG_SESSION，status / next / task show 的内容与之前一致。',
  '  R03 模拟上下文丢失：只凭 .eng/ 与 Git，recover --json 的 data 含规格 §11 列出的全部顶层字段。',
  '  R04 Agent 中断后的任务接管：A 认领后“死亡”（三种方式各测一次：ENG_NOW 推进超过 ttl；ENG_BOOT 改变；recover --assume-dead）；recover 把任务标为 interrupted 而不是完成；B 认领成功。另测：活锁不可被抢（locked，带 --steal 也不行）；死锁不带 --steal 报 stale_lock，带 --steal 成功。',
  '  R05 存在未提交代码时的安全恢复：工作区有已修改与未跟踪文件，recover 之后文件内容原样不变、git status --porcelain 不变、HEAD 与分支不变，且存在 refs/eng/wip/CP-… 并包含这些未提交内容（git show <ref>:<path> 核对）。',
  '  R06 本地服务停止后的恢复：.eng/runtime/services.json 缺失或 updated_at 过期时 recover.services.fresh=false；updated_at 在 15 秒内时为 true。',
  '  R07 开发环境丢失后的恢复：有 package.json 且 node_modules 被删时，env check 与 recover.env 的 missing 能报告。',
  '  R08 数据库迁移状态检查：db set 之后 db show 与 recover.db 能读回；之后保存的检查点清单里带上 db。',
  '  R09 损坏状态文件的恢复：分别破坏——state.json 截断成非法 JSON、删除 state.json、events.jsonl 末尾追加半行、events.jsonl 中段改坏一行（事先做过 checkpoint save --commit）——verify 报规格 §10 对应的错误码且退出码 5；自愈或 repair 之后 verify 通过，已有任务还在。中段损坏时 repair 的 data 里有 restored_from 与 lost_after_seq。',
  '  R10 Git 检查点恢复：checkpoint save --commit 后继续改文件；checkpoint verify 通过并给出 drift；checkpoint restore 到新目录，内容与检查点时一致，当前工作区不被改动。',
  '  R11 本地备份恢复：backup create（--dest 指到临时目录）→ backup verify 通过 → 篡改备份里的一个文件后 verify 退出码 5 → 用未篡改的备份 backup restore 到新目录，其中 verify 通过、Git 提交与 cp/ 标签在、未提交文件在；.env 不在备份里而 .env.example 在。',
  '  R12 Figma 设计状态重新识别：figma upsert 文件、页面、组件后，figma show 与 recover.figma 能列出并带 reverify_required=true；重复 upsert 同一 id 不产生重复。',
  '写完两个文件后各跑一次 node --check。汇报 files、test_count（用例总数）、unclear_spec_points（规格里你认为含糊、因此没有断言的点）。',
].join('\n'), Object.assign({ label: 'tests:helpers+recovery', phase: 'Helpers', schema: DONE_SCHEMA }, OPTS))

phase('Suites')
const SUITES = [
  { file: 'tasks.test.mjs', what: '规格 §4：十种状态的流转表（表里允许的每一条都能走通；随机挑不允许的若干条断言 invalid_transition 与退出码 4）；自动就绪（依赖全部 passed/completed 才 ready，依赖被重开后退回 pending，无依赖的新任务立即 ready）；passed 需要证据（evidence_required；证据必须不早于最近一次进入 in_progress）；completed 需要检查点（checkpoint_required，以及显式 --checkpoint 指向不存在的检查点被拒）；--force 必须带 --reason；task add 重复 ID 报 exists；task dep add 未知依赖报 dep_unknown、成环报 dep_cycle；task note 只保留最近 20 条；next 的排序（priority 再 id）与 resumable；ID 字符集校验。' },
  { file: 'agents-concurrency.test.mjs', what: '规格 §3、§5：agent register / heartbeat / finish / list；同一 Agent 重复 claim 幂等；agent finish --result failed 把名下进行中的任务变 interrupted；task set 把任务移出进行中状态后任务锁消失。并发：用 spawn 同时起 8 个进程 claim 同一任务，恰好一个退出码 0，其余退出码 4；同时起 10 个进程各加不同任务，之后 verify 通过且任务数为 10；反复起一个连续写入的子进程并在随机时刻 SIGKILL（至少 15 轮），之后 verify 要么通过、要么经一次写命令自愈或 repair 后通过，且每一个已经以退出码 0 返回的写入都还在。' },
  { file: 'evidence-reqs.test.mjs', what: '规格 §6、§7：test run 记录通过（退出码 0）与失败（退出码 1）、--json 时 stdout 只有一个 JSON 且含 run、日志尾部落在 .eng/evidence/、记录挂到任务的 evidence；test record；test list。req import（在测试里自己构造一个小的 manifest.json：{"modules":[{"id":"A1","name":"注册","domain":"A","line":1,"function_points":[{"id":"A1-01","title":"注册方式","release":"R1","this_round":true},{"id":"A1-02","title":"以后再做","release":"R3","this_round":false}]}]}）：this_round 为真的初始 planned、否则 deferred；重复导入幂等且不改已有 status；req set 追加并去重 code/tests；设为 verified 的前置条件（evidence_required）；req stats 的 total、this_round、by_status、coverage。' },
  { file: 'checkpoint-backup.test.mjs', what: '规格 §9、§12.2：checkpoint save 的清单字段齐全且 sha256 正确（按规格的 canonical 规则自己重算）；--commit 产生提交与 cp/ 标签，没有改动可提交时仍打标签；--wip 不动索引、工作区、分支（比较前后的 git status --porcelain、HEAD、分支名、索引里暂存的内容）；--no-git 或非 Git 目录时 git.available=false；Git 写入失败不算命令失败（把 .git 目录设为只读来模拟，结束后恢复权限）且之后 checkpoint commit <CP> 能补上；checkpoint verify 的四个错误码各触发一次；checkpoint restore 拒绝非空目录。backup：清单里每个文件的 sha256 正确；密钥文件模式（.env、.env.local、a.pem、b.key、id_rsa）被排除并列在 excluded_secrets；backup prune --keep 保留最近 n 份；backup restore 拒绝把 --to 指到原项目或其上级。' },
  { file: 'render-audit-misc.test.mjs', what: '规格 §8、§10、§12、§12.1：render 生成 TASKS.md、PROGRESS.md、HANDOVER.md、BLOCKERS.md、docs/TRACEABILITY.md；状态不变时重复运行逐字节无差异；自动区标记之外的人工内容保留；标记缺失时在末尾追加自动区。audit 的每个错误码至少触发一次（通过删除证据日志、删除锁文件、手工造锁文件、把需求引用的路径删掉等方式制造不一致；需要绕过校验制造 passed 状态时用 --force --reason）。blocker add / resolve / list。init 重复执行 created=false；project set / show；status --json 的字段；session start 永远退出码 0（包括 .eng 被破坏时）且不修改任何文件；session end 产生检查点；env snapshot 内容不变时不产生新事件；根目录解析：在 git worktree 里执行时写的是主工作区的 .eng（用 git worktree add 在临时目录里验证）；--json 失败时的输出形状 {ok:false,error:{code,message}} 与退出码 2（用法错误）。' },
]
const rest = []
for (let i = 0; i < SUITES.length; i++) {
  const s = SUITES[i]
  // 前三个套件已完成，提示词与参数保持原样以便从缓存取回；后两个上一轮被用量上限打断，换成 Fable 额度用尽期间可用的模型续跑
  const resumed = i >= 3
  const lines = [
    '本步任务：写 tests/' + s.file + ' 。tests/helpers.mjs 已经由你之前写好，先读它再用它（需要新的辅助函数就加到 helpers.mjs 里，不要破坏已有的导出）。',
    '覆盖范围：' + s.what,
    '写完跑 node --check。汇报 files、test_count（本文件用例数）、unclear_spec_points。',
  ]
  if (resumed) lines.push('上一轮这一步被模型用量上限打断。如果 tests/' + s.file + ' 已经存在，先读它，在它的基础上继续；写完后用 node --test tools/eng/tests/' + s.file + ' 实际跑一遍，失败的用例逐条判断是测试写错还是实现与规格不符：测试写错就改测试；实现不符就保留断言，并在 unclear_spec_points 里写明“实现缺陷：……”。')
  const r = await agent(COMMON + '\n\n' + lines.join('\n'), Object.assign({ label: 'tests:' + s.file, phase: 'Suites', schema: DONE_SCHEMA }, resumed ? { model: 'claude-opus-5-5', effort: 'medium' } : OPTS))
  rest.push(r)
  log(s.file + '：' + (r ? r.test_count + ' 个用例' : '失败'))
}

const all = [first].concat(rest).filter(Boolean)
return {
  files: all.flatMap(function (r) { return r.files }),
  test_count: all.reduce(function (n, r) { return n + r.test_count }, 0),
  unclear_spec_points: all.flatMap(function (r) { return r.unclear_spec_points }),
  failed_steps: [first].concat(rest).filter(function (r) { return !r }).length,
}

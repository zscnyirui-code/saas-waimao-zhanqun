# ENG-01 第一轮独立审查（eng-tooling-r1）逐条核对与闭环记录

- 任务编号：`ENG-01`（及关联门禁底座 `ENG-02..08`）
- 审查输入：`.eng/runtime/review/eng-tooling-r1.json`（共 **27 条确认发现**、**2 条已反驳**、**31 条低级发现**）
- 核验人：`gemini`（2026-11-28 逐条对照源码与 `tools/eng/tests/*`、`tools/accept/tests/*` 自动化回归套件核实）
- 核验结论：**27 / 27 条 `confirmed` 发现均已在源码修复并配有自动化回归测试；30 / 31 条 `low` 发现亦已同步修复并配测试（仅 `L28` 开发监管进程长稳衰减属 `ENG-05` 低级优化建议，不阻塞 `ENG-01`）。**

---

## 一、27 条 `confirmed` 发现逐条修复与测试映射表

| 编号 | 级别 | 原问题简述 | 源码修复位置 | 自动化回归测试覆盖 | 核对结论 |
|---|---|---|---|---|---|
| `#1` | high | 全局写锁失效接管非原子（`rename` 误搬他人刚抢到的新锁）且释放不验属主 | [store.mjs](../../tools/eng/lib/store.mjs#L76-L246)（`state.lock.break` 串行破锁锁 + inode/token 双重核对 + `assertStateLockHeld` + `releaseStateLock` 验 token） | [r1-a-locks-tasks.test.mjs](../../tools/eng/tests/r1-a-locks-tasks.test.mjs) | 已修复并有测试 |
| `#2` | high | `recover` 用截断为 50 条的 `changed_files` 判定是否做 WIP 保全，`.eng/` 攒满 50 条时漏掉未跟踪新代码 | [recover.mjs](../../tools/eng/lib/recover.mjs#L86-L98)（`maxFiles: Infinity` 全量计算 `outside`，仅在报告展示层截断） | [r1-a-locks-tasks.test.mjs](../../tools/eng/tests/r1-a-locks-tasks.test.mjs) | 已修复并有测试 |
| `#3` | high | `backup create` 用 `git ls-files -m -o` 漏掉已暂存（staged）修改/新文件与删除 | [backup.mjs](../../tools/eng/lib/backup.mjs#L190-L245)（改用 `git diff --name-status -z --no-renames <base>` + `deleted` 清单恢复照删） | [r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#4` | high | 未忽略的密钥类文件经 `--wip` / `--commit` 进入 Git 对象与 `repo.bundle`，清单却声称已排除 | [secret-paths.mjs](../../tools/eng/lib/secret-paths.mjs)、[checkpoint.mjs](../../tools/eng/lib/checkpoint.mjs#L210-L255)、[backup.mjs](../../tools/eng/lib/backup.mjs#L267-L310)、[.gitignore](../../.gitignore) | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs)、[r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#5` | high | `repair` 从旧副本恢复后 `CP`/`TR` 计数器回退，覆盖旧清单、旧 WIP 引用与证据日志 | [checkpoint.mjs](../../tools/eng/lib/checkpoint.mjs#L87-L142,L274,L297)（扫描磁盘清单与 Git 引用取最大号、`linkSync` 独占创建、无 `-f` 标签、`update-ref create`）、[records.mjs](../../tools/eng/lib/records.mjs#L290-L330)（扫描 `evidence/` 最大号 + `wx` 独占写） | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs)、[r1-d-records.test.mjs](../../tools/eng/tests/r1-d-records.test.mjs) | 已修复并有测试 |
| `#6` | medium | `checkpoint save --commit` 不拦截进行中的 merge/rebase/cherry-pick 及未解决冲突，把冲突标记直接提交 | [checkpoint.mjs](../../tools/eng/lib/checkpoint.mjs#L180-L194)（`assertCommitAllowed` 拦截 `in_progress_op` 与 `hasUnmerged`，退出码 4 `git_op_in_progress`） | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs) | 已修复并有测试 |
| `#8` | medium | 在 linked worktree 执行 `test run` 与 `checkpoint --commit/--wip` 时静默落到主工作区 | [checkpoint.mjs](../../tools/eng/lib/checkpoint.mjs#L159-L185)（`--commit` 拒绝 linked worktree，`--wip` 快照调用者工作树）、[records.mjs](../../tools/eng/lib/records.mjs#L255-L295)（`test run` 取调用者工作树 `cwd`/`git_head`/`dirty`/`worktree`） | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs)、[r1-d-records.test.mjs](../../tools/eng/tests/r1-d-records.test.mjs) | 已修复并有测试 |
| `#9` | medium | `test run --timeout` 只杀直接子进程，孙进程占住管道导致 CLI 挂住不退并留孤儿进程 | [records.mjs](../../tools/eng/lib/records.mjs#L165-L250)（`detached` 独立进程组、`process.kill(-pid)` 先 `SIGTERM` 宽限 3s 再 `SIGKILL`、子进程退出后 `DRAIN_MS` 销毁管道并 `unref`） | [r1-d-records.test.mjs](../../tools/eng/tests/r1-d-records.test.mjs) | 已修复并有测试 |
| `#10` | medium | `render` 在自动区标记不成对时误删人工内容，或因单元格内含 `<!--` 破坏幂等性 | [render.mjs](../../tools/eng/lib/render.mjs#L21-L66)（`escapeMarkers` 转义 `<!--`，`upsertAuto` 严格校验成对与顺序，异常时保持原文件不动并报 `render_markers_invalid`） | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs) | 已修复并有测试 |
| `#11` | high | `task set A --status passed --evidence <B 的测试记录>` 可跨任务冒用证据绕过门禁 | [tasks.mjs](../../tools/eng/lib/tasks.mjs#L200-L211)、[reducer.mjs](../../tools/eng/lib/reducer.mjs)、[verify.mjs](../../tools/eng/lib/verify.mjs#L170-L185)（强制 `r.task === id`，否则 `evidence_mismatch`，`audit` 同步核查） | [r1-a-locks-tasks.test.mjs](../../tools/eng/tests/r1-a-locks-tasks.test.mjs) | 已修复并有测试 |
| `#12` | high | 备份漏掉已暂存但未提交的改动（同 `#3` 独立视角确认） | [backup.mjs](../../tools/eng/lib/backup.mjs#L190-L245) | [r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#13` | high | 未被忽略的密钥文件经 WIP / `--commit` 进 Git 对象与 `repo.bundle`（同 `#4` 独立视角确认） | [checkpoint.mjs](../../tools/eng/lib/checkpoint.mjs#L238-L255)、[backup.mjs](../../tools/eng/lib/backup.mjs#L267-L310) | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs)、[r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#14` | medium | `check-engineering.mjs` 在真实项目根跑带 `|| true` 的 Hook，既拦不住坏 Hook 又污染 `.eng` | [check-engineering.mjs](../../tools/accept/check-engineering.mjs#L48-L240)（复制到 `os.tmpdir()` 隔离沙盒、剥离 `stripHookTail` 验退出码与 `--if-changed` 幂等行为） | [r1-e-accept-tools.test.mjs](../../tools/accept/tests/r1-e-accept-tools.test.mjs) | 已修复并有测试 |
| `#15` | medium | 任务锁文件在全局写锁之外增删，交错时误删新持有者的锁导致双重持有 | [tasks.mjs](../../tools/eng/lib/tasks.mjs#L58-L63,L232-L293)（全部移入 `mutate` 临界区 `tx.onCommit`，`removeLockOf` 核对 `holder`） | [r1-a-locks-tasks.test.mjs](../../tools/eng/tests/r1-a-locks-tasks.test.mjs) | 已修复并有测试 |
| `#16` | medium | `test run` 超时路径缺测试且孙进程占管道（同 `#9` 测试视角确认） | [records.mjs](../../tools/eng/lib/records.mjs#L165-L250) | [r1-d-records.test.mjs](../../tools/eng/tests/r1-d-records.test.mjs) | 已修复并有测试 |
| `#17` | medium | 会话 Hook 使用的 `checkpoint save --if-changed` 不在规格契约中且无测试 | [ENG-STATE-SPEC.md](ENG-STATE-SPEC.md#L277)、[checkpoint.mjs](../../tools/eng/lib/checkpoint.mjs#L335-L370) | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs) | 已修复并有测试 |
| `#18` | medium | 存储层完整性与崩溃自愈有 8 处变异无测试覆盖 | [store.mjs](../../tools/eng/lib/store.mjs#L250-L488)、[verify.mjs](../../tools/eng/lib/verify.mjs) | [r1-a-locks-tasks.test.mjs](../../tools/eng/tests/r1-a-locks-tasks.test.mjs) | 已修复并有测试 |
| `#19` | medium | `backup restore` 对坏备份防线（校验不过拒恢复、`bundle verify`、多余文件、导出路径）缺测试 | [backup.mjs](../../tools/eng/lib/backup.mjs#L430-L680) | [r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#20` | medium | `secret-scan.mjs` 未实现 `.env` 非空即报、跳过 >4000 字符长行、放过弱命名口令 | [secret-scan.mjs](../../tools/accept/secret-scan.mjs#L40-L240)（重叠分块扫描长行、`.env*` 非空全报、明确键名不限熵长短） | [r1-e-accept-tools.test.mjs](../../tools/accept/tests/r1-e-accept-tools.test.mjs)、[r1-e-fix1-secret-named.test.mjs](../../tools/accept/tests/r1-e-fix1-secret-named.test.mjs) | 已修复并有测试 |
| `#21` | high | `backup create` 漏掉已暂存改动（同 `#3`/`#12` 运维视角确认） | [backup.mjs](../../tools/eng/lib/backup.mjs#L190-L245) | [r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#22` | high | `module-pipeline.js` 反驳者 Agent 返回空时静默丢弃高/中级发现并放行 | [module-pipeline.js](../../.claude/workflows/module-pipeline.js#L174-L189)（新增 `unverified` 集合，并入 `toFix` 阻断 `clean`/`ready_for_lead`） | [r1-f-workflow-pipeline.test.mjs](../../tools/accept/tests/r1-f-workflow-pipeline.test.mjs) | 已修复并有测试 |
| `#23` | medium | 任务锁无自动续期，长任务超过 1800s 必过期被判中断 | [tasks.mjs](../../tools/eng/lib/tasks.mjs#L101-L121)（`renewSessionLocks` 按同会话同 boot 自动续期，且不篡改他人锁 `session`） | [r1-a-locks-tasks.test.mjs](../../tools/eng/tests/r1-a-locks-tasks.test.mjs)、[r1-a-lock-session.test.mjs](../../tools/eng/tests/r1-a-lock-session.test.mjs) | 已修复并有测试 |
| `#24` | medium | `test run` 等 `close` 被后台进程拖进超时把通过记成 `timeout`（同 `#9`/`#16` 运维视角） | [records.mjs](../../tools/eng/lib/records.mjs#L165-L250)（结果以直接子进程 `exit` 为准，2s 收尾后销毁管道） | [r1-d-records.test.mjs](../../tools/eng/tests/r1-d-records.test.mjs) | 已修复并有测试 |
| `#25` | medium | `git bundle` 失败仅写 `notes` 仍返回成功，恢复出无 `.git` 空壳且 `verify_ok: true` | [backup.mjs](../../tools/eng/lib/backup.mjs#L360-L530)（`bundle` 失败直接抛错清理半成品；`verify`/`restore` 强制核对 `git_head` 与 `repo.bundle`） | [r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#26` | medium | 备份中途失败留下无 `MANIFEST` 半成品目录，挤占 `prune` 保留份数删掉好备份 | [backup.mjs](../../tools/eng/lib/backup.mjs#L25-L29,L350-L420,L685-L745)（先写 `.tmp-*` 写完 `MANIFEST` 再原子改名；`prune` 只计有效备份） | [r1-c-backup.test.mjs](../../tools/eng/tests/r1-c-backup.test.mjs) | 已修复并有测试 |
| `#27` | medium | Hook 检查因 `|| true` 形同虚设且写假检查点（同 `#14` 运维视角确认） | [check-engineering.mjs](../../tools/accept/check-engineering.mjs#L48-L240) | [r1-e-accept-tools.test.mjs](../../tools/accept/tests/r1-e-accept-tools.test.mjs) | 已修复并有测试 |
| `#28` | medium | 事件日志回滚后 `CP`/`TR` 编号复用覆盖快照与证据日志（同 `#5` 运维视角确认） | [checkpoint.mjs](../../tools/eng/lib/checkpoint.mjs#L87-L142)、[records.mjs](../../tools/eng/lib/records.mjs#L290-L330) | [r1-b-checkpoint.test.mjs](../../tools/eng/tests/r1-b-checkpoint.test.mjs)、[r1-d-records.test.mjs](../../tools/eng/tests/r1-d-records.test.mjs) | 已修复并有测试 |

---

## 二、2 条 `refuted`（经实验反驳不成立）记录备查

- **`#7`**（`tasks.mjs` `--force --reason` 跳过证据门）：规格 §4.1 规则 4 与既有验收测试 `render-audit-misc.test.mjs` 明文要求 `--force --reason` 作为带审计留痕的强行流转逃生口，并由 `audit` 事后检出 `passed_without_evidence` / `completed_without_checkpoint`。
- **`#29`**（`stack.mjs` `spawnSync` 迁移阻塞导致 Preview 停不掉）：实测 Preview 向整个进程组发 `SIGTERM`，卡住的迁移子进程 3ms 内即终止并完成清理，无孤儿 `postgres`。

---

## 三、31 条 `low` 发现处理汇总

- **已修复并配套自动化回归测试（30 / 31 条）**：
  - **A 组（`r1-a-*.test.mjs`）**：`L1`（`getOwn` + 拒绝 `__proto__`）、`L2(1)`（跨任务证据拦截）、`L5`（`--dry-run` 写报告、`project.json` 缺失禁引向 `init` 并核对 `project_id`）、`L13`（多 Agent `release` 验属主、`next` 排活锁、`CLAUDE_CODE_SESSION_ID` 会话隔离）、`L20`（`verify`/`repair` 识别并从 Git 恢复损坏的 `project.json`）、`L24`（校验失败统一返回 `ok: false` 信封）、`L25`（同 `#1`/`#15` 锁原子性）。
  - **B 组（`r1-b-checkpoint.test.mjs`）**：`L3` & `L14`（`manifestProblems` 比对事件链里的 `sha256` 与 `id`）、`L11`（`HANDOVER` 中断任务表补齐分支与 `worktree` 列）、`L15`（检查点清单交接字段与非根目录路径解析测试）。
  - **C 组（`r1-c-backup.test.mjs`、`r1-c-dev-scripts.test.mjs`、`app-env.test.mjs`）**：`L18`（`drill-backup` 读取 `manifest.excluded_secrets`）、`L19`（`db-backup` `finally` 删临时库 + 强制 `PGREQUIREAUTH=scram-sha-256` + 核对 `postmaster.pid` + 抽离共用 `app-env.mjs`）、`L21`（`backup restore` 拒绝恢复进原项目任意子目录）、`L30`（修正 `stack.mjs` 中 `secrets.json` 离线保管提示）。
  - **D 组（`r1-d-records.test.mjs`）**：`L2(2)` & `L22`（`req set --status verified` 要求关联任务 `pass` 证据且测试路径为仓库内真实普通文件）、`L4`（`StringDecoder` 流式 UTF-8 解码 + 字符边界截尾 ≤64KB）、`L29`（`makeRedactor` 实时与落盘前脱敏 `secrets.json`、敏感环境变量与连接串口令）。
  - **E / F 组（`r1-e-accept-tools.test.mjs`、`r1-e-fix1-secret-named.test.mjs`、`r1-f-workflow-pipeline.test.mjs`）**：`L6`（同 `#14`）、`L7` & `L17` & `L27`（`check-workflows.mjs` 词法级检测不确定调用与 `model`/`effort`）、`L8` & `L26`（同 `#20` 密钥扫描加固）、`L9` & `L23`（`license-gate.mjs` 检查 `WITH` 后禁用条款、只跳过工作区包并测豁免版本）、`L10` & `L16` & `L31`（`accept/run.mjs` `--with-audit` 必过、跳过必过项判未通过、检查无脚本工作区包）、`L12`（`module-pipeline.js` `REVIEW_SCHEMA` 强制 `tests_untouched` 必填且非 `true` 一律拦截）。
- **保留为 `ENG-05` 后续低级演进建议（1 / 31 条，不涉及 `tools/eng` 且不阻塞 `ENG-01`）**：
  - `L28`（`tools/dev/stack.mjs` 服务进程连续崩溃计数器长稳衰减与日志轮转，属本机开发辅助栈低优体验项）。

---
name: database-recovery
description: 检查与恢复数据库和工程状态文件：迁移版本对不上、迁移失败、数据目录损坏、需要从备份恢复数据库或 .eng 状态、做数据库迁移之前与之后使用。
---

# 数据库与状态恢复

两类数据分开看：**业务数据库**（本机的 PostgreSQL 18，数据在 `.data/pg`）和**工程状态**（`.eng/`，在 Git 里）。

## 1. 迁移状态

规范来源是 `packages/db/migrations/*.sql`，顺序编号、只增不改。数据库里的 `schema_migration` 表记录已应用的文件与内容哈希。

```bash
node tools/eng/cli.mjs db show                         # 工程状态里记的迁移版本
ls packages/db/migrations/ | tail -5                   # 仓库里最新的迁移
node packages/db/scripts/migrate.mjs status            # 数据库里实际应用到哪（要连真实库，需对这条命令申请脱离沙盒）
```

沙盒里连不了真实库时，用进程内的 PGlite 验证“所有迁移能从零按顺序应用”：

```bash
pnpm --filter @platform/db run test
```

三者不一致时：

| 情况 | 做法 |
|---|---|
| 仓库有新迁移，库里没应用 | 重启 `stack`（它启动时会自动应用），或对 `node packages/db/scripts/migrate.mjs up` 申请脱离沙盒执行 |
| 库里记录的某个文件哈希与仓库不同 | 有人改了已应用的迁移。把那个文件恢复原样（`git log -p` 找回），改动另写一个新迁移 |
| 迁移执行到一半失败 | 每个迁移在一个事务里，失败会整体回滚。修好脚本后重跑；不要手工在库里补表 |
| 工程状态里的版本落后 | `node tools/eng/cli.mjs db set --migration-version <最新文件名> --migrated-at <时间>` |

**做迁移之前**先做保全检查点和一次数据库备份；做完跑隔离测试，再做正式检查点。

## 2. 数据库备份与恢复

```bash
node tools/eng/cli.mjs backup create --label "<原因>"     # 含 Git 包、未提交文件、.eng 状态；配置了导出命令时含数据库
node tools/eng/cli.mjs backup list
node tools/eng/cli.mjs backup verify <备份目录>
```

数据库导出命令配在 `project.json` 的 `backup.db_dump_cmd`（`pg_dump` 的自定义格式）。它要连真实库，所以 `backup create` 整条命令要脱离沙盒才能带上数据库；沙盒内执行时会在备份里留下 `db/SKIPPED.txt` 说明没带。

恢复数据库（会覆盖目标库，**先确认目标是本机开发库，并先做一次备份**）：

```bash
.tools/pg/bin/pg_restore --clean --if-exists --no-owner -h 127.0.0.1 -p 54329 -U app_owner -d platform <备份目录>/db/platform.dump
```

密码在 `.data/secrets.json`（不入库、不进备份）。这个文件丢了：停掉 `stack`，按 PostgreSQL 的办法重设密码，或在确认有可用备份后重建数据目录再恢复。

## 3. 数据目录损坏

`.data/pg` 起不来且日志显示数据损坏时：

1. 停掉 `stack`。**不要删 `.data/pg`**，把它改名为 `.data/pg.broken-<日期>` 留底。
2. 重新启动 `stack`，它会初始化一个新的数据目录并应用全部迁移。
3. 用上一节的办法从最近的备份恢复数据。
4. 没有可用备份：本机库里只有开发与测试数据，可用种子脚本重建；把这件事如实写进 `PROGRESS.md`。

## 4. 恢复工程状态（`.eng/`）

```bash
node tools/eng/cli.mjs verify          # 只检查，不修改
node tools/eng/cli.mjs repair          # 截掉半行、重建快照；日志中段损坏时从 Git 或检查点取回完好的那份
```

`repair` 修不好时，按顺序找一份完好的：

1. Git 里的：`git show HEAD:.eng/events.jsonl > <临时文件>`，再 `node tools/eng/cli.mjs repair --from <临时文件>`；
2. 最近的检查点标签：`git show cp/<CP>:.eng/events.jsonl`；
3. 最近的备份：解开 `<备份目录>/eng-state.tar.gz`。

恢复后必然丢了一段最近的事件。跑 `node tools/eng/cli.mjs audit`，对照 Git 记录和真实代码，把丢失的那段任务状态补回来，并在 `PROGRESS.md` 里写明。

## 5. 整个项目从备份恢复

```bash
node tools/eng/cli.mjs backup restore <备份目录> --to <新目录>
```

恢复到一个新目录，不会写原项目目录。恢复出来的目录里跑 `verify` 通过后，再按 `project-bootstrap` 技能把环境装起来。

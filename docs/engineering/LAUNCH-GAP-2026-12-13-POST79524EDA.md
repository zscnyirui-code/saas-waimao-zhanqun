# 上线差距复盘：79524eda 之后的 48 个 PR

**本批有 24 个业务实现、3 个运行保障改动和 2 个界面改动。仍缺测试服运行版本回执，不能据此认定两条业务链已上线。** 先确认实际部署的版本，再在同一版本上验收商户发布、买家询盘。

沿用[上一期](LAUNCH-GAP-2026-12-13-POST4D509E13.md)终点，固定区间为 ([79524eda](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/79524eda006af2ed884f2ba61c276e6f4bfbf5e4), [3f8bd320](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/3f8bd320cf11cfeffb216774fe491de672e887a4)]，截至 2026-12-13 06:17:15 UTC。主线第一父链有 79 笔提交：48 个合并 PR、31 次台账归并。#473 是上一期复盘，另有 47 个 PR；#456 在上期附记中提及，本期才计入合并数。下一期从 3f8bd320 之后开始。

## 三条优先路径与验收缺口

1. **测试服与预发。** 按 79 个完整提交 SHA 分别查 GitHub Actions 的 `push` 运行，仅 [#447 的合并提交](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/debcfc85d7c5f83fb4dca061bf93585fa40eb35a) 查到 `deploy`。[作业 150952249771](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49073518240/job/150952249771) 在“部署前提不满足”失败，代码同步和其后的依赖安装、迁移、构建、重启、健康检查均跳过。此查询不涵盖手动触发，也无法判断服务器现有版本。#468 用本地 PGlite 验证后台健康探针恢复，#462 校验灰度阶段顺序，均不是部署回执。下一步分别核对测试服、预发的运行 SHA、迁移、重启及健康结果；若版本更晚，核对目标提交是其祖先。
2. **商户开通到买家目录。** #465 用结构化输入验证重导不覆盖已确认公司名，不含文件解码；#452 按租户日期过滤到期事实；[#474](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/474) 在本地买家 Worker 中核对两次发布、旧链接跳转、正文及回滚。这是站点内容回滚，不是服务器版本回滚。下一步用同一商户上传带冲突的商品表，在数据库、预览、发布页和买家搜索结果逐一比对型号、已确认事实与版本；另用第二商户核对隔离。
3. **买家询盘到授权回复。** #448 限制成员可见的询盘时间线；[#486](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/486) 的 PGlite 用例区分自动回执和正式回复，核对回滚、重试时首响时间只记一次。#483 的本地合成巡检不应进入商户收件箱，因此不能充当买家提交的正向证据。下一步在已核验版本上从真实页面重复提交同一条合成询盘，核对只入库一次、销售可见范围、授权回复、首响和沙盒收件记录。数据库状态和沙盒回执都不能证明外部送达。

## 按每个 PR 相对第一父提交的主要变化计一次

| 类别 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务：商户、商品和事实 | 11 | #400 租户状态、#477 证明保留日期、#458 向导提醒去重、#413 商品详情、#450 非实拍替代文本、#463 主图来源、#464 商品文案读取、#472 繁体声明、#475 贸易风险、#452 到期事实、#482 货号唯一性 |
| 业务：站点和素材 | 5 | #478 域名上限、#449 域名诊断、#455 建站默认值、#457 素材用量、#459 自动保存与翻译过期 |
| 业务：询盘、交易和运营 | 8 | #401 回复模板更名、#397 报价日期、#409 客服意图、#448 询盘时间线、#453 升级时限、#490 商机编辑基线、#460 页脚举报、#454 周报收件人 |
| 运行保障 | 3 | #364 本地主机名校验、#451 站点指针异常隔离、#462 灰度顺序 |
| 界面主改 | 2 | #476 禁译词查看、#480 联系人导入；合入不等于浏览器或视觉验收 |
| 仅验收 | 15 | #423 向导提醒、#465 重导、#466 三语互链、#469 访问周报、#471 社媒诊断、#474 站点回滚、#479 资源缓存、#481 工作区、#467 复询、#445 表单保存、#487 通知重放、#486 回复首响、#489 样品运费、#468 后台健康、#483 巡检隔离 |
| 工程自动化 | 2 | #456 分片校验与清理、#447 领取续期结果 |
| 登记、复盘 | 2 | #488 只登记后备租约核对任务，未实现；#473 上期复盘 |

新增 **48 份清单、48 个不同的测试文件**（45 个 `.test.ts`，3 个 `.test.mjs`），截点的路径集合与 SHA-256 全部匹配。#447 和 #472 各加两份锁，#473 和 #488 未加锁；锁数恰好与 PR 数相等，不是一一对应。这里只核对内容，未重跑全量测试。缺少原盘点逐项权重，不用 PR 数、锁数或 CI 绿灯折算前台、后台或上线工程百分比。

## 只读复核

在含两端历史的仓库根目录运行。按输出的完整 SHA 在 GitHub Actions 按 `head_sha` 和 `event=push` 查运行，进入 `deploy` 作业逐项看实际执行结果；无返回不推断部署成功或失败。

```sh
python3 - <<'PY'
import hashlib, json, re, subprocess
lo = "79524eda006af2ed884f2ba61c276e6f4bfbf5e4"
hi = "3f8bd320cf11cfeffb216774fe491de672e887a4"
def git(*args):
    return subprocess.check_output(["git", *args])
rows = git("log", "--first-parent", "--reverse", "--format=%H %s", lo+".."+hi).decode().splitlines()
prs, rollups = set(), 0
for row in rows:
    sha, subject = row.split(" ", 1)
    match = re.match(r"Merge pull request #(\d+) ", subject)
    print(row)
    if match:
        prs.add(match[1])
        print(git("diff", "--name-status", sha+"^1", sha).decode().strip())
    elif subject == "chore(eng): 自动合并后归并 .eng/inbox/ 分片台账":
        rollups += 1
    else:
        raise SystemExit("未分类提交: " + sha)
if (len(rows), len(prs), rollups) != (79, 48, 31):
    raise SystemExit("提交或去重 PR 数不符")
added = git("diff", "--name-only", "--diff-filter=A", "-z", lo, hi).decode().split("\0")
tests = {p for p in added if p.endswith((".test.ts", ".test.mjs"))}
locks = [p for p in added if p.startswith(".eng/test-locks/") and p.endswith(".json")]
matched = set()
for lock in locks:
    for entry in json.loads(git("show", hi+":"+lock))["files"]:
        name = entry["path"]
        if name in matched or hashlib.sha256(git("show", hi+":"+name)).hexdigest() != entry["sha256"]:
            raise SystemExit("目标重复或摘要不符: " + name)
        matched.add(name)
if tests != matched or (len(locks), len(tests), sum(p.endswith(".ts") for p in tests)) != (48, 48, 45):
    raise SystemExit("新增锁与测试集合不符")
print("commits, PRs, rollups, locks, matched:", len(rows), len(prs), rollups, len(locks), len(matched))
PY
```

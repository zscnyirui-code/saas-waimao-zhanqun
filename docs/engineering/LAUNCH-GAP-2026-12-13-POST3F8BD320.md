# 上线差距复盘：3f8bd320 之后的 31 个 PR

**主线已接通商户单语商品文案的草稿保存接口，保存时会核对已读原值。买家询盘的本地验收已覆盖重复提交、追问合并和分租户导出。两条路径都缺少同一部署版本上的端到端回执。**

沿用[上一期](LAUNCH-GAP-2026-12-13-POST79524EDA.md)截点，[本期范围](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/3f8bd320cf11cfeffb216774fe491de672e887a4...8d3c8b61efec91851f57794326faf83c78c74c0b)为 (3f8bd320, 8d3c8b61]，截至 2026-12-13 07:18:59 UTC。主线第一父链 59 笔提交中，31 个不同 PR（含上期报告 #501）和 28 次台账归并分别计数。下一期从 8d3c8b61 之后开始。

## 三条优先路径

1. **先核实测试服与预发版本。** 以 5c834760 为分界，前 38 笔含分界提交，后 21 笔不含。按这 59 个完整 SHA 逐一查询 GitHub Actions 的 `push` 运行，均未查到 `deploy` 工作流。查询不含手动触发，不能判断服务器现有版本或断言部署失败。#368 防止双写阶段过早收缩旧结构，#517 在 PGlite 下核对灰度比例回退后的商户集合，都不是一次部署或服务器回滚。测试服、预发须分别取得[版本回执](LAUNCH-GAP-AUTOMERGE-DEPLOY-RECEIPT.md)：核对代码同步、迁移、构建、重启、健康检查和运行 SHA；若版本更新，确认包含目标提交。
2. **商户导入、编辑到买家目录。** #509 在向导和外部导入中把型号当文本，#508 在未指定新主图时保留原图。#491 与 [#510](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/510) 接通草稿文案写入；后者的进程内路由测试用模拟会话和 PGlite 检查回读及旧基线冲突。下一步在已核验版本导入型号 `00123`，保留主图、改一门语言，确认过期编辑被拒、已发布页未变，再发布并对照买家目录、搜索和另一租户的隔离结果。#500 直调本地 Worker 检查下线与恢复，未验证已缓存的买家页面能否及时失效。
3. **买家询盘到商户授权回复。** [#514](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/514) 在本地 JSON 接口与后台 RPC 间核对同键重放、追问合并、第二商户隔离和单行 CSV 导出审计。#502 只预览关联报价草稿的询盘留存，不执行清理或发信。下一步从已部署的买家页面重复提交同一合成询盘，核对数据库只有一条记录、销售可见范围正确，关联授权回复、首次响应时间、沙盒收件与买家回执。导出成功不证明回复已送达。

## 按 PR 相对第一父提交的主要改动各计一次

| 类别 | 数量 | PR 与范围 |
| --- | ---: | --- |
| 业务实现 | 11 | #491 草稿文案写库、#492 候选主体过滤、#315 已发布行业目录、#495 额定功率风险下限、#498 域名末尾根点识别、#503 无内容变化时保留译文状态、#507 受益人持股合计精度、#509 型号前导零、#508 编辑保留主图、#510 单语草稿保存接口、#511 商户接口错误语言 |
| 运行保障 | 1 | #368 双写阶段保护 |
| 界面 | 2 | #493 会话切换重读待同步页面、#506 素材逻辑存储用量 |
| 仅验收 | 15 | #484 指标快照、#485 修改规格与已发布版本、#497 清除示例预览、#500 下线恢复、#496 商品实拍就绪、#505 多语言替代文本、#499 已确认参数更正、#504 素材用量、#502 询盘留存预览、#513 家电 CSV 导入、#515 首选域名与站点地图、#517 灰度回退、#516 内容计划引用事实、#512 企业复核状态、#514 询盘导出 |
| 工程自动化 | 1 | #494 自动合并队列补处理 |
| 复盘 | 1 | #501 上期报告 |

新增 31 份测试锁对应 31 个不同测试文件（30 个 TypeScript、1 个 MJS），截点的路径集合及 SHA-256 全部匹配。#510 有两份锁，#501 没有。**校验文件不等于执行测试**，本次未重跑业务测试。未取得[原盘点](agents/dot-fleet-briefs.md)的逐项评分表和权重，前台、后台、上线工程三项现值均未核定，不按 PR 或测试数量推算。

## 只读复核

在含两端历史的仓库根目录运行。脚本按固定 Git 对象核对分组、锁和文件，不读取工作区版本。部署查询另按输出每行的完整 SHA 用 `head_sha` 和 `event=push` 筛选 GitHub Actions 运行；有部署记录时还要逐步审阅作业，不能把跳过当通过。

```sh
python3 - <<'PY'
import hashlib, json, re, subprocess
lo = "3f8bd320cf11cfeffb216774fe491de672e887a4"
mid = "5c83476096bc3330e282a9ca4b1e8ed0f2ee0577"
hi = "8d3c8b61efec91851f57794326faf83c78c74c0b"
def git(*args):
    return subprocess.check_output(["git", *args])
def check(ok, what):
    if not ok:
        raise SystemExit(what)
groups = {
    "业务": {491,492,315,495,498,503,507,509,508,510,511},
    "运行": {368}, "界面": {493,506}, "自动化": {494}, "复盘": {501},
    "仅验收": {484,485,497,500,496,505,499,504,502,513,515,517,516,512,514},
}
category = {n: label for label, ids in groups.items() for n in ids}
rows = git("log","--first-parent","--reverse","--format=%H %s",lo+".."+hi).decode().splitlines()
check(len(rows) == 59 and rows[37].split()[0] == mid, "窗口分界不符")
parent, seen, rollups = lo, set(), 0
for row in rows:
    sha, title = row.split(" ", 1)
    check(git("rev-parse", sha+"^1").decode().strip() == parent, sha)
    match = re.match(r"Merge pull request #(\d+) ", title)
    if match:
        n = int(match[1])
        check(n in category and n not in seen, title)
        seen.add(n)
        paths = git("diff","--name-only",parent,sha).decode().splitlines()
        visible = [p for p in paths if not p.startswith(".eng/")]
        check(bool(visible) and (all(p.endswith(".test.ts") for p in visible) == (category[n] == "仅验收")), title)
        print(sha, n, category[n], *visible)
    else:
        check(title == "chore(eng): 自动合并后归并 .eng/inbox/ 分片台账", title)
        rollups += 1
        print(sha, "归并")
    parent = sha
check(len(seen) == len(category) == sum(map(len, groups.values())) == 31 and rollups == 28, "分组不符")
added = git("diff","--diff-filter=A","--name-only","-z",lo,hi).decode().split("\0")
tests = {p for p in added if p.endswith((".test.ts",".test.mjs"))}
locks = [p for p in added if p.startswith(".eng/test-locks/") and p.endswith(".json")]
matched = set()
for lock in locks:
    entries = json.loads(git("show", hi+":"+lock))["files"]
    check(len(entries) == 1, lock)
    entry = entries[0]
    p = entry["path"]
    check(p in tests and p not in matched, p)
    check(hashlib.sha256(git("show", hi+":"+p)).hexdigest() == entry["sha256"], p)
    matched.add(p)
check(matched == tests and len(matched) == len(locks) == 31 and sum(p.endswith(".ts") for p in tests) == 30, "锁与测试不符")
print("commits, PRs, rollups, locks, matched:", len(rows), len(seen), rollups, len(locks), len(matched))
PY
```

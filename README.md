# AI 用量监控台

本地网页版 AI 编程工具监控台：把 Claude Code / Codex / Antigravity(Gemini) 的**额度、等价成本、代码产出、订阅回本**放在一个界面里。所有数据来自本机日志，不上传任何地方。

> A local-only dashboard for AI coding tool usage — quota, cost, code output and subscription ROI. Reads local logs, sends nothing anywhere. UI is in Chinese.

## 环境要求

- **macOS**：服务托管走 launchd，菜单栏插件走 SwiftBar
- **Node.js ≥ 20.9.0**（Next 16 的下限，20.0–20.8 装完跑不起来）

```bash
node -v      # 应当 ≥ v20.9.0
```

## 快速开始

### 1. 安装并启动

```bash
git clone <你的仓库地址> aiusage
cd aiusage
npm install
npm run dev          # 开发模式，改代码即时生效
```

浏览器打开 **http://localhost:3789**。

采集器随进程启动、每 60 秒扫一轮本机日志，所以首屏可能要等一分钟才有数字。

### 2. 确认装好了

打开页面后应当看到：

- 顶部导航有「总览 / 趋势 / 代码产出 / 成本 / 明细 / 账单」六页
- 用过 Claude Code 或 Codex 的话，**成本**和**代码产出**页在一两分钟内会出现数据
- **总览**页的 Claude 卡片写着「未配置额度来源」——**这是正常的默认状态，不是报错**，见第 4 步

三个工具全都空着的话，说明本机确实没有这些工具的日志（`~/.claude/projects`、`~/.codex/sessions`、`~/.gemini`）。

### 3. 登记你自己的订阅月费 ← 必做

首次运行会为三个工具各建一条**金额为 0** 的空记录，等你填。不填的话账单页算不出回本倍数。

1. 打开 **账单** 页
2. 点「管理订阅（3 条）」展开表单
3. 给每个你实际在付费的工具填上**月费金额**，套餐名可留空
4. 没订阅的工具直接删掉那一行

改价时**不要直接改金额**：给旧记录填上「结束月」，再新增一条新价格的记录。否则历史月份会被新价格污染。v1 只支持 USD。

### 4. 配置额度来源（可选）

**不配也能用**：token、成本、代码产出、账单全部照常，只是总览页的额度环形图空着。

```bash
cp .env.example .env.local     # .env.local 已 gitignore，不会进仓库
```

编辑 `.env.local`，填两个必填项：

| 变量 | 必填 | 说明 |
|------|------|------|
| `AIUSAGE_CLAUDE_USAGE_URL` | 是 | 额度接口地址 |
| `AIUSAGE_CLAUDE_TOKEN_CMD` | 是 | 一条把访问令牌打印到 stdout 的 shell 命令 |
| `AIUSAGE_CLAUDE_USAGE_HEADERS` | 否 | 附加请求头，JSON 对象 |

> **这两项需要你自己确定。** 令牌从哪里取、接口地址是什么，取决于你用的是哪种登录方式，
> 本仓库不预设也不代为提供。`AIUSAGE_CLAUDE_TOKEN_CMD` 只要求「执行后往 stdout 打印一个
> 可用令牌」，剩下的怎么写由你决定。两个必填项缺任意一个，就按「未配置」处理。

改完重启进程生效。Codex 的额度直接来自会话日志，无需配置；Antigravity 不把额度落到本地，配了也没有。

### 5. 让它常驻（可选）

```bash
npm run build                  # 必须先构建，脚本会检查 .next 是否存在
./scripts/install-launchd.sh   # 注册为 launchd 用户级服务：开机自启、崩溃自动拉起
```

路径按仓库当前位置自动生成，仓库挪了地方重跑一次即可。卸载命令脚本跑完会打印出来。

不用 launchd 的话，`npm run build && npm start` 也是生产模式。

### 6. 菜单栏状态灯（可选）

```bash
brew install --cask swiftbar
```

打开 SwiftBar，把它的插件目录指到本仓库的 `menubar/`。插件每 10 秒刷新一次，只读 `http://127.0.0.1:3789/api/status`，额度过 80% / 95% 会发系统通知。

---

## 功能

- **总览**：每个工具的 5 小时窗口 / 周限额环形进度 + 精确到秒的刷新倒计时；用量 ≥80% 卡片高亮并发浏览器通知
- **趋势**：限额走势、每小时/每日 token 消耗、按模型和项目分布（24h / 7d 切换）
- **代码产出**：每天每个工具往文件里写进了多少行，可按项目下钻、按文件类型（代码/文档/配置）筛。数字来自工具自己记录的结构化补丁，不是估算——但也因此抓不到子代理之外的 shell 写入
- **成本**：按项目展示「等价 API 成本」（订阅制实际是固定月费，这里折算按量付费价，用于衡量额度消耗），可下钻到每个模型的输入/缓存/输出。缓存读取按输入价 0.1×、缓存写入 1.25× 计，避免把海量缓存读取当常规输入而高估近 10 倍。费率表见 [src/lib/pricing.ts](src/lib/pricing.ts)
- **明细**：按天列出消费清单
- **账单**：每月订阅支出 vs 等价 API 成本，算回本倍数并按工具拆分
- **消耗预测**：按最近 1 小时速度线性外推，提示「会不会在刷新前耗尽」
- **AI 简报**：定期调用 `claude -p --model haiku` 解读数据生成中文简报——复用 Claude 订阅额度，不需要 API key；AI 不可用时显示纯计算的兜底摘要

## 数据源

| 工具 | 额度 | 用量 token | 代码产出 |
|------|------|-----------|---------|
| Claude Code | 需自行配置额度接口（第 4 步），不配则留空 | `~/.claude/projects/**/*.jsonl` | 同左，用 `structuredPatch` |
| Codex | 会话日志里的 `rate_limits` | `~/.codex/sessions/**/*.jsonl` | 同左，用 `patch_apply_end` |
| Antigravity (Gemini) | **无** —— 它不把额度落到本地任何地方 | **无** —— 不提供 token 数据 | `~/.gemini/antigravity-ide/conversations/*.db` |

Antigravity 那两个「无」不是采集器没做，是数据压根不存在。账单页因此把它标为「用量不可折算」而不是「闲置」——付了钱又在用，只是无法折算成等价成本。想看额度只能去 `antigravity.google/g1-credits` 页面。

采集器随 Next.js 进程启动，每 60 秒一轮。活跃会话按字节偏移增量读，只吃新追加的那几 KB。历史数据存 `data/usage.db`（SQLite，已 gitignore）。

## 全部环境变量

都写在 `.env.local`，完整样例见 [.env.example](.env.example)。

| 变量 | 说明 |
|------|------|
| `AIUSAGE_CLAUDE_USAGE_URL` | 额度接口地址（见第 4 步） |
| `AIUSAGE_CLAUDE_TOKEN_CMD` | 打印访问令牌的 shell 命令（见第 4 步） |
| `AIUSAGE_CLAUDE_USAGE_HEADERS` | 额度接口的附加请求头，JSON 对象 |
| `AIUSAGE_DB_PATH` | 数据库位置，默认 `<仓库>/data/usage.db` |
| `AIUSAGE_CLAUDE_BIN` | `claude` 可执行文件路径，供 AI 简报调用 |
| `AIUSAGE_CLAUDE_TRUSTED_SINCE` | `YYYY-MM-DD`，此日期之前的 Claude 事件不参与统计。**默认关闭** |
| `AIUSAGE_COST_CALIBRATION_AT` | ISO 时刻，此刻之前生成的 AI 简报一律作废。**默认关闭** |

最后两个是给「数据出过事故」的情况准备的——比如采集器的去重键换过、某段时间的原始日志被证实重复计数导致成本虚高，而原始 JSONL 通常只保留几十天、过期就无法重采。默认一律不设限：写死任何日期都会让你的历史数据凭空从统计里消失。

## 常见问题

- **Claude 卡片显示「未配置额度来源」**：默认状态，不是故障。按第 4 步配置即可；不配的话 token、成本、代码产出照常统计
- **账单页说「还没登记月费」**：按第 3 步去「管理订阅」填金额。首次运行播下的三条记录金额都是 0
- **取令牌的命令若访问钥匙串**：首次运行会弹系统授权框，选「始终允许」
- **Codex 卡片提示「数据可能过期」**：最近 24 小时没有新 Codex 会话，数字来自最后一次会话
- **AI 简报失败**：确认 `claude` 命令可用且订阅额度未耗尽；失败时自动显示兜底摘要。可用 `AIUSAGE_CLAUDE_BIN` 指定它的路径
- **历史数据看起来全没了**：多半是 `AIUSAGE_DB_PATH` 没指对，程序会安静地新建一个空库。用 `install-launchd.sh` 生成的配置不会有这个问题
- **改了 `.env.local` 没生效**：环境变量在进程启动时读取，需要重启。launchd 托管下用 `launchctl kickstart -k gui/$UID/com.aiusage.dashboard`

## 开发

```bash
npm test        # vitest：解析器 / 存储层 / 采集调度 / 计费 / 预测，357 例
npm run lint
npm run build
```

## 许可

MIT，见 [LICENSE](LICENSE)。

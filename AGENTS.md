# AGENTS.md

给在这个仓库里工作的代理与人看的协作约束，与各自的全局约定叠加生效。

## 项目是什么

基于 Cloudflare Workers 的自动化任务集合：若干平台的每日签到或每日任务、v2ex 签到、域名可注册检测。TypeScript，wrangler 构建与部署，vitest 测试，没有前端构建步骤。

| 路径 | 放什么 |
| --- | --- |
| `src/index.ts` | Worker 入口：根路径发控制台页面，`/<平台>/…` 转发给平台模块，`/api/…` 是外壳自己的接口（整轮运行、启用停用、备份） |
| `src/shell.ts` | 平台模块的环境适配（`traeEnv` 等）与整轮运行 `runAll` |
| `src/runner.ts` | 整轮运行的调度：任务清单、批次推进、结果合并。账号按 `<平台>:index:accounts` 列出，每个账号在自己的调用里跑 |
| `src/vault.ts` | 平台清单 `PLATFORMS`、共享的账号存储 `vaultFor`、同账号判重与凭据覆盖 |
| `src/platforms/<平台>/` | 各平台模块，对外只导出 `fetch`，各自带测试 |
| `src/platforms/v2ex/` | v2ex 签到 |
| `src/find/domain.ts` | 域名可注册检测 |
| `src/notify/` | 通知渠道的发送与汇总文本 `formatReport` |
| `src/backup/` | 备份的导出与导入 |
| `src/console/page.ts` | 内联的控制台页面，是一个模板字符串 |
| `src/core/` | 加密、KV 视图、鉴权、时间、HTTP 响应、通知里账号行的文案 |

## 平台清单

唯一的来源是 `src/vault.ts` 的 `PLATFORMS`，`Platform` 类型由它派生。目前：

| 名称 | 清单里的名字 | KV 前缀 | 登录方式 |
| --- | --- | --- | --- |
| Trae | `trae` | `trae:` | 抖音扫码 |
| WorkBuddy | `wb` | `wb:` | 微信扫码 |
| Qoder（国内版） | `qoder` | `qoder:` | 设备授权 |
| MoSS | `moss` | `moss:` | 粘贴 Cookie |
| AtomGit | `atomgit` | `atomgit:` | 粘贴 Cookie |
| CodeArts | `codearts` | `codearts:` | 粘贴 Cookie |
| v2ex | `v2ex` | `v2ex:` | 粘贴 Cookie |
| 网易云音乐 | `netease` | `netease:` | 粘贴 Cookie |

域名检测没有账号，不在这张清单里，键是 `domains` 与 `domain:state`。

## 约束：新增平台后必须同步的事

新增平台时先把平台加进 `PLATFORMS`，再按下面三节逐项做完。三节缺一不可，不因为「只是加个平台」而跳过。

**新平台的 `/api/run` 必须支持 `?id=<账号id>`**：只跑这一个账号，其余账号不碰，返回结构不变。调度层按账号把整轮拆成多次调用执行（单次调用的子请求数有上限），不支持 `id` 的平台会被按账号重复跑整遍。账号索引要落在 `<平台>:index:accounts`，调度层只读它列任务。

### 一、备份与恢复必须支持新平台

- **账号记录必须用共享存储**：`vaultFor(env, "<平台>")`，键落在 `<平台>:` 前缀下。导出、合并导入、覆盖导入与导入结果都按 `PLATFORMS` 遍历这张存储，这样做之后备份自动覆盖新平台。新平台另起一套存储，就不会进备份。
- **不要把新平台加进 `src/backup/envelope.ts` 的 `BASELINE_PLATFORMS`**。那张表是备份格式第 1 版的基线，用来判定「是不是本系统的备份」。新平台属于后加入的平台，旧备份里没有它时按空账号处理。
- **必须补 `src/backup/backup.test.ts`**：`emptyAccounts()`、`legacyAccounts()` 的 `Exclude<…>`、`seedEveryPlatform()`，以及「每个平台各写一条账号」的导出用例。前两个带类型约束，漏了类型检查不过。
- **新平台有账号记录之外的持久数据时**（新的 KV 键），要加进导出与导入，并处理旧备份里没有这一项的情况，同时在规格 `data-backup` 里补上要求。
- 验证：`npx vitest run src/backup/backup.test.ts`。

### 二、README.md 必须同步

按章节逐个检查，新平台涉及哪一处就改哪一处：

- 开头的一句话与「当前支持」表
- 部署：新平台有可选或必填的环境变量时补 Secret；定时任务表
- 控制台：「全部签到」与标签页的说明、状态含义表、新增「添加 X」小节、「重新添加同一个账号」（写明认不认得出同一个账号）
- 通知：汇总示例，以及带数量的表述
- 账号的启用与停用：`platform` 的取值
- 备份与迁移：包含范围、导入结果的示例
- 常见问题、风险声明、各平台的诊断接口

### 三、本文件必须同步

更新「平台清单」表。新平台改变了目录结构、平台清单的分布或备份的做法时，相应章节一并改。

### 其它各有一份平台清单的地方

`PLATFORMS` 之外，下面这些地方各自手写了一份清单，新增平台时逐个加上：

| 文件 | 要改什么 | 漏了会怎样 |
| --- | --- | --- |
| `src/vault.ts` | `PLATFORMS`、`INFO`（HKDF info） | 其余都无从谈起；`INFO` 漏了类型检查不过 |
| `src/shell.ts` | `xxxEnv(env)`、`runAll` 里的平台数组 | 定时任务、外部调度与「全部签到」不跑它 |
| `src/index.ts` | `/<平台>/` 前缀转发 | 它的全部接口返回 404 |
| `src/notify/report.ts` | `PLATFORM_LABEL`，汇总也按它遍历 | 类型检查不过 |
| `src/console/page.ts` | 标签页、面板与列表渲染、状态词、`API_URL`、顶栏统计、「全部签到」后的错误汇总、标签切换里的平台数组、页面 `<title>` | 控制台里看不到它 |
| `src/backup/export.ts` | `LABEL`（导出时的平台名） | 类型检查不过 |
| `wrangler.jsonc` | 只有注释，尽量不写数量 | 无 |

## 写文档与注释

把平台数量和列举写死在文字里，是这些文档过时的原因。新写的内容尽量用「全部平台」「平台清单」；确需写数量或列举时，改完在全文搜一遍旧的数量词与旧的列举，逐处确认。

## 规格走 OpenSpec

仓库里若有 `openspec/`（本仓库的设置是本地保留、不入库，克隆下来的仓库里没有），改动先落到 `openspec/changes/<变更名>/`（proposal、design、tasks、specs）再实现。新增平台是一个变更：新增能力 `<平台>-checkin`，同时修改 `checkin-schedule`、`checkin-notify`、`checkin-console`、`credential-vault`，涉及备份时还有 `data-backup`。

## 交付前

```bash
npm test
npx tsc --noEmit -p .
npx wrangler deploy --dry-run
openspec validate <变更名> --strict
```

## 不要做的事

- **凭据不进仓库**：真实的 Cookie、令牌、手机号、账号信息不写进代码、测试、文档与提交信息，测试和文档里用假数据。`.dev.vars` 存本地 Secret，已被 git 忽略。
- **别拿本地开发实例试运行接口**：`npm run dev:local`（端口 17388）读的是 `.dev.vars` 与本地 KV，里面可能有真实账号。`/api/run-all`、`/cron`、`/__scheduled` 与各平台的 `/api/run` 会真的去各平台签到，并真的发通知。

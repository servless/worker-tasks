# 自动化任务

基于 Cloudflare Workers 的自动化任务集合：七个平台的每日任务（Trae、WorkBuddy、Qoder、MoSS、AtomGit、CodeArts、网易云音乐）、v2ex 签到与域名可注册检测。

## 当前支持

| 任务 | 简介 | 凭据获取方式 |
| :--- | :--- | :--- |
| [Trae](https://www.trae.cn) 每日签到 | 领取每日积分 | 控制台内抖音扫码 |
| [WorkBuddy](https://copilot.tencent.com) 每日签到 | 每日签到与连签 | 控制台内微信扫码 |
| [Qoder](https://qoder.com.cn) 每日领取 | 领取每日 credits（国内版） | 控制台内设备授权 |
| [MoSS](https://create.moss.cn) 每日登录奖励 | 触发每日登录奖励并记录积分余额 | 浏览器登录后粘贴 Cookie |
| [AtomGit](https://atomgit.com) 每日任务 | 签到、分享、查看热门项目、Star，并领取任务积分 | 浏览器登录后粘贴 Cookie |
| [CodeArts](https://devcloud.cn-north-4.huaweicloud.com) 每日领取 | 领取华为云 DevCloud 的每日活动奖励 | 浏览器登录后粘贴 Cookie |
| [v2ex](https://v2ex.com) 签到 | 每日登录奖励 | 浏览器登录后粘贴 Cookie |
| [网易云音乐](https://music.163.com) 每日签到 | 积分商城签到领云贝 | 浏览器登录后粘贴 Cookie |
| 域名可注册检测 | 查询域名此刻能否注册，逐个添加、可停用 | 不需要凭据，控制台「域名」标签页里添加 |

七个平台与 v2ex 共用一套部署、一个 KV 与一个控制台，账号数据按 `trae:` / `wb:` / `qoder:` / `moss:` / `v2ex:` / `atomgit:` / `codearts:` / `netease:` 前缀隔离；域名列表在 KV 的 `domains`，检测结果在 `domain:state`。

## 部署

### 方式一：命令行（推荐）

1. 安装依赖并登录：

   ```bash
   npm install
   npx wrangler login
   ```

2. 创建 KV 命名空间（若已有可跳过）：

   ```bash
   npx wrangler kv namespace create data
   ```

   把输出的 `id` 填进 `wrangler.jsonc` 的 `kv_namespaces`：

   ```jsonc
   "kv_namespaces": [
     { "binding": "data", "id": "<你的 KV id>" }
   ]
   ```

3. 设置三个 Secret：

   ```bash
   # 主密钥：32 字节随机值的 base64（44 字符、以 = 结尾）
   # 浏览器 F12 → Console 执行：
   # btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
   npx wrangler secret put MASTER_KEY

   # 控制台登录密码
   npx wrangler secret put ADMIN_TOKEN

   # 外部调度口令（可选，不设则回退 ADMIN_TOKEN）
   npx wrangler secret put CRON_SECRET
   ```

   > `CRON_SECRET` 也被当作「执行口令」：定时任务内部调用签到接口时用它即可，所以只设 `CRON_SECRET`、没设 `ADMIN_TOKEN` 时任务照跑，但控制台无法登录。

   > `MASTER_KEY` 丢了，KV 里的令牌就再也解不开，只能把所有账号删掉重新扫码。**存进密码管理器。**

4. 部署：

   ```bash
   npx wrangler deploy
   ```

   成功后访问 `https://tasks.<你的子域>.workers.dev`。

### 方式二：GitHub Actions

1. 在 Cloudflare 获取 `CLOUDFLARE_API_TOKEN`，添加到仓库 Secrets：
   `https://github.com/<ORG>/<REPO>/settings/secrets/actions`
2. 在 Cloudflare 控制台为 Worker 配置 `MASTER_KEY`、`ADMIN_TOKEN`、`CRON_SECRET`，并绑定 KV（变量名 `data`）。
3. 推送到 `main` 或 `test` 分支自动部署（见 `.github/workflows/build-deoply.yml`）。定时任务随部署一起写上去，不用在控制台里另配，见下文「定时任务」。

### 定时任务

两种触发方式：Cloudflare 自带的 Cron（随部署配好，推荐）和外部调度器（见下文「外部调度」）。两者跑的是同一套任务，同时开着也只是多跑一遍，不会重复领取。

#### 整轮运行怎么执行

Cloudflare 按**单次调用**限制子请求数（免费版 50、付费版 1000），这个上限不能通过配置调高。整轮运行因此拆成多次调用执行：调度调用只负责列出任务与汇总，每个账号（或每 10 个域名）在自己的调用里跑，带账号凭据去请求平台的那一步不再挤在同一次调用里。

`wrangler.jsonc` 里的 `services` 自绑定（`self` → `tasks`）就是为此准备的，随部署一起生效。去掉这一项时各任务在同一次调用里跑完，账号多了会撞上子请求上限，报 `Too many subrequests by single Worker invocation`。

调度用的运行状态暂存在 KV 的 `run:<编号>` 键里，1 小时后自动过期，不进备份。

#### Cloudflare Cron

`wrangler.jsonc` 里配了两条（Cloudflare 的 Cron 只认 UTC，北京时间 = UTC + 8）：

| Cron | 北京时间 | 作用 |
| :--- | :--- | :--- |
| `10 0 * * *` | 08:10 | 七个平台签到 + v2ex + 域名检测 |
| `20 2 * * *` | 10:20 | 七个平台补跑（Qoder 的活动 10:00 后才下发；AtomGit 补领上一轮没领到的积分） |

每条 cron 跑完整套任务，最后发**一条**汇总通知；域名出现可注册或预删除时再单独提醒一条。

签到接口是幂等的，同一天多跑几次不会重复领取；已完成的账号会自动跳过。

AtomGit 每轮都会判断一次有没有待领取的积分：上一轮里某一步失败、之后重试成功的任务，会在下一轮被领取。

**改时间、增删都在 `wrangler.jsonc` 里改。** 每次 `npx wrangler deploy`（包括推送后 GitHub Actions 的那次部署）都会把线上的定时触发器整体换成 `triggers.crons` 里的值。在控制台里手动加的，下次部署就被覆盖；想全部去掉，把 `crons` 写成空数组 `[]`。

当前生效的是哪几条，在控制台看得到：**Workers & Pages** → 你的 Worker → **Settings → Triggers → Cron Triggers**。

> 改动不会立刻生效：新增、修改、删除最长要 15 分钟才同步到全网，这期间可能错过一次，到下一个时间点才照常触发。

> 表达式是五段「分 时 日 月 星期」，没有秒位。星期从 `1`（周日）数到 `7`（周六），和 Linux 的 crontab 不同；只在工作日跑可以写 `10 0 * * mon-fri`。

Cloudflare Cron 不经过 `/cron` 接口，用不到 `CRON_SECRET`：只设 `ADMIN_TOKEN` 也能跑。

**没按时跑怎么查**：控制台 **Settings → Trigger Events → View events** 列出最近的定时调用（保留最近 100 次）。有调用记录但账号没签上，看 Worker 的 **Logs** 与收到的汇总通知：单个账号的原因写在通知的明细行里，整轮出错时日志里有一条 `scheduled failed`。

#### 本地试跑

不用等到时间点，本地可以手动触发一次：

```bash
# npm run dev:local 启动时带了 --test-scheduled，才有这个地址
curl "http://127.0.0.1:17388/__scheduled?cron=10+0+*+*+*"
```

返回 `Ran scheduled event` 就是触发了。任务在后台跑，这个请求不等结果，跑完看通知或控制台里的列表。

> **这是真的跑一轮**：本地 `.dev.vars` 与 KV 里的账号会真的去各平台签到，配置了通知渠道也会真的发。

`cron` 参数只是告诉 Worker 是哪一条触发的，本项目不按它区分，填哪条都是跑完整套任务（含域名检测）。用 `npm run dev`（没带 `--test-scheduled`）时换成 `/cdn-cgi/local/scheduled`，效果相同：

```bash
curl "http://127.0.0.1:8787/cdn-cgi/local/scheduled?cron=10+0+*+*+*"
```

## 控制台

打开 Worker 根路径，输入 `ADMIN_TOKEN` 登录。

- 顶栏「今日已签」是七个平台合计，只算启用中的账号
- 「全部签到」全部平台与 v2ex 一起跑，不含域名检测；标签页上的数字是各平台当日已签数（AtomGit 是当天四个任务都做完的账号数），域名标签页是「可注册数 / 启用中的域名数」。执行与结果都在页面顶部的 Toast 里展示：进行中、全部成功、或有异常时逐行列出出错的平台与账号。账号很多时整轮可能跑不完一个请求的时间：接口最多等 80 秒，超时返回已完成的部分并在 Toast 里说明，其余任务在后台跑完，跑完照常发汇总通知
- 账号支持就地改名、删除与停用；停用的账号不参与任何运行，见下文「账号的启用与停用」。域名支持逐个添加、移除与停用，见下文「域名可注册状态」
- 登录态失效后直接重新添加一次就行：Trae、WorkBuddy、Qoder、MoSS、AtomGit 会认出是同一个平台账号，只更新凭据，备注、停用状态与累计签到都保留，见下文「重新添加同一个账号」。CodeArts 与 v2ex 认不出，要先删掉旧账号
- 各平台列表都有「累计签到」列：本系统替该账号成功签到的累计次数，按北京时间每个自然日最多计一次，从用上本系统起统计。Qoder 的「累计积分」列是它的累计积分余额，与签到次数是两回事
- 顶栏「备份」用来导出或导入全部数据，见下文「备份与迁移」
- 点「刷新」重新拉取当前标签页的列表：按钮先禁用并显示「刷新中…」，完成后短暂显示绿色的「已刷新」，再恢复为「刷新」；拉取失败时原因显示在按钮下方
- 操作结果显示在页面顶部的提示条里，几秒后自动消失：绿色对勾是成功，转圈是进行中，黄色叹号是要注意（比如导出时有记录被跳过），红色叉是出错。删除账号、移除域名、退出登录与覆盖导入会先弹出页面内的确认框，写明后果并点名要删的账号或域名；点「取消」、按 Esc 或点确认框外面都不执行。删除类操作的确认按钮是红色的，确认框刚打开时焦点在「取消」上，直接按回车不会误删
- 状态含义：

| 状态 | 含义 |
| :--- | :--- |
| 已签 | 今天签上了，下方显示到账金额（MoSS 显示积分余额） |
| 已完成 | AtomGit：当天的签到、分享、查看热门项目、Star 都做完了 |
| 部分完成 | AtomGit：今天有的任务步骤成了、有的没成，下方说明是哪一步、什么原因 |
| 今日未做 | AtomGit：今天还没有跑过 |
| 今日未签 | 还没跑，或还没到定时时间 |
| 无可领 | 接口通了但没有可领项，下方一行说明接口返回了什么 |
| 限流 N 分钟 | 服务端限流，已按账号冷却，到点自动重试 |
| 待确认 | 提交成功但没收到回执，下一轮再查 |
| 签到失败 | 请求出错，下方显示原因 |
| 令牌失效 | 登录态失效，重新添加一次即可续上，见下文「重新添加同一个账号」 |
| 可注册 / 预删除 / 已注册 / 检测失败 / 未检测 | 域名：上一次检测的结果，含义见下文「域名可注册状态」 |
| 已停用 | 账号或域名被停用，不参与任何运行；最右边的「启用」可以恢复 |

### 添加 Trae（抖音扫码）

点「添加账号」→ 抖音扫码确认 → 浏览器会跳到一个**打不开的** `127.0.0.1` 页面（正常）→ 复制地址栏整段链接，回到控制台粘到右侧输入框（粘贴即生效）。

> 粘的是扫码之后 `127.0.0.1:17388/...` 的地址，不是前面授权页的地址。

### 添加 WorkBuddy（微信扫码）

点「添加账号」→ 新窗口打开官方登录页 → 微信扫码确认 → 账号自动出现，窗口自动关闭。二维码约 5–6 分钟有效。

### 添加 Qoder（国内版设备授权）

点「添加账号（国内版）」→ 在新窗口登录并确认授权 → Worker 轮询到结果后自动入库。

如果账号只能看到营销活动、拿不到每日 credits，需要补「设备通行证」三件套（可选 Secret，必须同时配置才生效）：

```bash
npx wrangler secret put QODER_MACHINE_TOKEN
npx wrangler secret put QODER_MACHINE_CODE
npx wrangler secret put QODER_MACHINE_TYPE
```

这三个值由本机 Qoder 客户端的 runtime-info 组件生成，Worker 无法自行伪造；缺任意一个，服务端只会下发营销活动。配置后用 `GET /qoder/api/inspect?id=<账号id>` 核对活动条数与 `sentHeaders`。

### 添加 MoSS（粘贴 Cookie）

MoSS 的密码登录强制过阿里云验证码，自动化做不了，所以账号来自浏览器登录后的 Cookie：

1. 在浏览器里登录 [create.moss.cn](https://create.moss.cn)。
2. 按 F12 打开开发者工具 → **Network** → 刷新页面 → 点任意一个发往 `create.moss.cn/api/` 的请求 → 在 **Request Headers** 里找到 `Cookie`，整段复制。
3. 回到控制台的 **MoSS** 标签页，粘贴到文本域，点「添加账号」。保存时会当场签到一次，余额直接显示在列表里；备注留空时，自动用平台用户名（`username`）作为备注。

添加时系统会带着这份 Cookie 向平台核对登录态，核对通过才保存。保存的只是其中的 `access_token` 与 `refresh_token`（加密存储），统计类 Cookie 会被丢弃。

- 连 `refresh_token` 一起粘贴：访问令牌（14 天）到期后会自动续期，之后不用再管。
- 只粘贴了 `access_token`：能用到它过期为止，之后会提示「令牌失效」，需要重新粘贴。
- 「已签」下方是当天签到得到的积分（如 `+50 积分`，写法同 WorkBuddy），「余额」列是钱包接口返回的积分余额。「已签」表示今天已经带着登录态访问过钱包接口。
- 两个数都来自钱包接口：余额取总剩余积分，`+N` 取「每日登录奖励」这个来源当前的剩余积分。钱包里找不到这个来源时不显示 `+N`，也不估算。
- 余额不是只在签到那一刻取：打开或刷新列表时，当天已签到的账号会再向钱包接口查一次（一分钟内不重复，余额为 0 的每次都查），签到时还没到账的奖励，到账后刷新页面就能看到。每轮定时运行跳过当天已签的账号时也会再查一次，所以第二轮（10:20）通知里的余额是奖励到账后的值。当天还没签到的账号不会在加载列表时查询，因为访问钱包接口就是签到。
- 想看余额的来源明细，用 `GET /moss/api/inspect?id=<账号id>`。

### 添加 AtomGit（粘贴 Cookie）

AtomGit 的账号同样来自浏览器登录后的 Cookie：

1. 在浏览器里登录 [atomgit.com](https://atomgit.com)。
2. 按 F12 打开开发者工具 → **Network** → 刷新页面 → 点任意一个发往 `atomgit.com` 的请求 → 在 **Request Headers** 里找到 `Cookie`，整段复制。
3. 回到控制台的 **AtomGit** 标签页，粘贴到文本域，点「添加账号」。保存时会当场跑一轮今天的任务，各步骤的结果与积分余额直接显示在列表里；备注留空时，自动用平台用户名（`username`）作为备注。

添加时系统会带着这份 Cookie 向平台核对登录态，核对通过才保存。保存的只是其中的 `GITCODE_ACCESS_TOKEN` 与 `GITCODE_REFRESH_TOKEN`（加密存储），其余 Cookie 会被丢弃。

- 连刷新令牌一起粘贴：访问令牌（37 天）到期后会用刷新令牌自动续期。只粘贴了访问令牌的，能用到它过期为止，列表里会一直提示「未提供刷新令牌」。
- **「今日」一列**是四个任务步骤各一枚标记：签到、分享、查看热门、Star。绿色是完成，红色是失败，鼠标悬停看说明；下方是今日所得（当天签到到账与领取到账的积分，如 `+37 积分`）。
- 状态下方只写需要注意的事：哪一步失败了、为什么，或者整轮没跑起来的原因；全部成功时不写，今日所得与余额已经在各自的列里。通知里的 AtomGit 行也是同样的写法：有失败的步骤先点名，最后是 `+37 积分 · 余额 1147`。
- **分享与查看热门项目依赖平台的前端上报**：这两项平台不看接口有没有被调用，而是看页面上发出的埋点。系统按你点「去完成」之后的操作顺序把上报一起发出去，再以平台返回的任务状态确认完成。平台改了埋点时，这两步会显示「平台未确认完成」，签到、Star 与领取不受影响。
- 「余额」列是平台返回的积分余额。
- 想看每个任务此刻的状态与最近的积分流水，用 `GET /atomgit/api/inspect?id=<账号id>`。

### 添加 CodeArts（粘贴 Cookie）

CodeArts（华为云 DevCloud）的账号同样来自浏览器登录后的 Cookie：

1. 在浏览器里登录 [DevCloud 控制台](https://devcloud.cn-north-4.huaweicloud.com/chat/home)。
2. 按 F12 打开开发者工具 → **Network** → 刷新页面 → 点任意一个发往 `devcloud.cn-north-4.huaweicloud.com` 的请求 → 在 **Request Headers** 里找到 `Cookie`，整段复制。
3. 回到控制台的 **CodeArts** 标签页，粘贴到文本域，点「添加账号」。保存时会当场领取一次今日奖励，结果直接显示在列表里；备注留空时，自动用「CodeArts-」加账号 id 后四位作为备注。

整段 Cookie 与其中的 `cftk` 令牌都会加密保存，界面不回显明文。CodeArts 没有已知的只读校验接口，Cookie 是否有效以添加后当场领取的那一轮结果为准；平台提示未授权时，账号会标成「Cookie 失效」，重新登录后先删掉旧账号，再粘贴新的 Cookie（CodeArts 认不出同一个账号，直接添加会多出一条）。

- 每天领取用的幂等键按账号按天固定：同一天的重试与补跑用同一个键，平台不会重复发放。
- 当天已领取的账号在定时任务里自动跳过；想再试一次用「立即运行」（强制模式，幂等键不变，以平台答复为准）。平台提示「尚未到达权益刷新时间」说明当天已经签过，按「今日已完成」处理，不算失败。
- 列表的「余额」列是权益包的总剩余积分（含签到奖励）：领取后、当天已签的账号在每轮运行后自动查询，点「刷新」也会重查（一分钟内不重复）；还没查到时显示 —。

### 重新添加同一个账号

登录态失效后不用先删后加：Trae、WorkBuddy、Qoder、MoSS、AtomGit 会用平台给出的账号标识认出这是同一个账号，把新的凭据写回原来那条记录。

- **保留的**：备注、启用状态、累计签到、今日已签、余额。列表里仍然只有一个账号。
- **换掉的**：令牌；Trae 连同设备密钥，Qoder 连同机器码。这次没带刷新令牌的，原来那份也会清掉，以这次为准。
- **备注**：这次填了才改，留空就沿用原来的。
- **停用的账号**：重新添加后仍然停用，系统不会用它的凭据访问平台；要用它先点「启用」。
- 添加成功后的提示会写「已更新「某某」的登录凭据」，而不是「已保存为」。
- 这个功能上线前添加的老账号没有账号标识，认不出来：重新添加会多出一条，把旧的那条删掉即可，之后就能认出了。
- CodeArts 与 v2ex 认不出同一个账号，仍然每次新建：CodeArts 没有任何能识别账号的上游信息，v2ex 的添加接口不访问平台。这两个平台的旧账号要先删掉再添加。

## 通知

点击控制台右上角「通知」打开弹窗：用下拉框切换渠道填写参数，底部的「启用渠道」勾选哪些参与推送。渠道再多也不会把弹窗撑长。填完点「发测试」即可验证；全都不勾就静默跳过。操作结果用页面顶部的 Toast 提示，不会挡住按钮。

**定时任务只发一条消息**，八个部分合在一起：

```
📋 签到完成 · 12-05 10:20
Trae        ✅ 2/2 · 新签 1 · 已签 1
   · 主号 +30 积分 · 余额 1250
   · 小号 已签 · 余额 980
WorkBuddy   ✅ 1/1
   · 主号 +100 积分 · 余额 1500
Qoder       ⚠️ 0/1 · 失败 1
   · 主号 凭证已失效，请重新添加账号
MoSS        ✅ 1/1 · 已签 1
   · 主号 已签 · 余额 150
AtomGit     ✅ 1/1
   · 主号 +37 积分 · 余额 1147
CodeArts    ✅ 1/1
   · 主号 已领取 · 余额 1200
网易云音乐  ✅ 1/1
   · 主号 +5 积分
v2ex        ✅ 1/1
   · 主号 +28 积分 · 余额 12 金币 340 铜币
域名         ⚠️ 2 个 · 可注册 1
```

每个平台先是汇总行（已处理 / 总数，以及新签、已签、失败的各多少），下面**每个账号一行**，八个平台一个写法：

- 本轮签到成功：`+N 积分 · 余额 X`
- 当天早已签过（第二轮定时、强制重跑）：`已签 · 余额 X`，汇总行里算进「已签」
- 平台不返回每次领到多少的（CodeArts）：`已领取 · 余额 X`；v2ex 的到账数读自领取落地页（领取请求被拦截时改用余额页当日的发放记录确认），同样写 `+N 积分 · 余额 X`
- 失败、令牌失效、被限流或还在等平台确认：直接写原因

平台给不出的项不写：Qoder 的接口不返回余额，就不写余额。不显示估算的数字。

**账号有多少列多少**，不按数量截断，也不会用「还有 N 个」代替明细；域名里可注册、预删除、检测失败的同样全部列出。单行太长时截到 90 字。账号很多时这条消息会相应变长。

域名出现**可注册**或**预删除**时，会额外再推一条 `🔔` 开头的提醒：Bark 带响铃、ntfy 用高优先级。停用的域名不计入「域名」那一行，也不触发这条提醒；有停用的域名时行尾注明「停用 N」，全部停用时写「没有启用的域名」。

| 渠道 | 需要填 |
|---|---|
| Telegram | Bot Token + Chat ID |
| QQ 官方机器人 | AppID + AppSecret + OpenID |
| Bark | 设备 Key（可选自定义服务器） |
| Lark | 群机器人 Webhook（可选签名密钥） |
| 飞书 | 群机器人 Webhook（可选签名密钥） |
| 钉钉机器人 | Webhook（可选加签密钥） |
| ntfy | Topic（可选自建服务器、访问令牌） |

### Telegram

1. 找 [@BotFather](https://t.me/BotFather) 发 `/newbot`，拿到 `123456:ABC...` → 填 **Bot Token**
2. 先给 bot 发一条消息，再打开 `https://api.telegram.org/bot<token>/getUpdates`，找到 `"chat":{"id":123456789}` → 填 **Chat ID**

### QQ 官方机器人

1. 到 [q.qq.com](https://q.qq.com) 创建机器人，拿到 **AppID** 与 **AppSecret**
2. 在本机获取 OpenID（不需要域名、不需要备案）：

   ```bash
   curl -O https://你的域名/qq/openid-helper.mjs
   node openid-helper.mjs <AppID> <AppSecret>
   ```

   脚本会连上 QQ 的 WebSocket 网关，60 秒内用手机 QQ 给机器人发一条私聊消息，终端会打印 `user_openid`。复制填进控制台。

> 官方对主动消息有频次限制；QQ 用户需在机器人设置里允许主动发送消息。

### Bark

Bark App → 设置 → 复制推送 Key 填进 **设备 Key**。用官方 `api.day.app` 时服务器留空；自建服务填自己的域名（如 `bark.example.com`）。

### Lark / 飞书

群聊 → 设置 → 群机器人 → 添加「自定义机器人」，把 Webhook 地址整段填进去。Lark 用 `open.larksuite.com`，飞书用 `open.feishu.cn`，服务会按域名自动区分。

安全设置如果选了「签名校验」，把对应的密钥填到 **签名密钥**。服务会按飞书规则生成 `timestamp` + `sign` 放进请求体（以 `timestamp\nsecret` 为密钥对空串做 HMAC-SHA256）。

### 钉钉机器人

群设置 → 机器人 → 添加自定义机器人，复制 Webhook（`https://oapi.dingtalk.com/robot/send?access_token=...`）。

安全设置建议选「加签」，把 `SEC` 开头的密钥填到 **加签密钥**；选「自定义关键词」时，关键词需能匹配汇总文本里的「签到」。

### ntfy

手机装 [ntfy](https://ntfy.sh) App，订阅一个 Topic，把 Topic 填进控制台即可。

- 用官方实例时**服务器**留空；自建实例填自己的域名（如 `ntfy.example.com`）。
- **Topic** 也可以直接粘贴整段地址（`https://ntfy.sh/my-topic`），服务会自动拆出服务器和主题。
- 自建实例开了鉴权时，把访问令牌填到 **访问令牌**，会以 `Authorization: Bearer <token>` 发送。

> 公开实例上的 Topic 等于密码，起一个别人猜不到的名字，否则任何人都能订阅。

## v2ex 与域名检测

控制台新增了 **v2ex** 标签页，和其他平台一样支持**多账号**：

- 右侧粘贴 Cookie、填备注，点「添加账号」；可添加任意多个。
- 账号开启了两步验证（2FA）时，请求 IP 变化（比如从 Worker 的数据中心 IP 发起）会被 v2ex 要求二次验证。把 v2ex 设置 → 两步验证里的 Base32 密钥填到「TOTP 密钥」，签到会自动算动态码过验证；不想填就在 v2ex 设置里关闭两步验证。TOTP 密钥与 Cookie 一样加密保存，界面不回显。
- 给已有账号补、改或清 TOTP 密钥不用重新添加（签到统计都保留）：`POST /v2ex/api/totp`，body 为 `{"id":"账号id","totpSecret":"Base32密钥"}`，密钥留空即清除；鉴权与其它接口相同（`X-Admin-Token`）。
- 动态码总对不上时，用诊断接口看服务器时间与前后各两个时间窗的码：`GET /v2ex/api/totp-preview?id=账号id`。返回里 `windows` 的某个码和手机验证器当前显示一致 → 只是时间偏差；全都不一致 → 密钥不对。
- 备注点击即可修改（回车保存），每行的「删除」移除账号。
- 「立即签到」遍历所有账号，逐条显示结果；当天已签的会自动跳过。
- 签到成功后会顺带读取一次账户余额页，把金币 / 铜币记在账号上，显示在「余额」列；读取失败不影响签到结果。
- Cookie 用 AES-GCM 加密保存，界面不回显明文；保存时自动精简到 v2ex 会话用到的键（`PB3_SESSION`、`A2` 等），减少无关 Cookie 带来的脚本特征。
- 领取请求偶尔会被站点防护拦掉，但奖励可能已经到账：这时会再查一次余额页，用当天的「每日登录奖励」发放记录确认，避免把成功误报成失败。

## 域名可注册状态

控制台的 **域名** 标签页，一个一个地添加要关注的域名：

- 右侧填一个域名，点「添加域名」或按回车。保存后立刻检测一次，结果直接出现在列表里；之后由定时任务每天检测一次。
- 粘贴完整网址也可以，保存的是主机名（`https://www.example.com/x` → `www.example.com`），并自动转成小写、去掉末尾的句点。明显不是域名的会被拒绝并提示；已经在列表里的提示「已经在域名列表里」。
- 列表显示 **可注册 / 预删除 / 已注册 / 检测失败 / 未检测**，以及 EPP 状态、到期时间、上次检测时间。
- **预删除**指域名处于赎回期（`redemptionPeriod`）：已过期但还没被释放，过些天会被删除重新开放注册，是抢注的窗口期 —— 这类域名会额外推一条高优先级提醒。
- 暂时不想盯着的域名，点那一行的「停用」：定时任务和「立即检测」都不再查它，上一次的结果留着，整行置灰；点「启用」就恢复。通知里「域名」那一行也只算启用中的域名。
- 标签页上的数字是「可注册数 / 启用中的域名数」。
- 点「立即检测」马上查一遍启用中的域名；某行「移除」把它从列表里删掉，它的检测结果一并清除。

一次只能添加一个。要批量写入，用下面的 `/domain/api/save` 整份替换，或者导入备份。

检测走 whois 数据源（`west.xyz`）。检测结果缓存在 KV 的 `domain:state`，域名列表连同启用状态在 KV 的 `domains`。早期用 CLI 写入的分号分隔清单仍然读得出（全部按启用处理，在控制台做过一次增删或开关之后保存为逐条记录）：

```bash
# 早期的写法，仍然可用
npx wrangler kv key put --binding=data 'domains' 'example1.com;example2.com'
```

### 用接口管理域名

```bash
# 添加一个：保存后立刻检测，返回里带检测结果
curl -s -X POST https://你的域名/domain/api/add \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"example.com"}'

# 停用；启用把 enabled 换成 true
curl -s -X POST https://你的域名/domain/api/enabled \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"example.com","enabled":false}'

# 移除
curl -s -X POST https://你的域名/domain/api/remove \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"example.com"}'

# 整份替换：提交的清单就是全部域名，已有的保留启用状态，不在清单里的被移除
curl -s -X POST https://你的域名/domain/api/save \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"domains":["example.com","example.net"]}'
```

| 接口 | 成功 | 失败 |
| :--- | :--- | :--- |
| `/domain/api/add` | 200，带这个域名的检测结果 | 400 域名格式不正确；409 已在列表里 |
| `/domain/api/remove` | 200 | 400 缺少域名；404 不在列表里 |
| `/domain/api/enabled` | 200，带回新的启用状态 | 400 缺少域名，或 `enabled` 不是布尔值；404 不在列表里 |
| `/domain/api/save` | 200，带回新的清单 | 400 `domains` 不是数组 |

四个接口都只认 `ADMIN_TOKEN`，没带或不对返回 401。`GET /domain/api/list` 返回的每个域名带 `enabled`；`POST /domain/api/run` 的返回带 `disabled`，是本轮跳过的停用域名数。

### 本地网络不通时走代理

Cloudflare Workers 的 `fetch` 不支持 `HTTP_PROXY`。本地调试时可以用自带的桥接服务，经本机 Clash（7897 端口）转发：

```bash
# 终端 1：启动桥接服务，监听 8788，经 127.0.0.1:7897 转发
npm run dev:proxy

# 终端 2：启动 Worker
npm run dev
```

在 `.dev.vars` 里加一行，Worker 就会把相关请求发给桥接服务：

```
PROXY_BRIDGE=http://127.0.0.1:8788/
```

> 桥接服务只是本地调试用的小脚本，不需要部署到线上；线上 Worker 直接访问目标站点。

> Worker 发出的这些请求都有 **15 秒超时**：本地直连被墙时不会一直挂起，到点会报「请求超时：15 秒内没有收到响应」。

## 外部调度

不方便用 Cloudflare Cron 时，可以让任意调度器调用 `/cron`。它和 Cloudflare Cron 跑的是同一套：七个平台 + v2ex + 域名检测，跑完发一条汇总通知。

### 设口令

调度口令是 `CRON_SECRET`：用部署第 3 步的 `npx wrangler secret put CRON_SECRET`，或在控制台 **Settings → Variables and Secrets** 里加（类型选 Secret）。不设的话回退用 `ADMIN_TOKEN`，但单独设一个更稳妥：调度口令只用来触发签到，登不进控制台。

> 设了 `CRON_SECRET` 之后，`/cron` 只认它，`ADMIN_TOKEN` 不能再用来调用 `/cron`。

### 调用

两种传口令的方式，任选一种：

```bash
# 方式 A：请求头（推荐，口令不进 URL）
curl -X POST https://你的域名/cron -H "X-Cron-Secret: 你的CRON_SECRET"

# 方式 B：URL 参数，适合不能自定义请求头的调度器
curl -X POST "https://你的域名/cron?key=你的CRON_SECRET"
```

### 接到调度器上

调度器按自己的时区填时间即可。以每天 08:10 与 10:20（北京时间）各跑一次为例：

Linux / macOS 的 crontab：

```cron
10 8 * * *  curl -s -X POST https://你的域名/cron -H "X-Cron-Secret: 你的CRON_SECRET" > /dev/null 2>&1
20 10 * * * curl -s -X POST https://你的域名/cron -H "X-Cron-Secret: 你的CRON_SECRET" > /dev/null 2>&1
```

Windows 任务计划（PowerShell，每天 08:10）：

```powershell
schtasks /Create /SC DAILY /ST 08:10 /TN "签到" /TR "curl.exe -s -X POST https://你的域名/cron?key=你的CRON_SECRET"
```

> 这里用方式 B，省去嵌套引号的转义；命令里写 `curl.exe`，Windows PowerShell 5.1 里的 `curl` 是 `Invoke-WebRequest` 的别名，参数不一样。

### 返回什么

```json
{
  "at": "2026-12-05T08:10:00 +08:00",
  "trae":     { "accounts": 1, "checked": 1, "already": 0, "failed": 0, "cooling": 0, "results": [], "disabled": 0 },
  "wb":       { "accounts": 1, "checked": 1, "already": 0, "failed": 0, "results": [], "disabled": 0 },
  "qoder":    { "count": 2, "results": [], "disabled": 0 },
  "moss":     { "accounts": 8, "checked": 0, "already": 8, "failed": 0, "cooling": 0, "results": [], "disabled": 0 },
  "atomgit":  { "accounts": 1, "checked": 1, "already": 0, "failed": 0, "cooling": 0, "results": [], "disabled": 0 },
  "codearts": { "accounts": 1, "checked": 1, "already": 0, "failed": 0, "cooling": 0, "results": [], "disabled": 0 },
  "netease":  { "accounts": 1, "checked": 1, "already": 0, "failed": 0, "cooling": 0, "results": [], "disabled": 0 },
  "v2ex":     { "results": [], "disabled": 0 },
  "domain":   { "results": [], "disabled": 0 }
}
```

- `at` 是这一轮跑完的时间（北京时间）。
- 整轮在 80 秒内没跑完时，响应里多一个 `"pending": true`：返回的是已完成的部分，其余任务在后台继续，跑完照常发汇总通知。
- 七个平台：`accounts` 是本轮运行的账号数，`checked` 新签、`already` 当天早已签、`failed` 失败与令牌失效、`cooling` 限流或等待确认，`disabled` 是本轮跳过的停用数。Qoder 只有 `count`；v2ex 与域名只有 `results` 与 `disabled`。
- `results` 里每个账号一项，带 `label`、`state`、`msg`，到账与余额在 `credit` / `credits`（v2ex 是 `gold` / `copper`），与通知里的明细行一一对应。
- 某个平台整体出错时，它不是一个统计，而是 `{ "error": "原因" }`。
- 通知没发出去时多一个 `notifyError`（数组，每项是一个渠道的失败原因）；发成功了就没有这个字段。

### 注意

- **不强制**：和 Cloudflare Cron 一样，今天已签或冷却中的账号直接跳过。想立刻重试用控制台的「全部签到」或各平台的「立即签到」，它们是强制模式。
- **和「全部签到」的差别**：`/cron` 会跑域名检测；「全部签到」不跑，域名标签页有单独的「立即检测」。
- **请求最多等 80 秒**：整轮拆成多次调用执行，接口等汇总等这么久；超时返回已完成的部分并带 `pending`，剩余任务在后台跑完并照常发通知。调度器自己的超时设宽一点。
- **不会重复加分**：签到接口是幂等的，多调用几次只是多跑一遍，已领的显示当天已签。
- 口令错误返回 401 `{"error":"口令不对"}`；未配置任何口令返回 500 `{"error":"未配置 CRON_SECRET / ADMIN_TOKEN"}`。

## 账号的启用与停用

七个平台与 v2ex 的每个账号都可以在「启用」与「停用」之间切换，不用删掉再重新添加。某个账号暂时不想让系统替它签的时候用得上：想自己手动控制、担心被平台风控、凭据快到期，或者平台的活动临时有变。域名标签页里的每个域名也有同样的开关：停用的域名不参与定时检测与「立即检测」，接口是 `/domain/api/enabled`，见上文「用接口管理域名」。

**在控制台里**：开关在账号那一行的最右边，「删除」旁边。启用中的账号显示「停用」，点一下就停用；停用的账号整行置灰，状态显示「已停用」，按钮变成「启用」，再点一下就恢复。切换不弹确认，可逆。

停用之后：

- 定时任务、外部调度、控制台的「全部签到」和各平台的「立即签到 / 立即运行」都不再执行这个账号，强制模式也不例外。想手动签一次，先启用再点。
- 系统不会用它的凭据访问平台：MoSS 加载列表时不再为它刷新余额，诊断接口对它返回「账号已停用：先启用再诊断」。
- 账号、凭据、备注与累计记录都原样保留，重新启用后从下一轮起照常执行。
- 标签页上的已签数和顶栏「今日已签」只统计启用中的账号，停用的不进分子也不进分母。
- 通知汇总里不出现停用的账号，平台那一行会注明「停用 N」；某个平台的账号全部停用时写「没有启用的账号」。

两点注意：

- **WorkBuddy 的连签会断**。连签是平台那边记的，停用期间不去签到，平台会把连签清零；控制台显示的一直是平台返回的当前值。
- **某个账号正在运行的那几秒里别去切换它**。一轮运行是「读出记录 → 请求平台 → 整条写回」，如果恰好在请求平台时切换了这个账号，运行结束时的写回会把切换前的状态盖回去，这次切换就等于没生效。页面会如实显示记录里的状态，再点一次即可。

开关状态存在加密的账号记录里，随备份导出与导入；启用状态出现之前导出的备份里没有这个字段，导入后按启用处理。

### 用接口停用或启用

六个平台与 v2ex 共用一条接口，只认 `ADMIN_TOKEN`：

```bash
# 停用
curl -s -X POST https://你的域名/api/account/enabled \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"platform":"moss","id":"账号id","enabled":false}'

# 启用：把 enabled 换成 true
```

`platform` 取 `trae`、`wb`、`qoder`、`moss`、`v2ex`、`atomgit`、`codearts`、`netease` 之一。账号 id 在各平台列表接口的返回里，例如 `curl -s https://你的域名/moss/api/list -H "X-Admin-Token: $ADMIN_TOKEN"`。

成功返回 `{"ok":true,"platform":"moss","id":"…","enabled":false}`。口令不对返回 401；平台不正确、缺少 id 或 `enabled` 不是布尔值返回 400；账号不存在返回 404。

## 备份与迁移

全部数据可以导出成一个文件，在另一个部署或另一个时间点导入，用来迁移，或者误操作之后恢复。

- **包含**：KV 里的全部持久数据——七个平台与 v2ex 的账号（连同签到状态、统计与启用状态）、通知配置、域名列表（含启用状态）与检测结果。AtomGit、CodeArts、网易云音乐加入之前导出的备份文件同样能导入，其中没有的这些平台的账号按空处理；域名还不带启用状态时导出的备份也能导入，这些域名按启用处理。
- **不包含**：Worker 的 Secret（`MASTER_KEY`、`ADMIN_TOKEN`、`CRON_SECRET` 等）和 15 分钟过期的扫码登录会话。新部署的 Secret 要自己设置。
- **始终加密**：导出文件用一个「备份口令」加密之后才落地。口令不进 KV、不写进文件，**口令丢了备份就解不开**——用密码管理器生成并保存一个够长的随机口令。

> 口令派生用 PBKDF2-SHA-256，迭代次数取 25,000。免费计划每次调用只有 10 毫秒 CPU 时间，本地 workerd 实测这个次数约 2–3 毫秒，通行的几十万次会超限。次数记在备份文件的 `kdf.iterations` 里，导入时按文件里的数值计算，日后调高也不影响已有备份。正因如此，口令本身的强度更重要——请用长随机口令。

### 在控制台里操作

登录控制台，点顶栏的「备份」。

- **导出**：在「导出备份」里输入备份口令（至少 8 个字符），点「导出」。浏览器下载 `tasks-backup-<北京时间>.json`，页面提示文件含全部凭据。有账号因为解不开而被跳过时，提示里会说明是哪个平台、几条。
- **导入**：在「导入备份」里选择备份文件、输入导出时用的口令、选模式，点「导入」。合并模式直接执行；覆盖模式先弹确认框，说明会替换账号、通知配置与域名列表，并删除备份之后新增的账号，点「取消」什么都不发生。

导入完成后，弹窗里逐个平台列出账号的数量（合并是新增与跳过，覆盖是写入与移除），以及域名列表与通知配置的处理结果，账号列表与域名列表随即刷新。口令不对或文件无效时弹窗里显示原因，已选的文件不会丢，改好后直接再点一次。

备份口令只存在于输入框里：导出或导入完成、关闭弹窗时都会清空，刷新页面后要重新输入。

### 导入的两种模式

| 数据 | 合并（默认） | 覆盖 |
| :--- | :--- | :--- |
| 账号 | 只追加当前没有的；已存在的原样保留 | 替换为备份里的账号，备份之后新增的会被移除 |
| 域名列表 | 取并集；已有的保持当前的启用状态，新带入的按备份里的状态 | 替换为备份里的列表 |
| 检测结果 | 备份里有的域名按备份更新，其余保留 | 替换为备份里的结果 |
| 通知配置 | 仅在当前从未保存过时导入 | 替换为备份里的配置 |

「合并」不删除任何现有数据，也不改写已有的账号、域名的启用状态与通知配置，适合把账号并进一个正在用的部署；「覆盖」是回到备份时刻。合并时已存在的账号不用备份覆盖：同一个账号在两边各自续期之后令牌可能已经轮换，拿旧的盖掉新的会让账号变成「令牌失效」。

导入端的主密钥可以和导出端不同。导入时会用当前部署的 `MASTER_KEY` 重新加密，所以迁移到新部署可以直接换一把新的主密钥。

### 迁移到新部署

1. **旧部署导出**：控制台 →「备份」→ 输入备份口令 →「导出」，把文件和口令收好。
2. **新部署上线**：按上文「部署」创建 Worker 与 KV，设置 `ADMIN_TOKEN`、`CRON_SECRET`、`MASTER_KEY` 等 Secret。`MASTER_KEY` 可以是新生成的，不必和旧部署相同。
3. **新部署导入**：登录新部署的控制台 →「备份」→ 选择文件、输入备份口令、保持「合并」→「导入」。
4. **核对**：各平台的账号（含停用状态）与域名列表和旧部署一致；到「通知」里点「发测试」确认通知渠道可用。通知配置只在当前从未保存过时才会导入。
5. **停用旧部署**：确认无误后，删除旧 Worker 的定时任务（Cloudflare 控制台里该 Worker 的 Cron Triggers），或直接删除旧 Worker。

第 5 步不要省：合并导入之后同一批账号同时存在于两个部署，两边各自续期会互相顶掉令牌，两边都跑起来会陆续出现「令牌失效」。

### 误操作之后恢复

在同一个部署上导出过备份，就能回到备份时刻：控制台 →「备份」→ 选择文件、输入口令、选「覆盖」→ 确认。账号、通知配置、域名列表与检测结果整体换成备份里的样子，备份之后新增的账号会被移除。不放心的话，恢复前先把当前数据导出一份，留作反悔的余地。

### 用接口导出与导入

两条接口都只认 `ADMIN_TOKEN`（调度口令不行：导出能把全部凭据带出 Worker）。口令放在请求体里，不进 URL：

```bash
# 导出
curl -s -X POST https://你的域名/api/backup/export \
  -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d "{\"password\":\"$BACKUP_PWD\"}" -o tasks-backup.json

# 导入：把备份文件嵌进请求体（需要 jq）；mode 取 merge（默认）或 replace
jq -n --rawfile f tasks-backup.json --arg pwd "$BACKUP_PWD" \
  '{backup: ($f | fromjson), password: $pwd, mode: "merge"}' |
  curl -s -X POST https://你的域名/api/backup/import \
    -H "X-Admin-Token: $ADMIN_TOKEN" -H "Content-Type: application/json" -d @-
```

导入成功返回各平台的账号数量（合并模式是新增与跳过，覆盖模式是写入与移除），以及通知配置与域名的处理结果：

```json
{
  "ok": true,
  "mode": "merge",
  "accounts": {
    "trae": { "added": 1, "skipped": 0, "removed": 0 },
    "wb": { "added": 0, "skipped": 0, "removed": 0 },
    "qoder": { "added": 0, "skipped": 0, "removed": 0 },
    "moss": { "added": 0, "skipped": 0, "removed": 0 },
    "v2ex": { "added": 2, "skipped": 0, "removed": 0 },
    "atomgit": { "added": 1, "skipped": 0, "removed": 0 },
    "codearts": { "added": 1, "skipped": 0, "removed": 0 }
  },
  "notify": "imported",
  "domains": { "imported": 2, "added": 2, "replaced": false }
}
```

`accounts` 列出 `src/vault.ts` 平台清单上的每个平台，顺序固定：七个平台与 v2ex。`notify` 的取值：`imported`（导入了备份里的配置）、`kept`（合并时保留了现有配置）、`replaced`（被备份覆盖）、`none`（备份里没有通知配置）。

| 情况 | 返回 |
| :--- | :--- |
| 口令记错，或文件被改动过 | 400 `备份口令不正确或文件已损坏` |
| 不是本系统的备份文件，或数据不完整 | 400 `不是有效的备份文件` |
| 备份由更新的版本导出 | 400 `备份文件版本不支持` |
| 备份口令不足 8 个字符 | 400 `备份口令至少 8 个字符` |
| 未配置 `MASTER_KEY` | 500 `缺少 MASTER_KEY` |

任何一项校验不过都不会写入数据。

## 数据与安全

- 账号记录以 AES-256-GCM 加密后写入 KV，每条记录独立 salt + IV，密钥由 `MASTER_KEY` 经 HKDF 派生
- 七个平台与 v2ex 按 `trae:` / `wb:` / `qoder:` / `moss:` / `v2ex:` / `atomgit:` / `codearts:` / `netease:` 前缀隔离，互相读不到对方的记录
- 所有管理接口都需要 `ADMIN_TOKEN`；接口不返回任何令牌。唯一的例外是备份导出——它是凭据离开 Worker 的唯一通道，而且始终以备份口令加密
- 备份文件用备份口令派生密钥（PBKDF2-SHA-256，参数记在文件里）后以 AES-256-GCM 加密，不含主密钥与备份口令本身
- 通知配置同样加密存储

边界：令牌在 Worker 内存中必然有一刻是明文，云端能看到什么取决于你是否信任它——介意就部署到自己账号下。

### 早期版本遗留的键

早期版本用过几个没有前缀的明文键：`v2ex`、`v2ex:state`（v2ex 的 Cookie 与状态），以及 `bark`、`lark`、`feishu`（通知令牌）。它们已经不再被读取，KV 里如果还有，建议删掉——留着是明文凭据，也没有用处：

```bash
for key in v2ex v2ex:state bark lark feishu; do
  npx wrangler kv key delete --binding=data "$key"
done
```

> 仍靠这些键工作的部署，升级后需要在控制台重新添加 v2ex 账号、重新配置通知渠道。

## 常见问题

| 现象 | 处理 |
| :--- | :--- |
| 提示 `未配置 ADMIN_TOKEN` / `缺少 MASTER_KEY` | Secret 名字要完全一致，区分大小写 |
| 提示 `MASTER_KEY 不是合法 base64` | 值的格式不对，多半是粘贴时带上了引号、`MASTER_KEY=` 前缀或别的字符。只填值本身（44 字符、以 `=` 结尾），或者重新生成一个。导入备份时看到它，说的是**当前部署**的主密钥，与导出端是否相同无关 |
| 提示 `MASTER_KEY 必须是 32 字节` | 重新生成，确认 44 字符且以 `=` 结尾 |
| 提示 `未绑定 KV` | KV 绑定名必须是 `data` |
| 日志报 `Too many subrequests by single Worker invocation` | 单次调用发出的外部请求超过了 Cloudflare 的上限（免费版 50、付费版 1000），上限不能通过配置调高。确认 `wrangler.jsonc` 里的 `services` 自绑定（`self` → `tasks`）随部署生效：配好后每个账号在自己的调用里跑，单次调用的请求数不随账号数量增长 |
| 列表是空的 | 还没加账号，或 cron 还没到点 |
| Trae 扫码后停在「无法访问此网站」 | 正常，复制地址栏整段链接回来粘 |
| 粘贴后报「没找到 authCodeInfo」 | 复制时漏了 `?` 后面的部分，重新全选地址栏 |
| Trae 显示「限流 N 分钟」 | 服务端限流，等冷却结束自动重试 |
| Qoder 显示「无可领」 | 看下方诊断：`返回 0 条` 多为当天没活动，`CLAIMED` 说明今天已领 |
| MoSS 显示「令牌失效」 | 访问令牌过期且没有可用的刷新令牌：重新登录 create.moss.cn，复制新的 Cookie，直接重新添加即可，认得出是同一个账号、只更新凭据 |
| MoSS 显示「签到失败」 | 看下方原因：`HTTP 403` 且带一段 HTML 多为被平台的 WAF 拦截，稍后点「立即签到」重试；持续出现用 `GET /moss/api/inspect?id=<账号id>` 看详情 |
| MoSS 已签但余额没涨 | 「已签」只代表今天成功访问了钱包接口。每日奖励可能发放得晚：每轮定时运行会再查一次余额，稍后点「刷新」或「立即签到」也能看到新值；一直不涨请到站点确认活动是否还在进行 |
| v2ex 显示「要求两步验证」 | 账号开启了两步验证，请求 IP 变化触发了二次确认：重新添加账号并填上 TOTP 密钥（v2ex 设置 → 两步验证里的 Base32 密钥），或在 v2ex 设置里关闭两步验证 |
| v2ex 显示「两步验证没有通过」 | 当前与相邻时间窗的动态码都被拒绝了：核对 TOTP 密钥是否完整正确（可直接粘贴 `otpauth://` 链接，会自动提取密钥；账号重置过两步验证时旧密钥会失效），手机时间不准也会导致码过期 |
| AtomGit 显示「令牌失效」 | 访问令牌失效且没有可用的刷新令牌：重新登录 atomgit.com，复制新的 Cookie，直接重新添加即可，认得出是同一个账号、只更新凭据 |
| AtomGit 某一步显示「被平台拦截」 | 请求被平台的 WAF 拦成了 HTML 页面，稍后点「立即运行」重试；持续出现用 `GET /atomgit/api/inspect?id=<账号id>` 看详情 |
| AtomGit 的分享或查看热门显示「平台未确认完成」 | 请求都发出去了，但平台没有把任务标记为完成，多为平台改了前端埋点。到[成长中心](https://atomgit.com/setting/points)手动点一次，或等下一轮重试；签到、Star 与领取不受影响 |
| AtomGit 显示「部分完成」 | 今天有的步骤成了、有的没成，下方说明是哪一步、什么原因；下一轮只补没完成的 |
| CodeArts 显示「Cookie 失效」 | 平台拒绝了这份登录态：重新登录 DevCloud 控制台，复制新的 Cookie，删掉旧账号重新添加 |
| CodeArts 显示「失败」 | 看下方原因：多为活动变化或平台返回了不认识的结构，稍后点「立即运行」重试 |
| 一直没动静 | 看控制台 **Settings → Triggers** 里有没有定时触发器（以 `wrangler.jsonc` 为准，随部署写入，注意填的是 UTC）；有没有触发过看 **Settings → Trigger Events** |
| 令牌失效 | 改过密码或在别处登出。Trae、WorkBuddy、Qoder 直接重新登录即可，认得出是同一个账号；v2ex 与 CodeArts 先删掉旧账号再添加 |
| 导入提示 `备份口令不正确或文件已损坏` | 口令记错了，或者文件被改动过。没有找回办法 |
| 导入提示 `备份文件版本不支持` | 备份由更新的版本导出，先把部署升到不旧于导出时的版本 |
| 导入完成，但很多账号显示「跳过」 | 合并模式不改动已存在的账号。确实要回到备份时刻，改用覆盖模式 |
| 导出或导入失败，日志提示超出 CPU 限额 | 多见于免费计划：派生耗时偶尔超过限额，重试一次；持续出现就调低 `src/backup/envelope.ts` 里的 `PBKDF2_ITERATIONS` |

排障可看 Worker 详情页的 **Logs**；Qoder 的细节用 `GET /qoder/api/inspect?id=<账号id>`、MoSS 的余额明细用 `GET /moss/api/inspect?id=<账号id>`、AtomGit 的任务状态与积分流水用 `GET /atomgit/api/inspect?id=<账号id>` 查看接口实际返回了什么。

## 风险声明

七个平台的接口均为逆向得到，客户端升级可能导致失效；AtomGit 的分享与查看热门项目还依赖平台的前端埋点，CodeArts 的领取接口响应判定以首次联调为准，站点改版也可能导致失效；本项目为非官方工具，使用风险自负。建议只给自己的账号使用，多账号大规模刷积分更容易触发风控。

## 参考项目

本项目的签到与任务控制台参考了 [ggzhzc/workbuddy-trae-checkin](https://github.com/ggzhzc/workbuddy-trae-checkin)，各平台的登录与签到流程也从它的 `worker.js` 移植而来。

## Mirrors

[MyCode](https://git.jetsung.com/jetsung/worker-tasks) ● [AtomGit](https://atomgit.com/jetsung/worker-tasks) ● [GitHub](https://github.com/jetsung/worker-tasks)


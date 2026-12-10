import { randomId } from "../../core/crypto"
import { normalizeTotpSecret, totpNow } from "../../core/totp"
import { isDisabled, vaultFor, type AccountRecord } from "../../vault"
import { fetchPage, type FetchedPage } from "../../core/proxy"

/* v2ex 每日签到：多账号、加密存储 */

const BASE = "https://www.v2ex.com"

/** 站点防护返回 429/503 时的退避等待（毫秒）；测试里可置 0 */
export const retryBackoff = { steps: [8000, 30000] }
/** 多账号之间的请求间隔（毫秒）；测试里可置 0 */
export const accountGap = { ms: 3000 }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 带退避重试的取页：Cloudflare 对数据中心 IP 偶发 429/503 限流，
 * 等一下再试往往能过；持续的「Just a moment...」JS 挑战则重试无效，交给报错提示。
 */
async function v2exFetch(
  url: string,
  headers: Record<string, string>,
  env: any,
  init: { method?: string; body?: string; redirect?: "manual" | "follow" } = {}
): Promise<FetchedPage> {
  let res = await fetchPage(url, headers, env, init)
  for (const wait of retryBackoff.steps) {
    if (res.status !== 429 && res.status !== 503) return res
    await sleep(wait)
    res = await fetchPage(url, headers, env, init)
  }
  return res
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36"

/** v2ex 会话真正用到的 Cookie；粘贴进来的其它键一并带上反而更像脚本特征 */
const COOKIE_KEYS = ["PB3_SESSION", "A2", "V2EX_LANG", "V2EX_TAB"]

/** 只保留 v2ex 需要的 Cookie 键；一个都没认出来时保留原样，避免误伤特殊格式 */
function slimCookie(raw: string): string {
  const parts = String(raw || "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
  const keep = parts.filter((p) => COOKIE_KEYS.some((k) => p.startsWith(k + "=")))
  return (keep.length ? keep : parts).join("; ")
}

/** 完整的浏览器请求头：只带 UA + Cookie 容易被站点前面的防护当成脚本拦截 */
function browserHeaders(cookie: string, referer = BASE): Record<string, string> {
  return {
    "User-Agent": UA,
    Cookie: cookie,
    Referer: referer,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
    "Sec-Ch-Ua": '"Not;A-Brand";v="8", "Chromium";v="150", "Google Chrome";v="150"',
    "Sec-Ch-Ua-Mobile": "?0",
    "Sec-Ch-Ua-Platform": '"macOS"',
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "same-origin",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
  }
}

export interface V2exAccount {
  id: string
  label: string
  signedToday: boolean
  lastRun: string
  lastMsg: string
  /** 最近一次查到的余额：gold 是金币数，copper 是铜币数；没查到过时没有这两个字段 */
  gold?: number
  copper?: number
  /** 本系统替它成功签到的累计次数 */
  totalSigned: number
  /** 停用后不参与任何运行；旧记录里没有这个字段，按启用处理 */
  enabled: boolean
}

function bjDay() {
  return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
}

function vault(env: any) {
  return vaultFor(env, "v2ex")
}

/** 页面显示奖励已经到账。「已发放」是 v2ex 的另一种已领取文案 */
function isRedeemed(html: string): boolean {
  return /每日登录奖励\s*(?:已领取|已发放)/.test(html)
}

/** 领取落地页上的到账记录：「已成功领取每日登录奖励 N 铜币」，N 是本轮到账数 */
function earnedCopperOf(html: string): number {
  const m = html.match(/已成功领取每日登录奖励\s*(\d+)\s*铜币/)
  return m ? Number(m[1]) : 0
}

/** 已连续登录天数：任务页在已领取状态下会显示打卡连续性 */
function streakOf(html: string): number {
  const m = html.match(/已连续登录\s*(\d+)\s*天/)
  return m ? Number(m[1]) : 0
}

/** 页面属性里常见的基础 HTML 实体；不解码的话领取地址或 once 值会被实体残渣污染 */
function decodeEntities(html: string): string {
  return html
    .replace(/&amp;/g, "&")
    .replace(/&#0*39;|&apos;|&#x27;/gi, "'")
    .replace(/&quot;|&#0*34;/gi, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
}

/** once 是站点发的随机串：只认字母数字下划线连字符，防止把实体残渣当令牌发出去 */
function cleanOnce(value: string | null | undefined): string | null {
  const v = String(value || "").trim()
  return /^[\w-]+$/.test(v) ? v : null
}

/**
 * 从任务页里找领取入口。入口不一定写在链接里：也可能在表单、事件属性或数据属性里，
 * 所以对整页做匹配，再逐个校验必须是本站的领取地址——页面里的推广链接长得再像也不算。
 */
function redeemUrlOf(rawHtml: string): string | null {
  const html = decodeEntities(rawHtml)
  const candidates = html.match(/(?:https?:\/\/[^"'<>\s)]+)?\/mission\/daily\/redeem\?once=[^"'<>\s)]+/gi) || []
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate, BASE)
      const once = cleanOnce(url.searchParams.get("once"))
      if (url.hostname === "www.v2ex.com" && url.pathname === "/mission/daily/redeem" && once) {
        return url.pathname + "?once=" + encodeURIComponent(once)
      }
    } catch {
      // 解析不了的候选忽略
    }
  }
  // 表单形态：action 指向领取地址，once 在隐藏域里
  const form = html.match(/<form\b[^>]*action=["']?[^"'>]*\/mission\/daily\/redeem[^>]*>([\s\S]*?)<\/form>/i)
  const once = form
    ? cleanOnce(
        (form[1].match(/name=["']once["'][^>]*value=["']([^"']+)["']/i) ||
          form[1].match(/value=["']([^"']+)["'][^>]*name=["']once["']/i) || [])[1]
      )
    : null
  if (once) return "/mission/daily/redeem?once=" + encodeURIComponent(once)
  // 兜底：once 是会话级令牌，同一次页面渲染里各表单的一致；页面里只要出现纯数字的 once 就拿来试
  const bare = html.match(/once=(\d+)/)
  return bare ? "/mission/daily/redeem?once=" + bare[1] : null
}

/** 页面标题：报错里带上它，能直接看出拿到的是任务页还是拦截页 */
function titleOf(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]{0,80}?)<\/title>/i)
  return m ? m[1].replace(/\s+/g, " ").trim() : ""
}

/** 非 200 的统一报错：403/429/503 是站点前面的防护在挑战数据中心来的请求 */
function pageError(kind: string, status: number, html: string): string {
  const title = titleOf(html)
  const suffix = title ? `，页面：${title}` : ""
  if (status === 403 || status === 429 || status === 503) {
    return `${kind}返回 HTTP ${status}，可能被防护拦截${suffix}；稍后重试，持续出现时换一个出口 IP`
  }
  return `${kind}返回 HTTP ${status}${suffix}`
}

/** v2ex 的两步验证页：标题「两步验证登录」，表单提交到 /signin/two-factor。
 *  账号开启了两步验证时，会话的访问 IP 变化（比如从数据中心的 Worker 发起）会触发这个页面 */
function isTwoFactorPage(html: string): boolean {
  return html.includes("两步验证") || /\/signin\/two-factor/i.test(html)
}

/** 手动 Cookie 罐：v2ex 的两步验证会经 Set-Cookie 下发中间态会话（如 A2O），后续请求必须带上 */
function mergeCookies(base: string, additions: string[]): string {
  const jar = new Map<string, string>()
  for (const p of String(base).split(";").map((s) => s.trim()).filter(Boolean)) {
    const eq = p.indexOf("=")
    if (eq > 0) jar.set(p.slice(0, eq), p.slice(eq + 1))
  }
  for (const c of additions) {
    const pair = String(c).split(";")[0]
    const eq = pair.indexOf("=")
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1))
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ")
}

function jarred(jar: { cookie: string }, res: FetchedPage) {
  if (res.setCookies?.length) jar.cookie = mergeCookies(jar.cookie, res.setCookies)
}

/**
 * 自动过两步验证：从页面表单里取 action 与 once，算出指定时间窗的 TOTP 动态码提交。
 * kind 说明结果：ok 通过；rejected 是动态码被 v2ex 拒绝（可换时间窗再试）；
 * blocked 是请求被站点防护拦截（根本没到 v2ex，换时间窗没有意义）。
 */
async function passTwoFactor(
  jar: { cookie: string },
  html: string,
  secret: string,
  env: any,
  offset = 0
): Promise<{ ok: boolean; msg: string; kind: "ok" | "rejected" | "blocked" }> {
  let code: string
  try {
    code = await totpNow(secret, Date.now() + offset * 30_000)
  } catch (e: any) {
    return { ok: false, msg: `TOTP 密钥不对：${e?.message || e}`, kind: "rejected" }
  }
  const formOpen = html.match(/<form\b[^>]*>/i)?.[0] || ""
  const action = formOpen.match(/action=["']?([^"'\s>]+)/i)?.[1] || "/2fa"
  const once =
    html.match(/name=["']once["'][^>]*value=["']([^"']+)["']/i)?.[1] ||
    html.match(/value=["']([^"']+)["'][^>]*name=["']once["']/i)?.[1] ||
    ""
  const form = new URLSearchParams({ code })
  if (once) form.set("once", once)
  const target = new URL(action, BASE).toString()
  // 302 响应里带验证通过后的新会话 Cookie（A2O），必须 manual 接住再手动跟随——
  // 自动跟随会丢掉这一跳的 Set-Cookie，导致验证成功了会话却没接住
  const res = await v2exFetch(
    target,
    { ...browserHeaders(jar.cookie, BASE + "/mission/daily"), "Content-Type": "application/x-www-form-urlencoded" },
    env,
    { method: "POST", body: form.toString(), redirect: "manual" }
  )
  jarred(jar, res)
  let final = res
  if (res.status >= 300 && res.status < 400 && res.location) {
    final = await v2exFetch(new URL(res.location, BASE).toString(), browserHeaders(jar.cookie), env)
    jarred(jar, final)
  }
  if (final.status !== 200)
    return { ok: false, msg: pageError("两步验证提交", final.status, final.body), kind: "blocked" }
  if (isTwoFactorPage(final.body))
    return { ok: false, msg: "两步验证没有通过：动态码不对或已过期，请核对账号的 TOTP 密钥与手机时间", kind: "rejected" }
  return { ok: true, msg: "", kind: "ok" }
}

/**
 * 依次尝试当前与相邻时间窗的动态码：手机与服务器时间有偏差时，相邻窗口的码也能通过。
 * 每次尝试都重新拉两步验证页——失败的 once 会被消费，重新渲染才能拿到新的。
 * 请求被防护拦截时立即终止并带出具体原因，不冒充成「动态码被拒」。
 */
async function tryTwoFactor(jar: { cookie: string }, secret: string, env: any): Promise<{ ok: boolean; msg: string }> {
  for (const offset of [0, -1, 1]) {
    const page = await v2exFetch(BASE + "/mission/daily", browserHeaders(jar.cookie), env)
    jarred(jar, page)
    if (page.status !== 200) return { ok: false, msg: pageError("任务页", page.status, page.body) }
    // 页面不再要求验证：上一个码其实已经生效
    if (!isTwoFactorPage(page.body)) return { ok: true, msg: "" }
    const r = await passTwoFactor(jar, page.body, secret, env, offset)
    if (r.ok) return { ok: true, msg: "" }
    if (r.kind === "blocked") return { ok: false, msg: r.msg }
  }
  return {
    ok: false,
    msg: "两步验证没有通过：当前与相邻时间窗的动态码都被拒绝。请核对 TOTP 密钥是否完整正确（账号重置过密钥时旧密钥会失效），手机时间不准也会导致码过期",
  }
}

async function redeem(
  cookie: string,
  env: any,
  totpSecret = ""
): Promise<{ ok: boolean; msg: string; earned?: number; cookie?: string }> {
  const jar = { cookie }
  const mission = () => v2exFetch(BASE + "/mission/daily", browserHeaders(jar.cookie), env)

  let page = await mission()
  jarred(jar, page)
  if (page.status !== 200) return { ok: false, msg: pageError("任务页", page.status, page.body) }
  let html = page.body

  // 会话被要求二次验证：有 TOTP 密钥就自动过一次，没有则给出明确指引。
  // 注意要先于「登录已失效」判断：两步验证页的表单地址含 /signin 字样（旧版）或 action=/2fa
  if (isTwoFactorPage(html)) {
    if (!totpSecret)
      return {
        ok: false,
        msg: "v2ex 要求两步验证：账号开启了两步验证，且请求 IP 变化触发了二次确认。请重新添加这个账号并填上 TOTP 密钥，或在 v2ex 设置里关闭两步验证",
      }
    const tf = await tryTwoFactor(jar, totpSecret, env)
    if (!tf.ok) return tf
    page = await mission()
    jarred(jar, page)
    if (page.status !== 200) return { ok: false, msg: pageError("任务页", page.status, page.body) }
    html = page.body
    if (isTwoFactorPage(html)) return { ok: false, msg: "两步验证没有通过：任务页仍要求验证，请核对 TOTP 密钥" }
  }

  if (html.includes("你要查看的页面需要先登录") || html.includes("/signin"))
    return { ok: false, msg: "登录状态已失效" }
  if (isRedeemed(html)) return { ok: true, msg: "每日登录奖励已领取", cookie: jar.cookie }

  const path = redeemUrlOf(html)
  if (!path) {
    const title = titleOf(html)
    return {
      ok: false,
      msg: `任务页里没有找到领取入口（HTTP ${page.status}${title ? `，页面：${title}` : ""}；v2ex 的页面可能又调整了）`,
    }
  }

  // 领取是从任务页点过去的：Referer 带上任务页。
  // v2ex 会 302 到任务页，落地页带「已成功领取每日登录奖励 N 铜币」，到账数直接从这页读
  const done = await v2exFetch(BASE + path, browserHeaders(jar.cookie, BASE + "/mission/daily"), env)
  jarred(jar, done)
  if (done.status === 200) {
    const streak = streakOf(done.body)
    const tail = streak ? `，已连续登录 ${streak} 天` : ""
    const earned = earnedCopperOf(done.body)
    if (earned) return { ok: true, msg: `每日登录奖励领取成功（+${earned} 铜币）${tail}`, earned, cookie: jar.cookie }
    if (isRedeemed(done.body)) return { ok: true, msg: `每日登录奖励领取成功${tail}`, cookie: jar.cookie }
  }

  // 领取响应没能确认时，复查一次任务页
  const again = await mission()
  jarred(jar, again)
  if (again.status === 200 && isRedeemed(again.body)) {
    const streak = streakOf(again.body)
    return { ok: true, msg: `每日登录奖励领取成功${streak ? `，已连续登录 ${streak} 天` : ""}`, cookie: jar.cookie }
  }

  // 兜底：领取请求可能被防护拦掉，但奖励已经到账——用余额页里今天的发放记录确认
  const bal = await fetchBalance(env, jar.cookie)
  if (bal?.todayReward)
    return {
      ok: true,
      msg: `每日登录奖励领取成功（领取请求被拦截，余额页确认到账 ${bal.todayReward} 铜币）`,
      earned: bal.todayReward,
      cookie: jar.cookie,
    }

  if (done.status !== 200) return { ok: false, msg: pageError("领取请求", done.status, done.body) }
  return { ok: false, msg: "每日登录奖励领取失败" }
}

/**
 * 余额页：余额区是「当前账户余额」后面的 2~3 个数字（金币、银币、铜币，没有银币时是两个）；
 * 交易记录里的「YYYYMMDD 的每日登录奖励 N 铜币」是今天的到账记录（v2ex 按北京时间记账）。
 * 拿不到时返回 null，不影响签到结果。
 */
async function fetchBalance(
  env: any,
  cookie: string
): Promise<{ gold: number; copper: number; todayReward: number } | null> {
  try {
    const page = await v2exFetch(BASE + "/balance", browserHeaders(cookie), env)
    if (page.status !== 200) return null
    const text = page.body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
    // 余额区是 <div class="balance_area bigger"> 里的 2~3 个数字（金币、银币、铜币）
    const area = page.body.match(/<div class="balance_area bigger">([\s\S]*?)<\/div>/i)?.[1] || ""
    let nums = (area.replace(/<[^>]+>/g, " ").match(/\d+/g) || []).slice(0, 3).map(Number)
    if (!nums.length) {
      // 页面结构变化时的兜底：取「当前账户余额」后面紧随的两个数字（金币、铜币）
      const seg = text.split("当前账户余额")[1] || ""
      nums = (seg.match(/\d+/g) || []).slice(0, 2).map(Number)
    }
    if (!nums.length) return null
    const gold = nums.length >= 2 ? nums[0] : 0
    const copper = nums[nums.length - 1]
    const today = bjDay().replace(/-/g, "")
    const reward = text.match(new RegExp(`${today} 的每日登录奖励\\s*(\\d+)\\s*铜币`))
    return { gold, copper, todayReward: reward ? Number(reward[1]) : 0 }
  } catch {
    return null
  }
}

export async function listV2ex(env: any) {
  const store = vault(env)
  const accounts: V2exAccount[] = []
  for (const meta of await store.list()) {
    const acct = await store.get(meta.id)
    if (!acct) continue
    accounts.push({
      id: acct.id,
      label: acct.label,
      signedToday: !!acct.lastOk && acct.lastDay === bjDay(),
      lastRun: acct.lastRun || "",
      lastMsg: acct.lastMsg || "",
      gold: acct.gold,
      copper: acct.copper,
      totalSigned: acct.totalSigned ?? 0,
      enabled: !isDisabled(acct),
    })
  }
  return { accounts }
}

export async function addV2ex(env: any, cookie: string, label: string, totpSecret?: string) {
  const value = slimCookie(String(cookie || "").trim())
  if (!value) return { error: "请填写 Cookie" }
  // 兼容整段 otpauth:// 链接：只取其中的 secret 参数
  const secret = normalizeTotpSecret(String(totpSecret || ""))
  const store = vault(env)
  const id = randomId(9)
  const name = String(label || "").trim().slice(0, 40) || `v2ex-${id.slice(0, 4)}`
  const now = Date.now()
  const acct: AccountRecord = {
    id,
    label: name,
    cookie: value,
    // 开启了两步验证的账号：存下 Base32 密钥，签到时自动算动态码过验证
    ...(secret ? { totpSecret: secret } : {}),
    createdAt: now,
    lastRun: "",
    lastMsg: "",
    lastOk: false,
    lastDay: "",
  }
  await store.put(acct)
  const metas = await store.list()
  metas.push({ id, label: name, createdAt: now })
  await store.saveIndex(metas)
  return { ok: true, id, label: name }
}

export async function renameV2ex(env: any, id: string, label: string) {
  const name = String(label || "").trim().slice(0, 40)
  if (!name) return { error: "备注不能为空" }
  const acct = await vault(env).rename(id, name)
  return acct ? { ok: true } : { error: "账号不存在" }
}

/** 给已有账号补、改或清除 TOTP 密钥：不用重新添加，签到统计都保留 */
export async function setV2exTotp(env: any, id: string, secret: string) {
  const acct = await vault(env).get(id)
  if (!acct) return { error: "账号不存在" }
  const value = normalizeTotpSecret(String(secret || ""))
  if (value) acct.totpSecret = value
  else delete acct.totpSecret
  await vault(env).put(acct)
  return { ok: true }
}

/**
 * 两步验证诊断：给出服务器当前时间与前后各两个时间窗的动态码。
 * 和手机验证器当前显示的码对比：能对上就是时间偏差（看差了几个窗口），
 * 都对不上就是密钥不对。不回显密钥本身。
 */
export async function previewV2exTotp(env: any, id: string) {
  const acct = await vault(env).get(id)
  if (!acct) return { error: "账号不存在" }
  const secret = String(acct.totpSecret || "")
  if (!secret) return { error: "这个账号没有配置 TOTP 密钥" }
  const now = Date.now()
  const period = 30
  const offsets = [-2, -1, 0, 1, 2]
  const windows: Array<{ offset: number; code: string }> = []
  for (const offset of offsets) {
    windows.push({ offset, code: await totpNow(secret, now + offset * period * 1000) })
  }
  return {
    label: acct.label || "v2ex",
    serverTime: new Date(now).toISOString(),
    bjTime: new Date(now + 8 * 3600e3).toISOString().slice(0, 19).replace("T", " ") + " (UTC+8)",
    epoch: Math.floor(now / 1000),
    period,
    windows,
  }
}

export async function removeV2ex(env: any, id: string) {
  const removed = await vault(env).remove(id)
  return removed ? { ok: true } : { error: "账号不存在" }
}

async function signinAccount(env: any, acct: AccountRecord, force: boolean) {
  const label = acct.label || "v2ex"
  const today = bjDay()
  // 余额带上次记下的：通知里已签的账号也写余额
  if (!force && acct.lastOk && acct.lastDay === today) {
    return { state: "already", label, msg: "今日已签到", gold: acct.gold ?? null, copper: acct.copper ?? null }
  }
  try {
    const cookie = String(acct.cookie || "")
    const r = await redeem(cookie, env, String(acct.totpSecret || ""))
    const store = vault(env)
    const fresh = await store.get(acct.id)
    let gold = acct.gold ?? null
    let copper = acct.copper ?? null
    if (fresh) {
      fresh.lastRun = new Date().toISOString()
      fresh.lastMsg = r.msg
      fresh.lastOk = r.ok
      fresh.lastDay = today
      if (r.ok) {
        // 累计签到：每个自然日只计一次，重复运行不重复计
        if (fresh.signinCountDate !== today) {
          fresh.totalSigned = Number(fresh.totalSigned || 0) + 1
          fresh.signinCountDate = today
        }
        // 签到成功后顺带记一次余额：拿不到就保留上一次的，不影响签到结果
        // （两步验证可能轮换了会话 Cookie，用 redeem 带回来的最新值查）
        const balance = await fetchBalance(env, r.cookie || cookie)
        if (balance) {
          fresh.gold = balance.gold
          fresh.copper = balance.copper
          gold = balance.gold
          copper = balance.copper
        }
      }
      await store.put(fresh)
    }
    // 本轮确认到账的铜币数作为 credit：通知里写「+N 积分 · 余额 X」
    const credit = r.ok && r.earned ? r.earned : undefined
    return {
      state: r.ok ? "checked" : "error",
      label,
      msg: r.msg,
      ok: r.ok,
      ...(credit ? { credit } : {}),
      gold,
      copper,
    }
  } catch (e: any) {
    const msg = String(e?.message || e)
    const store = vault(env)
    const fresh = await store.get(acct.id)
    if (fresh) {
      fresh.lastRun = new Date().toISOString()
      fresh.lastMsg = msg
      fresh.lastOk = false
      fresh.lastDay = bjDay()
      await store.put(fresh)
    }
    return { state: "error", label, msg, ok: false }
  }
}

export async function runV2exAll(env: any, force = false, only = "") {
  const store = vault(env)
  const results: any[] = []
  // 停用的账号本轮不跑，结果里也不出现：定时、外部调度与手动运行一视同仁，强制模式也不例外
  let disabled = 0
  let ran = 0
  for (const meta of await store.list()) {
    // 调度层按账号拆分运行时只跑指定的那一个
    if (only && meta.id !== only) continue
    const acct = await store.get(meta.id)
    if (!acct) continue
    if (isDisabled(acct)) {
      disabled++
      continue
    }
    // 多账号之间留点间隔：密集的连续请求更容易触发站点防护的限流
    if (ran > 0) await sleep(accountGap.ms)
    results.push(await signinAccount(env, acct, force))
    ran++
  }
  return { results, disabled }
}

/**
 * Cloudflare Cron Trigger 调用：只签到并返回结果，
 * 通知统一交给上层汇总（这样平台清单上的全部平台、v2ex 与域名会合成一条消息）。
 */
const v2ex = async (env: any) => {
  return runV2exAll(env, false)
}

export default v2ex

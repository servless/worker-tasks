/**
 * MoSS 平台：Cookie 导入 / 每日登录奖励 / 令牌续期 / 诊断
 *
 * 站点的密码登录强制经过阿里云验证码，Worker 端无法完成，账号只能来自
 * 浏览器登录后粘贴的 Cookie；之后靠刷新令牌续期。
 * 与其它平台模块不同，这里直接用共享内核（vault / fetchJson / core/auth），不自带加密与 KV。
 */
import { requireAdmin, requireRun } from "../../core/auth"
import { randomId } from "../../core/crypto"
import { fetchJson, json, readBody } from "../../core/http"
import { bjDay, bjIso } from "../../core/time"
import { findByUserId, isDisabled, overlayAccount, vaultFor, withLabel, type AccountRecord } from "../../vault"
import {
  BASE,
  COOKIE,
  COOLDOWN_MIN,
  CREDIT_FRESH_MS,
  CREDIT_TIMEOUT_MS,
  CREDIT_UNIT,
  DAILY_SOURCE_PREFIX,
  EP,
  TIMEOUT_MS,
  UA,
} from "./constants"

/** 随请求带出去的令牌：解析出的凭据或账号记录里的那一对 */
type Tokens = { accessToken: string; refreshToken: string }
/** MoSS 账号记录：在通用记录之上写明本模块一定会读写的令牌字段 */
type MossAccount = AccountRecord & Tokens
type ApiResult = Awaited<ReturnType<typeof fetchJson>>
type RunResult = { id: string; label: string; state: string; msg: string; credit?: number | null; credits?: number | null }

const TOKEN_DEAD = "访问令牌已失效，请重新登录 create.moss.cn 并粘贴新的 Cookie"

/** 令牌失效：由它标记的错误会让账号进入 token_dead，而不是普通的签到失败 */
class TokenDead extends Error {
  constructor(message = TOKEN_DEAD) {
    super(message)
    this.name = "TokenDead"
  }
}

const store = (env: any) => vaultFor(env, "moss")

async function readAccount(env: any, id: string): Promise<MossAccount | null> {
  return ((await store(env).get(id)) as MossAccount | null) ?? null
}

/* ------------------------------------------------------------------ */
/* Cookie 解析                                                          */
/* ------------------------------------------------------------------ */

export interface Credential {
  accessToken: string
  refreshToken: string
}

/**
 * 从粘贴的文本里取令牌。支持整段 Cookie、带 `Cookie:` 前缀、多行 Set-Cookie，
 * 以及只贴了一个访问令牌值的情况；取不到访问令牌返回 null。
 */
export function parseCredential(text: unknown): Credential | null {
  const raw = String(text ?? "")
    .trim()
    .replace(/^\s*cookie\s*:\s*/i, "")
  if (!raw) return null

  // 没有 name=value 结构：整段就是一个访问令牌
  if (!/[;=\n]/.test(raw)) return { accessToken: raw, refreshToken: "" }

  const pick = (names: readonly string[]) => {
    for (const part of raw.split(/[;\n]/)) {
      const eq = part.indexOf("=")
      if (eq < 0) continue
      if (names.includes(part.slice(0, eq).trim())) {
        const value = part.slice(eq + 1).trim()
        if (value) return value
      }
    }
    return ""
  }
  const accessToken = pick([COOKIE.access, COOKIE.sharedAccess])
  if (!accessToken) return null
  return { accessToken, refreshToken: pick([COOKIE.refresh, COOKIE.sharedRefresh]) }
}

/* ------------------------------------------------------------------ */
/* 与 MoSS 服务端交互                                                   */
/* ------------------------------------------------------------------ */

/** 照浏览器的实际请求复刻认证 cookie：本域与跨子域各一套同名值，外加固定的 scope 标记 */
function cookieHeader(t: Tokens) {
  const parts = [
    `${COOKIE.scope}=${COOKIE.scopeValue}`,
    `${COOKIE.access}=${t.accessToken}`,
    `${COOKIE.sharedAccess}=${t.accessToken}`,
  ]
  if (t.refreshToken) parts.push(`${COOKIE.refresh}=${t.refreshToken}`, `${COOKIE.sharedRefresh}=${t.refreshToken}`)
  return parts.join("; ")
}

function mossFetch(
  path: string,
  tokens: Tokens,
  { method = "GET", body, timeout = TIMEOUT_MS }: { method?: string; body?: unknown; timeout?: number } = {},
) {
  return fetchJson(BASE + path, {
    method,
    body,
    timeout,
    headers: {
      accept: "application/json",
      "accept-language": "zh-CN",
      "x-locale": "zh-CN",
      origin: BASE,
      referer: BASE + "/",
      "user-agent": UA,
      "x-request-id": crypto.randomUUID(),
      cookie: cookieHeader(tokens),
    },
  })
}

/** 平台的成功信封：HTTP 200 且 code=0 且 message=ok，业务数据在 data 里；其它情况返回 null */
function dataOf(r: ApiResult): any {
  if (r.status !== 200 || !r.json || typeof r.json !== "object") return null
  return r.json.code === 0 && r.json.message === "ok" && r.json.data && typeof r.json.data === "object" ? r.json.data : null
}

/** 失败原因：优先用平台的码与 message；响应不是 JSON（例如被 WAF 拦成 HTML）时保留一段原文便于排查 */
function why(r: ApiResult): string {
  const j = r.json
  if (j && typeof j === "object") {
    const parts = [j.code, j.error_code, j.message].filter(
      (x) => (typeof x === "number" && Number.isFinite(x)) || (typeof x === "string" && x.trim())
    )
    return parts.length ? " " + parts.join(" ") : ""
  }
  const t = String(r.text || "").replace(/\s+/g, " ").trim()
  return t ? " " + t.slice(0, 80) : ""
}

/** 接口里的积分以 0.01 为单位；拿不到合法数字（字段缺失、为空、不是数）时返回 null，不能当成 0 */
function toCredits(value: unknown): number | null {
  if (value == null || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n) / CREDIT_UNIT : null
}

/** 平台已经格式化好的积分数（如 "50.00"、"1,234.56"）；空的或不是合法数字时返回 null */
function displayCredits(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null
  const n = Number(value.replace(/[，,]/g, "").trim())
  return Number.isFinite(n) && n >= 0 ? Math.round(n * CREDIT_UNIT) / CREDIT_UNIT : null
}

/** 积分数写成和别的平台一样的样子：整数不带小数（50），有小数时最多两位（12.5） */
const creditText = (n: number) => String(Math.round(n * CREDIT_UNIT) / CREDIT_UNIT)

/** 钱包里的余额：优先用平台格式化好的总剩余积分，取不到再退回账户剩余与数值字段 */
function balanceOf(data: any): number | null {
  return (
    displayCredits(data?.display_total_remaining_credit) ??
    displayCredits(data?.display_account_remaining_credits) ??
    toCredits(data?.account_remaining_points) ??
    toCredits(data?.total_credit)
  )
}

/** 当天签到得到的积分：钱包里「每日登录奖励」这个来源当前的剩余积分；找不到这个来源时为 null */
function dailyGainOf(data: any): number | null {
  for (const b of Array.isArray(data?.credit_type_balances) ? data.credit_type_balances : []) {
    for (const s of Array.isArray(b?.grant_sources) ? b.grant_sources : []) {
      if (typeof s?.grant_source !== "string" || !s.grant_source.startsWith(DAILY_SOURCE_PREFIX)) continue
      return displayCredits(s.display_remaining_credit) ?? toCredits(s.remaining_credit)
    }
  }
  return null
}

/** 从响应的 Set-Cookie 里取 name → value；运行时没有 getSetCookie 时退回合并头再拆 */
function setCookies(res: Response): Map<string, string> {
  const lines =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : String(res.headers.get("set-cookie") || "").split(/,(?=\s*[^\s;,=]+=[^;,]*)/)
  const out = new Map<string, string>()
  for (const line of lines) {
    const eq = line.indexOf("=")
    if (eq < 0) continue
    const value = line.slice(eq + 1).split(";")[0].trim()
    if (value) out.set(line.slice(0, eq).trim(), value)
  }
  return out
}

/**
 * 用刷新令牌换新令牌。新令牌可能在响应体 data 里，也可能只在 Set-Cookie 里，两处都看；
 * 平台没有下发新的刷新令牌就继续用旧的。
 */
async function renewTokens(acct: MossAccount): Promise<Tokens> {
  const r = await mossFetch(EP.refresh, acct, { method: "POST", body: {} })
  if (r.status === 401) throw new TokenDead()
  if (r.status >= 400) throw new Error(`令牌续期失败（HTTP ${r.status}）${why(r)}`)

  const d = r.json?.data && typeof r.json.data === "object" ? r.json.data : {}
  const c = setCookies(r.response)
  const first = (...values: unknown[]) => values.find((v) => typeof v === "string" && v.trim()) as string | undefined
  const accessToken = first(d.access_token, d.accessToken, c.get(COOKIE.access), c.get(COOKIE.sharedAccess))
  // 续期成功了却拿不到新令牌：多半是下发方式变了，重新粘贴 Cookie 是用户唯一能做的
  if (!accessToken) throw new TokenDead("续期成功但没拿到新的访问令牌，请重新登录 create.moss.cn 并粘贴新的 Cookie")
  const refreshToken = first(d.refresh_token, d.refreshToken, c.get(COOKIE.refresh), c.get(COOKIE.sharedRefresh))
  return { accessToken: accessToken.trim(), refreshToken: (refreshToken || acct.refreshToken || "").trim() }
}

/**
 * 带续期的访问请求：被 401 拒绝且保有刷新令牌时续期一次并重试。
 * 换到的新令牌在重试之前就落盘，重试失败也不会把令牌链弄断。
 */
async function callApi(env: any, acct: MossAccount, path: string, timeoutMs = TIMEOUT_MS): Promise<ApiResult> {
  let r = await mossFetch(path, acct, { timeout: timeoutMs })
  if (r.status !== 401) return r

  if (!acct.refreshToken) {
    throw new TokenDead("访问令牌已失效，这个账号没有刷新令牌，请重新登录 create.moss.cn 并粘贴新的 Cookie")
  }
  const t = await renewTokens(acct)
  acct.accessToken = t.accessToken
  acct.refreshToken = t.refreshToken
  acct.tokenRefreshedAt = Date.now()
  await store(env).put(acct)

  r = await mossFetch(path, acct, { timeout: timeoutMs })
  if (r.status === 401) {
    throw new Error(`续期后仍被平台拒绝（HTTP 401）${why(r)}，请重新登录 create.moss.cn 并粘贴新的 Cookie`)
  }
  return r
}

/* ------------------------------------------------------------------ */
/* 账号管理                                                            */
/* ------------------------------------------------------------------ */

/** 最终备注：用户填写的 > 平台用户名 > 「MoSS-」加平台账号 id 的后四位（平台连用户名都没给时） */
function resolveLabel(input: unknown, username: unknown, userId: string) {
  const typed = String(input ?? "").trim().slice(0, 40)
  if (typed) return typed
  const name = String(username ?? "").trim().slice(0, 40)
  return name || `MoSS-${userId.slice(-4)}`
}

/** 入库一条账号并更新索引；fields.label 必须是已经定好的最终备注 */
async function persist(env: any, fields: Pick<AccountRecord, "label" | "userId" | "accessToken" | "refreshToken">): Promise<MossAccount> {
  const id = randomId(9)
  const now = Date.now()
  const acct: MossAccount = {
    id,
    label: fields.label,
    createdAt: now,
    userId: fields.userId,
    accessToken: fields.accessToken,
    refreshToken: fields.refreshToken,
    lastState: "new",
    // 保存即签到，这一条马上会被签到结果覆盖
    lastMsg: "尚未运行",
    lastRun: 0,
    lastOkDate: "",
    credits: null,
    totalSigned: 0,
    cooldownUntil: 0,
  }
  const v = store(env)
  await v.put(acct)
  const metas = await v.list()
  metas.push({ id, label: acct.label, createdAt: now })
  await v.saveIndex(metas)
  return acct
}

/**
 * 粘贴 Cookie 添加账号：解析 → 向平台校验登录态 → 入库 → 当场签到一次。
 * 校验不过一律不保存；保存后的签到失败不影响添加成功，只把状态与原因带回去。
 */
async function handleAdd(request: Request, env: any) {
  const body = await readBody(request)
  const text = String(body?.cookie ?? "").trim()
  if (!text) return json({ error: "请填写 Cookie" }, 400)
  const cred = parseCredential(text)
  if (!cred) {
    return json({ error: `Cookie 中没有 ${COOKIE.access}：请先登录 create.moss.cn，再从开发者工具里复制完整的 Cookie` }, 400)
  }

  let r: ApiResult
  try {
    r = await mossFetch(EP.profile, cred, {})
  } catch (e: any) {
    return json({ error: `平台暂时无法访问，请稍后重试：${e?.message || e}` }, 502)
  }
  if (r.status === 401) return json({ error: "Cookie 已失效，请重新登录 create.moss.cn 后再复制" }, 400)
  const user = dataOf(r)
  if (!user || !user.user_id) {
    return json({ error: `平台暂时无法访问，请稍后重试（HTTP ${r.status}）${why(r)}` }, 502)
  }

  const userId = String(user.user_id)
  const typed = String(body?.label ?? "").trim().slice(0, 40)
  const v = store(env)
  // 同一个平台账号重新粘贴 Cookie：令牌落回原来那条记录，备注、启用状态与累计签到都保留
  const existing = await findByUserId(v, userId)
  let acct: MossAccount
  let updated = false
  if (existing) {
    acct = overlayAccount(
      existing as MossAccount,
      { accessToken: cred.accessToken, refreshToken: cred.refreshToken, tokenRefreshedAt: Date.now() },
      typed,
    )
    await v.put(acct)
    if (typed && acct.label !== existing.label) await v.saveIndex(withLabel(await v.list(), acct.id, acct.label))
    updated = true
  } else {
    acct = await persist(env, {
      // 备注留空就用平台用户名：用户名取自上面校验登录态的那一次 profile 请求，不多发请求
      label: resolveLabel(body?.label, user.username, userId),
      userId,
      accessToken: cred.accessToken,
      refreshToken: cred.refreshToken,
    })
  }
  // 保存即签到：带着刚校验过的登录态访问一次钱包接口，余额当场就有，不用等手点或定时。
  // 停用的账号保持停用，也不用它的凭据访问平台：只换凭据，并在结果里说明没有运行
  const off = isDisabled(acct)
  const result = off
    ? { id: acct.id, label: acct.label, state: acct.lastState, msg: acct.lastMsg }
    : await signinOne(env, acct).catch(
        (e: any): RunResult => ({ id: acct.id, label: acct.label, state: "error", msg: e?.message || String(e) })
      )
  return json({ ok: true, updated, disabled: off || undefined, ...result })
}

/** 余额要不要向平台重查：余额是 0 的多半是签到那一刻奖励还没到账，每次都查；其余的超过 CREDIT_FRESH_MS 才查 */
const staleCredits = (a: MossAccount, now: number) => a.credits === 0 || !a.creditsAt || now - a.creditsAt > CREDIT_FRESH_MS

/** 分批并发：一批最多 4 个请求，账号多的时候不一起挤向平台 */
async function inBatches<T>(items: T[], run: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 4) await Promise.all(items.slice(i, i + 4).map(run))
}

/**
 * 把余额刷新成钱包接口此刻的值。签到那一刻拿到的可能已经过时（实测北京零点签到时钱包返回 0，
 * 约两小时后同一账号是 50），而当天签到成功后运行会跳过这个账号，余额就停在旧值上。
 * 只刷新余额与还没取到的本次到账：不改变签到状态、累计次数、结果说明与冷却；失败、超时或被限流都沿用上次的值。
 */
async function refreshCredits(env: any, acct: MossAccount, now: number): Promise<void> {
  try {
    const data = dataOf(await callApi(env, acct, EP.wallet, CREDIT_TIMEOUT_MS))
    const credits = data ? balanceOf(data) : null
    // 平台没给出合法的余额就别动旧值
    if (credits == null) return
    acct.credits = credits
    // 已经记下的本次到账不覆盖：消费会让这个来源的剩余变少
    if (!acct.lastCredit) acct.lastCredit = data && dailyGainOf(data)
    acct.creditsAt = now
    await store(env).put(acct)
  } catch {
    // 令牌失效、超时、被拦截：沿用上次的值，下一次签到会如实报告
  }
}

async function handleList(env: any) {
  const now = Date.now()
  const today = bjDay(now)
  const v = store(env)
  const accounts: MossAccount[] = []
  for (const meta of await v.list()) {
    const a = await readAccount(env, meta.id)
    if (a) accounts.push(a)
  }
  // 当天已签到的账号再看一眼钱包，余额才是此刻的。当天还没签的不碰：访问钱包就是签到；
  // 冷却中的也不碰：平台刚要求过降速；停用的更不碰：停用期间不用它的凭据访问平台
  await inBatches(
    accounts.filter(
      (a) => !isDisabled(a) && a.lastOkDate === today && !(Number(a.cooldownUntil || 0) > now) && staleCredits(a, now)
    ),
    (a) => refreshCredits(env, a, now),
  )
  const out = accounts.map((a) => ({
    id: a.id,
    label: a.label,
    lastState: a.lastState,
    lastMsg: a.lastMsg,
    lastRun: a.lastRun ? bjIso(a.lastRun) : null,
    lastOkDate: a.lastOkDate ?? null,
    credits: typeof a.credits === "number" ? a.credits : null,
    // 当天签到得到的积分；平台没给出每日登录奖励这个来源时为 null
    lastCredit: typeof a.lastCredit === "number" ? a.lastCredit : null,
    totalSigned: a.totalSigned ?? 0,
    cooldownUntil: Number(a.cooldownUntil || 0) > now ? a.cooldownUntil : 0,
    hasRefresh: !!a.refreshToken,
    today,
    signedToday: a.lastOkDate === today,
    ranToday: a.lastRun ? bjDay(a.lastRun) === today : false,
    enabled: !isDisabled(a),
    // 访问令牌与刷新令牌永不下发
  }))
  return json({ count: out.length, today, accounts: out })
}

async function handleRemove(request: Request, env: any) {
  const body = await readBody(request)
  const id = String(body?.id ?? "").trim()
  if (!id) return json({ error: "缺少 id" }, 400)
  const removed = await store(env).remove(id)
  return removed ? json({ ok: true, removed: id }) : json({ error: "账号不存在" }, 404)
}

async function handleRename(request: Request, env: any) {
  const body = await readBody(request)
  const id = String(body?.id ?? "").trim()
  const label = String(body?.label ?? "").trim().slice(0, 40)
  if (!id) return json({ error: "缺少 id" }, 400)
  if (!label) return json({ error: "备注不能为空" }, 400)
  const acct = await store(env).rename(id, label)
  return acct ? json({ ok: true, id, label }) : json({ error: "账号不存在" }, 404)
}

/* ------------------------------------------------------------------ */
/* 签到                                                                */
/* ------------------------------------------------------------------ */

/** 单个账号的签到：调用钱包接口触发当日的每日登录奖励 */
async function signinOne(env: any, acct: MossAccount, { force = false } = {}): Promise<RunResult> {
  const now = Date.now()
  const today = bjDay(now)
  const base = { id: acct.id, label: acct.label }

  if (!force && Number(acct.cooldownUntil || 0) > now) {
    const left = Math.ceil((acct.cooldownUntil - now) / 60000)
    return { ...base, state: "rate", msg: `限流冷却中，约 ${left} 分钟` }
  }
  if (!force && acct.lastOkDate === today) {
    // 当天已签：再查一次钱包，余额才是此刻的（签到那一刻今天的奖励可能还没到账）。
    // 查不到、超时或被限流都沿用上次的值
    await refreshCredits(env, acct, now)
    return { ...base, state: "skipped", msg: "今日已完成", credits: acct.credits ?? null }
  }

  // 今天是不是第一次签到：要在下面改写 lastOkDate 之前算
  const firstToday = acct.lastOkDate !== today
  let r: ApiResult
  try {
    r = await callApi(env, acct, EP.wallet)
  } catch (e: any) {
    acct.lastState = e instanceof TokenDead ? "token_dead" : "error"
    acct.lastMsg =
      e instanceof TokenDead
        ? e.message
        : e?.name === "AbortError"
          ? "请求平台接口超时"
          : `请求平台接口异常：${e?.message || e}`
    acct.lastRun = now
    await store(env).put(acct)
    return { ...base, state: acct.lastState, msg: acct.lastMsg }
  }

  acct.lastRun = now
  const data = dataOf(r)
  let result: RunResult
  if (r.status === 429) {
    acct.cooldownUntil = now + COOLDOWN_MIN * 60000
    acct.lastState = "rate"
    acct.lastMsg = `请求过于频繁（HTTP 429），${COOLDOWN_MIN} 分钟后重试`
    result = { ...base, state: acct.lastState, msg: acct.lastMsg }
  } else if (!data) {
    acct.lastState = "error"
    acct.lastMsg = `钱包接口返回 HTTP ${r.status}${why(r)}`
    result = { ...base, state: acct.lastState, msg: acct.lastMsg }
  } else {
    const credits = balanceOf(data)
    // 当天签到得到的：钱包里「每日登录奖励」这个来源当前的剩余积分
    const gain = dailyGainOf(data)
    // 只有当天第一次成功才累加：强制运行只是再查一次余额
    if (firstToday) acct.totalSigned = Number(acct.totalSigned || 0) + 1
    acct.lastState = "checked"
    acct.lastOkDate = today
    acct.credits = credits
    acct.cooldownUntil = 0
    acct.creditsAt = now
    // 本次到账在当天第一次成功时记下；强制运行时之前没取到才补上（消费会让这个来源的剩余变少，不能覆盖）
    if (firstToday || !acct.lastCredit) acct.lastCredit = gain
    // 钱包里没有每日登录奖励这个来源时不估算到账，只如实展示余额
    acct.lastMsg =
      [
        acct.lastCredit != null ? `+${creditText(acct.lastCredit)} 积分` : "",
        credits == null ? "" : `余额 ${creditText(credits)}`,
      ]
        .filter(Boolean)
        .join(" · ") || "签到成功"
    // 通知里：本轮新到账的积分与平台此刻返回的余额。强制重跑时今天早已签过，没有新到账，
    // 结果状态也如实算作「当天已签」——账号记录里仍是「已签」，控制台照常显示今天到账的积分
    result = {
      ...base,
      state: firstToday ? "checked" : "already",
      msg: acct.lastMsg,
      credit: firstToday ? acct.lastCredit ?? null : null,
      credits: acct.credits ?? null,
    }
  }
  await store(env).put(acct)
  return result
}

async function handleRun(env: any, force: boolean, only = "") {
  const results: RunResult[] = []
  const v = store(env)
  // 停用的账号本轮不跑，结果里也不出现：定时、外部调度与手动运行一视同仁，强制模式也不例外
  let disabled = 0
  for (const meta of await v.list()) {
    // 调度层按账号拆分运行时只跑指定的那一个
    if (only && meta.id !== only) continue
    const a = await readAccount(env, meta.id)
    if (!a) continue
    if (isDisabled(a)) {
      disabled++
      continue
    }
    try {
      results.push(await signinOne(env, a, { force }))
    } catch (e: any) {
      results.push({ id: a.id, label: a.label, state: "error", msg: e?.message || String(e) })
    }
  }
  return json({
    at: bjIso(),
    accounts: results.length,
    checked: results.filter((r) => r.state === "checked").length,
    already: results.filter((r) => ["already", "skipped"].includes(r.state)).length,
    failed: results.filter((r) => ["error", "token_dead"].includes(r.state)).length,
    cooling: results.filter((r) => ["rate", "cooldown", "pending"].includes(r.state)).length,
    results,
    disabled,
  })
}

/* ------------------------------------------------------------------ */
/* 诊断                                                                */
/* ------------------------------------------------------------------ */

/**
 * 把某个账号此刻从钱包接口拿到的结果吐出来，方便看「余额为什么没涨」。
 * 不返回任何令牌；不带 id 时取第一个账号。
 */
async function handleInspect(request: Request, env: any) {
  const url = new URL(request.url)
  const id = String(url.searchParams.get("id") ?? "").trim()
  const v = store(env)

  let acct = id ? await readAccount(env, id) : null
  if (!acct && !id) {
    // 不带 id 时取第一个启用中的账号：停用的账号系统不去碰它
    for (const meta of await v.list()) {
      const a = await readAccount(env, meta.id)
      if (a && !isDisabled(a)) {
        acct = a
        break
      }
    }
  }
  // 诊断要访问钱包接口，而访问钱包就是签到：停用期间不发任何请求
  if (acct && isDisabled(acct)) return json({ error: "账号已停用：先启用再诊断" }, 400)
  if (!acct) return json({ error: "没有可诊断的账号" }, 404)

  let r: ApiResult
  try {
    r = await callApi(env, acct, EP.wallet)
  } catch (e: any) {
    const msg = e?.message || String(e)
    // 平台的 401 不能原样透传：控制台会把它当成自己的登录失效
    const dead = e instanceof TokenDead
    return json({ label: acct.label, tokenDead: dead, error: dead ? `令牌失效：${msg}` : msg }, 502)
  }

  const data = dataOf(r)
  if (!data) return json({ label: acct.label, httpStatus: r.status, error: `钱包接口返回 HTTP ${r.status}${why(r)}` }, 502)

  const sources: any[] = []
  for (const b of Array.isArray(data.credit_type_balances) ? data.credit_type_balances : []) {
    for (const s of Array.isArray(b?.grant_sources) ? b.grant_sources : []) {
      sources.push({
        type: String(b.credit_type_desc ?? b.credit_type ?? ""),
        source: String(s.grant_source ?? ""),
        desc: String(s.grant_source_desc ?? ""),
        credits: toCredits(s.remaining_credit),
      })
    }
  }
  return json({
    label: acct.label,
    httpStatus: r.status,
    credits: toCredits(data.total_credit),
    sources,
    // 实际带出去的 cookie 名（不含值），用来确认刷新令牌有没有带上
    sentCookies: [
      COOKIE.scope,
      COOKIE.access,
      COOKIE.sharedAccess,
      ...(acct.refreshToken ? [COOKIE.refresh, COOKIE.sharedRefresh] : []),
    ],
  })
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

const Moss = {
  async fetch(request: Request, env: any, _ctx: any): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, "") || "/"
    const method = request.method.toUpperCase()

    try {
      if (!path.startsWith("/api/")) return json({ error: "not found" }, 404)

      // 外壳跑签到时带的是 ADMIN_TOKEN 或 CRON_SECRET 中的任一个，所以这一条单独放行
      if (path === "/api/run" && method === "POST") {
        const a = requireRun(request, env)
        if (!a.ok) return a.res!
        return handleRun(env, url.searchParams.get("force") === "1", url.searchParams.get("id") || "")
      }

      const a = requireAdmin(request, env)
      if (!a.ok) return a.res!

      if (path === "/api/list" && method === "GET") return handleList(env)
      if (path === "/api/add" && method === "POST") return handleAdd(request, env)
      if (path === "/api/remove" && method === "POST") return handleRemove(request, env)
      if (path === "/api/rename" && method === "POST") return handleRename(request, env)
      if (path === "/api/inspect" && method === "GET") return handleInspect(request, env)

      return json({ error: "not found" }, 404)
    } catch (e: any) {
      return json({ error: e?.message || String(e) }, 500)
    }
  },
}

export default Moss

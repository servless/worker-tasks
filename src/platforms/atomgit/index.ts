/**
 * AtomGit 平台：Cookie 导入 / 每日任务（签到、分享、查看热门项目、Star）/ 积分领取 / 令牌续期 / 诊断
 *
 * 每轮先取一次任务快照，按平台侧的完成情况决定哪些步骤要做；动作发出后再复核任务目录，
 * 以平台标记为已完成为准，不靠本地记「今天触发过」。分享与查看热门项目两项，平台看的不是
 * 业务接口有没有被调用，而是页面上发出的埋点上报，所以这两个步骤按用户点了「去完成」
 * 之后的操作顺序，把上报连同业务请求一起发出去。
 * 与 MoSS 模块一样直接用共享内核（vault / fetchJson / core/auth），不自带加密与 KV。
 */
import { requireAdmin, requireRun } from "../../core/auth"
import { openRecord, randomId, sealRecord } from "../../core/crypto"
import { json, readBody } from "../../core/http"
import { bjDay, bjIso } from "../../core/time"
import { findByUserId, isDisabled, overlayAccount, vaultFor, withLabel, type AccountRecord } from "../../vault"
import {
  authorizeUrl,
  COOLDOWN_MIN,
  COOKIE,
  EP,
  EVENT,
  INVITE_CLICK,
  INVITE_SHOW,
  QRCODE_BODY,
  STAR_PROJECT,
  TASK,
  TASK_TODO,
  oauthConfig,
  projectSimple,
  timing,
} from "./constants"
import {
  RateLimited,
  StepError,
  TokenDead,
  api,
  call,
  check,
  exchangeCode,
  fetchCredits,
  fetchHome,
  fetchProfile,
  fetchTasks,
  hotClickBody,
  isTokenInvalid,
  pickHotCard,
  plain,
  profileOf,
  projectIdOf,
  report,
  snapshot,
  toScore,
  why,
  type ApiOptions,
  type ApiResult,
  type AtomgitAccount,
  type Profile,
  type Send,
  type Snapshot,
  type TaskMap,
  type Tasks,
} from "./client"

type TaskKey = "share" | "view" | "star"
type StepKey = "signin" | TaskKey | "claim"
/** done 本轮完成；already 平台早已完成；absent 平台没有这个任务；none 没有可领取的；fail 失败；pending 本轮没执行到 */
type StepState = "done" | "already" | "absent" | "none" | "fail" | "pending"
type Step = { key: StepKey; state: StepState; msg: string }
/**
 * 一轮的结果。steps 与 gainedToday 给控制台；credits 与 text 给通知：
 * text 是已经按「失败步骤 · +N 积分 · 余额 X」写好的整行说明，通知原样使用。
 */
type RunResult = {
  id: string
  label: string
  state: string
  msg: string
  steps: Step[]
  gainedToday: number
  credits?: number | null
  text?: string
}

const STEP_ORDER: StepKey[] = ["signin", "share", "view", "star", "claim"]
const STEP_NAME: Record<StepKey, string> = { signin: "签到", share: "分享", view: "查看热门", star: "Star", claim: "领取" }
/** 结果说明里「动作名 + 动词」：Star 是英文，与动词之间留一个空格 */
const says = (key: StepKey, verb: string) => `${STEP_NAME[key]}${key === "star" ? " " : ""}${verb}`
/** 当天重复签到时平台的回答：「今日已签到，明天记得来签到哦。」 */
const SIGNIN_DONE = /已签到/
/** 冷却期后剩余的时间取整到分钟 */
const MINUTE = 60000

const store = (env: any) => vaultFor(env, "atomgit")
const readAccount = (env: any, id: string) => store(env).get(id) as Promise<AtomgitAccount | null>
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** OAuth 授权会话的加密 info，与 vault 的 INFO.atomgit 一致 */
const ACCOUNT_INFO = "atomgit-daily-tasks/v1/account"
/** 授权会话 15 分钟有效 */
const LOGIN_TTL = 900
const loginKey = (state: string) => `atomgit:login:${state}`

/** 第一步：生成防伪 state，返回去 AtomGit 授权页的链接；未配置 OAuth 应用时给配置指引 */
async function handleLoginStart(env: any) {
  const cfg = oauthConfig(env)
  if (!cfg.enabled) {
    return json(
      {
        error:
          "未配置 AtomGit OAuth 应用：请设置环境变量 ATOMGIT_OAUTH_CLIENT_ID、ATOMGIT_OAUTH_CLIENT_SECRET 与 ATOMGIT_OAUTH_REDIRECT_URI（在 AtomGit 开放平台注册应用后获得，回调地址要与注册时一致），配置后仍可用粘贴 Cookie 的方式添加账号",
      },
      400
    )
  }
  const state = randomId(16)
  const box = await sealRecord(String(env?.MASTER_KEY || ""), ACCOUNT_INFO, {
    state,
    status: "pending",
    createdAt: Date.now(),
  })
  await env.data.put(loginKey(state), box, { expirationTtl: LOGIN_TTL })
  return json({ ok: true, state, authUrl: authorizeUrl(cfg, state) })
}

/**
 * 第二步（粘贴模式）：解析粘贴回来的回调地址（acs.atomgit.com 会先校验它的 state，
 * 显示 Invalid state 也不影响——code 已经在浏览器地址栏里了），用 code 换令牌，
 * 按现有流程校验登录态并入库，当场跑一轮。
 */
async function handleLoginClaim(request: Request, env: any) {
  const body = await readBody(request)
  const text = String(body?.url || body?.text || "").trim()
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return json({ error: "请粘贴授权后跳转的回调地址" }, 400)
  }
  const code = u.searchParams.get("code") || ""
  const state = u.searchParams.get("state") || ""
  if (!code || !state) return json({ error: "回调地址里没有 code 或 state" }, 400)

  try {
    const result = await completeOauthLogin(env, code, state, body?.label)
    return json({ ...result })
  } catch (e: any) {
    // 会话问题按 400（重新发起即可）；换令牌/平台侧失败按 502
    return json({ error: e?.message || String(e) }, e instanceof StepError ? 502 : 400)
  }
}

/** 授权完成后的落地页：成功/失败各一个样式，提示可以关窗 */
function oauthPage(title: string, detail: string, ok: boolean) {
  const color = ok ? "#0d8a61" : "#bf3529"
  const bg = ok ? "rgba(13,138,97,.10)" : "rgba(191,53,41,.10)"
  const icon = ok ? '<path d="M4.5 12.6l4.6 4.6L19.5 6.8"/>' : '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>'
  const html =
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escHtml(title) + '</title>' +
    '<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#10151d;color:#e8eef5;' +
    'font:15px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}' +
    '.c{text-align:center;padding:34px 40px;border:1px solid rgba(255,255,255,.1);border-radius:16px;background:rgba(255,255,255,.03)}' +
    '.m{width:52px;height:52px;margin:0 auto 14px;border-radius:14px;display:grid;place-items:center;background:' + bg + '}' +
    '.m svg{width:26px;height:26px;fill:none;stroke:' + color + ';stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}' +
    'h1{font-size:18px;margin:0 0 6px}p{margin:0;color:#8b98a7;font-size:13px}</style></head><body>' +
    '<div class="c"><div class="m"><svg viewBox="0 0 24 24">' + icon + '</svg></div>' +
    '<h1>' + escHtml(title) + '</h1><p>' + escHtml(detail) + '</p>' +
    '<p style="margin-top:10px">可以关闭此窗口，回到控制台查看</p></div></body></html>'
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  })
}

function escHtml(s: string) {
  const map: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }
  return String(s ?? "").replace(/[&<>"]/g, (c) => map[c] || c)
}

/** 第三步（自动模式）：浏览器从授权页直接跳回来，带 code 与 state，自动完成登录 */
async function handleOauthCallback(request: Request, env: any) {
  const url = new URL(request.url)
  const code = url.searchParams.get("code") || ""
  const state = url.searchParams.get("state") || ""
  if (!code || !state) return oauthPage("授权未完成", "回调地址里没有 code 或 state，请回到控制台重新发起", false)
  try {
    const r = await completeOauthLogin(env, code, state)
    return oauthPage("登录成功", `已保存为「${r.label}」；${r.msg || r.state}`, true)
  } catch (e: any) {
    return oauthPage("登录失败", String(e?.message || e), false)
  }
}

/** 共用：校验一次性会话 → 换令牌 → 查资料 → 入库 → 当场跑一轮 */
async function completeOauthLogin(env: any, code: string, state: string, label?: string) {
  // 一次性会话：读到即删，state 对不上一律拒绝
  const raw = await env.data.get(loginKey(state))
  await env.data.delete(loginKey(state))
  if (!raw) throw new Error("授权会话不存在或已过期，请重新发起授权")
  const sess = await openRecord<{ state?: string }>(String(env?.MASTER_KEY || ""), ACCOUNT_INFO, raw).catch(() => null)
  if (!sess || sess.state !== state) throw new Error("授权会话校验失败，请重新发起授权")

  const cred: Credential = await exchangeCode(env, code)
  let user: Profile
  try {
    // OAuth 令牌走开放 API 查资料；网站内部接口不认这种令牌
    user = await fetchProfile(cred)
  } catch (e: any) {
    // 具体原因带出去：可能是令牌形态、scope 或 WAF 拦截，落地页上看得见才好定位
    throw new Error(`令牌拿到了，但查询用户资料失败：${e?.message || e}`)
  }
  const acct = await persist(env, {
    label: resolveLabel(label, user.username, user.id),
    userId: user.id,
    accessToken: cred.accessToken,
    refreshToken: cred.refreshToken,
  })
  // 保存即执行一轮：任务结果当场就有，失败不影响添加成功
  return runOne(env, acct).catch(
    (e: any): RunResult => ({
      id: acct.id,
      label: acct.label,
      state: "error",
      msg: e?.message || String(e),
      steps: [],
      gainedToday: 0,
    })
  ).then((r) => ({ ...r, ok: true as const, noRefresh: !cred.refreshToken }))
}

/** 带被动续期的请求：一轮里的每个接口都走它。网络异常与超时在这里翻译成步骤失败 */
function sender(env: any, acct: AtomgitAccount): Send {
  return async (path, opts) => {
    try {
      return await call(env, acct, () => api(path, acct, opts))
    } catch (e: any) {
      if (e instanceof StepError) throw e
      const what = opts?.what ?? "平台接口"
      throw new StepError(e?.name === "AbortError" ? `${what}请求超时` : `${what}请求异常：${e?.message || e}`)
    }
  }
}

/** 余额之类的辅助查询：拿不到就当没有，但限流与令牌失效照常往上抛 */
const lenient = <T>(p: Promise<T>): Promise<T | null> =>
  p.catch((e) => {
    if (e instanceof RateLimited || e instanceof TokenDead) throw e
    return null
  })

/* ------------------------------------------------------------------ */
/* Cookie 解析                                                          */
/* ------------------------------------------------------------------ */

export interface Credential {
  accessToken: string
  refreshToken: string
}

/**
 * 从粘贴的文本里取令牌。支持整段 Cookie、带 `Cookie:` 前缀、多行 Set-Cookie
 * （每行带不带 `Set-Cookie:` 前缀都行），以及只贴了一个访问令牌值的情况；取不到访问令牌返回 null。
 */
export function parseCredential(text: unknown): Credential | null {
  const raw = String(text ?? "")
    .trim()
    .replace(/^\s*cookie\s*:\s*/i, "")
  if (!raw) return null

  // 没有 name=value 结构：整段就是一个访问令牌
  if (!/[;=\n]/.test(raw)) return { accessToken: raw, refreshToken: "" }

  const pick = (name: string) => {
    for (let part of raw.split(/[;\n]/)) {
      // 从响应头里整行复制的多行 Set-Cookie，每一段带着自己的「set-cookie:」前缀，先摘掉
      part = part.replace(/^\s*set-cookie\s*:\s*/i, "")
      const eq = part.indexOf("=")
      if (eq < 0 || part.slice(0, eq).trim() !== name) continue
      const value = part.slice(eq + 1).trim()
      if (value) return value
    }
    return ""
  }
  const accessToken = pick(COOKIE.access)
  if (!accessToken) return null
  return { accessToken, refreshToken: pick(COOKIE.refresh) }
}

/* ------------------------------------------------------------------ */
/* 账号管理                                                            */
/* ------------------------------------------------------------------ */

/** 最终备注：用户填写的 > 平台用户名 > 「AtomGit-」加平台账号 id 的后四位（平台连用户名都没给时） */
function resolveLabel(input: unknown, username: unknown, userId: string) {
  const typed = String(input ?? "").trim().slice(0, 40)
  if (typed) return typed
  const name = String(username ?? "").trim().slice(0, 40)
  return name || `AtomGit-${userId.slice(-4)}`
}

/** 入库一条账号并更新索引；fields.label 必须是已经定好的最终备注 */
async function persist(
  env: any,
  fields: { label: string; userId: string; accessToken: string; refreshToken: string }
): Promise<AtomgitAccount> {
  const id = randomId(9)
  const now = Date.now()
  const acct: AtomgitAccount = {
    id,
    label: fields.label,
    createdAt: now,
    userId: fields.userId,
    accessToken: fields.accessToken,
    refreshToken: fields.refreshToken,
    lastState: "new",
    // 保存即执行一轮，这一条马上会被这一轮的结果覆盖
    lastMsg: "尚未运行",
    lastRun: 0,
    lastOkDate: "",
    credits: null,
    cooldownUntil: 0,
    gainedDate: "",
    gainedToday: 0,
    steps: [],
  }
  const v = store(env)
  await v.put(acct)
  const metas = await v.list()
  metas.push({ id, label: acct.label, createdAt: now })
  await v.saveIndex(metas)
  return acct
}

/**
 * 粘贴 Cookie 添加账号：解析 → 向平台校验登录态 → 入库 → 当场执行一轮每日任务。
 * 校验不过一律不保存；保存后的执行失败不影响添加成功，只把状态与原因带回去。
 */
async function handleAdd(request: Request, env: any) {
  const body = await readBody(request)
  const text = String(body?.cookie ?? "").trim()
  if (!text) return json({ error: "请填写 Cookie" }, 400)
  const cred = parseCredential(text)
  if (!cred) {
    return json({ error: `Cookie 中没有 ${COOKIE.access}：请先登录 atomgit.com，再从开发者工具里复制完整的 Cookie` }, 400)
  }

  let r: ApiResult
  try {
    r = await plain(cred)(EP.profile)
  } catch (e: any) {
    return json({ error: `平台暂时无法访问，请稍后重试：${e?.message || e}` }, 502)
  }
  if (isTokenInvalid(r)) return json({ error: "Cookie 已失效，请重新登录 atomgit.com 后再复制" }, 400)
  let user: Profile
  try {
    user = profileOf(check(r, "用户资料接口"))
  } catch {
    // 拦截页、服务端错误、结构不对：都是平台这会儿用不了，让用户稍后再试
    return json({ error: `平台暂时无法访问，请稍后重试（HTTP ${r.status}）${why(r)}` }, 502)
  }

  const typed = String(body?.label ?? "").trim().slice(0, 40)
  const v = store(env)
  // 同一个平台账号重新粘贴 Cookie：令牌落回原来那条记录，备注、启用状态与累计签到都保留
  const existing = await findByUserId(v, user.id)
  let acct: AtomgitAccount
  let updated = false
  if (existing) {
    acct = overlayAccount(
      existing as AtomgitAccount,
      { accessToken: cred.accessToken, refreshToken: cred.refreshToken, tokenRefreshedAt: Date.now() },
      typed
    )
    await v.put(acct)
    if (typed && acct.label !== existing.label) await v.saveIndex(withLabel(await v.list(), acct.id, acct.label))
    updated = true
  } else {
    acct = await persist(env, {
      // 备注留空就用平台用户名：用户名取自上面校验登录态的那一次请求，不多发请求
      label: resolveLabel(body?.label, user.username, user.id),
      userId: user.id,
      accessToken: cred.accessToken,
      refreshToken: cred.refreshToken,
    })
  }
  // 保存即执行一轮：四个任务都是即时确认的，添加后各步骤的结果与余额当场就有。
  // 停用的账号保持停用，也不用它的凭据访问平台：只换凭据，并在结果里说明没有运行
  const off = isDisabled(acct)
  const result = off
    ? { id: acct.id, label: acct.label, state: acct.lastState, msg: acct.lastMsg, steps: [], gainedToday: 0 }
    : await runOne(env, acct).catch(
        (e: any): RunResult => ({
          id: acct.id,
          label: acct.label,
          state: "error",
          msg: e?.message || String(e),
          steps: [],
          gainedToday: 0,
        })
      )
  return json({ ok: true, noRefresh: !cred.refreshToken, updated, disabled: off || undefined, ...result })
}

/** 上一轮各步骤的结果：冷却期内直接返回时带上，列表不至于变空；记录里的形状不对就按未执行处理 */
function savedSteps(raw: unknown): Step[] {
  const list = Array.isArray(raw) ? (raw as any[]) : []
  return STEP_ORDER.map((key) => {
    const s = list.find((x) => x?.key === key)
    return typeof s?.state === "string" && typeof s?.msg === "string"
      ? { key, state: s.state, msg: s.msg }
      : { key, state: "pending", msg: says(key, "未执行") }
  })
}

async function handleList(env: any) {
  const out: any[] = []
  const now = Date.now()
  const today = bjDay(now)
  for (const meta of await store(env).list()) {
    const a = await readAccount(env, meta.id)
    if (!a) continue
    out.push({
      id: a.id,
      label: a.label,
      lastState: a.lastState,
      lastMsg: a.lastMsg,
      lastRun: a.lastRun ? bjIso(a.lastRun) : null,
      lastOkDate: a.lastOkDate ?? null,
      totalSigned: a.totalSigned ?? 0,
      credits: typeof a.credits === "number" ? a.credits : null,
      cooldownUntil: Number(a.cooldownUntil || 0) > now ? a.cooldownUntil : 0,
      hasRefresh: !!a.refreshToken,
      today,
      signedToday: a.lastOkDate === today,
      ranToday: a.lastRun ? bjDay(a.lastRun) === today : false,
      enabled: !isDisabled(a),
      // 最近一轮各步骤的结果与今日所得；访问令牌与刷新令牌永不下发
      steps: savedSteps(a.steps),
      gainedToday: a.gainedDate === today ? Number(a.gainedToday || 0) : 0,
    })
  }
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
/* 每日任务                                                            */
/* ------------------------------------------------------------------ */

/** 任务在平台侧的状态：目录里没有这个任务时为 null */
const statusIn = (tasks: TaskMap, key: TaskKey): number | null => tasks[TASK[key].name]?.status ?? null

/**
 * 一行摘要：只点名失败的步骤，末尾是今日所得的总数与平台返回的余额，
 * 如「+37 积分 · 余额 1147」「分享失败：平台未确认完成 · +27 积分 · 余额 1137」。
 * 成功的步骤不逐项写：每一步到账多少在 steps 里，汇总只给总数
 */
function summarize(steps: Step[], gained: number, credits: number | null): string {
  const parts = steps.filter((s) => s.state === "fail").map((s) => s.msg)
  parts.push(`+${gained} 积分`)
  if (credits != null) parts.push(`余额 ${credits}`)
  return parts.join(" · ")
}

/**
 * 单个账号的一轮每日任务：签到 → 分享 → 查看热门项目 → Star → 领取。
 * 每一步独立成败；限流与令牌失效是仅有的两种让整轮立即结束的情况。
 */
async function runOne(env: any, acct: AtomgitAccount, { force = false } = {}): Promise<RunResult> {
  const now = Date.now()
  const today = bjDay(now)
  const base = { id: acct.id, label: acct.label }

  if (!force && Number(acct.cooldownUntil || 0) > now) {
    const left = Math.ceil((acct.cooldownUntil - now) / MINUTE)
    const idle = { gainedToday: acct.gainedDate === today ? Number(acct.gainedToday || 0) : 0 }
    return { ...base, state: "rate", msg: `限流冷却中，约 ${left} 分钟`, steps: savedSteps(acct.steps), ...idle }
  }

  const steps: Step[] = STEP_ORDER.map((key) => ({ key, state: "pending", msg: says(key, "未执行") }))
  const set = (key: StepKey, state: StepState, msg: string) => {
    steps[STEP_ORDER.indexOf(key)] = { key, state, msg }
  }
  const stateOf = (key: StepKey) => steps[STEP_ORDER.indexOf(key)].state

  // 今日所得按北京时间的自然日重新计
  if (acct.gainedDate !== today) {
    acct.gainedDate = today
    acct.gainedToday = 0
  }
  // 今日所得在同一天的多轮之间累计
  let gained = Number(acct.gainedToday || 0)
  let credits: number | null = null
  /** 正在执行的步骤：整轮中途结束时要知道是哪一步出的错 */
  let cur: StepKey | null = null

  const save = async (state: string, msg: string): Promise<RunResult> => {
    acct.lastState = state
    acct.lastMsg = msg
    acct.lastRun = now
    acct.steps = steps
    acct.gainedToday = gained
    if (credits != null) acct.credits = credits
    // 冷却只在整轮正常走完之后清掉
    if (state === "checked" || state === "skipped" || state === "error") acct.cooldownUntil = 0
    await store(env).put(acct)
    return {
      ...base,
      state,
      msg,
      steps,
      gainedToday: gained,
      credits: acct.credits ?? null,
      // 结果说明本身就是统一的写法（点名失败的步骤，后面是今日所得与余额），通知照用
      text: state === "checked" || state === "error" ? msg : undefined,
    }
  }

  /** 一步动作：失败只结束这一步，后面的步骤照常 */
  const step = async (key: StepKey, run: () => Promise<void>): Promise<void> => {
    cur = key
    try {
      await run()
    } catch (e: any) {
      if (e instanceof RateLimited || e instanceof TokenDead) throw e
      set(key, "fail", says(key, `失败：${e.message}`))
    }
  }

  try {
    cur = null
    const send = sender(env, acct)
    /** 发一个 POST 并归类响应，失败说明里带上接口名 */
    const hit = async (path: string, what: string, opts: ApiOptions = {}) =>
      check(await send(path, { ...opts, method: "POST", what }), what)

    const snap: Snapshot = await snapshot(send)
    credits = snap.credits

    /** 平台侧已经不用做的任务：不在目录里，或已完成、已领取 */
    const settled = (key: TaskKey): boolean => {
      const status = statusIn(snap.tasks, key)
      if (status == null) {
        set(key, "absent", `平台没有「${STEP_NAME[key]}」任务`)
        return true
      }
      if (status !== TASK_TODO) {
        set(key, "already", says(key, "已完成"))
        return true
      }
      return false
    }

    /* 签到：不需要上报，业务接口就够了 */
    let signinGain = 0
    await step("signin", async () => {
      if (snap.signin.signedIn === true) return void set("signin", "already", "已签到")
      const r = await send(EP.signIn, { method: "POST", body: {}, what: "签到接口" })
      // 当天重复签到平台回 400「今日已签到」：同样算完成
      if (r.status === 400 && SIGNIN_DONE.test(String(r.json?.error_message || ""))) return void set("signin", "already", "已签到")
      check(r, "签到接口")
      // 200 空正文；分值是签到前的 scores[award_index]，积分即时入账
      signinGain = snap.signin.award ?? 0
      gained += signinGain
      set("signin", "done", signinGain ? `签到 +${signinGain}` : "签到完成")
    })

    // 累计签到：签到步完成（含平台提示已签）且当天首次时计一次，重复运行不重复计
    const signinState = stateOf("signin")
    if ((signinState === "done" || signinState === "already") && acct.signinCountDate !== today) {
      acct.totalSigned = Number(acct.totalSigned || 0) + 1
      acct.signinCountDate = today
    }

    /* 三个任务：按平台侧的完成情况决定做不做，发出后等统一复核 */
    const ran: TaskKey[] = []
    const taskStep = async (key: TaskKey, action: () => Promise<void>) => {
      if (settled(key)) return
      await step(key, async () => {
        await action()
        ran.push(key)
        set(key, "pending", says(key, "已发出，等待平台确认"))
      })
    }

    await taskStep("share", async () => {
      // 按用户点了「去完成」之后的操作顺序：去完成上报 → 邀请页展示 → 小程序码 → 生成图片的点击。
      // 只调小程序码接口不会让任务完成，页面上的上报才是平台判定完成的依据。
      await report(send, EVENT.goComplete, { task_id: TASK.share.id }, "points", "去完成上报")
      await report(send, EVENT.inviteShow, INVITE_SHOW, "invite", "邀请页展示上报")
      await hit(EP.qrcode, "小程序码接口", { body: QRCODE_BODY, page: "invite" })
      await report(send, EVENT.inviteClick, INVITE_CLICK, "invite", "邀请页点击上报")
    })

    await taskStep("view", async () => {
      // 去完成上报 → 首页的页面浏览 → 点击一张热门卡片；卡片取自首页热门板块当时在榜的项目
      const card = pickHotCard(await fetchHome())
      if (!card) throw new StepError("首页的热门板块里没有解析到项目")
      // 项目简要信息是 GET 接口：用 POST 调会被平台以 405 回绝
      const repoId = projectIdOf(await send(projectSimple(card.path), { what: "项目信息接口" }), card.path)
      await report(send, EVENT.goComplete, { task_id: TASK.view.id }, "points", "去完成上报")
      await report(send, EVENT.pageview, {}, "home", "首页浏览上报")
      await report(send, EVENT.hotClick, hotClickBody(repoId, card), "home", "热门卡片点击上报")
    })

    await taskStep("star", async () => {
      // 对已经收藏的项目重复收藏，当天的任务同样会完成，账号的收藏列表不会变
      await hit(EP.star, "收藏接口")
    })

    /* 复核：平台把任务标记为已完成才算做成；请求都发过了但平台没确认，如实记为失败 */
    if (ran.length) {
      await sleep(timing.confirmDelayMs)
      const confirm = async (): Promise<Tasks | null> => {
        try {
          return await fetchTasks(send)
        } catch (e: any) {
          if (e instanceof RateLimited || e instanceof TokenDead) throw e
          for (const key of ran) set(key, "fail", says(key, `失败：已发出，但没能确认（${e.message}）`))
          return null
        }
      }
      let tasks = await confirm()

      // Star：重复收藏没能让任务完成时才走兜底——取消收藏再重新收藏，结束后账号必须恢复为已收藏
      if (tasks && ran.includes("star") && statusIn(tasks.byName, "star") === TASK_TODO) {
        await step("star", async () => {
          await hit(EP.unstar, "取消收藏接口")
          try {
            await hit(EP.star, "重新收藏接口")
          } catch (e: any) {
            if (e instanceof RateLimited || e instanceof TokenDead) throw e
            try {
              // 重新收藏失败再试一次：停在这里会让账号在这个项目上变成未收藏
              await hit(EP.star, "重新收藏接口")
            } catch (retry: any) {
              if (retry instanceof RateLimited || retry instanceof TokenDead) throw retry
              throw new StepError(
                `取消收藏后没能重新收藏，账号在 ${STAR_PROJECT.path} 上可能已被取消收藏（${retry.message}）`
              )
            }
          }
        })
        // 兜底失败时步骤已经记下了原因，不再用复核结果覆盖它
        if (stateOf("star") !== "fail") tasks = await confirm()
      }

      if (tasks) {
        for (const key of ran) {
          if (stateOf(key) === "fail") continue
          const done = statusIn(tasks.byName, key) !== TASK_TODO
          set(key, done ? "done" : "fail", done ? says(key, "完成") : says(key, "失败：平台未确认完成"))
        }
      }
    }

    /* 领取：每轮都判断。这一轮有任务被确认完成时，快照里的待领取总额就不作数了 */
    const needClaim = force || snap.unclaimed == null || snap.unclaimed > 0 || ran.some((key) => stateOf(key) === "done")
    await step("claim", async () => {
      if (!needClaim) return void set("claim", "none", "没有待领取的积分")
      // 签到已经即时入账：这一轮签过到，领取前的余额要重新取一次，差值才是领取到账
      const before = signinGain > 0 || credits == null ? await lenient(fetchCredits(send)) : credits
      const r = await hit(EP.claimAll, "领取接口")
      const after = await lenient(fetchCredits(send))
      if (after != null) credits = after
      if (r.json !== true && r.json !== false) throw new StepError("领取接口返回的结构不对")
      // 没有待领取时平台回 false
      if (r.json === false) return void set("claim", "none", "没有待领取的积分")
      const got = after != null && before != null ? Math.max(after - before, 0) : null
      if (got != null) gained += got
      set("claim", "done", got != null ? `领取 +${got}` : "已领取")
    })
    // 没有可领取的也要把签到后的余额刷新出来
    if (!needClaim && signinGain > 0) credits = (await lenient(fetchCredits(send))) ?? credits

    const failed = steps.some((s) => s.state === "fail")
    const allDone = (["signin", "share", "view", "star"] as StepKey[]).every(
      (k) => stateOf(k) !== "fail" && stateOf(k) !== "pending"
    )
    // 当天的事都做完了才记「今日已完成」；之后强制重跑出了失败也不回退
    if (allDone) acct.lastOkDate = today
    const state = failed ? "error" : steps.some((s) => s.state === "done") ? "checked" : "skipped"
    return await save(state, state === "skipped" ? "今日已完成" : summarize(steps, gained, credits))
  } catch (e: any) {
    if (e instanceof RateLimited) {
      acct.cooldownUntil = now + COOLDOWN_MIN * MINUTE
      if (cur) set(cur, "fail", says(cur, "失败：请求过于频繁（HTTP 429）"))
      return save("rate", `请求过于频繁（HTTP 429），${COOLDOWN_MIN} 分钟后重试`)
    }
    if (e instanceof TokenDead) {
      if (cur) set(cur, "fail", says(cur, "失败：令牌已失效"))
      return save("token_dead", e.message)
    }
    // 快照没取到：四个动作与领取都没有执行
    return save("error", `运行失败：${e?.message || e}`)
  }
}

async function handleRun(env: any, force: boolean, only = "") {
  const results: RunResult[] = []
  // 停用的账号本轮不跑，结果里也不出现：定时、外部调度与手动运行一视同仁，强制模式也不例外
  let disabled = 0
  for (const meta of await store(env).list()) {
    // 调度层按账号拆分运行时只跑指定的那一个
    if (only && meta.id !== only) continue
    const a = await readAccount(env, meta.id)
    if (!a) continue
    if (isDisabled(a)) {
      disabled++
      continue
    }
    try {
      results.push(await runOne(env, a, { force }))
    } catch (e: any) {
      results.push({ id: a.id, label: a.label, state: "error", msg: e?.message || String(e), steps: [], gainedToday: 0 })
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

const statusText = (status: number) =>
  status === TASK_TODO ? "未完成" : status === 0 ? "已完成，待领取" : status === 1 ? "已领取" : `状态 ${status}`

/**
 * 把某个账号此刻的平台状态吐出来：每个每日任务的完成情况、签到状态、待领取积分、余额与最近几条积分流水。
 * 不返回任何令牌；不带 id 时取第一个账号。
 */
async function handleInspect(request: Request, env: any) {
  const url = new URL(request.url)
  const id = String(url.searchParams.get("id") ?? "").trim()

  let acct = id ? await readAccount(env, id) : null
  if (!acct && !id) {
    // 不带 id 时取第一个启用中的账号：停用的账号系统不去碰它
    for (const meta of await store(env).list()) {
      const a = await readAccount(env, meta.id)
      if (a && !isDisabled(a)) {
        acct = a
        break
      }
    }
  }
  // 诊断要带着账号的令牌去请求平台：停用期间不发任何请求
  if (acct && isDisabled(acct)) return json({ error: "账号已停用：先启用再诊断" }, 400)
  if (!acct) return json({ error: "没有可诊断的账号" }, 404)
  const send = sender(env, acct)

  let snap: Snapshot
  try {
    snap = await snapshot(send)
  } catch (e: any) {
    // 平台的拒绝不能原样透传成 401：控制台会把它当成自己的登录失效
    const dead = e instanceof TokenDead
    return json({ label: acct.label, tokenDead: dead, error: dead ? `令牌失效：${e.message}` : e.message }, 502)
  }

  // 积分流水只是辅助信息：拿不到不影响诊断的其余部分
  const log = await lenient(send(EP.scoreLog, { what: "积分流水接口" }))
  const scoreLog = (Array.isArray(log?.json?.content) ? log.json.content : [])
    .slice(0, 5)
    .map((x: any) => ({
      taskId: toScore(x?.task_id),
      scoreChange: x?.score_change ?? null,
      reason: String(x?.reason ?? ""),
      createTime: String(x?.create_time ?? ""),
    }))

  return json({
    label: acct.label,
    credits: snap.credits,
    signin: snap.signin,
    unclaimed: snap.unclaimed,
    tasks: snap.taskList.map((t) => ({ ...t, statusText: statusText(t.status) })),
    scoreLog,
  })
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

const Atomgit = {
  async fetch(request: Request, env: any, _ctx: any): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, "") || "/"
    const method = request.method.toUpperCase()

    try {
      if (path === "/oauth/callback" && method === "GET") return handleOauthCallback(request, env)
      if (!path.startsWith("/api/")) return json({ error: "not found" }, 404)

      // 外壳跑任务时带的是 ADMIN_TOKEN 或 CRON_SECRET 中的任一个，所以这一条单独放行
      if (path === "/api/run" && method === "POST") {
        const a = requireRun(request, env)
        if (!a.ok) return a.res!
        return handleRun(env, url.searchParams.get("force") === "1", url.searchParams.get("id") || "")
      }

      const a = requireAdmin(request, env)
      if (!a.ok) return a.res!

      if (path === "/api/list" && method === "GET") return handleList(env)
      if (path === "/api/add" && method === "POST") return handleAdd(request, env)
      if (path === "/api/login/start" && method === "POST") return handleLoginStart(env)
      if (path === "/api/login/claim" && method === "POST") return handleLoginClaim(request, env)
      if (path === "/api/remove" && method === "POST") return handleRemove(request, env)
      if (path === "/api/rename" && method === "POST") return handleRename(request, env)
      if (path === "/api/inspect" && method === "GET") return handleInspect(request, env)

      return json({ error: "not found" }, 404)
    } catch (e: any) {
      return json({ error: e?.message || String(e) }, 500)
    }
  },
}

export default Atomgit

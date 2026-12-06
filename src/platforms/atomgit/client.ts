/**
 * 与 AtomGit 服务端交互：统一请求头、错误归类、前端上报、被动续期、任务快照
 *
 * 平台拒绝访问令牌有两种形态：过期或会话失效回的是 HTTP 401 加错误码 NOT_LOGIN_ERROR，
 * 令牌验不过回的是 HTTP 400 加错误码 TOKEN_INVALID_ERROR，两种都按令牌失效走续期；
 * 请求不带 referer 会被 WAF 拦成 HTTP 418 的 HTML。这几种形态都在这里归类，步骤代码只认错误类。
 */
import { fetchJson } from "../../core/http"
import { vaultFor, type AccountRecord } from "../../vault"
import {
  BASE,
  EP,
  HOME_URL,
  HOT_MODULE,
  HOT_PER_PAGE,
  HOT_TARGET,
  INVITE_URL,
  OAUTH,
  PAGE_TITLE,
  POINTS_URL,
  SITE,
  TASK_TODO,
  TIMEOUT_MS,
  UA,
  oauthConfig,
  reportUrl,
  tasksUrl,
} from "./constants"

/** 随请求带出去的令牌：解析出的凭据或账号记录里的那一对 */
export type Tokens = { accessToken: string; refreshToken: string }
/** AtomGit 账号记录：在通用记录之上写明本模块一定会读写的令牌字段 */
export type AtomgitAccount = AccountRecord & Tokens
export type ApiResult = Awaited<ReturnType<typeof fetchJson>>
/** 上报头里的页面：成长中心、邀请页、首页 */
export type Page = "points" | "invite" | "home"
/** what 是接口名，只用在失败说明里：超时或网络中断时才知道是哪个请求没回来 */
export type ApiOptions = { method?: string; body?: unknown; form?: string; page?: Page; what?: string }
/**
 * 发请求的方式。原始版本只带令牌；带被动续期的版本由步骤代码传入，
 * 这样快照、任务目录这些要先解析再返回的调用同样享受续期。
 */
export type Send = (path: string, opts?: ApiOptions) => Promise<ApiResult>

/** 一步动作失败：message 会原样进入结果说明 */
export class StepError extends Error {}
/** HTTP 418：请求被平台的 WAF 拦成了 HTML 拦截页 */
export class Blocked extends StepError {}
/** HTTP 429：让账号进入冷却 */
export class RateLimited extends StepError {}
/** 令牌失效且续期不了：账号进入 token_dead，整轮到此为止 */
export class TokenDead extends StepError {}

/** 平台失败响应里的码与说明；响应不是 JSON 时为空 */
export function why(r: ApiResult): string {
  const j = r.json
  if (!j || typeof j !== "object") return ""
  const text = [j.error_code_name, j.error_message].filter((x) => typeof x === "string" && x.trim()).join(" ")
  return text ? " " + text.slice(0, 80) : ""
}

/** 照前端请求拦截器的写法带上页面信息：当前页、来源页、标题 */
function pageHeaders(page: Page): Record<string, string> {
  const uri = page === "home" ? HOME_URL : page === "invite" ? INVITE_URL : POINTS_URL
  // 与实测一致：地址里的斜杠不编码，其余保留字符都编码
  const enc = (s: string) => encodeURIComponent(s).replace(/%2F/g, "/")
  return {
    "page-uri": enc(uri),
    "page-ref": enc(POINTS_URL),
    "page-title": encodeURIComponent(page === "home" ? PAGE_TITLE.home : PAGE_TITLE.points),
    "gitcode-utm-source": "",
  }
}

/** 常规接口请求：凭据只带 Bearer，不带 Cookie */
export function api(path: string, tokens: Tokens, { method = "GET", body, form, page, what: _what }: ApiOptions = {}): Promise<ApiResult> {
  const headers: Record<string, string> = {
    accept: "application/json, text/plain, */*",
    "accept-language": "zh-CN",
    origin: SITE,
    // referer 是 WAF 放行的硬条件；x-platform 是签到接口的硬条件，缺了返回 400
    referer: SITE + "/",
    "user-agent": UA,
    "x-platform": "web",
    authorization: `Bearer ${tokens.accessToken}`,
  }
  if (page) Object.assign(headers, pageHeaders(page))
  return fetchJson(BASE + path, {
    method,
    body: form ?? body,
    // 表单请求要盖掉默认的类型：必须用同一个键名，大小写不同的两个键在运行时会被合并成「a, b」
    headers: form === undefined ? headers : { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
    timeout: TIMEOUT_MS,
  })
}

/** 用授权码换令牌：表单正文（JSON 不被解析）；应用配置了 secret 时一并带上 */
export async function exchangeCode(env: any, code: string): Promise<Tokens> {
  const cfg = oauthConfig(env)
  let form = `grant_type=authorization_code&code=${encodeURIComponent(code)}&client_id=${encodeURIComponent(
    cfg.clientId
  )}&redirect_uri=${encodeURIComponent(cfg.redirectUri)}`
  if (cfg.clientSecret) form += `&client_secret=${encodeURIComponent(cfg.clientSecret)}`
  const r = await fetchJson(OAUTH.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
    timeout: TIMEOUT_MS,
  })
  if (r.status >= 400) throw new StepError(`换取令牌失败：${digest(r)}`)
  const accessToken = String(r.json?.access_token ?? r.json?.accessToken ?? "").trim()
  const refreshToken = String(r.json?.refresh_token ?? r.json?.refreshToken ?? "").trim()
  if (!accessToken) throw new StepError(`平台没有返回访问令牌：${digest(r)}`)
  return { accessToken, refreshToken }
}

/**
 * OAuth 令牌查当前用户：走开放 API（api.atomgit.com）的 /api/v5/user，
 * 与网站内部接口（web-api.atomgit.com 的 /uc/...）不同，后者不认 OAuth 颁发的令牌。
 */
export async function fetchProfile(cred: Tokens): Promise<Profile> {
  const r = await fetchJson("https://api.atomgit.com/api/v5/user", {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${cred.accessToken}`,
      "user-agent": UA,
    },
    timeout: TIMEOUT_MS,
  })
  if (r.status >= 400) throw new StepError(`用户资料接口返回 HTTP ${r.status}：${digest(r)}`)
  const j = r.json
  if (!j || typeof j !== "object" || j.id == null) throw new StepError(`用户资料接口返回的结构不对：${digest(r)}`)
  return { id: String(j.id), username: String(j.username ?? j.name ?? "").trim(), score: null }
}

/** 响应原文摘要：换令牌失败时放进说明里，便于定位 */
function digest(r: ApiResult): string {
  const text = String(r.text || "").replace(/\s+/g, " ").trim()
  return text.slice(0, 120)
}

/** 不带续期的请求：添加账号时校验登录态用，那时还没有账号记录可以保存新令牌 */
export const plain = (tokens: Tokens): Send => (path, opts) => api(path, tokens, opts)

/** 拦截页与限流：这两种形态不管哪个接口遇到都要立刻停 */
function guard(r: ApiResult): void {
  if (r.status === 429) throw new RateLimited("请求过于频繁（HTTP 429）")
  if (r.status === 418) throw new Blocked("请求被平台拦截（HTTP 418）")
}

/** 把一次响应按形态归类：拦截页与限流各归各的，其余非 2xx 都带上接口名抛出 */
export function check(r: ApiResult, what: string): ApiResult {
  if (r.status === 429) throw new RateLimited("请求过于频繁（HTTP 429）")
  if (r.status === 418) throw new Blocked(`${what}请求被平台拦截（HTTP 418）`)
  if (r.status < 200 || r.status >= 300) throw new StepError(`${what}返回 HTTP ${r.status}${why(r)}`)
  return r
}

/** 把网络异常与超时翻译成步骤失败；已经是步骤失败的错误原样抛出 */
export async function attempt<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e: any) {
    if (e instanceof StepError) throw e
    throw new StepError(e?.name === "AbortError" ? `${what}请求超时` : `${what}请求异常：${e?.message || e}`)
  }
}

/**
 * 平台以「令牌失效」拒绝访问令牌：过期或会话失效是 HTTP 401（NOT_LOGIN_ERROR），验不过是 TOKEN_INVALID_ERROR。
 * 网站前端的请求拦截器同样是看到 401 就续期。只认后者的话，访问令牌到期后永远不会续期。
 */
export function isTokenInvalid(r: ApiResult): boolean {
  return r.status === 401 || r.json?.error_code_name === "TOKEN_INVALID_ERROR"
}

/**
 * 用刷新令牌换新令牌，照前端请求拦截器的调用方式：表单正文，带旧访问令牌。
 * 续期接口只要求带着 Authorization 头，不校验它是否过期，能不能续成只看刷新令牌。
 * 被拒（HTTP 400 刷新令牌无效或过期，或 424 / USER_OFFLINE_ERROR 用户下线）与拿不到新令牌都算令牌失效；
 * 续期接口自身的 5xx 只是这一轮的普通失败，下次运行会再试。
 */
async function renewTokens(acct: AtomgitAccount): Promise<Tokens> {
  let r: ApiResult
  try {
    r = await api(EP.refresh, acct, {
      method: "POST",
      form: `refresh_token=${encodeURIComponent(acct.refreshToken)}`,
    })
  } catch (e: any) {
    throw new StepError(e?.name === "AbortError" ? "令牌续期请求超时" : `令牌续期请求异常：${e?.message || e}`)
  }
  if (r.status === 400 || r.status === 424 || r.json?.error_code_name === "USER_OFFLINE_ERROR") {
    throw new TokenDead("刷新令牌已失效，请重新登录 atomgit.com 并粘贴新的 Cookie")
  }
  // 续期接口自身的 5xx、拦截页与限流只是这一轮的普通失败，下次运行会再试
  check(r, "令牌续期接口")

  const accessToken = String(r.json?.access_token ?? r.json?.accessToken ?? "").trim()
  // 续期成功了却拿不到新令牌：多半是下发方式变了，重新粘贴 Cookie 是用户唯一能做的
  if (!accessToken) throw new TokenDead("续期成功但没拿到新的访问令牌，请重新登录 atomgit.com 并粘贴新的 Cookie")
  const refreshToken = String(r.json?.refresh_token ?? r.json?.refreshToken ?? "").trim()
  // 平台没有下发新的刷新令牌就继续用旧的
  return { accessToken, refreshToken: refreshToken || acct.refreshToken }
}

/**
 * 带被动续期的请求：平台以「令牌失效」拒绝且保有刷新令牌时，续期一次并重试。
 * 换到的新令牌在重试之前就落盘，重试失败也不会把令牌链弄断。
 */
export async function call(env: any, acct: AtomgitAccount, run: () => Promise<ApiResult>): Promise<ApiResult> {
  let r = await run()
  if (!isTokenInvalid(r)) return r

  if (!acct.refreshToken) {
    throw new TokenDead("访问令牌已失效，这个账号没有刷新令牌，请重新登录 atomgit.com 并粘贴新的 Cookie")
  }
  const t = await renewTokens(acct)
  acct.accessToken = t.accessToken
  acct.refreshToken = t.refreshToken
  acct.tokenRefreshedAt = Date.now()
  await vaultFor(env, "atomgit").put(acct)

  r = await run()
  if (isTokenInvalid(r)) throw new TokenDead("续期后仍被平台拒绝，请重新登录 atomgit.com 并粘贴新的 Cookie")
  return r
}

/** 照前端埋点的写法上报一个事件：事件名在查询串里，载荷是 JSON 正文，页面信息在请求头里 */
export const report = async (send: Send, eventId: string, body: unknown, page: Page, what: string) =>
  check(await send(reportUrl(eventId), { method: "POST", body, page, what }), what)

/** 平台返回的积分数：拿不到合法数字时为 null */
export function toScore(value: unknown): number | null {
  if (value == null || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null
}

export type Profile = { id: string; username: string; score: number | null }

/** 解析用户资料响应：校验登录态、取用户名与积分余额都靠它 */
export function profileOf(r: ApiResult): Profile {
  const j = r.json
  if (!j || typeof j !== "object" || j.id == null) throw new StepError("用户资料接口返回的结构不对")
  return { id: String(j.id), username: String(j.username ?? "").trim(), score: toScore(j.score) }
}

/** 此刻的积分余额；用户资料接口不按预期响应时抛错 */
export async function fetchCredits(send: Send): Promise<number | null> {
  return profileOf(check(await send(EP.profile, { what: "用户资料接口" }), "用户资料接口")).score
}

export type TaskInfo = {
  taskId: number | null
  name: string
  cnName: string
  score: number | null
  status: number
}
/** 任务目录里的每日任务，按 name 索引 */
export type TaskMap = Record<string, TaskInfo>
export type Tasks = { byName: TaskMap; list: TaskInfo[] }

function taskOf(t: any): TaskInfo | null {
  if (!t || typeof t !== "object" || typeof t.name !== "string" || !t.name) return null
  const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : null)
  return {
    taskId: num(t.task_id),
    name: t.name,
    cnName: String(t.cn_name ?? ""),
    score: toScore(t.score),
    // 状态认不出来时按未完成处理：多试一次总比漏做强
    status: num(t.status) ?? TASK_TODO,
  }
}

/** 解析任务目录响应；响应里没有 daily_task 数组属于非预期结构 */
export function tasksOf(r: ApiResult): Tasks {
  check(r, "任务目录接口")
  const list = r.json?.daily_task
  if (!Array.isArray(list)) throw new StepError("任务目录接口返回的结构不对（没有 daily_task）")
  const all = list.map(taskOf).filter((t): t is TaskInfo => !!t)
  const byName: TaskMap = {}
  for (const t of all) byName[t.name] = t
  return { byName, list: all }
}

export const fetchTasks = async (send: Send): Promise<Tasks> => tasksOf(await send(tasksUrl, { what: "任务目录接口" }))

export type Snapshot = {
  credits: number | null
  /** 签到状态；接口没给出明确结果时 signedIn 为 null，由签到步骤直接提交、以平台的回答为准 */
  signin: { signedIn: boolean | null; awardIndex: number | null; scores: number[]; award: number | null }
  tasks: TaskMap
  /** 诊断用：保留平台返回的顺序 */
  taskList: TaskInfo[]
  /** 待领取的积分总额；拿不到数字时为 null，领取步骤会直接调一次领取 */
  unclaimed: number | null
}

/**
 * 一轮开始前的只读快照：用户资料 → 签到状态 → 任务目录 → 待领取总额。
 * 用户资料与任务目录拿不到就没法调度，按失败处理；签到状态与待领取总额只是辅助判断，
 * 拿不到时记为「不知道」，交给对应的步骤用平台的回答兜底。
 */
export async function snapshot(send: Send): Promise<Snapshot> {
  const credits = profileOf(check(await send(EP.profile, { what: "用户资料接口" }), "用户资料接口")).score

  const sign = await send(EP.signStatus, { what: "签到状态接口" })
  guard(sign)
  const j = sign.json
  const known = sign.status === 200 && !!j && typeof j === "object" && !Array.isArray(j)
  const awardIndex = known && Number.isInteger(Number(j.award_index)) ? Number(j.award_index) : null
  const scores: number[] = known && Array.isArray(j.scores) ? j.scores.map((x) => toScore(x) ?? 0) : []
  const signin = {
    signedIn: known ? j.is_sign_in === true : null,
    awardIndex,
    scores,
    // 今天签到能拿到的分值：签到前的 scores[award_index]
    award: awardIndex != null ? (scores[awardIndex] ?? null) : null,
  }

  const { byName, list } = await fetchTasks(send)

  const total = await send(EP.unclaimedTotal, { what: "待领取积分接口" })
  guard(total)
  return { credits, signin, tasks: byName, taskList: list, unclaimed: toScore(total.json) }
}

export type HotCard = { path: string; page: number; idx: number; index: number }

/**
 * 从首页 HTML 的热门板块里挑一张卡片。每张卡片带 data-page 与 data-idx，
 * 点击上报里的 repo_index 是卡片在板块里的序号（(页码 - 1) × 每页张数 + 页内序号）。
 * 优先取第 2 页的第 1 张（与实测通过的那次点击一致），板块不足时取最后一张。
 */
export function pickHotCard(html: string): HotCard | null {
  const cards: HotCard[] = []
  const cell = /<div\s+data-page="(\d+)"\s+data-idx="(\d+)"[^>]*>/g
  let m: RegExpExecArray | null
  while ((m = cell.exec(html))) {
    // 卡片的链接紧跟在开标签后面：限定搜索范围，免得跨到下一张卡片
    const head = html.slice(m.index, m.index + 1500)
    const link = /href="https:\/\/atomgit\.com\/([^"?#]+)\?source_module=home_hot_selection"/.exec(head)
    if (!link) continue
    const page = Number(m[1])
    const idx = Number(m[2])
    cards.push({ path: link[1], page, idx, index: (page - 1) * HOT_PER_PAGE + idx })
  }
  if (!cards.length) return null
  return cards.find((c) => c.page === HOT_TARGET.page && c.idx === HOT_TARGET.idx) ?? cards[cards.length - 1]
}

/** 查看热门项目的点击上报载荷：repo_id 是项目 id，page 与 repo_index 取自所选卡片 */
export function hotClickBody(repoId: number, card: HotCard) {
  return { repo_id: repoId, module_name: HOT_MODULE, page: card.page, repo_index: card.index, Project_card_star: "card" }
}

/** 从项目简要信息响应里取项目 id：点击上报里的 repo_id。路径用 constants 里的 projectSimple 拼 */
export function projectIdOf(r: ApiResult, path: string): number {
  check(r, "项目信息接口")
  const id = Number(r.json?.id)
  if (!Number.isFinite(id)) throw new StepError(`取不到热门项目 ${path} 的 id`)
  return id
}

/** 首页 HTML：热门板块由服务端直接渲染，未登录也能取到；不带令牌，主站不需要它 */
export async function fetchHome(): Promise<string> {
  try {
    const r = await fetchJson(HOME_URL, {
      method: "GET",
      timeout: TIMEOUT_MS,
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN",
        referer: SITE + "/",
        "user-agent": UA,
      },
    })
    return check(r, "首页").text
  } catch (e: any) {
    if (e instanceof StepError) throw e
    throw new StepError(e?.name === "AbortError" ? "首页请求超时" : `首页请求异常：${e?.message || e}`)
  }
}

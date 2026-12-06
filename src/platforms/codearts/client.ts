/**
 * 与 CodeArts 服务端交互：统一请求头、领取请求与响应归类
 *
 * 平台以会话 Cookie 加 cftk 令牌鉴权；没有已知的只读校验接口，也没有续期接口。
 * 领取接口的响应结构以首次联调为准，判定规则集中在 classifyClaim 一处。
 */
import { fetchJson } from "../../core/http"
import type { AccountRecord } from "../../vault"
import { BASE, EP, TIMEOUT_MS, baseHeaders, claimBody, overviewUrl } from "./constants"

/** CodeArts 账号记录：在通用记录之上写明本模块一定会读写的凭据字段 */
export type CodeartsAccount = AccountRecord & { cookie: string; cftk: string }
export type ApiResult = Awaited<ReturnType<typeof fetchJson>>
/** 领取的四种结局：成功、当日已领取、Cookie 失效、失败 */
export type ClaimOutcome = "claimed" | "already" | "unauthorized" | "failed"

/** 带账号凭据发一个请求：整段 Cookie 原样带上，另带 cftk 头 */
export function api(
  path: string,
  acct: Pick<CodeartsAccount, "cookie" | "cftk">,
  { method = "POST", body }: { method?: string; body?: unknown } = {}
): Promise<ApiResult> {
  const headers: Record<string, string> = {
    ...baseHeaders(),
    cookie: String(acct.cookie || ""),
    cftk: String(acct.cftk || ""),
  }
  return fetchJson(BASE + path, { method, headers, body, timeout: TIMEOUT_MS })
}

/** 当天的领取请求：幂等键按天固定，重试与补跑用同一个键 */
export const claim = (acct: Pick<CodeartsAccount, "cookie" | "cftk">, day: string) =>
  api(EP.claim, acct, { body: claimBody(day) })

/** 权益包概览：查积分余额 */
export const overview = (acct: Pick<CodeartsAccount, "cookie" | "cftk">) =>
  api(overviewUrl(), acct, { method: "GET" })

/** 余额 = 权益包总剩余积分（all_credit_package.package_credit_remain）；拿不到返回 null */
export function creditsOf(r: ApiResult): number | null {
  const n = Number(r.json?.all_credit_package?.package_credit_remain)
  return Number.isFinite(n) ? n : null
}

/**
 * 成功与「已领取」的识别信号。响应结构以首次联调为准：平台给出真实字段后，
 * 往这两个信号里补即可，判定函数本身不再改。
 * 「尚未到达权益刷新时间，暂时无法领取」经用户确认说明当天已经签过：同样按已领取处理。
 */
const CLAIMED_HINT = /"(success|result)"\s*:\s*true|"code"\s*:\s*"?0"?(?![0-9])/i
const ALREADY_HINT =
  /已领取|已签到|已经领取|重复领取|重复提交|already|尚未到达权益刷新时间|暂时无法领取/i

/**
 * 把领取响应归类。保守判定：HTTP 401/403 是 Cookie 失效；
 * 2xx 里只认认识的成功/已领取信号，其余（含非 JSON、结构对不上）一律失败并保留原文摘要。
 */
export function classifyClaim(r: ApiResult): ClaimOutcome {
  if (r.status === 401 || r.status === 403) return "unauthorized"
  if (r.status < 200 || r.status >= 300) return "failed"
  const j = r.json
  if (j === true) return "claimed"
  if (j === false || j == null || typeof j !== "object") return "failed"
  const text = JSON.stringify(j)
  if (ALREADY_HINT.test(text)) return "already"
  if (CLAIMED_HINT.test(text)) return "claimed"
  return "failed"
}

/** 平台返回的原文摘要：放进失败说明里，便于联调时定位判定规则 */
export const digest = (r: ApiResult): string => {
  const text = String(r.text || "").replace(/\s+/g, " ").trim()
  return text.slice(0, 120)
}

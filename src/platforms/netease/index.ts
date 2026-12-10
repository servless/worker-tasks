/**
 * 网易云音乐平台：Cookie 导入 / 每日云贝签到 / 账号管理
 *
 * 每天代表账号调用一次积分商城签到接口领取云贝；响应以 code===200 为成功信号，
 * data.sign 区分「本次签成」与「今日已签」。会话只依赖 Cookie 里的 MUSIC_U 字段，
 * 粘贴的整段 Cookie 会精简到只剩它。平台没有只读的登录态校验接口，
 * Cookie 是否有效以添加后当场执行的那一轮结果为准。
 * 与 CodeArts 模块一样直接用共享内核（vault / fetchJson / core/auth），不自带加密与 KV。
 */
import { requireAdmin, requireRun } from "../../core/auth"
import { randomId } from "../../core/crypto"
import { fetchJson, json, readBody } from "../../core/http"
import { bjDay, bjIso } from "../../core/time"
import { isDisabled, vaultFor } from "../../vault"

const BASE = "https://music.163.com"

/** 结果与其它平台一致：credit 是本轮获得的云贝，credits 是账户云贝余额，text 直接写「+N 云贝」 */
type RunResult = {
  id: string
  label: string
  state: string
  msg: string
  credit?: number | null
  credits?: number | null
  text?: string
}

const store = (env: any) => vaultFor(env, "netease")
const readAccount = (env: any, id: string) => store(env).get(id) as Promise<NeteaseAccount | null>

export interface NeteaseAccount {
  id: string
  label: string
  createdAt: number
  /** 只保留 MUSIC_U：网易云会话只认它 */
  cookie: string
  lastState: string
  lastMsg: string
  lastRun: number
  lastOkDate: string
  totalSigned?: number
  signinCountDate?: string
  /** 最近一次签到接口返回的云贝数（账户余额） */
  yunbei?: number
  enabled?: boolean
}

/* ------------------------------------------------------------------ */
/* Cookie 解析                                                          */
/* ------------------------------------------------------------------ */

/** 只保留 MUSIC_U；没有它返回空串 */
export function slimCookie(text: unknown): string {
  const parts = String(text ?? "")
    .split(/[;\n]/)
    .map((p) => p.replace(/^\s*set-cookie\s*:\s*/i, "").trim())
    .filter((p) => p.includes("="))
  const musicU = parts.find((p) => p.toLowerCase().startsWith("music_u="))
  return musicU || ""
}

export function parseCredential(text: unknown): string | null {
  const cookie = slimCookie(text)
  return cookie || null
}

/* ------------------------------------------------------------------ */
/* 与网易云服务端交互                                                    */
/* ------------------------------------------------------------------ */

const TIMEOUT_MS = 20000

function api(path: string, cookie: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {
    accept: "*/*",
    "accept-language": "zh-CN,zh;q=0.9",
    "content-type": "application/x-www-form-urlencoded",
    cookie,
    referer: BASE + "/",
    "user-agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36",
  }
  return fetchJson(BASE + path, { method, headers, body, timeout: TIMEOUT_MS })
}

/** 每日云贝签到 */
const sign = (cookie: string) => api("/api/pointmall/user/sign", cookie, { method: "POST" })
/** 本月签到日历：data.signStr 里 1 的个数是已签天数 */
const signCalendar = (cookie: string) => api("/api/pointmall/sign/calendar", cookie, { method: "GET" })

/* ------------------------------------------------------------------ */
/* 账号管理                                                            */
/* ------------------------------------------------------------------ */

/** 最终备注：用户填写的 > 「网易云-」加随机 id 的后四位 */
function resolveLabel(input: unknown, id: string) {
  const typed = String(input ?? "").trim().slice(0, 40)
  return typed || `网易云-${id.slice(-4)}`
}

async function persist(env: any, fields: { label: unknown; cookie: string }): Promise<NeteaseAccount> {
  const id = randomId(9)
  const now = Date.now()
  const acct: NeteaseAccount = {
    id,
    label: resolveLabel(fields.label, id),
    createdAt: now,
    cookie: fields.cookie,
    lastState: "new",
    lastMsg: "尚未运行",
    lastRun: 0,
    lastOkDate: "",
  }
  const v = store(env)
  await v.put(acct)
  const metas = await v.list()
  metas.push({ id, label: acct.label, createdAt: now })
  await v.saveIndex(metas)
  return acct
}

/**
 * 粘贴 Cookie 添加账号：解析 → 入库 → 当场执行一轮签到。
 * Cookie 有效性由这一轮的结果体现：账号保存后执行失败不影响添加成功，只把状态与原因带回去。
 */
async function handleAdd(request: Request, env: any) {
  const body = await readBody(request)
  const cookie = parseCredential(body?.cookie)
  if (!cookie) {
    return json(
      { error: "Cookie 中缺少 MUSIC_U：请登录 music.163.com 后从开发者工具里复制完整的 Cookie" },
      400
    )
  }

  const acct = await persist(env, { label: body?.label, cookie })
  const result = await runOne(env, acct).catch(
    (e: any): RunResult => ({ id: acct.id, label: acct.label, state: "error", msg: e?.message || String(e) })
  )
  return json({ ok: true, ...result })
}

async function handleList(env: any) {
  const out: any[] = []
  const today = bjDay()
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
      yunbei: typeof a.yunbei === "number" ? a.yunbei : null,
      today,
      signedToday: a.lastOkDate === today,
      enabled: !isDisabled(a),
      // Cookie 永不下发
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
/* 每日签到                                                            */
/* ------------------------------------------------------------------ */

/** 本月已签天数：signStr 里 1 的个数；拿不到返回 null，不影响签到结果 */
async function monthSignedDays(cookie: string): Promise<number | null> {
  try {
    const r = await signCalendar(cookie)
    const str = String(r.json?.data?.signStr || "")
    if (!str) return null
    return str.split("").filter((c) => c === "1").length
  } catch {
    return null
  }
}

/**
 * 单个账号的一轮签到：当天已签成功的账号直接跳过（强制运行除外）。
 * 响应信号：code===200 且 data.sign=true 是本次签成；sign=false 是今日已签；
 * code 301/302 或 HTTP 401/403 视为登录态失效；其余按失败并保留原文摘要。
 */
async function runOne(env: any, acct: NeteaseAccount, { force = false } = {}): Promise<RunResult> {
  const now = Date.now()
  const today = bjDay(now)
  const base = { id: acct.id, label: acct.label }

  if (!force && acct.lastOkDate === today) {
    return { ...base, state: "skipped", msg: "今日已完成" }
  }

  let outcome: "claimed" | "already" | "unauthorized" | "failed" = "failed"
  let detail = ""
  let yunbei: number | null = null
  try {
    const r = await sign(acct.cookie)
    const j: any = r.json
    if (r.status === 401 || r.status === 403) outcome = "unauthorized"
    else if (j && j.code === 200) {
      const signed = !!(j.data && j.data.sign)
      yunbei = Number(j.data && j.data.yunbeiNum) || 0
      outcome = signed ? "claimed" : "already"
    } else if (Number(j?.code) === 301 || Number(j?.code) === 302 || Number(j?.code) === 401) {
      outcome = "unauthorized"
    } else {
      detail = j ? `code=${j.code ?? "?"}` : String(r.text || "").slice(0, 120) || "空响应"
    }
  } catch (e: any) {
    detail = e?.name === "AbortError" ? "签到接口请求超时" : `签到接口请求异常：${e?.message || e}`
  }

  const save = async (
    state: string,
    msg: string,
    extra: { credit?: number | null; credits?: number | null; text?: string } = {}
  ): Promise<RunResult> => {
    acct.lastState = state
    acct.lastMsg = msg
    acct.lastRun = now
    if (state === "checked" || state === "skipped") acct.lastOkDate = today
    await store(env).put(acct)
    return { ...base, state, msg, ...extra }
  }

  switch (outcome) {
    case "claimed":
    case "already": {
      // 累计签到只统计系统真实签成的次数：上游说「今日已签」（比如添加前用户自己已签过）时不加计
      if (outcome === "claimed" && acct.signinCountDate !== today) {
        acct.totalSigned = Number(acct.totalSigned || 0) + 1
        acct.signinCountDate = today
      }
      // 云贝余额以签到接口返回的 yunbeiNum 为准；今日已签的响应里没有时保留原值
      if (yunbei) acct.yunbei = yunbei
      // 本月已签天数只是参考信息，拿不到不影响结果
      const days = await monthSignedDays(acct.cookie)
      const tail = days != null ? `，本月已签 ${days} 天` : ""
      return outcome === "claimed"
        ? save("checked", `签到成功（+${yunbei} 云贝）${tail}`, {
            credit: yunbei,
            credits: acct.yunbei ?? null,
            text: `+${yunbei} 云贝`,
          })
        : save("skipped", `今日已签到${tail}`, { credits: acct.yunbei ?? null })
    }
    case "unauthorized":
      return save("token_dead", "登录状态已失效：请重新登录 music.163.com 后粘贴新的 Cookie")
    default:
      return save("error", `签到失败：${detail || "平台返回无法识别"}`)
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
      results.push({ id: a.id, label: a.label, state: "error", msg: e?.message || String(e) })
    }
  }
  return json({
    at: bjIso(),
    accounts: results.length,
    checked: results.filter((r) => r.state === "checked").length,
    already: results.filter((r) => ["already", "skipped"].includes(r.state)).length,
    failed: results.filter((r) => ["error", "token_dead"].includes(r.state)).length,
    cooling: 0,
    results,
    disabled,
  })
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

const Netease = {
  async fetch(request: Request, env: any, _ctx: any): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, "") || "/"
    const method = request.method.toUpperCase()

    try {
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
      if (path === "/api/remove" && method === "POST") return handleRemove(request, env)
      if (path === "/api/rename" && method === "POST") return handleRename(request, env)

      return json({ error: "not found" }, 404)
    } catch (e: any) {
      return json({ error: e?.message || String(e) }, 500)
    }
  },
}

export default Netease

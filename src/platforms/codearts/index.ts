/**
 * CodeArts 平台：Cookie 导入 / 每日奖励领取 / 账号管理
 *
 * 每天代表账号调用一次活动奖励领取接口完成签到；幂等键按账号按天固定，
 * 同一天的重试与补跑不会重复领取。平台没有只读的登录态校验接口，
 * Cookie 是否有效以添加后当场执行的那一轮结果为准。
 * 平台也没有能认出「是哪个账号」的上游信息（Cookie 里只有会话字段），
 * 所以这里不做同账号判重：同一个账号重复添加会新增一条记录，与其它平台不同。
 * 与 AtomGit 模块一样直接用共享内核（vault / fetchJson / core/auth），不自带加密与 KV。
 */
import { requireAdmin, requireRun } from "../../core/auth"
import { randomId } from "../../core/crypto"
import { json, readBody } from "../../core/http"
import { bjDay, bjIso } from "../../core/time"
import { isDisabled, vaultFor } from "../../vault"
import { COOKIE_CFTK, SESSION_COOKIES } from "./constants"
import { claim, classifyClaim, creditsOf, digest, overview, type ClaimOutcome, type CodeartsAccount } from "./client"

/** credits 是平台返回的余额，通知里写「余额 X」；平台不返回每次领取到多少，所以没有到账数 */
type RunResult = { id: string; label: string; state: string; msg: string; credits?: number | null }

const store = (env: any) => vaultFor(env, "codearts")
const readAccount = (env: any, id: string) => store(env).get(id) as Promise<CodeartsAccount | null>

/** 余额的查询间隔：刷新列表再勤，一分钟内也不重复查 */
const CREDITS_TTL = 60000

/* ------------------------------------------------------------------ */
/* Cookie 解析                                                          */
/* ------------------------------------------------------------------ */

export interface Credential {
  cookie: string
  cftk: string
}

/** 从一段里取 name=value 的值；Set-Cookie 前缀先行摘掉 */
function pickValue(parts: string[], name: string): string {
  for (const part of parts) {
    const p = part.trim()
    const eq = p.indexOf("=")
    if (eq > 0 && p.slice(0, eq).trim().toLowerCase() === name.toLowerCase()) return p.slice(eq + 1).trim()
  }
  return ""
}

/**
 * 从粘贴的文本里取凭据。支持整段请求头 Cookie、带 `Cookie:` 前缀、多行 Set-Cookie
 * （每行带不带 `Set-Cookie:` 前缀都行）；cftk 优先取 Cookie 里的字段，文本里单独给
 * `cftk=...` 时以单独的为准。缺会话字段或 cftk 返回 null。
 */
export function parseCredential(text: unknown): Credential | null {
  const raw = String(text ?? "")
    .trim()
    .replace(/^\s*cookie\s*:\s*/i, "")
  if (!raw) return null

  const parts = raw
    .split(/[;\n]/)
    .map((p) => p.replace(/^\s*set-cookie\s*:\s*/i, "").trim())
    .filter(Boolean)
  const pairs = parts.filter((p) => p.includes("="))
  if (!pairs.length) return null

  const hasSession = SESSION_COOKIES.some((name) => pickValue(pairs, name) !== "")
  const cftk = pickValue(pairs, COOKIE_CFTK) || pickValue(pairs, "cftk")
  if (!hasSession || !cftk) return null
  return { cookie: pairs.join("; "), cftk }
}

/* ------------------------------------------------------------------ */
/* 账号管理                                                            */
/* ------------------------------------------------------------------ */

/** 最终备注：用户填写的 > 「CodeArts-」加随机 id 的后四位（平台没有可用的用户信息接口） */
function resolveLabel(input: unknown, id: string) {
  const typed = String(input ?? "").trim().slice(0, 40)
  return typed || `CodeArts-${id.slice(-4)}`
}

/** 入库一条账号并更新索引；备注在拿到 id 后定稿：用户填写的 > 「CodeArts-」加 id 后四位 */
async function persist(env: any, fields: { label: unknown; cookie: string; cftk: string }): Promise<CodeartsAccount> {
  const id = randomId(9)
  const now = Date.now()
  const acct: CodeartsAccount = {
    id,
    label: resolveLabel(fields.label, id),
    createdAt: now,
    cookie: fields.cookie,
    cftk: fields.cftk,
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
 * 粘贴 Cookie 添加账号：解析 → 入库 → 当场执行一轮领取。
 * CodeArts 没有只读校验接口，Cookie 有效性由这一轮的结果体现：
 * 账号保存后执行失败不影响添加成功，只把状态与原因带回去。
 */
async function handleAdd(request: Request, env: any) {
  const body = await readBody(request)
  const cred = parseCredential(body?.cookie)
  if (!cred) {
    return json(
      { error: "Cookie 中缺少会话字段或 cftk：请先登录 DevCloud 控制台，再从开发者工具里复制完整的 Cookie" },
      400
    )
  }

  const acct = await persist(env, { label: body?.label, cookie: cred.cookie, cftk: cred.cftk })
  // 保存即执行一轮：领取结果当场就有
  const result = await runOne(env, acct).catch(
    (e: any): RunResult => ({ id: acct.id, label: acct.label, state: "error", msg: e?.message || String(e) })
  )
  return json({ ok: true, ...result })
}

async function handleList(env: any) {
  const out: any[] = []
  const now = Date.now()
  const today = bjDay(now)
  for (const meta of await store(env).list()) {
    const a = await readAccount(env, meta.id)
    if (!a) continue
    // 刷新列表时顺带再查一次余额（一分钟内不重复；上次没查到时下次刷新立即重试）
    if (!isDisabled(a) && now - Number(a.creditsAt || 0) >= CREDITS_TTL) {
      const bal = await overview(a).then(creditsOf).catch(() => null)
      if (bal != null) {
        a.credits = bal
        a.creditsAt = now
        await store(env).put(a)
      }
    }
    out.push({
      id: a.id,
      label: a.label,
      lastState: a.lastState,
      lastMsg: a.lastMsg,
      lastRun: a.lastRun ? bjIso(a.lastRun) : null,
      lastOkDate: a.lastOkDate ?? null,
      totalSigned: a.totalSigned ?? 0,
      credits: typeof a.credits === "number" ? a.credits : null,
      today,
      signedToday: a.lastOkDate === today,
      enabled: !isDisabled(a),
      // Cookie 与 cftk 永不下发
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
/* 每日领取                                                            */
/* ------------------------------------------------------------------ */

/**
 * 单个账号的一轮领取：当天已领取成功的账号直接跳过（强制运行除外）。
 * 幂等键按天固定，重试与补跑用同一个键，平台不会重复发放。
 */
async function runOne(env: any, acct: CodeartsAccount, { force = false } = {}): Promise<RunResult> {
  const now = Date.now()
  const today = bjDay(now)
  const base = { id: acct.id, label: acct.label }

  if (!force && acct.lastOkDate === today) {
    // 余额带上次记下的：通知里已签的账号也写余额
    return { ...base, state: "skipped", msg: "今日已完成", credits: acct.credits ?? null }
  }

  let outcome: ClaimOutcome = "failed"
  let detail = ""
  try {
    const r = await claim(acct, today.replace(/-/g, ""))
    outcome = classifyClaim(r)
    if (outcome === "failed") detail = digest(r)
  } catch (e: any) {
    detail = e?.name === "AbortError" ? "领取接口请求超时" : `领取接口请求异常：${e?.message || e}`
  }

  const save = async (state: string, msg: string): Promise<RunResult> => {
    acct.lastState = state
    acct.lastMsg = msg
    acct.lastRun = now
    if (state === "checked" || state === "skipped") acct.lastOkDate = today
    await store(env).put(acct)
    return { ...base, state, msg, credits: acct.credits ?? null }
  }

  switch (outcome) {
    case "claimed":
    case "already": {
      // 累计签到：每个自然日只计一次，重复运行不重复计
      if (acct.signinCountDate !== today) {
        acct.totalSigned = Number(acct.totalSigned || 0) + 1
        acct.signinCountDate = today
      }
      // 领取成功或当天已签都查一次余额：拿不到不影响本轮结果
      const bal = await overview(acct).then(creditsOf).catch(() => null)
      if (bal != null) acct.credits = bal
      acct.creditsAt = now
      return outcome === "claimed"
        ? save("checked", "已领取今日奖励")
        : save("skipped", "今日已领取")
    }
    case "unauthorized":
      return save("token_dead", "Cookie 已失效：请重新登录 DevCloud 后粘贴新的 Cookie")
    default:
      return save("error", `领取失败：${detail || "平台返回无法识别"}`)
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

const Codearts = {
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

export default Codearts

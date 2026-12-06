import { randomId } from "../core/crypto"
import { isDisabled, vaultFor, type AccountRecord } from "../vault"
import { fetchText } from "../core/proxy"

/* v2ex 每日签到：多账号、加密存储 */

const BASE = "https://www.v2ex.com"
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/96.0.4664.93 Safari/537.36"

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

/**
 * 从任务页里找领取入口。入口不一定写在链接里：也可能在表单、事件属性或数据属性里，
 * 所以对整页做匹配，再逐个校验必须是本站的领取地址——页面里的推广链接长得再像也不算。
 */
function redeemUrlOf(html: string): string | null {
  const candidates = html.match(/(?:https?:\/\/[^"'<>\s)]+)?\/mission\/daily\/redeem\?once=[^"'<>\s)]+/gi) || []
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate, BASE)
      if (url.hostname === "www.v2ex.com" && url.pathname === "/mission/daily/redeem" && url.searchParams.has("once")) {
        return url.pathname + url.search
      }
    } catch {
      // 解析不了的候选忽略
    }
  }
  // 表单形态：action 指向领取地址，once 在隐藏域里
  const form = html.match(/<form\b[^>]*action=["']?[^"'>]*\/mission\/daily\/redeem[^>]*>([\s\S]*?)<\/form>/i)
  const once =
    form &&
    (form[1].match(/name=["']once["'][^>]*value=["']([^"']+)["']/i) ||
      form[1].match(/value=["']([^"']+)["'][^>]*name=["']once["']/i))
  return once ? "/mission/daily/redeem?once=" + encodeURIComponent(once[1]) : null
}

async function redeem(cookie: string, env: any): Promise<{ ok: boolean; msg: string }> {
  const headers = { "User-Agent": UA, Cookie: cookie, Referer: BASE }

  let html = await fetchText(BASE + "/mission/daily", headers, env)
  if (html.includes("/signin")) return { ok: false, msg: "登录状态已失效" }
  if (isRedeemed(html)) return { ok: true, msg: "每日登录奖励已领取" }

  const path = redeemUrlOf(html)
  if (!path) return { ok: false, msg: "任务页里没有找到领取入口（v2ex 的页面可能又调整了）" }

  await fetchText(BASE + path, headers, env)
  html = await fetchText(BASE + "/mission/daily", headers, env)
  if (isRedeemed(html)) return { ok: true, msg: "每日登录奖励领取成功" }
  return { ok: false, msg: "每日登录奖励领取失败" }
}

/** 余额页的「当前账户余额 X Y」：X 是金币数，Y 是铜币数。拿不到时返回 null，不影响签到结果 */
async function fetchBalance(env: any, cookie: string): Promise<{ gold: number; copper: number } | null> {
  try {
    const html = await fetchText(BASE + "/balance", { "User-Agent": UA, Cookie: cookie, Referer: BASE }, env)
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
    const m = text.match(/当前账户余额\s*(\d+)\s+(\d+)/)
    return m ? { gold: Number(m[1]), copper: Number(m[2]) } : null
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

export async function addV2ex(env: any, cookie: string, label: string) {
  const value = String(cookie || "").trim()
  if (!value) return { error: "请填写 Cookie" }
  const store = vault(env)
  const id = randomId(9)
  const name = String(label || "").trim().slice(0, 40) || `v2ex-${id.slice(0, 4)}`
  const now = Date.now()
  const acct: AccountRecord = {
    id,
    label: name,
    cookie: value,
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
    const r = await redeem(cookie, env)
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
        const balance = await fetchBalance(env, cookie)
        if (balance) {
          fresh.gold = balance.gold
          fresh.copper = balance.copper
          gold = balance.gold
          copper = balance.copper
        }
      }
      await store.put(fresh)
    }
    return { state: r.ok ? "checked" : "error", label, msg: r.msg, ok: r.ok, gold, copper }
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

export async function runV2exAll(env: any, force = false) {
  const store = vault(env)
  const results: any[] = []
  // 停用的账号本轮不跑，结果里也不出现：定时、外部调度与手动运行一视同仁，强制模式也不例外
  let disabled = 0
  for (const meta of await store.list()) {
    const acct = await store.get(meta.id)
    if (!acct) continue
    if (isDisabled(acct)) {
      disabled++
      continue
    }
    results.push(await signinAccount(env, acct, force))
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

import { fetchText } from "../core/proxy"
import { bjIso } from "../core/time"
import { isDisabled } from "../vault"

/*
 * 域名可注册状态检测。
 * 域名列表存在 KV 的 domains 键：逐条记录的 JSON 数组，每条是 { name, enabled }，按添加顺序排列。
 * 早期是分号分隔的字符串，读到时按全部启用处理，下一次写入时整体升级为逐条记录。
 * 检测结果另存一份（domain:state），以域名为键，与启用状态互不相干。
 */

const DOMAIN_KEY = "domains"
const STATE_KEY = "domain:state"

export interface DomainStatus {
  name: string
  /** true 可注册 / false 已注册 / null 检测失败 */
  available: boolean | null
  /** 处于赎回期等「即将被释放」的状态 */
  preDelete: boolean
  status: string
  regdate: string
  expdate: string
  checkedAt: string
  error: string
}

/** 列表里的一条域名记录。没有 enabled 字段的（早期数据）按启用处理，与账号的约定相同 */
export interface DomainRecord {
  name: string
  enabled?: boolean
}

/** 列表接口返回的一项：检测结果加上启用状态 */
export interface DomainRow extends DomainStatus {
  enabled: boolean
}

/** 领域操作的结果：成功带数据，失败带状态码与原因，路由层照着回 */
export type DomainOp<T> = ({ ok: true } & T) | { ok: false; status: 400 | 404 | 409; error: string }

const HEADERS: Record<string, string> = {
  accept: "application/json, text/javascript, */*; q=0.01",
  "accept-encoding": "gzip, deflate, br",
  "accept-language": "en-US,en;q=0.9",
  "cache-control": "no-cache",
  dnt: "1",
  pragma: "no-cache",
  "sec-ch-ua": '" Not A;Brand";v="99", "Chromium";v="96", "Microsoft Edge";v="96"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Linux"',
  "sec-fetch-dest": "empty",
  "sec-fetch-mode": "cors",
  "sec-fetch-site": "same-origin",
  "user-agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/30.0.0.0 Safari/537.36 Edg/30.0.1599.101",
  "x-requested-with": "XMLHttpRequest",
}

const EMPTY: Omit<DomainStatus, "name"> = {
  available: null,
  preDelete: false,
  status: "",
  regdate: "",
  expdate: "",
  checkedAt: "",
  error: "",
}

/** 比较域名用的键：不区分大小写与末尾句点，早期用 CLI 写入的值可能是 Example.COM */
const keyOf = (name: string): string => name.trim().toLowerCase().replace(/\.+$/, "")

/** 域名的一段（点与点之间）：1–63 个字符，字母、数字或连字符，不以连字符开头或结尾 */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * 添加时用的规范化与校验，不合法时返回空串。
 * 带协议的网址只取主机名；只看结构，不查后缀是否真的存在。
 */
export function normalizeDomain(input: unknown): string {
  let s = String(input ?? "").trim()
  if (!s) return ""
  if (/^https?:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname
    } catch {
      return ""
    }
  }
  s = s.toLowerCase().replace(/\.+$/, "")
  const labels = s.split(".")
  // 至少要有后缀；每一段 1–63 个字符；总长不超过 253
  if (labels.length < 2 || s.length > 253 || !labels.every((l) => LABEL.test(l))) return ""
  return s
}

/**
 * 把拿到的域名列表归一化成记录：字符串按启用处理（早期的值与备份），对象保留启用状态；
 * 同名的只算第一条。KV 里的值与备份文件里的 domains 都走这里。
 */
export function toDomainRecords(value: unknown): DomainRecord[] {
  if (!Array.isArray(value)) return []
  const out: DomainRecord[] = []
  const seen = new Set<string>()
  for (const item of value) {
    let rec: DomainRecord | null = null
    if (typeof item === "string") rec = { name: item.trim() }
    else if (item && typeof item === "object") {
      const { name, enabled } = item as { name?: unknown; enabled?: unknown }
      if (typeof name === "string") rec = { name: name.trim(), ...(typeof enabled === "boolean" ? { enabled } : {}) }
    }
    if (!rec || !rec.name) continue
    const key = keyOf(rec.name)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(rec)
  }
  return out
}

/** 读出域名列表：逐条记录的 JSON 数组，或早期的分号分隔字符串；读不出来按空列表处理 */
export async function getDomainRecords(env: any): Promise<DomainRecord[]> {
  const raw = String((await env.data.get(DOMAIN_KEY)) || "").trim()
  if (!raw) return []
  if (!raw.startsWith("[")) return toDomainRecords(raw.split(";"))
  try {
    return toDomainRecords(JSON.parse(raw))
  } catch {
    return []
  }
}

/** 列表里全部域名的名字（含停用的），按列表顺序 */
export async function getDomainNames(env: any): Promise<string[]> {
  return (await getDomainRecords(env)).map((r) => r.name)
}

/** 整体写入域名列表：去掉空名字，同名只留第一条，启用状态一律写成明确的布尔值 */
export async function saveDomainRecords(env: any, records: DomainRecord[]): Promise<DomainRecord[]> {
  const clean = toDomainRecords(records).map((r) => ({ name: r.name, enabled: !isDisabled(r) }))
  await env.data.put(DOMAIN_KEY, JSON.stringify(clean))
  return clean
}

/**
 * 整份替换：提交的清单就是全部域名。替换前已在列表里的保留启用状态，新加入的启用；
 * 不在清单里的域名连同检测结果一起清除。
 */
export async function saveDomainNames(env: any, names: unknown): Promise<string[]> {
  const prev = await getDomainRecords(env)
  const records = toDomainRecords(names).map((r) => ({
    name: r.name,
    enabled: !isDisabled(prev.find((p) => keyOf(p.name) === keyOf(r.name)) ?? r),
  }))
  await saveDomainRecords(env, records)
  const kept = new Set(records.map((r) => keyOf(r.name)))
  await dropDomainState(
    env,
    prev.map((p) => p.name).filter((name) => !kept.has(keyOf(name)))
  )
  return records.map((r) => r.name)
}

/** 上次检测的结果，以域名为键；没有或读不出来时为空对象 */
export async function getDomainState(env: any): Promise<Record<string, DomainStatus>> {
  try {
    const raw = await env.data.get(STATE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export async function saveDomainState(env: any, state: Record<string, DomainStatus>) {
  await env.data.put(STATE_KEY, JSON.stringify(state))
}

/** 把几个域名的检测结果并入保存 */
async function mergeDomainState(env: any, results: DomainStatus[]) {
  await saveDomainState(env, {
    ...(await getDomainState(env)),
    ...Object.fromEntries(results.map((r) => [r.name, r])),
  })
}

/** 从检测结果里删掉这几个域名：移除之后不让旧结果留给下一次添加同一个域名 */
async function dropDomainState(env: any, names: string[]) {
  if (!names.length) return
  const state = await getDomainState(env)
  let changed = false
  for (const name of names) {
    if (name in state) {
      delete state[name]
      changed = true
    }
  }
  if (changed) await saveDomainState(env, state)
}

export async function checkDomain(name: string, env: any): Promise<DomainStatus> {
  const reqUrl = `https://www.west.xyz/web/whois/whoisinfo?domain=${encodeURIComponent(name)}&server=&refresh=1`
  // 与其它平台的运行时间同一写法：带时区的北京时间文本。早期记录是 UTC，页面上会换算
  const checkedAt = bjIso()
  try {
    const text = await fetchText(reqUrl, HEADERS, env)
    const resp: any = JSON.parse(text)
    if (resp.code !== 200 && resp.code !== 100) throw new Error(`resp code ${resp.code}`)
    const available = resp.regdate === ""
    const status = String(resp.status || "")
    return {
      name,
      available,
      // 赎回期等状态：域名已过期但还没被释放，再过些天会被删除重新开放注册
      preDelete: /redemptionPeriod|pendingDelete|pendingRestore/i.test(status),
      status,
      regdate: available ? "" : resp.regdate || "",
      expdate: available ? "" : resp.expdate || "",
      checkedAt,
      error: "",
    }
  } catch (e: any) {
    return { name, ...EMPTY, checkedAt, error: String(e?.message || e) }
  }
}

export async function listDomains(env: any): Promise<{ domains: DomainRow[] }> {
  const records = await getDomainRecords(env)
  const state = await getDomainState(env)
  return {
    // 停用的域名照常列出，带着停用前的检测结果；名字以列表里的写法为准
    domains: records.map((r) => ({ ...EMPTY, ...state[r.name], name: r.name, enabled: !isDisabled(r) })),
  }
}

/** 检测启用中的域名。停用的域名不检测、不出现在结果里，只在 disabled 里计数。names 限定只检测其中几个 */
export async function runDomainCheck(env: any, names?: string[]): Promise<{ results: DomainStatus[]; disabled: number }> {
  const records = await getDomainRecords(env)
  const wanted = names?.length ? new Set(names.map(keyOf)) : null
  const results: DomainStatus[] = []
  let disabled = 0
  for (const r of records) {
    if (wanted && !wanted.has(keyOf(r.name))) continue
    if (isDisabled(r)) {
      disabled++
      continue
    }
    results.push(await checkDomain(r.name, env))
  }
  if (results.length) await mergeDomainState(env, results)
  return { results, disabled }
}

/**
 * 添加一个域名：规范化与校验 → 查重 → 写入列表 → 立即检测一次。
 * 检测失败只体现在返回的结果里，不影响添加成功。
 */
export async function addDomain(env: any, input: unknown): Promise<DomainOp<{ added: true; domain: DomainStatus }>> {
  const name = normalizeDomain(input)
  if (!name) return { ok: false, status: 400, error: String(input ?? "").trim() ? "域名格式不正确" : "请填写域名" }
  const records = await getDomainRecords(env)
  const hit = records.find((r) => keyOf(r.name) === keyOf(name))
  if (hit) {
    return {
      ok: false,
      status: 409,
      error: isDisabled(hit) ? `${hit.name} 已经在域名列表里，目前是停用状态` : `${hit.name} 已经在域名列表里`,
    }
  }
  await saveDomainRecords(env, [...records, { name, enabled: true }])
  const domain = await checkDomain(name, env)
  await mergeDomainState(env, [domain])
  return { ok: true, added: true, domain }
}

/** 从列表里移除一个域名，连同它的检测结果 */
export async function removeDomain(env: any, input: unknown): Promise<DomainOp<{ name: string }>> {
  const raw = String(input ?? "").trim()
  if (!raw) return { ok: false, status: 400, error: "缺少域名" }
  const records = await getDomainRecords(env)
  const hit = records.find((r) => keyOf(r.name) === keyOf(raw))
  if (!hit) return { ok: false, status: 404, error: "域名不在列表里" }
  await saveDomainRecords(env, records.filter((r) => r !== hit))
  await dropDomainState(env, [hit.name])
  return { ok: true, name: hit.name }
}

/** 切换启用状态：只改记录里的这一个字段，域名与检测结果都不动 */
export async function setDomainEnabled(env: any, input: unknown, enabled: unknown): Promise<DomainOp<{ name: string; enabled: boolean }>> {
  const raw = String(input ?? "").trim()
  if (!raw) return { ok: false, status: 400, error: "缺少域名" }
  if (typeof enabled !== "boolean") return { ok: false, status: 400, error: "enabled 必须是 true 或 false" }
  const records = await getDomainRecords(env)
  const hit = records.find((r) => keyOf(r.name) === keyOf(raw))
  if (!hit) return { ok: false, status: 404, error: "域名不在列表里" }
  // 已经是目标状态：不必写
  if (enabled === !isDisabled(hit)) return { ok: true, name: hit.name, enabled }
  hit.enabled = enabled
  await saveDomainRecords(env, records)
  return { ok: true, name: hit.name, enabled }
}

/** 合并两份域名列表：已有的保持原样（启用状态以当前的为准），只追加另一边没有的 */
export function mergeDomainRecords(current: DomainRecord[], incoming: DomainRecord[]): { records: DomainRecord[]; added: number } {
  const seen = new Set(current.map((r) => keyOf(r.name)))
  const records = current.slice()
  let added = 0
  for (const rec of incoming) {
    const key = keyOf(rec.name)
    if (seen.has(key)) continue
    seen.add(key)
    records.push(rec)
    added++
  }
  return { records, added }
}

/**
 * Cloudflare Cron Trigger 调用：只做检测并返回结果，
 * 通知统一交给上层汇总（这样平台清单上的全部平台、v2ex 与域名会合成一条消息）。
 */
const domain = async (env: any) => runDomainCheck(env)

export default domain

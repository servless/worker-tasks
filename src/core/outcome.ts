/**
 * 一轮运行里一个账号的结果中，用来写「+多少、余额多少」的字段。
 *
 * - credit：本轮新到账的积分。今天早已签过、本轮没有新到账时必须是 null（显式写出来），
 *   通知据此写「已签」；字段不存在表示平台给不出到账数，通知写「已领取」。
 * - credits：平台返回的余额，拿不到就不写。
 * - gold / copper：v2ex 的金币数与铜币数。
 * - text：平台已经按统一写法组织好的整行说明，有它就原样使用，不再另拼。
 */
export type Outcome = {
  state: string
  msg?: string
  text?: string
  credit?: number | null
  credits?: number | null
  gold?: number | null
  copper?: number | null
}

/** 当天的事已经办完的三种状态 */
const DONE = ["checked", "already", "skipped"]

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
/** 积分数写成一致的样子：整数不带小数，有小数时最多两位 */
const num = (n: number) => String(Math.round(n * 100) / 100)

/**
 * 通知里一个账号的那一行，七个平台一个写法：
 * 本轮签成是「+N 积分 · 余额 X」，当天已签是「已签 · 余额 X」，
 * 平台给不出到账数、只知道领到了的是「已领取 · 余额 X」；
 * 失败或还在等平台的，直接写平台那边的说明。平台给不出的项不写，不估算。
 */
export function outcomeLine(r: Outcome): string {
  if (r?.text) return String(r.text)
  const state = String(r?.state ?? "")
  if (!DONE.includes(state)) return String(r?.msg ?? "").trim() || state

  let balance = ""
  if (isNum(r.gold) && isNum(r.copper)) balance = `余额 ${num(r.gold)} 金币 ${num(r.copper)} 铜币`
  else if (isNum(r.credits)) balance = `余额 ${num(r.credits)}`

  let head = "已签"
  if (state === "checked") head = isNum(r.credit) ? `+${num(r.credit)} 积分` : r.credit === null ? "已签" : "已领取"
  return [head, balance].filter(Boolean).join(" · ")
}

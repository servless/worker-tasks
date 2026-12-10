import { kvFor, type KVLike } from "./core/kv"
import { openRecord, sealRecord } from "./core/crypto"

/** 共享 vault 支持的平台，也是账号记录在 KV 中的键前缀 */
export const PLATFORMS = ["trae", "wb", "qoder", "moss", "v2ex", "atomgit", "codearts", "netease"] as const
export type Platform = (typeof PLATFORMS)[number]

/** 每个平台独立的 HKDF info，密钥材料互不通用 */
const INFO: Record<Platform, string> = {
  trae: "trae-signin/v1/account",
  wb: "wb-signin/v1/account",
  qoder: "qoder-signin/v1/account",
  v2ex: "v2ex-signin/v1/account",
  moss: "moss-signin/v1/account",
  atomgit: "atomgit-daily-tasks/v1/account",
  codearts: "codearts-signin/v1/account",
  netease: "netease-checkin/v1/account",
}

export const INDEX_KEY = "index:accounts"

export interface AccountMeta {
  id: string
  label: string
  createdAt: number
}

export interface AccountRecord extends AccountMeta {
  [key: string]: any
}

/**
 * 账号是否处于停用状态：只有记录里明确写了 enabled === false 才算。
 * 没有这个字段的记录（旧记录、早期备份、新添加的账号）一律按启用处理。
 */
export const isDisabled = (acct: unknown): boolean =>
  !!acct && typeof acct === "object" && (acct as { enabled?: unknown }).enabled === false

export interface Vault {
  list(): Promise<AccountMeta[]>
  saveIndex(list: AccountMeta[]): Promise<void>
  get(id: string): Promise<AccountRecord | null>
  put(acct: AccountRecord): Promise<void>
  remove(id: string): Promise<boolean>
  rename(id: string, label: string): Promise<AccountRecord | null>
  /** 切换启用状态：只改记录里的这一个字段；账号不存在时返回 null */
  setEnabled(id: string, enabled: boolean): Promise<AccountRecord | null>
}

/** 凭据换新之后不该再挂着的状态：令牌失效、出错、等待确认、限流。换成「尚未运行」等下一轮的结果 */
const STALE_STATES = ["token_dead", "error", "pending", "rate", "cooldown", "wait"]

/**
 * 按上游账号标识找已有的账号：重新添加同一个平台账号时，新凭据要落回原来那条记录。
 * 标识必须由平台给出（用户资料接口、登录回调），系统自己生成的 id 不算；平台没给出时不判重。
 * 读不出来的记录（密钥更换、记录损坏）按不存在处理。
 */
export async function findByUserId(store: Pick<Vault, "list" | "get">, userId: unknown): Promise<AccountRecord | null> {
  const key = String(userId ?? "").trim()
  if (!key) return null
  for (const meta of await store.list()) {
    let acct: AccountRecord | null = null
    try {
      acct = await store.get(meta.id)
    } catch {
      acct = null
    }
    if (acct && String(acct.userId ?? "").trim() === key) return acct
  }
  return null
}

/**
 * 重新添加同一个平台账号：凭据字段换成这次的（值为 undefined 的键从记录里去掉，比如这次没有带刷新令牌），
 * 其余字段原样保留——备注、启用状态、累计签到、今日已签都是原来的。
 * label 是用户这次填的备注，留空就沿用原来的。返回的记录沿用原账号的 id 与添加时间，调用方落盘即可。
 */
export function overlayAccount<T extends AccountRecord>(old: T, credentials: Record<string, unknown>, label?: unknown): T {
  const out: AccountRecord = { ...old }
  for (const [key, value] of Object.entries(credentials)) {
    if (value === undefined) delete out[key]
    else out[key] = value
  }
  const typed = String(label ?? "").trim().slice(0, 40)
  if (typed) out.label = typed
  if (STALE_STATES.includes(String(old.lastState ?? ""))) {
    out.lastState = "new"
    out.lastMsg = "凭据已更新，尚未运行"
  }
  return out as T
}

/** 索引里的备注跟着账号记录走；返回新的索引，没变的条目保持原对象 */
export function withLabel(metas: AccountMeta[], id: string, label: string): AccountMeta[] {
  return metas.map((m) => (m.id === id ? { ...m, label } : m))
}

export function vaultFor(env: any, platform: Platform): Vault {
  const kv: KVLike = kvFor(env, `${platform}:`)
  const info = INFO[platform]
  const master = (): string => String(env?.MASTER_KEY || "")

  async function list(): Promise<AccountMeta[]> {
    const raw = await kv.get(INDEX_KEY)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  async function saveIndex(metas: AccountMeta[]): Promise<void> {
    await kv.put(INDEX_KEY, JSON.stringify(metas))
  }

  async function get(id: string): Promise<AccountRecord | null> {
    const raw = await kv.get(`acct:${id}`)
    if (!raw) return null
    try {
      return await openRecord<AccountRecord>(master(), info, raw)
    } catch {
      // 密钥更换或记录损坏时按「无此记录」处理
      return null
    }
  }

  async function put(acct: AccountRecord): Promise<void> {
    await kv.put(`acct:${acct.id}`, await sealRecord(master(), info, acct))
  }

  async function remove(id: string): Promise<boolean> {
    const exists = await get(id)
    await kv.delete(`acct:${id}`)
    const next = (await list()).filter((x) => x.id !== id)
    await saveIndex(next)
    return !!exists
  }

  async function rename(id: string, label: string): Promise<AccountRecord | null> {
    const acct = await get(id)
    if (!acct) return null
    acct.label = label
    await put(acct)
    const next = (await list()).map((x) => (x.id === id ? { ...x, label } : x))
    await saveIndex(next)
    return acct
  }

  async function setEnabled(id: string, enabled: boolean): Promise<AccountRecord | null> {
    const acct = await get(id)
    if (!acct) return null
    acct.enabled = enabled
    await put(acct)
    return acct
  }

  return { list, saveIndex, get, put, remove, rename, setEnabled }
}

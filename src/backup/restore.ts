import { decodeMasterKey } from "../core/crypto"
import { kvFor, type KVLike } from "../core/kv"
import {
  getDomainRecords,
  getDomainState,
  mergeDomainRecords,
  saveDomainRecords,
  saveDomainState,
  toDomainRecords,
  type DomainStatus,
} from "../find/domain"
import { hasSavedNotifyConfig, saveNotifyConfig } from "../notify/report"
import { PLATFORMS, vaultFor, type AccountMeta, type AccountRecord, type Platform } from "../vault"
import { BackupError, isPlainObject, openBackup, type BackupPayload } from "./envelope"

export type ImportMode = "merge" | "replace"

export interface ImportSummary {
  ok: true
  mode: ImportMode
  /** 合并模式记新增与跳过，覆盖模式记写入与移除 */
  accounts: Record<Platform, { added: number; skipped: number; removed: number }>
  /** imported：导入了备份里的配置；kept：合并时保留现有配置；replaced：被备份覆盖；none：备份里没有通知配置 */
  notify: "imported" | "kept" | "replaced" | "none"
  /** imported 是备份里的域名数；added 是合并后新增的；replaced 表示域名列表被整体替换 */
  domains: { imported: number; added: number; replaced: boolean }
}

const ACCT_PREFIX = "acct:"

/** 枚举一个视图下的全部键，翻页到底 */
async function listKeys(kv: KVLike, prefix: string): Promise<string[]> {
  const out: string[] = []
  let cursor: string | undefined
  for (;;) {
    const r = await kv.list(cursor ? { prefix, cursor } : { prefix })
    out.push(...r.keys.map((k) => k.name))
    if (r.list_complete === false && r.cursor) cursor = r.cursor
    else return out
  }
}

/** 索引条目从账号记录重建，顺带修掉「索引指向不存在的记录」这类不一致 */
function metaOf(acct: AccountRecord): AccountMeta {
  return { id: acct.id, label: String(acct.label ?? ""), createdAt: Number(acct.createdAt) || 0 }
}

async function restoreAccounts(env: any, platform: Platform, records: AccountRecord[], mode: ImportMode) {
  const store = vaultFor(env, platform)
  // 备份里出现两次的 id 只算一条
  const unique = [...new Map(records.map((a) => [a.id, a])).values()]

  if (mode === "merge") {
    // 只追加当前没有的账号。已存在的原样保留：同一个账号在两边各自续期之后，
    // 令牌可能已经轮换，拿备份里的旧令牌盖掉当前的会让账号直接变成「令牌失效」
    const index = await store.list()
    const indexed = new Set(index.map((m) => m.id))
    let added = 0
    let skipped = 0
    for (const acct of unique) {
      const current = await store.get(acct.id)
      if (current) skipped++
      else {
        await store.put(acct)
        added++
      }
      // 记录在、索引里却漏了：按留下来的那条记录补上，否则列表看不到它，或者显示错的备注
      if (!indexed.has(acct.id)) index.push(metaOf(current ?? acct))
    }
    await store.saveIndex(index)
    return { added, skipped, removed: 0 }
  }

  // 覆盖：先写后删。KV 没有事务，中途失败时数据只多不少
  for (const acct of unique) await store.put(acct)
  const keep = new Set(unique.map((a) => a.id))
  // 以实际存在的键为准删除，索引里没有的孤儿记录也一并清掉
  const kv = kvFor(env, `${platform}:`)
  let removed = 0
  for (const key of await listKeys(kv, ACCT_PREFIX)) {
    if (!keep.has(key.slice(ACCT_PREFIX.length))) {
      await kv.delete(key)
      removed++
    }
  }
  await store.saveIndex(unique.map(metaOf))
  return { added: unique.length, skipped: 0, removed }
}

/** 备份里的通知配置有没有渠道：缺失、不是对象、或者一个渠道都没有，都当作没有 */
function notifyOf(payload: BackupPayload): Record<string, any> | null {
  const notify = payload.notify
  if (!isPlainObject(notify) || !Object.values(notify).some(isPlainObject)) return null
  return notify
}

async function restoreNotify(env: any, payload: BackupPayload, mode: ImportMode): Promise<ImportSummary["notify"]> {
  const notify = notifyOf(payload)
  // 空配置写进去会把目标端环境变量里的默认通知配置顶掉，所以一律不写
  if (!notify) return "none"
  if (mode === "merge") {
    // 目标端保存过就绝不改动；没保存过才导入，迁移到新部署时不用重填通知渠道
    if (await hasSavedNotifyConfig(env)) return "kept"
    await saveNotifyConfig(env, notify)
    return "imported"
  }
  await saveNotifyConfig(env, notify)
  return "replaced"
}

async function restoreDomains(env: any, payload: BackupPayload, mode: ImportMode): Promise<ImportSummary["domains"]> {
  // 早期备份里是字符串数组：读出来按启用处理
  const incoming = toDomainRecords(payload.domains)
  if (mode === "replace") {
    await saveDomainRecords(env, incoming)
    await saveDomainState(env, payload.domainState as Record<string, DomainStatus>)
    return { imported: incoming.length, added: 0, replaced: true }
  }

  // 取并集：保留当前顺序，追加备份里没有的。
  // 已有域名的启用状态以当前的为准；新带入的域名带着它在备份里的状态
  const { records, added } = mergeDomainRecords(await getDomainRecords(env), incoming)
  await saveDomainRecords(env, records)
  // 检测结果跟着域名走：备份里有的域名按备份写入，当前独有的保留
  await saveDomainState(env, { ...(await getDomainState(env)), ...payload.domainState })
  return { imported: incoming.length, added, replaced: false }
}

/**
 * 导入一份备份（对象或文件原文）。
 * 解析、口令校验、结构校验全部通过之后才开始写键，任何一步不过都不会留下半截数据。
 */
export async function importBackup(
  env: any,
  input: unknown,
  password: string,
  mode: unknown = "merge"
): Promise<ImportSummary> {
  if (mode !== "merge" && mode !== "replace") throw new BackupError(400, "导入模式必须是 merge 或 replace")
  // 写入要用主密钥重新加密：先确认它可用，免得写到一半才失败
  decodeMasterKey(String(env?.MASTER_KEY || ""))
  const payload = await openBackup(input, password)

  const accounts = {} as ImportSummary["accounts"]
  for (const platform of PLATFORMS) {
    accounts[platform] = await restoreAccounts(env, platform, payload.accounts[platform], mode)
  }
  return {
    ok: true,
    mode,
    accounts,
    notify: await restoreNotify(env, payload, mode),
    domains: await restoreDomains(env, payload, mode),
  }
}

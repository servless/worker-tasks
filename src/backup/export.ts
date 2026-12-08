import { decodeMasterKey } from "../core/crypto"
import { bjStamp } from "../core/time"
import { getDomainRecords, getDomainState } from "../find/domain"
import { loadNotifyConfig } from "../notify/report"
import { PLATFORMS, isDisabled, vaultFor, type AccountRecord, type Platform } from "../vault"
import { sealBackup, type BackupPayload } from "./envelope"

const LABEL: Record<Platform, string> = {
  trae: "Trae",
  wb: "WorkBuddy",
  qoder: "Qoder",
  moss: "MoSS",
  v2ex: "v2ex",
  atomgit: "AtomGit",
  codearts: "CodeArts",
  netease: "网易云音乐",
}

/** 下载用的文件名：tasks-backup-<北京时间 YYYYMMDD-HHmm>.json */
function filename(): string {
  const [date, time] = bjStamp().slice(0, 16).split(" ")
  return `tasks-backup-${date.replace(/\D/g, "")}-${time.replace(/\D/g, "")}.json`
}

/**
 * 导出全部持久数据，返回的就是备份文件本身。
 * 账号记录要先用主密钥解开，导入端才能用另一把主密钥重新加密，所以导出也离不开 MASTER_KEY。
 */
export async function exportBackup(env: any, password: string): Promise<Response> {
  decodeMasterKey(String(env?.MASTER_KEY || ""))

  const accounts = {} as Record<Platform, AccountRecord[]>
  const warnings: string[] = []
  for (const platform of PLATFORMS) {
    const store = vaultFor(env, platform)
    const list: AccountRecord[] = []
    let skipped = 0
    for (const meta of await store.list()) {
      // 解不开的记录 get 会返回 null：记一笔继续，别让一条坏记录拖住整次备份
      const acct = await store.get(meta.id)
      if (acct) list.push(acct)
      else skipped++
    }
    if (skipped) warnings.push(`${LABEL[platform]}：${skipped} 条记录无法解密，已跳过`)
    accounts[platform] = list
  }

  const payload: BackupPayload = {
    accounts,
    notify: await loadNotifyConfig(env),
    // 域名列表含启用状态，停用的域名也在里面。
    // 启用状态一律写成明确的布尔值：KV 里还是早期的字符串时，读出来的记录没有这个字段
    domains: (await getDomainRecords(env)).map((r) => ({ name: r.name, enabled: !isDisabled(r) })),
    domainState: await getDomainState(env),
  }
  const envelope = await sealBackup(password, payload, warnings)

  return new Response(JSON.stringify(envelope, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename()}"`,
      "Cache-Control": "no-store",
    },
  })
}

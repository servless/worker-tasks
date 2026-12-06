import { b64decode, b64encode, deriveKeyFromPassword, openRecord, randomBytes, sealRecord, type SealedRecord } from "../core/crypto"
import { bjIso } from "../core/time"
import { type DomainRecord } from "../find/domain"
import { PLATFORMS, type AccountRecord, type Platform } from "../vault"

/**
 * 口令派生的 PBKDF2 迭代次数。
 * 免费计划每次调用只有 10 毫秒 CPU 时间，而派生是导出与导入里最重的一步，所以不能照搬通行的建议值。
 * 本地 workerd 实测（2026-12-06）：50,000 次约 5–6 毫秒，25,000 次约 2–3 毫秒；
 * 按给其余加解密留出余量的目标定在 25,000。
 * 参数会写进备份文件，日后调整不影响已有备份的导入。
 */
export const PBKDF2_ITERATIONS = 25000
export const MIN_PASSWORD_LENGTH = 8

const FORMAT = "worker-tasks-backup"
/**
 * 备份格式版本。只增不减的扩展不递增版本，由读取端按形态兼容：
 * 新增平台的键可以缺失（见下面的基线表），域名的启用状态是可选字段。
 * 要改变已有字段的含义或去掉字段时才递增，旧程序读新文件时才会报「版本不支持」，而不是含糊的「不是有效的备份文件」。
 */
const VERSION = 1
/** 备份负载自己的 HKDF info，与账号记录、通知配置互不相通 */
const INFO = "backup/v1/data"
/** 迭代次数来自备份文件，是不可信输入：设个上限，免得一个数字把一次调用拖死 */
const MAX_ITERATIONS = 1_000_000
/** 账号 id 由 randomId 生成，只含 base64url 字符；别的形态会拼出意料之外的 KV 键 */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export const ERR_PASSWORD_TOO_SHORT = "备份口令至少 8 个字符"
export const ERR_NOT_BACKUP = "不是有效的备份文件"
export const ERR_VERSION = "备份文件版本不支持"
export const ERR_BAD_PASSWORD = "备份口令不正确或文件已损坏"

/** 备份接口的业务错误：口令、文件格式之类的问题是 400，其余按 500 处理 */
export class BackupError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message)
    this.name = "BackupError"
  }
}

/** 解开后的备份数据：KV 里全部持久数据的明文形态 */
export interface BackupPayload {
  accounts: Record<Platform, AccountRecord[]>
  /** 没有配置过通知的部署导出时可能是空对象 */
  notify?: Record<string, any>
  /** 域名列表：每条是带启用状态的记录；早期备份里是不带启用状态的字符串数组 */
  domains: (string | DomainRecord)[]
  domainState: Record<string, any>
}

/** 备份文件：明文部分只有格式信息与派生参数，数据全在 box 里 */
export interface BackupEnvelope {
  format: string
  version: number
  exportedAt: string
  kdf: { name: string; hash: string; iterations: number; salt: string }
  box: SealedRecord
  /** 导出时跳过了什么，放在未加密的部分，让导出的人当场就能看到 */
  warnings: string[]
}

export function isPlainObject(v: unknown): v is Record<string, any> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

/** 长度按 Unicode 码点计，emoji 之类的代理对算一个字符 */
function assertPassword(password: string): string {
  if ([...password].length < MIN_PASSWORD_LENGTH) throw new BackupError(400, ERR_PASSWORD_TOO_SHORT)
  return password
}

/** 派生并记一条耗时日志：只有毫秒数，不带口令、密钥或备份内容 */
async function deriveTimed(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const started = performance.now()
  const key = await deriveKeyFromPassword(password, salt, iterations)
  console.log(`[backup] 口令派生耗时 ${(performance.now() - started).toFixed(1)}ms`)
  return key
}

function notBackup(): BackupError {
  return new BackupError(400, ERR_NOT_BACKUP)
}

/**
 * 备份格式第 1 版定下的平台。这些键必须在，缺了就不是本系统生成的备份。
 * 后来加入的平台（atomgit、codearts，以及日后的新平台）在它加入之前导出的备份里没有这个键，
 * 缺失按空账号处理，旧备份照样能导入。所以新平台不要加进这张表：加进 src/vault.ts 的 PLATFORMS 即可，
 * 导出、导入与导入摘要都按那张表走。
 */
const BASELINE_PLATFORMS: readonly Platform[] = ["trae", "wb", "qoder", "moss", "v2ex"]

/**
 * 结构校验。备份只由本系统生成，缺项或类型不对只可能是文件不对，
 * 所以一律按无效备份拒绝，不设「缺项就跳过」的规则。
 * 唯一的例外是后来加入的平台：早期版本的备份里没有它，不算文件不对。
 */
function assertPayload(payload: unknown): asserts payload is BackupPayload {
  if (!isPlainObject(payload) || !isPlainObject(payload.accounts)) throw notBackup()
  const accounts: Record<string, unknown> = payload.accounts
  const known = new Set<string>(PLATFORMS)
  if (Object.keys(accounts).some((k) => !known.has(k))) throw notBackup()
  if (!BASELINE_PLATFORMS.every((p) => p in accounts)) throw notBackup()
  for (const platform of PLATFORMS) {
    const list = accounts[platform]
    if (list === undefined) continue
    if (!Array.isArray(list)) throw notBackup()
    for (const acct of list) {
      if (!isPlainObject(acct) || typeof acct.id !== "string" || !ID_PATTERN.test(acct.id)) throw notBackup()
    }
  }
  if (!Array.isArray(payload.domains)) throw notBackup()
  for (const d of payload.domains) {
    // 早期备份里每一项是域名本身；后来是带启用状态的记录
    if (typeof d === "string") continue
    if (!isPlainObject(d) || typeof d.name !== "string" || (d.enabled !== undefined && typeof d.enabled !== "boolean")) throw notBackup()
  }
  if (!isPlainObject(payload.domainState)) throw notBackup()
  if (payload.notify !== undefined && !isPlainObject(payload.notify)) throw notBackup()
}

export async function sealBackup(
  password: string,
  payload: BackupPayload,
  warnings: string[] = []
): Promise<BackupEnvelope> {
  const pw = assertPassword(password)
  const salt = randomBytes(16)
  const key = await deriveTimed(pw, salt, PBKDF2_ITERATIONS)
  const box: SealedRecord = JSON.parse(await sealRecord(b64encode(key), INFO, payload))
  return {
    format: FORMAT,
    version: VERSION,
    exportedAt: bjIso(),
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: PBKDF2_ITERATIONS, salt: b64encode(salt) },
    box,
    warnings,
  }
}

/**
 * 解开并校验一份备份（对象或文件原文）。任何一步不过都抛 400，
 * 调用方应当在写入任何键之前调完这里。
 */
export async function openBackup(input: unknown, password: string): Promise<BackupPayload> {
  const pw = assertPassword(password)

  let envelope: unknown = input
  if (typeof input === "string") {
    try {
      envelope = JSON.parse(input)
    } catch {
      throw notBackup()
    }
  }
  if (!isPlainObject(envelope) || envelope.format !== FORMAT) throw notBackup()
  if (!isPlainObject(envelope.kdf) || !isPlainObject(envelope.box)) throw notBackup()
  if (envelope.version !== VERSION) {
    throw new BackupError(
      400,
      typeof envelope.version === "number" && envelope.version > VERSION ? ERR_VERSION : ERR_NOT_BACKUP
    )
  }
  if (envelope.kdf.name !== "PBKDF2" || envelope.kdf.hash !== "SHA-256") throw notBackup()

  let salt: Uint8Array
  const iterations = envelope.kdf.iterations
  try {
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) throw new Error("iterations")
    salt = b64decode(envelope.kdf.salt)
  } catch {
    throw notBackup()
  }

  const key = await deriveTimed(pw, salt, iterations)
  let payload: unknown
  try {
    payload = await openRecord(b64encode(key), INFO, JSON.stringify(envelope.box))
  } catch {
    // 认证加密解不开，只可能是口令不对，或者密文被改过
    throw new BackupError(400, ERR_BAD_PASSWORD)
  }
  assertPayload(payload)
  // 后来加入的平台在早期备份里没有：按空账号补齐，调用方不用再判断键在不在
  for (const platform of PLATFORMS) if (!(platform in payload.accounts)) payload.accounts[platform] = []
  return payload
}

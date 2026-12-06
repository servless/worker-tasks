export const enc = new TextEncoder()
export const dec = new TextDecoder()

/** Uint8Array 或 ArrayBuffer 转 base64 */
export function b64encode(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ""
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}

export function b64decode(str: string): Uint8Array {
  const bin = atob(String(str).trim())
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function b64urlEncode(buf: ArrayBuffer | Uint8Array): string {
  return b64encode(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function b64urlDecode(str: string): Uint8Array {
  let s = String(str).replace(/-/g, "+").replace(/_/g, "/")
  while (s.length % 4) s += "="
  return b64decode(s)
}

export function randomBytes(bytes = 16): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(bytes))
}

export function randomHex(bytes = 16): string {
  return Array.from(randomBytes(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
}

export function randomId(bytes = 12): string {
  return b64urlEncode(randomBytes(bytes))
}

/** 校验并解码主密钥：必须是 32 字节的 base64（44 字符、以 = 结尾） */
export function decodeMasterKey(raw: string): Uint8Array {
  if (!raw) throw new Error("缺少 MASTER_KEY")
  const text = String(raw).trim()
  // 粘贴 Secret 时最常见的两种错先点名，比一句「不是合法 base64」好排查
  if (/^["'`“”‘’]|["'`“”‘’]$/.test(text)) {
    throw new Error("MASTER_KEY 不是合法 base64：值两端多了引号，只填引号里面的部分")
  }
  if (/^MASTER_KEY=/i.test(text)) {
    throw new Error("MASTER_KEY 不是合法 base64：填的是「MASTER_KEY=…」整行，只填等号后面的值")
  }
  let master: Uint8Array
  try {
    master = b64decode(text)
  } catch {
    throw new Error(
      "MASTER_KEY 不是合法 base64：应是 44 个字符、以 = 结尾的一串，只含字母、数字、+、/；检查有没有混进别的字符，或复制多了、少了。当时不是按这个格式生成的，就重新生成一个"
    )
  }
  if (master.length !== 32) {
    throw new Error("MASTER_KEY 必须是 32 字节（base64 后 44 字符）")
  }
  return master
}

/** 由主密钥经 HKDF 派生 AES-GCM 密钥，info 区分不同用途 */
export async function deriveKey(masterKey: string, salt: Uint8Array, info: string): Promise<CryptoKey> {
  const master = decodeMasterKey(masterKey)
  const base = await crypto.subtle.importKey("raw", master, "HKDF", false, ["deriveKey"])
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

/**
 * 口令派生密钥：PBKDF2-SHA-256，输出 32 字节。
 * 给备份文件用：口令的熵低，必须用慢哈希抬高离线穷举的成本，不能像上面那样直接 HKDF。
 */
export async function deriveKeyFromPassword(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"])
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    256
  )
  return new Uint8Array(bits)
}

export interface SealedRecord {
  v: 1
  s: string
  i: string
  d: string
}

/** 加密任意可序列化对象：每条记录独立 salt 与 IV */
export async function sealRecord(masterKey: string, info: string, obj: unknown): Promise<string> {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveKey(masterKey, salt, info)
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(obj)))
  const box: SealedRecord = { v: 1, s: b64encode(salt), i: b64encode(iv), d: b64encode(ct) }
  return JSON.stringify(box)
}

/** 解密；记录损坏或密钥不匹配时抛错，由调用方决定是否当作「没有」 */
export async function openRecord<T = unknown>(masterKey: string, info: string, text: string): Promise<T> {
  const box = JSON.parse(text) as SealedRecord
  if (box.v !== 1) throw new Error("不认识的记录版本")
  const key = await deriveKey(masterKey, b64decode(box.s), info)
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64decode(box.i) }, key, b64decode(box.d))
  return JSON.parse(dec.decode(pt)) as T
}

/** HMAC-SHA256 签名，返回 base64（钉钉机器人加签用） */
export async function hmacSha256Base64(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message))
  return b64encode(sig)
}

/** 恒定时间字符串比较，避免口令比较泄露长度差异之外的信息 */
export function safeEqual(a: unknown, b: unknown): boolean {
  const x = enc.encode(String(a ?? ""))
  const y = enc.encode(String(b ?? ""))
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

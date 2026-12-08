/**
 * RFC 6238 TOTP：两步验证的动态口令。
 * v2ex 等站点开启两步验证后，把 Base32 密钥存进账号，签到时自动算码过验证。
 */

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

/**
 * 规范化用户粘贴的 TOTP 密钥：兼容整段 otpauth:// 链接（提取其中的 secret 参数）。
 * 密钥本身只保留 Base32 字母表与补位等号之外的字符不动，空格连字符由解码时容忍。
 */
export function normalizeTotpSecret(raw: string): string {
  const s = String(raw || "").trim()
  const m = s.match(/secret=([A-Za-z2-7]+)/i)
  return m ? m[1] : s
}

/** Base32 解码：容忍空格、连字符与补位等号；出现字母表之外的字符时报错 */
export function base32Decode(input: string): Uint8Array {
  const clean = input.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase()
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const ch of clean) {
    const idx = B32.indexOf(ch)
    if (idx < 0) throw new Error("TOTP 密钥里有 Base32 字母表之外的字符")
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

/** 当前（或指定时刻）的动态口令：默认 6 位、30 秒窗口，与常见验证器应用一致 */
export async function totpNow(secretBase32: string, at = Date.now(), digits = 6, period = 30): Promise<string> {
  const key = base32Decode(secretBase32)
  if (!key.length) throw new Error("TOTP 密钥为空")
  const counter = Math.floor(at / 1000 / period)
  const msg = new Uint8Array(8)
  let c = counter
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff
    c = Math.floor(c / 256)
  }
  const cryptoKey = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"])
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, msg as BufferSource))
  const offset = mac[mac.length - 1] & 0x0f
  const bin = (((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3]) >>> 0
  return String(bin % 10 ** digits).padStart(digits, "0")
}

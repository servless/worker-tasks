import { describe, expect, it } from "vitest"
import { base32Decode, normalizeTotpSecret, totpNow } from "./totp"

// RFC 6238 的 SHA-1 测试向量：密钥是 ASCII "12345678901234567890" 的 Base32
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"

describe("base32Decode", () => {
  it("标准解码", () => {
    expect(Buffer.from(base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")).toString("binary")).toBe(
      "12345678901234567890"
    )
  })

  it("容忍小写、空格、连字符与补位等号", () => {
    expect(Buffer.from(base32Decode("gezd gnbv-gy3t qojq gezd gnbv gy3t qojq====")).toString("binary")).toBe(
      "12345678901234567890"
    )
  })

  it("字母表之外的字符报错", () => {
    expect(() => base32Decode("GEZDGNBV01")).toThrow(/Base32/)
  })
})

describe("totpNow", () => {
  it("符合 RFC 6238 的 SHA-1 测试向量", async () => {
    expect(await totpNow(RFC_SECRET, 59_000, 8)).toBe("94287082")
    expect(await totpNow(RFC_SECRET, 1111111109_000, 8)).toBe("07081804")
  })

  it("6 位口令补足前导零，且同一窗口内结果一致", async () => {
    const a = await totpNow(RFC_SECRET, 59_000)
    expect(a).toMatch(/^\d{6}$/)
    expect(await totpNow(RFC_SECRET, 59_999)).toBe(a)
    // 相邻窗口的码不同
    expect(await totpNow(RFC_SECRET, 89_000)).not.toBe(a)
  })
})

describe("normalizeTotpSecret", () => {
  it("从 otpauth:// 链接里提取 secret 参数", () => {
    expect(normalizeTotpSecret("otpauth://totp/V2EX:me?secret=GEZDGNBVGY3TQOJQ&issuer=V2EX")).toBe("GEZDGNBVGY3TQOJQ")
  })

  it("纯密钥原样保留（只去首尾空白），空串返回空", () => {
    expect(normalizeTotpSecret(" GEZDGNBVGY3TQOJQ ")).toBe("GEZDGNBVGY3TQOJQ")
    expect(normalizeTotpSecret("")).toBe("")
  })
})

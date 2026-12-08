import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import worker from "../index"
import { b64encode, deriveKeyFromPassword, randomBytes, sealRecord } from "../core/crypto"
import { kvFor } from "../core/kv"
import { bjDay } from "../core/time"
import {
  getDomainNames,
  getDomainRecords,
  getDomainState,
  saveDomainNames,
  saveDomainState,
  setDomainEnabled,
} from "../find/domain"
import { hasSavedNotifyConfig, loadNotifyConfig, saveNotifyConfig } from "../notify/report"
import { PLATFORMS, vaultFor, type AccountRecord, type Platform } from "../vault"
import {
  ERR_BAD_PASSWORD,
  ERR_NOT_BACKUP,
  ERR_PASSWORD_TOO_SHORT,
  ERR_VERSION,
  PBKDF2_ITERATIONS,
  openBackup,
  sealBackup,
  type BackupEnvelope,
  type BackupPayload,
} from "./envelope"
import { exportBackup } from "./export"
import { importBackup } from "./restore"

const PASSWORD = "correct-horse-battery"
const ctx = { waitUntil() {} }

/** 与其它测试同款的内存 KV；pageSize 用来模拟真实的分页（每页最多返回多少个键） */
function fakeKV(pageSize = Infinity) {
  const store = new Map<string, string>()
  return {
    store,
    async get(k: string) {
      return store.has(k) ? store.get(k)! : null
    },
    async put(k: string, v: string) {
      store.set(k, v)
    },
    async delete(k: string) {
      store.delete(k)
    },
    async list(o: any = {}) {
      const prefix = o.prefix || ""
      const all = [...store.keys()].filter((k) => k.startsWith(prefix))
      const start = o.cursor ? all.indexOf(o.cursor) + 1 : 0
      const page = all.slice(start, start + pageSize)
      const complete = start + page.length >= all.length
      return {
        keys: page.map((name) => ({ name })),
        list_complete: complete,
        cursor: complete ? undefined : page[page.length - 1],
      }
    },
  }
}

function makeEnv(master = b64encode(randomBytes(32)), extra: any = {}) {
  return { data: fakeKV(), MASTER_KEY: master, ADMIN_TOKEN: "admin-token", CRON_SECRET: "cron-secret", ...extra }
}

function emptyAccounts(): Record<Platform, AccountRecord[]> {
  return { trae: [], wb: [], qoder: [], moss: [], v2ex: [], atomgit: [], codearts: [], netease: [] }
}

/** 早期版本（AtomGit、CodeArts 与网易云音乐加入之前）导出的备份：账号键只有最初的五个平台 */
function legacyAccounts(): Record<Exclude<Platform, "atomgit" | "codearts" | "netease">, AccountRecord[]> {
  return { trae: [], wb: [], qoder: [], moss: [], v2ex: [] }
}

function samplePayload(): BackupPayload {
  return {
    accounts: emptyAccounts(),
    notify: { telegram: { enabled: true, token: "tg-secret-token", chatId: "1" } },
    domains: ["a.com"],
    domainState: { "a.com": { name: "a.com", available: true } },
  }
}

/** 写一条账号并更新索引，模拟平台模块保存账号之后的样子 */
async function seedAccount(env: any, platform: Platform, acct: AccountRecord) {
  const store = vaultFor(env, platform)
  await store.put(acct)
  const metas = await store.list()
  metas.push({ id: acct.id, label: acct.label, createdAt: acct.createdAt })
  await store.saveIndex(metas)
}

/** 导出一次，顺手把响应读成信封 */
async function exportTo(env: any, password = PASSWORD) {
  const res = await exportBackup(env, password)
  const text = await res.text()
  return { res, text, envelope: JSON.parse(text) as BackupEnvelope }
}

/** 造一份备份：往源部署写好数据再导出，返回能直接拿去导入的信封 */
async function backupOf(env: any, password = PASSWORD): Promise<BackupEnvelope> {
  return (await exportTo(env, password)).envelope
}

/** KV 的完整快照，用来断言「没有写过任何键」 */
function snapshot(env: any) {
  return JSON.stringify([...env.data.store.entries()].sort())
}

/** 每个平台各写一条账号（备注统一是「<平台> 主号」），状态记成「今日已签」 */
async function seedEveryPlatform(env: any) {
  const today = bjDay()
  const label = (platform: string) => `${platform} 主号`
  await seedAccount(env, "trae", { id: "trae-1", label: label("trae"), createdAt: 1, lastOkDate: today })
  await seedAccount(env, "wb", {
    id: "wb-1",
    label: label("wb"),
    createdAt: 2,
    lastOkDate: today,
    streak: 3,
    total: 9,
  })
  await seedAccount(env, "qoder", { id: "qoder-1", label: label("qoder"), createdAt: 3, lastOkDate: today })
  await seedAccount(env, "moss", {
    id: "moss-1",
    label: label("moss"),
    createdAt: 4,
    lastOkDate: today,
    credits: 12.5,
  })
  await seedAccount(env, "v2ex", {
    id: "v2ex-1",
    label: label("v2ex"),
    createdAt: 5,
    cookie: "a=1",
    lastOk: true,
    lastDay: today,
  })
  await seedAccount(env, "atomgit", { id: "atomgit-1", label: label("atomgit"), createdAt: 6, lastOkDate: today })
  await seedAccount(env, "codearts", { id: "codearts-1", label: label("codearts"), createdAt: 7, lastOkDate: today })
  await seedAccount(env, "netease", { id: "netease-1", label: label("netease"), createdAt: 8, lastOkDate: today })
}

function listOn(env: any, platform: string): Promise<any> {
  return worker
    .fetch(new Request(`http://x/${platform}/api/list`, { headers: { "X-Admin-Token": "admin-token" } }), env, ctx)
    .then((r) => r.json())
}

/** 与 platforms.test.ts 同款：按 URL 路由返回预设响应，没命中的返回 404 */
function mockFetch(routes: (url: URL, init: any) => { status?: number; body: any } | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any, init: any = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url)
      const r = routes(url, init)
      if (!r) return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } })
      const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {})
      return new Response(body, { status: r.status ?? 200, headers: { "Content-Type": "application/json" } })
    })
  )
}

let logSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  // 派生耗时日志每个用例都会打，统一收起来，只在专门验证它的用例里读
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {})
})

afterEach(() => {
  logSpy.mockRestore()
  vi.unstubAllGlobals()
})

describe("备份信封", () => {
  it("往返一致，信封里不出现负载内容", async () => {
    const payload = samplePayload()
    const envelope = await sealBackup(PASSWORD, payload)

    const text = JSON.stringify(envelope)
    expect(text).not.toContain("tg-secret-token")
    expect(text).not.toContain("a.com")
    expect(envelope).toMatchObject({ format: "worker-tasks-backup", version: 1, warnings: [] })
    expect(envelope.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*\+08:00$/)
    expect(envelope.kdf).toMatchObject({ name: "PBKDF2", hash: "SHA-256", iterations: PBKDF2_ITERATIONS })

    expect(await openBackup(envelope, PASSWORD)).toEqual(payload)
  })

  it("文件原文（字符串）同样能导入", async () => {
    const text = JSON.stringify(await sealBackup(PASSWORD, samplePayload()))
    expect(await openBackup(text, PASSWORD)).toEqual(samplePayload())
  })

  it("口令不同或密文被改动，都按口令不正确处理", async () => {
    const envelope = await sealBackup(PASSWORD, samplePayload())
    await expect(openBackup(envelope, "wrong-password-xx")).rejects.toThrow(ERR_BAD_PASSWORD)

    const tampered = structuredClone(envelope)
    tampered.box.d = tampered.box.d.slice(0, -4) + "AAAA"
    await expect(openBackup(tampered, PASSWORD)).rejects.toThrow(ERR_BAD_PASSWORD)
  })

  it("不是备份文件", async () => {
    const notBackup = [
      null,
      42,
      {},
      { format: "something-else" },
      "not-json",
      // 像备份文件，但缺派生参数或密文
      { format: "worker-tasks-backup" },
      { format: "worker-tasks-backup", version: 1 },
      { format: "worker-tasks-backup", version: 1, kdf: {}, box: {} },
    ]
    for (const bad of notBackup) {
      await expect(openBackup(bad, PASSWORD)).rejects.toThrow(ERR_NOT_BACKUP)
    }
  })

  it("格式版本不支持", async () => {
    const envelope = await sealBackup(PASSWORD, samplePayload())
    await expect(openBackup({ ...envelope, version: 2 }, PASSWORD)).rejects.toThrow(ERR_VERSION)
    // 版本号不是数字，连备份文件都算不上
    await expect(openBackup({ ...envelope, version: "1" }, PASSWORD)).rejects.toThrow(ERR_NOT_BACKUP)
  })

  it("备份数据不完整：缺平台、多出平台、值不是数组、记录缺 id", async () => {
    const base = samplePayload()
    const accounts = (patch: Record<string, any>) => ({ ...base, accounts: { ...base.accounts, ...patch } })
    const cases: any[] = [
      accounts({ moss: undefined }),
      accounts({ v2ex: "not-a-list" }),
      accounts({ trae: [{ label: "没有 id" }] }),
      accounts({ trae: [{ id: "has:colon" }] }),
      accounts({ extra: [] }),
      { ...base, domains: "a.com" },
      { ...base, domains: [1] },
      { ...base, domains: [null] },
      { ...base, domains: [{ name: 1 }] },
      { ...base, domains: [{ name: "a.com", enabled: "no" }] },
      { ...base, domainState: [] },
      { ...base, notify: "x" },
    ]
    for (const bad of cases) {
      const envelope = await sealBackup(PASSWORD, bad)
      await expect(openBackup(envelope, PASSWORD)).rejects.toThrow(ERR_NOT_BACKUP)
    }
    // 域名既可以是字符串（早期备份），也可以是带启用状态的记录，两种混在一起也行
    const mixed = await openBackup(
      await sealBackup(PASSWORD, { ...base, domains: ["a.com", { name: "b.com", enabled: false }] }),
      PASSWORD
    )
    expect(mixed.domains).toEqual(["a.com", { name: "b.com", enabled: false }])
  })

  it("早期版本的备份（没有 atomgit 与 codearts）照样能导入：缺的平台按空账号补齐", async () => {
    const envelope = await sealBackup(PASSWORD, { ...samplePayload(), accounts: legacyAccounts() } as any)
    expect(await openBackup(envelope, PASSWORD)).toEqual({ ...samplePayload(), accounts: emptyAccounts() })

    // 备份里带着后加入平台的账号时原样读出，不受补齐逻辑影响
    const atomgitRecord = { id: "atomgit-1", label: "主号", createdAt: 1, accessToken: "at", refreshToken: "rt" }
    const codeartsRecord = { id: "codearts-1", label: "主号", createdAt: 2, cookie: "a=1" }
    const withLater = await sealBackup(PASSWORD, {
      ...samplePayload(),
      accounts: { ...emptyAccounts(), atomgit: [atomgitRecord], codearts: [codeartsRecord] },
    })
    const { accounts } = await openBackup(withLater, PASSWORD)
    expect(accounts.atomgit).toEqual([atomgitRecord])
    expect(accounts.codearts).toEqual([codeartsRecord])
  })

  it("口令长度：7 个字符被拒绝，8 个通过，含 emoji 的 8 个码点通过", async () => {
    await expect(sealBackup("1234567", samplePayload())).rejects.toThrow(ERR_PASSWORD_TOO_SHORT)
    await expect(openBackup("{}", "1234567")).rejects.toThrow(ERR_PASSWORD_TOO_SHORT)
    await expect(sealBackup("12345678", samplePayload())).resolves.toBeTruthy()

    const emoji = "😀😀😀😀😀😀😀😀"
    expect(emoji).toHaveLength(16) // UTF-16 码元
    expect([...emoji]).toHaveLength(8) // 码点
    const envelope = await sealBackup(emoji, samplePayload())
    expect(await openBackup(envelope, emoji)).toEqual(samplePayload())
  })

  it("按文件里记录的参数派生，而不是当前常量", async () => {
    const payload = samplePayload()
    const salt = randomBytes(16)
    const iterations = PBKDF2_ITERATIONS + 12345
    const key = await deriveKeyFromPassword(PASSWORD, salt, iterations)
    const envelope = {
      format: "worker-tasks-backup",
      version: 1,
      exportedAt: "x",
      kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: b64encode(salt) },
      box: JSON.parse(await sealRecord(b64encode(key), "backup/v1/data", payload)),
      warnings: [],
    }
    expect(await openBackup(envelope, PASSWORD)).toEqual(payload)

    // 迭代次数超出合理范围，按无效文件处理，不去真的算
    await expect(openBackup({ ...envelope, kdf: { ...envelope.kdf, iterations: 1e15 } }, PASSWORD)).rejects.toThrow(
      ERR_NOT_BACKUP
    )
  })

  it("耗时日志只有毫秒数，不带口令、密钥或备份内容", async () => {
    logSpy.mockClear()
    const payload = samplePayload()
    const envelope = await sealBackup(PASSWORD, payload)
    await openBackup(envelope, PASSWORD)

    const lines = logSpy.mock.calls.map((c) => c.join(" "))
    expect(lines).toHaveLength(2)
    for (const line of lines) {
      expect(line).toMatch(/^\[backup\] 口令派生耗时 \d+(\.\d+)?ms$/)
      expect(line).not.toContain(PASSWORD)
      expect(line).not.toContain("tg-secret-token")
      expect(line).not.toContain(envelope.kdf.salt)
      expect(line).not.toContain(envelope.box.d.slice(0, 16))
    }
  })
})

describe("导出", () => {
  it("全部平台的账号、通知配置、域名列表（含启用状态）与检测状态都进备份", async () => {
    const env: any = makeEnv()
    await seedAccount(env, "trae", { id: "trae-1", label: "主号", createdAt: 1, refreshToken: "rt-trae" })
    await seedAccount(env, "wb", { id: "wb-1", label: "备用", createdAt: 2, accessToken: "at-wb" })
    await seedAccount(env, "qoder", { id: "qoder-1", label: "国内", createdAt: 3, refreshToken: "rt-qoder" })
    await seedAccount(env, "moss", {
      id: "moss-1",
      label: "MoSS",
      createdAt: 4,
      accessToken: "at-moss",
      refreshToken: "rt-moss",
    })
    await seedAccount(env, "v2ex", { id: "v2ex-1", label: "v2ex", createdAt: 5, cookie: "a=1" })
    await seedAccount(env, "atomgit", {
      id: "atomgit-1",
      label: "AtomGit",
      createdAt: 6,
      accessToken: "at-atomgit",
      refreshToken: "rt-atomgit",
    })
    await seedAccount(env, "codearts", { id: "codearts-1", label: "CodeArts", createdAt: 7, cookie: "a=1" })
    await seedAccount(env, "netease", { id: "netease-1", label: "网易云音乐", createdAt: 8, cookie: "a=1" })
    const notify = { telegram: { enabled: true, token: "tg-token", chatId: "1" } }
    await saveNotifyConfig(env, notify)
    await saveDomainNames(env, ["a.com", "b.com"])
    await setDomainEnabled(env, "b.com", false)
    const domainState = { "a.com": { name: "a.com", available: true } }
    await saveDomainState(env, domainState as any)

    const { envelope } = await exportTo(env)
    const payload = await openBackup(envelope, PASSWORD)

    for (const platform of PLATFORMS) {
      expect(payload.accounts[platform].map((a) => a.id), platform).toEqual([`${platform}-1`])
    }
    expect(payload.accounts.trae[0]).toMatchObject({ label: "主号", refreshToken: "rt-trae" })
    expect(payload.accounts.moss[0]).toMatchObject({ accessToken: "at-moss", refreshToken: "rt-moss" })
    expect(payload.accounts.v2ex[0]).toMatchObject({ cookie: "a=1" })
    expect(payload.accounts.atomgit[0]).toMatchObject({ accessToken: "at-atomgit", refreshToken: "rt-atomgit" })
    expect(payload.notify).toEqual(notify)
    // 停用的域名也在备份里，带着它的启用状态
    expect(payload.domains).toEqual([
      { name: "a.com", enabled: true },
      { name: "b.com", enabled: false },
    ])
    expect(payload.domainState).toEqual(domainState)
    expect(envelope.warnings).toEqual([])
  })

  it("响应头：按附件下载、文件名带北京时间、不缓存", async () => {
    const { res } = await exportTo(makeEnv())
    expect(res.status).toBe(200)
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8")
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    expect(res.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="tasks-backup-\d{8}-\d{4}\.json"$/
    )
  })

  it("某个平台没有账号时该平台为空数组，没配置过的部分也是确定的形态", async () => {
    const env: any = makeEnv()
    await seedAccount(env, "v2ex", { id: "v2ex-1", label: "v2ex", createdAt: 1, cookie: "a=1" })

    const { res, envelope } = await exportTo(env)
    expect(res.status).toBe(200)
    const payload = await openBackup(envelope, PASSWORD)
    expect(payload.accounts.v2ex).toHaveLength(1)
    for (const platform of ["trae", "wb", "qoder", "moss", "atomgit"] as const) {
      expect(payload.accounts[platform], platform).toEqual([])
    }
    expect(payload.notify).toEqual({})
    expect(payload.domains).toEqual([])
    expect(payload.domainState).toEqual({})
  })

  it("KV 里的域名列表还是早期的字符串时，导出的每条域名也带着明确的启用状态", async () => {
    const env: any = makeEnv()
    await env.data.put("domains", "a.com;b.com")

    const payload = await openBackup((await exportTo(env)).envelope, PASSWORD)
    expect(payload.domains).toEqual([
      { name: "a.com", enabled: true },
      { name: "b.com", enabled: true },
    ])
  })

  it("索引里指向坏密文的条目被跳过，并在 warnings 里说明", async () => {
    const env: any = makeEnv()
    await seedAccount(env, "qoder", { id: "qoder-1", label: "好号", createdAt: 1, refreshToken: "rt" })
    const store = vaultFor(env, "qoder")
    await store.saveIndex([...(await store.list()), { id: "qoder-bad", label: "坏号", createdAt: 2 }])
    await env.data.put("qoder:acct:qoder-bad", "not-a-valid-record")

    const { res, envelope } = await exportTo(env)
    expect(res.status).toBe(200)
    const payload = await openBackup(envelope, PASSWORD)
    expect(payload.accounts.qoder.map((a) => a.id)).toEqual(["qoder-1"])
    expect(envelope.warnings).toEqual(["Qoder：1 条记录无法解密，已跳过"])
  })

  it("扫码会话不入备份；响应里没有明文凭据、口令与主密钥；导出不写 KV", async () => {
    const master = b64encode(randomBytes(32))
    const env: any = makeEnv(master)
    await seedAccount(env, "trae", {
      id: "trae-1",
      label: "主号",
      createdAt: 1,
      refreshToken: "rt-trae-secret-value",
      accessToken: "at-trae-secret-value",
      privateKeyPem: "-----BEGIN PRIVATE KEY-----trae-device-key",
    })
    await seedAccount(env, "v2ex", { id: "v2ex-1", label: "v2ex", createdAt: 2, cookie: "v2ex-secret-cookie-value" })
    await saveNotifyConfig(env, {
      telegram: { enabled: true, token: "tg-secret-token-value", chatId: "1" },
      qq: { enabled: true, appId: "app", secret: "qq-secret-value", openid: "oid" },
    })
    // 未过期的扫码登录会话
    await env.data.put("trae:login:x", "trae-login-session-body")
    await env.data.put("trae:login:latest", "x")
    await env.data.put("wb:login:y", "wb-login-session-body")
    await env.data.put("qoder:login:z", "qoder-login-session-body")
    const keysBefore = [...env.data.store.keys()].sort()

    const { text, envelope } = await exportTo(env)
    const payload = await openBackup(envelope, PASSWORD)

    const secrets = [
      "rt-trae-secret-value",
      "at-trae-secret-value",
      "trae-device-key",
      "v2ex-secret-cookie-value",
      "tg-secret-token-value",
      "qq-secret-value",
      master,
      env.ADMIN_TOKEN,
      env.CRON_SECRET,
      PASSWORD,
    ]
    for (const secret of secrets) expect(text, secret.slice(0, 12)).not.toContain(secret)

    // 解开之后也只有数据本身：会话内容不在负载里
    const opened = JSON.stringify(payload)
    expect(opened).not.toContain("login-session-body")
    expect(Object.keys(payload).sort()).toEqual(["accounts", "domainState", "domains", "notify"])
    // 导出只读不写
    expect([...env.data.store.keys()].sort()).toEqual(keysBefore)
  })

  it("未配置主密钥时导出失败", async () => {
    await expect(exportBackup(makeEnv(""), PASSWORD)).rejects.toThrow("缺少 MASTER_KEY")
  })
})

describe("导入", () => {
  it("校验不过时不写入任何数据", async () => {
    const env: any = makeEnv()
    const good = await backupOf(makeEnv())
    const before = snapshot(env)
    const broken = (accounts: Record<string, any>) =>
      sealBackup(PASSWORD, { accounts: { ...emptyAccounts(), ...accounts }, domains: [], domainState: {} } as any)
    const cases: [string, unknown, string, string][] = [
      ["口令错误", good, "wrong-password-xx", ERR_BAD_PASSWORD],
      ["不是备份文件", { hello: 1 }, PASSWORD, ERR_NOT_BACKUP],
      ["版本过高", { ...good, version: 2 }, PASSWORD, ERR_VERSION],
      [
        "密文被改动",
        { ...good, box: { ...good.box, d: good.box.d.slice(0, -4) + "AAAA" } },
        PASSWORD,
        ERR_BAD_PASSWORD,
      ],
      ["缺少某个平台", await broken({ moss: undefined }), PASSWORD, ERR_NOT_BACKUP],
      ["记录缺 id", await broken({ trae: [{ label: "没有 id" }] }), PASSWORD, ERR_NOT_BACKUP],
    ]
    for (const [name, input, password, message] of cases) {
      await expect(importBackup(env, input, password), name).rejects.toThrow(message)
      expect(snapshot(env), name).toBe(before)
    }

    await expect(importBackup(env, good, PASSWORD, "wipe")).rejects.toThrow("导入模式必须是 merge 或 replace")
    await expect(importBackup(makeEnv(""), good, PASSWORD)).rejects.toThrow("缺少 MASTER_KEY")
    expect(snapshot(env)).toBe(before)
  })

  it("合并导入到没有账号的部署：全部平台的列表与源部署一致，期间不请求任何平台", async () => {
    const source: any = makeEnv()
    await seedEveryPlatform(source)
    const target: any = makeEnv()
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(fetchMock).not.toHaveBeenCalled()
    expect(summary.mode).toBe("merge")
    for (const platform of PLATFORMS) {
      expect(summary.accounts[platform], platform).toEqual({ added: 1, skipped: 0, removed: 0 })
      const [fromTarget, fromSource] = await Promise.all([listOn(target, platform), listOn(source, platform)])
      expect(fromTarget, platform).toEqual(fromSource)
      expect(fromTarget.accounts[0].label, platform).toBe(`${platform} 主号`)
      // 「今日已签」的状态随备份带过来了。WorkBuddy 的列表没有 signedToday 字段，看 lastOkDate
      if (platform === "wb") expect(fromTarget.accounts[0].lastOkDate, platform).toBe(bjDay())
      else expect(fromTarget.accounts[0].signedToday, platform).toBe(true)
    }
  })

  it("AtomGit、CodeArts 与网易云音乐加入之前导出的备份：导入照常成功，其余平台的账号照常写入，这些平台为空", async () => {
    const legacy = await sealBackup(PASSWORD, {
      accounts: { ...legacyAccounts(), v2ex: [{ id: "v-1", label: "旧备份里的", createdAt: 1, cookie: "a=1" }] },
      notify: {},
      domains: ["old.com"],
      domainState: {},
    } as any)
    const target: any = makeEnv()

    const summary = await importBackup(target, legacy, PASSWORD)

    expect(summary.accounts.v2ex).toEqual({ added: 1, skipped: 0, removed: 0 })
    expect(summary.accounts.atomgit).toEqual({ added: 0, skipped: 0, removed: 0 })
    expect(summary.accounts.codearts).toEqual({ added: 0, skipped: 0, removed: 0 })
    expect(summary.accounts.netease).toEqual({ added: 0, skipped: 0, removed: 0 })
    expect(await vaultFor(target, "v2ex").get("v-1")).toMatchObject({ label: "旧备份里的" })
    for (const platform of ["atomgit", "codearts", "netease"] as const) expect(await vaultFor(target, platform).list()).toEqual([])
    // 早期备份里不带启用状态的域名也照常带入
    expect(await getDomainRecords(target)).toEqual([{ name: "old.com", enabled: true }])
  })

  it("合并导入：已存在的账号被跳过，当前记录逐字节不变", async () => {
    const source: any = makeEnv()
    await seedAccount(source, "trae", { id: "trae-1", label: "备份里的名字", createdAt: 1, refreshToken: "rt-backup" })
    const target: any = makeEnv()
    await seedAccount(target, "trae", { id: "trae-1", label: "现在的名字", createdAt: 1, refreshToken: "rt-current" })
    await seedAccount(target, "trae", { id: "trae-2", label: "备份里没有的", createdAt: 2, refreshToken: "rt-only-here" })
    const rawBefore = target.data.store.get("trae:acct:trae-1")

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(summary.accounts.trae).toEqual({ added: 0, skipped: 1, removed: 0 })
    expect(target.data.store.get("trae:acct:trae-1")).toBe(rawBefore)
    expect(await vaultFor(target, "trae").get("trae-1")).toMatchObject({ label: "现在的名字" })
    expect(await vaultFor(target, "trae").get("trae-2")).toMatchObject({ label: "备份里没有的" })
    expect((await vaultFor(target, "trae").list()).map((m) => m.label)).toEqual(["现在的名字", "备份里没有的"])
  })

  it("合并导入：记录在而索引里漏了的账号，索引会被补上", async () => {
    const source: any = makeEnv()
    await seedAccount(source, "trae", { id: "trae-1", label: "备份里的名字", createdAt: 1, refreshToken: "rt" })
    const target: any = makeEnv()
    await vaultFor(target, "trae").put({ id: "trae-1", label: "现在的名字", createdAt: 1, refreshToken: "rt" })
    await vaultFor(target, "trae").saveIndex([])

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(summary.accounts.trae).toEqual({ added: 0, skipped: 1, removed: 0 })
    expect((await vaultFor(target, "trae").list()).map((m) => m.label)).toEqual(["现在的名字"])
  })

  it("同一份备份合并导入两次，第二次不改变任何数据；KV 里没有备份口令", async () => {
    const source: any = makeEnv()
    await seedEveryPlatform(source)
    await saveDomainNames(source, ["b.com"])
    await saveNotifyConfig(source, { telegram: { enabled: true, token: "tg", chatId: "1" } })
    const envelope = await backupOf(source)
    const target: any = makeEnv()

    await importBackup(target, envelope, PASSWORD)
    const afterFirst = snapshot(target)
    await importBackup(target, envelope, PASSWORD)

    expect(snapshot(target)).toBe(afterFirst)
    for (const value of target.data.store.values()) expect(value).not.toContain(PASSWORD)
  })

  it("合并导入：域名列表取并集，检测结果跟着域名带入", async () => {
    const status = (name: string, extra: Record<string, any> = {}) => ({ name, available: false, ...extra })
    const source: any = makeEnv()
    await saveDomainNames(source, ["b.com", "c.com"])
    await saveDomainState(source, { "b.com": status("b.com", { available: true }), "c.com": status("c.com") } as any)
    const target: any = makeEnv()
    await saveDomainNames(target, ["a.com", "b.com"])
    await saveDomainState(
      target,
      { "a.com": status("a.com"), "b.com": status("b.com", { error: "当前的结果" }) } as any
    )

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(summary.domains).toEqual({ imported: 2, added: 1, replaced: false })
    expect(await getDomainNames(target)).toEqual(["a.com", "b.com", "c.com"])
    expect(await getDomainState(target)).toEqual({
      // 当前独有的域名保留自己的检测结果
      "a.com": status("a.com"),
      // 备份里有的域名按备份写入
      "b.com": status("b.com", { available: true }),
      "c.com": status("c.com"),
    })
  })

  it("合并导入：当前保存过通知配置就保持不变", async () => {
    const source: any = makeEnv()
    await saveNotifyConfig(source, { telegram: { enabled: true, token: "from-backup", chatId: "1" } })
    const target: any = makeEnv()
    await saveNotifyConfig(target, { telegram: { enabled: true, token: "current", chatId: "2" } })
    const rawBefore = target.data.store.get("notify:config")

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(summary.notify).toBe("kept")
    expect(target.data.store.get("notify:config")).toBe(rawBefore)
    expect(await hasSavedNotifyConfig(target)).toBe(true)
  })

  it("合并导入：当前没保存过通知配置时，导入备份里的", async () => {
    const source: any = makeEnv()
    await saveNotifyConfig(source, { telegram: { enabled: true, token: "from-backup", chatId: "1" } })
    const target: any = makeEnv()

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(summary.notify).toBe("imported")
    expect(await loadNotifyConfig(target)).toEqual({ telegram: { enabled: true, token: "from-backup", chatId: "1" } })
  })

  it("备份里的通知配置是空的：两种模式都不动当前配置", async () => {
    const source: any = makeEnv() // 没有配置过通知，导出的 notify 是空对象
    const target: any = makeEnv()
    await saveNotifyConfig(target, { telegram: { enabled: true, token: "current", chatId: "2" } })
    const rawBefore = target.data.store.get("notify:config")
    const envelope = await backupOf(source)

    expect((await importBackup(target, envelope, PASSWORD)).notify).toBe("none")
    expect((await importBackup(target, envelope, PASSWORD, "replace")).notify).toBe("none")
    expect(target.data.store.get("notify:config")).toBe(rawBefore)
  })

  it("覆盖导入：回到备份时刻——之后新增的账号被移除、改过的恢复原样、孤儿记录也清掉", async () => {
    const env: any = makeEnv()
    await seedAccount(env, "wb", { id: "wb-1", label: "备份时的名字", createdAt: 1, refreshToken: "rt" })
    await seedAccount(env, "wb", { id: "wb-2", label: "二号", createdAt: 2, refreshToken: "rt" })
    const envelope = await backupOf(env)

    // 备份之后的改动：改了名、加了一个账号，还留下一条不在索引里的记录
    await vaultFor(env, "wb").rename("wb-1", "改过的名字")
    await seedAccount(env, "wb", { id: "wb-new", label: "备份之后加的", createdAt: 3, refreshToken: "rt" })
    await env.data.put("wb:acct:wb-orphan", "orphan-record")

    const summary = await importBackup(env, envelope, PASSWORD, "replace")

    expect(summary.accounts.wb).toEqual({ added: 2, skipped: 0, removed: 2 })
    const store = vaultFor(env, "wb")
    expect(await store.get("wb-1")).toMatchObject({ label: "备份时的名字" })
    expect(await store.get("wb-2")).toMatchObject({ label: "二号" })
    expect(await store.get("wb-new")).toBeNull()
    expect(env.data.store.has("wb:acct:wb-orphan")).toBe(false)
    expect((await store.list()).map((m) => m.id)).toEqual(["wb-1", "wb-2"])
  })

  it("覆盖导入会翻页枚举账号记录，超过一页也删得干净", async () => {
    const env: any = makeEnv(undefined, { data: fakeKV(2) }) // 每页只给 2 个键
    await seedAccount(env, "qoder", { id: "q-keep", label: "留下的", createdAt: 1, refreshToken: "rt" })
    const envelope = await backupOf(env)
    for (let i = 0; i < 4; i++) {
      await seedAccount(env, "qoder", { id: `q-${i}`, label: `备份之后加的 ${i}`, createdAt: 2 + i, refreshToken: "rt" })
    }

    const summary = await importBackup(env, envelope, PASSWORD, "replace")

    // 5 条记录跨 3 页，一页都没漏
    expect(summary.accounts.qoder).toEqual({ added: 1, skipped: 0, removed: 4 })
    expect((await vaultFor(env, "qoder").list()).map((m) => m.id)).toEqual(["q-keep"])
    for (let i = 0; i < 4; i++) expect(env.data.store.has(`qoder:acct:q-${i}`)).toBe(false)
  })

  it("覆盖导入：通知配置、域名列表与检测结果替换为备份内容，扫码会话不受影响", async () => {
    const source: any = makeEnv()
    await saveNotifyConfig(source, { telegram: { enabled: true, token: "from-backup", chatId: "1" } })
    await saveDomainNames(source, ["backup.com"])
    await saveDomainState(source, { "backup.com": { name: "backup.com", available: true } } as any)

    const target: any = makeEnv()
    await saveNotifyConfig(target, { bark: { enabled: true, token: "current" } })
    await saveDomainNames(target, ["current.com", "backup.com"])
    await saveDomainState(
      target,
      {
        "current.com": { name: "current.com", available: false },
        "backup.com": { name: "backup.com", available: false, error: "旧结果" },
      } as any
    )
    await target.data.put("trae:login:abc", "trae-session")
    await target.data.put("wb:login:def", "1")
    await target.data.put("qoder:login:ghi", "qoder-session")

    const summary = await importBackup(target, await backupOf(source), PASSWORD, "replace")

    expect(summary.notify).toBe("replaced")
    expect(summary.domains).toEqual({ imported: 1, added: 0, replaced: true })
    expect(await loadNotifyConfig(target)).toEqual({ telegram: { enabled: true, token: "from-backup", chatId: "1" } })
    expect(await getDomainNames(target)).toEqual(["backup.com"])
    expect(await getDomainState(target)).toEqual({ "backup.com": { name: "backup.com", available: true } })
    expect(target.data.store.get("trae:login:abc")).toBe("trae-session")
    expect(target.data.store.get("wb:login:def")).toBe("1")
    expect(target.data.store.get("qoder:login:ghi")).toBe("qoder-session")
  })

  it("两端主密钥不同也能导入：记录重新加密、列表不回令牌、平台模块能接着签到", async () => {
    const source: any = makeEnv()
    await seedAccount(source, "trae", { id: "trae-1", label: "主号", createdAt: 1, accessToken: "fake-token", lastState: "new" })
    await seedAccount(source, "wb", { id: "wb-1", label: "主号", createdAt: 1, refreshToken: "rt1", lastState: "new" })
    const target: any = makeEnv() // 另一把 MASTER_KEY
    expect(target.MASTER_KEY).not.toBe(source.MASTER_KEY)

    await importBackup(target, await backupOf(source), PASSWORD)

    // KV 里是密文，列表接口不回令牌
    expect(target.data.store.get("trae:acct:trae-1")).not.toContain("fake-token")
    expect(target.data.store.get("wb:acct:wb-1")).not.toContain("rt1")
    expect(JSON.stringify(await listOn(target, "trae"))).not.toContain("fake-token")
    expect(JSON.stringify(await listOn(target, "wb"))).not.toContain("rt1")
    expect(await vaultFor(target, "trae").get("trae-1")).toMatchObject({ label: "主号", accessToken: "fake-token" })

    // 导入的令牌能被平台模块直接拿来用
    mockFetch((url) => {
      if (url.pathname.includes("checkin_credits/claim")) return { body: { code: 0, data: { points: 50 } } }
      if (url.pathname.includes("checkin_credits/status")) return { body: { checked_in: true, credits: 120 } }
      if (url.pathname.includes("entitlement_list")) {
        return { body: { data: { usage_summary: { total_amount: 200, consumed_amount: 50 } } } }
      }
      if (url.pathname.includes("token/refresh")) {
        return { body: { code: 0, data: { accessToken: "at2", refreshToken: "rt2", expiresIn: 3600 } } }
      }
      if (url.pathname.includes("daily-checkin")) return { body: { code: 0, data: { credit: 100 } } }
      if (url.pathname.includes("checkin-activity-status")) return { body: { code: 0, data: { streak: 3, total: 300 } } }
      return null
    })
    const run = (platform: string) =>
      worker
        .fetch(
          new Request(`http://x/${platform}/api/run?force=1`, {
            method: "POST",
            headers: { "X-Admin-Token": "admin-token", "Content-Type": "application/json" },
            body: "{}",
          }),
          target,
          ctx
        )
        .then((r) => r.json() as Promise<any>)

    expect((await run("trae")).results[0]).toMatchObject({ state: "checked", msg: "+50 积分" })
    expect((await run("wb")).results[0]).toMatchObject({ state: "checked" })
    expect(await vaultFor(target, "wb").get("wb-1")).toMatchObject({ refreshToken: "rt2" })
  })

  it("导入摘要：合并模式报新增与跳过，覆盖模式报写入与移除", async () => {
    const source: any = makeEnv()
    await seedAccount(source, "trae", { id: "trae-1", label: "备份里的", createdAt: 1, refreshToken: "rt" })
    await saveDomainNames(source, ["b.com"])
    const envelope = await backupOf(source)
    const none = { added: 0, skipped: 0, removed: 0 }
    const one = { added: 1, skipped: 0, removed: 0 }

    const fresh: any = makeEnv()
    expect(await importBackup(fresh, envelope, PASSWORD)).toEqual({
      ok: true,
      mode: "merge",
      accounts: { trae: one, wb: none, qoder: none, moss: none, v2ex: none, atomgit: none, codearts: none, netease: none },
      notify: "none",
      domains: { imported: 1, added: 1, replaced: false },
    })

    const occupied: any = makeEnv()
    await seedAccount(occupied, "trae", { id: "trae-1", label: "已有的", createdAt: 1, refreshToken: "rt" })
    await saveDomainNames(occupied, ["b.com"])
    const merged = await importBackup(occupied, envelope, PASSWORD)
    expect(merged.accounts.trae).toEqual({ added: 0, skipped: 1, removed: 0 })
    expect(merged.notify).toBe("none")

    expect(await importBackup(occupied, envelope, PASSWORD, "replace")).toEqual({
      ok: true,
      mode: "replace",
      accounts: { trae: one, wb: none, qoder: none, moss: none, v2ex: none, atomgit: none, codearts: none, netease: none },
      notify: "none",
      domains: { imported: 1, added: 0, replaced: true },
    })
  })
})

describe("启用状态随备份导出与导入", () => {
  /** 平台列表接口里的 id → enabled */
  const enabledOf = async (env: any, platform: string) => {
    const list = await listOn(env, platform)
    return Object.fromEntries(list.accounts.map((a: any) => [a.id, a.enabled]))
  }

  it("导出再导入：含停用账号的备份覆盖导入到新的部署后，停用状态保持", async () => {
    const source: any = makeEnv()
    await seedAccount(source, "moss", { id: "m-1", label: "停用的", createdAt: 1, accessToken: "at", enabled: false, totalSigned: 4 })
    await seedAccount(source, "moss", { id: "m-2", label: "启用中的", createdAt: 2, accessToken: "at" })
    await seedAccount(source, "v2ex", { id: "v-1", label: "停用的", createdAt: 3, cookie: "a=1", enabled: false })

    // 备份文件里带着启用状态
    const payload = await openBackup(await backupOf(source), PASSWORD)
    expect(payload.accounts.moss.map((a) => [a.id, a.enabled])).toEqual([
      ["m-1", false],
      ["m-2", undefined],
    ])

    // 另一个部署、另一把主密钥
    const target: any = makeEnv(b64encode(randomBytes(32)))
    expect(await importBackup(target, await backupOf(source), PASSWORD, "replace")).toMatchObject({ ok: true, mode: "replace" })
    expect(await enabledOf(target, "moss")).toEqual({ "m-1": false, "m-2": true })
    expect(await enabledOf(target, "v2ex")).toEqual({ "v-1": false })
    // 其余数据原样带过来
    expect(await vaultFor(target, "moss").get("m-1")).toMatchObject({ label: "停用的", totalSigned: 4, enabled: false })
  })

  it("启用状态出现之前的备份（记录里没有 enabled）：导入后按启用处理", async () => {
    const legacy = {
      accounts: { ...emptyAccounts(), moss: [{ id: "m-1", label: "旧备份里的", createdAt: 1, accessToken: "at" }] },
      notify: {},
      domains: [],
      domainState: {},
    }
    const target: any = makeEnv()

    await importBackup(target, await sealBackup(PASSWORD, legacy as BackupPayload), PASSWORD)
    expect(await enabledOf(target, "moss")).toEqual({ "m-1": true })
    // 记录本身没有被改写出 enabled 字段
    expect(await vaultFor(target, "moss").get("m-1")).not.toHaveProperty("enabled")
  })

  it("合并导入不改动目标部署上已有账号的启用状态；备份里新带进来的账号带着备份里的状态", async () => {
    const source: any = makeEnv()
    await seedAccount(source, "moss", { id: "m-1", label: "备份里的", createdAt: 1, accessToken: "at" })
    await seedAccount(source, "moss", { id: "m-2", label: "备份里停用的", createdAt: 2, accessToken: "at", enabled: false })
    const target: any = makeEnv()
    // 目标上 m-1 是停用的（和备份里相反），备份不能把它改回启用
    await seedAccount(target, "moss", { id: "m-1", label: "现在的", createdAt: 1, accessToken: "at", enabled: false })
    await seedAccount(target, "moss", { id: "m-3", label: "备份里没有的", createdAt: 3, accessToken: "at" })
    const rawBefore = target.data.store.get("moss:acct:m-1")

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(summary.accounts.moss).toEqual({ added: 1, skipped: 1, removed: 0 })
    expect(target.data.store.get("moss:acct:m-1")).toBe(rawBefore)
    expect(await enabledOf(target, "moss")).toEqual({ "m-1": false, "m-2": false, "m-3": true })
  })
})

describe("域名的启用状态随备份导出与导入", () => {
  /** 目标部署上每个域名的启用状态 */
  const enabledOn = async (env: any) => Object.fromEntries((await getDomainRecords(env)).map((r) => [r.name, r.enabled !== false]))

  it("导出再以覆盖模式导入到新的部署：停用的仍是停用，其余仍是启用", async () => {
    const source: any = makeEnv()
    await saveDomainNames(source, ["a.com", "b.com", "c.com"])
    await setDomainEnabled(source, "b.com", false)
    const target: any = makeEnv()

    const summary = await importBackup(target, await backupOf(source), PASSWORD, "replace")

    expect(summary.domains).toEqual({ imported: 3, added: 0, replaced: true })
    expect(await enabledOn(target)).toEqual({ "a.com": true, "b.com": false, "c.com": true })
  })

  it("早期版本的备份（域名是不带启用状态的字符串数组）：导入后全部按启用处理", async () => {
    const target: any = makeEnv()
    await importBackup(target, await sealBackup(PASSWORD, samplePayload()), PASSWORD, "replace")
    expect(await enabledOn(target)).toEqual({ "a.com": true })
  })

  it("合并导入：已有域名保持当前的启用状态，新带入的取备份里的状态", async () => {
    const source: any = makeEnv()
    await saveDomainNames(source, ["a.com", "b.com", "new.com", "off.com"])
    await setDomainEnabled(source, "a.com", false) // 备份里停用，但目标上是启用的
    await setDomainEnabled(source, "off.com", false) // 目标上没有的域名，带着停用状态带入
    const target: any = makeEnv()
    await saveDomainNames(target, ["a.com", "b.com", "keep.com"])
    await setDomainEnabled(target, "b.com", false) // 目标上停用，备份里是启用的

    const summary = await importBackup(target, await backupOf(source), PASSWORD)

    expect(summary.domains).toEqual({ imported: 4, added: 2, replaced: false })
    expect(await getDomainNames(target)).toEqual(["a.com", "b.com", "keep.com", "new.com", "off.com"])
    expect(await enabledOn(target)).toEqual({ "a.com": true, "b.com": false, "keep.com": true, "new.com": true, "off.com": false })
  })
})

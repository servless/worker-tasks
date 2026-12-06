import { describe, expect, it } from "vitest"
import { b64encode, randomBytes } from "./core/crypto"
import { PLATFORMS, findByUserId, isDisabled, overlayAccount, vaultFor, withLabel } from "./vault"

const MASTER = b64encode(randomBytes(32))

function fakeKV() {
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
      return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }
    },
  }
}

function envWith(kv: any, master = MASTER) {
  return { data: kv, MASTER_KEY: master }
}

describe("vault", () => {
  it("写入 KV 的内容不是明文", async () => {
    const kv = fakeKV()
    const v = vaultFor(envWith(kv), "trae")
    await v.put({ id: "a1", label: "主号", createdAt: 1, refreshToken: "rt-secret" })

    const raw = kv.store.get("trae:acct:a1")!
    expect(raw).toBeTruthy()
    expect(raw).not.toContain("rt-secret")
    expect(raw).not.toContain("主号")
  })

  it("保存后能按 id 读出", async () => {
    const kv = fakeKV()
    const v = vaultFor(envWith(kv), "trae")
    await v.put({ id: "a1", label: "主号", createdAt: 1, refreshToken: "rt" })

    const got = await v.get("a1")
    expect(got?.label).toBe("主号")
    expect(got?.refreshToken).toBe("rt")
  })

  it("索引随新增与删除同步", async () => {
    const kv = fakeKV()
    const v = vaultFor(envWith(kv), "wb")
    await v.put({ id: "a1", label: "一号", createdAt: 1 })
    await v.saveIndex([{ id: "a1", label: "一号", createdAt: 1 }])
    await v.put({ id: "a2", label: "二号", createdAt: 2 })
    await v.saveIndex([
      { id: "a1", label: "一号", createdAt: 1 },
      { id: "a2", label: "二号", createdAt: 2 },
    ])

    expect((await v.list()).map((x) => x.id)).toEqual(["a1", "a2"])
    await v.remove("a1")
    expect((await v.list()).map((x) => x.id)).toEqual(["a2"])
    expect(await v.get("a1")).toBeNull()
  })

  it("改名同时更新记录与索引", async () => {
    const kv = fakeKV()
    const v = vaultFor(envWith(kv), "qoder")
    await v.put({ id: "a1", label: "旧名", createdAt: 1 })
    await v.saveIndex([{ id: "a1", label: "旧名", createdAt: 1 }])

    await v.rename("a1", "新名")
    expect((await v.get("a1"))?.label).toBe("新名")
    expect((await v.list())[0].label).toBe("新名")
  })

  it("索引指向不存在的记录时不报错", async () => {
    const kv = fakeKV()
    const v = vaultFor(envWith(kv), "trae")
    await v.saveIndex([{ id: "ghost", label: "幽灵", createdAt: 1 }])
    expect((await v.list()).length).toBe(1)
    expect(await v.get("ghost")).toBeNull()
  })

  it("主密钥缺失或长度错误时报错", async () => {
    const kv = fakeKV()
    await expect(vaultFor(envWith(kv, ""), "trae").put({ id: "a", label: "x", createdAt: 1 })).rejects.toThrow(
      "缺少 MASTER_KEY"
    )
    await expect(
      vaultFor(envWith(kv, b64encode(randomBytes(8))), "trae").put({ id: "a", label: "x", createdAt: 1 })
    ).rejects.toThrow("32 字节")
  })

  it("密文损坏时按无记录处理", async () => {
    const kv = fakeKV()
    kv.store.set("trae:acct:bad", "not-a-valid-record")
    const v = vaultFor(envWith(kv), "trae")
    expect(await v.get("bad")).toBeNull()
  })

  it("moss 平台落在 moss: 前缀下，与其它平台互相读不到", async () => {
    const kv = fakeKV()
    const env = envWith(kv)
    const moss = vaultFor(env, "moss")
    await moss.put({ id: "m1", label: "主号", createdAt: 1, accessToken: "at-secret", refreshToken: "rt-secret" })
    await vaultFor(env, "trae").put({ id: "t1", label: "备用", createdAt: 1 })

    const raw = kv.store.get("moss:acct:m1")!
    expect(raw).toBeTruthy()
    expect(raw).not.toContain("at-secret")
    expect(raw).not.toContain("rt-secret")
    expect([...kv.store.keys()].sort()).toEqual(["moss:acct:m1", "trae:acct:t1"])

    expect(await moss.get("t1")).toBeNull()
    expect(await vaultFor(env, "trae").get("m1")).toBeNull()
    expect((await moss.get("m1"))?.label).toBe("主号")
  })

  it("atomgit 平台落在 atomgit: 前缀下，与其它平台互相读不到", async () => {
    const kv = fakeKV()
    const env = envWith(kv)
    const atomgit = vaultFor(env, "atomgit")
    await atomgit.put({ id: "a1", label: "主号", createdAt: 1, accessToken: "at-secret", refreshToken: "rt-secret" })
    await vaultFor(env, "moss").put({ id: "m1", label: "备用", createdAt: 1 })

    const raw = kv.store.get("atomgit:acct:a1")!
    expect(raw).toBeTruthy()
    expect(raw).not.toContain("at-secret")
    expect(raw).not.toContain("rt-secret")
    expect([...kv.store.keys()].sort()).toEqual(["atomgit:acct:a1", "moss:acct:m1"])

    expect(await atomgit.get("m1")).toBeNull()
    expect(await vaultFor(env, "moss").get("a1")).toBeNull()
    expect((await atomgit.get("a1"))?.label).toBe("主号")
    // 备份模块按这张表遍历账号，AtomGit 必须在里面
    expect(PLATFORMS).toContain("atomgit")
  })

  it("codearts 平台落在 codearts: 前缀下，与其它平台互相读不到", async () => {
    const kv = fakeKV()
    const env = envWith(kv)
    const codearts = vaultFor(env, "codearts")
    await codearts.put({ id: "c1", label: "主号", createdAt: 1, cookie: "SessionID=sid-secret", cftk: "cftk-secret" })
    await vaultFor(env, "moss").put({ id: "m1", label: "备用", createdAt: 1 })

    const raw = kv.store.get("codearts:acct:c1")!
    expect(raw).toBeTruthy()
    expect(raw).not.toContain("sid-secret")
    expect(raw).not.toContain("cftk-secret")
    expect([...kv.store.keys()].sort()).toEqual(["codearts:acct:c1", "moss:acct:m1"])

    expect(await codearts.get("m1")).toBeNull()
    expect(await vaultFor(env, "moss").get("c1")).toBeNull()
    expect((await codearts.get("c1"))?.label).toBe("主号")
    // 备份模块按这张表遍历账号，CodeArts 必须在里面
    expect(PLATFORMS).toContain("codearts")
  })
})

describe("账号的启用状态", () => {
  it("六个平台：切换后读出为停用、KV 里仍是密文、令牌与索引不变，再切回启用后恢复", async () => {
    for (const platform of PLATFORMS) {
      const kv = fakeKV()
      const v = vaultFor(envWith(kv), platform)
      const index = [{ id: "a1", label: "主号", createdAt: 1 }]
      await v.put({
        id: "a1",
        label: "主号",
        createdAt: 1,
        accessToken: "at-secret",
        refreshToken: "rt-secret",
        totalSigned: 7,
      })
      await v.saveIndex(index)
      const before = kv.store.get(`${platform}:acct:a1`)!

      await v.setEnabled("a1", false)
      const off = await v.get("a1")
      expect(isDisabled(off), platform).toBe(true)
      // 只改了启用状态：令牌、备注与累计数据原样保留，索引也不动
      expect(off, platform).toMatchObject({
        label: "主号",
        accessToken: "at-secret",
        refreshToken: "rt-secret",
        totalSigned: 7,
      })
      expect(await v.list(), platform).toEqual(index)
      const raw = kv.store.get(`${platform}:acct:a1`)!
      expect(raw, platform).not.toBe(before)
      expect(raw, platform).not.toContain("at-secret")
      expect(raw, platform).not.toContain("rt-secret")

      await v.setEnabled("a1", true)
      expect(isDisabled(await v.get("a1")), platform).toBe(false)
    }
  })

  it("记录里没有 enabled 字段时按启用处理", () => {
    expect(isDisabled({})).toBe(false)
    expect(isDisabled({ enabled: true })).toBe(false)
    expect(isDisabled({ enabled: undefined })).toBe(false)
    expect(isDisabled(null)).toBe(false)
    expect(isDisabled({ enabled: false })).toBe(true)
  })

  it("账号不存在时返回 null", async () => {
    expect(await vaultFor(envWith(fakeKV()), "trae").setEnabled("ghost", false)).toBeNull()
  })
})

describe("按上游账号标识认出同一个账号", () => {
  async function seedAll(e: any, ...accts: Array<Record<string, unknown>>) {
    const v = vaultFor(e, "moss")
    for (const a of accts) await v.put({ label: "备注", createdAt: 1, ...a } as any)
    await v.saveIndex(accts.map((a) => ({ id: a.id as string, label: String(a.label ?? "备注"), createdAt: 1 })))
    return v
  }

  it("按 userId 找到已有的账号；标识为空时不判重，没有这个字段的老记录也不参与", async () => {
    const v = await seedAll(
      envWith(fakeKV()),
      { id: "a1", userId: "1001", refreshToken: "rt-1" },
      { id: "a2", userId: "1002", refreshToken: "rt-2" },
      { id: "a3", label: "老记录" }
    )

    expect(await findByUserId(v, "1002")).toMatchObject({ id: "a2", refreshToken: "rt-2" })
    // 标识两头的空白不算
    expect(await findByUserId(v, " 1001 ")).toMatchObject({ id: "a1" })
    for (const none of ["", "  ", null, undefined, "a3", "备注"]) expect(await findByUserId(v, none)).toBeNull()
  })

  it("索引里读不出来的记录按不存在处理，不中断查找", async () => {
    const e = envWith(fakeKV())
    const v = await seedAll(e, { id: "a1", userId: "1001" }, { id: "a2", userId: "1002" })
    await v.saveIndex([{ id: "a1", label: "x", createdAt: 1 }, { id: "ghost", label: "y", createdAt: 1 }, { id: "a2", label: "z", createdAt: 1 }])
    // 把 a1 的密文改坏：读它的时候解不开
    e.data.store.set("moss:acct:a1", "not-a-record")

    expect(await findByUserId(v, "1002")).toMatchObject({ id: "a2" })
    expect(await findByUserId(v, "1001")).toBeNull()
  })

  it("存储层直接抛错时同样按不存在处理", async () => {
    const store = {
      list: async () => [{ id: "a1", label: "x", createdAt: 1 }, { id: "a2", label: "y", createdAt: 1 }],
      get: async (id: string) => {
        if (id === "a1") throw new Error("解不开")
        return { id, label: "y", createdAt: 1, userId: "1002" }
      },
    }
    expect(await findByUserId(store, "1002")).toMatchObject({ id: "a2" })
    expect(await findByUserId(store, "1001")).toBeNull()
  })
})

describe("重新添加同一个账号时覆盖凭据", () => {
  it("凭据换成这次的，备注、启用状态、累计签到与今日已签都保留，id 与添加时间不变", () => {
    const old = {
      id: "a1",
      label: "我的备注",
      createdAt: 111,
      userId: "1001",
      accessToken: "at-old",
      refreshToken: "rt-old",
      enabled: false,
      totalSigned: 9,
      lastOkDate: "2026-12-07",
      lastState: "checked",
      lastMsg: "+50 积分",
      credits: 50,
      tokenRefreshedAt: 5,
    }
    const out = overlayAccount(old, { accessToken: "at-new", refreshToken: "rt-new", tokenRefreshedAt: 999 })
    expect(out).toEqual({ ...old, accessToken: "at-new", refreshToken: "rt-new", tokenRefreshedAt: 999 })
    // 不改动传进来的旧记录
    expect(old).toMatchObject({ accessToken: "at-old", tokenRefreshedAt: 5 })
  })

  it("这次没带刷新令牌时，这个键从记录里去掉：以这次的为准，不沿用旧的", () => {
    const out = overlayAccount(
      { id: "a1", label: "x", createdAt: 1, accessToken: "a", refreshToken: "r", lastState: "new" },
      { accessToken: "a2", refreshToken: undefined }
    )
    expect(out).toEqual({ id: "a1", label: "x", createdAt: 1, accessToken: "a2", lastState: "new" })
  })

  it("这次填了备注才改备注；只有空白字符不算填", () => {
    const old = { id: "a1", label: "旧备注", createdAt: 1, lastState: "new" }
    expect(overlayAccount(old, {}, " 新备注 ")!.label).toBe("新备注")
    expect(overlayAccount(old, {}, "   ")!.label).toBe("旧备注")
    expect(overlayAccount(old, {})!.label).toBe("旧备注")
  })

  it("原先卡在失效、出错、等待确认或限流上的状态回到「尚未运行」；已签的与没跑过的不动", () => {
    const base = { id: "a1", label: "x", createdAt: 1, lastMsg: "旧说明" }
    for (const lastState of ["token_dead", "error", "pending", "rate", "cooldown", "wait"]) {
      expect(overlayAccount({ ...base, lastState }, {})).toMatchObject({ lastState: "new", lastMsg: "凭据已更新，尚未运行" })
    }
    for (const lastState of ["checked", "already", "skipped", "new"]) {
      expect(overlayAccount({ ...base, lastState }, {})).toMatchObject({ lastState, lastMsg: "旧说明" })
    }
  })
})

describe("索引里的备注跟着记录走", () => {
  it("只改指定 id 的备注，其余条目保持原对象", () => {
    const a = { id: "a1", label: "旧", createdAt: 1 }
    const b = { id: "a2", label: "乙", createdAt: 2 }
    const out = withLabel([a, b], "a1", "新")
    expect(out[0]).toEqual({ id: "a1", label: "新", createdAt: 1 })
    expect(out[1]).toBe(b)
  })
})

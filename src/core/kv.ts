export interface KVListResult {
  keys: { name: string }[]
  list_complete?: boolean
  cursor?: string
}

export interface KVLike {
  get(key: string, options?: any): Promise<string | null>
  put(key: string, value: string, options?: any): Promise<void>
  delete(key: string): Promise<void>
  list(options?: any): Promise<KVListResult>
}

/** 把共享 KV 包装成只允许访问指定前缀的视图 */
export function kvScope(kv: KVLike, prefix: string): KVLike {
  return {
    async get(key, options) {
      return kv.get(prefix + key, options)
    },
    async put(key, value, options) {
      return kv.put(prefix + key, value, options)
    },
    async delete(key) {
      return kv.delete(prefix + key)
    },
    async list(options = {}) {
      const r = await kv.list({ ...options, prefix: prefix + (options.prefix || "") })
      return {
        ...r,
        keys: (r.keys || []).map((x) => ({ ...x, name: String(x.name).slice(prefix.length) })),
      }
    },
  }
}

/** 没绑 KV 时给出会说话的桩，而不是 undefined 引发的 TypeError */
export function missingKV(hint: string): KVLike {
  const boom = (): never => {
    throw new Error(hint)
  }
  return { get: boom, put: boom, delete: boom, list: boom }
}

/** 取原始 KV 绑定：绑定名固定为 data */
export function rawKV(env: any): KVLike | null {
  return env?.data || null
}

export function kvFor(env: any, prefix: string): KVLike {
  const kv = rawKV(env)
  if (!kv) {
    return missingKV("未绑定 KV：请给 Worker 添加一个 KV 命名空间，变量名填 data")
  }
  return kvScope(kv, prefix)
}

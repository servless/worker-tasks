const BJ_OFFSET = 8 * 3600 * 1000

/** 北京时间自然日 YYYY-MM-DD */
export function bjDay(ms: number = Date.now()): string {
  return new Date(ms + BJ_OFFSET).toISOString().slice(0, 10)
}

/** 北京时间小时数 0-23 */
export function bjHour(ms: number = Date.now()): number {
  return new Date(ms + BJ_OFFSET).getUTCHours()
}

/** 北京时间 ISO 文本：2026-12-05T14:30:00 +08:00 */
export function bjIso(ms: number = Date.now()): string {
  return new Date(ms + BJ_OFFSET).toISOString().replace("Z", " +08:00")
}

/** 北京时间可读文本：2026-12-05 14:30:00 */
export function bjStamp(ms: number = Date.now()): string {
  return bjIso(ms).slice(0, 19).replace("T", " ")
}

/** 两个时间戳是否落在同一个北京自然日 */
export function sameBjDay(a: number, b: number = Date.now()): boolean {
  return bjDay(a) === bjDay(b)
}

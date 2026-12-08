/**
 * 本地 v2ex 代理桥（仅调试用，不要部署）
 *
 * Cloudflare Workers 的 fetch 不支持 HTTP_PROXY，本地 dev 时由这个桥接服务
 * 通过本机 Clash 的 7897 端口转发 v2ex 请求。
 *
 * 用法：
 *   1. npm run dev:proxy          启动桥，监听 8788
 *   2. .dev.vars 里加 PROXY_BRIDGE=http://127.0.0.1:8788/
 *   3. 另一个终端 npm run dev
 */
import http from "node:http"
import { ProxyAgent, fetch as undiciFetch } from "undici"

const UPSTREAM = process.env.V2EX_UPSTREAM || "http://127.0.0.1:7897"
const PORT = Number(process.env.V2EX_BRIDGE_PORT || 8788)
const dispatcher = new ProxyAgent(UPSTREAM)

const server = http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/") {
    res.writeHead(404)
    res.end()
    return
  }
  let raw = ""
  req.on("data", (chunk) => {
    raw += chunk
  })
  req.on("end", async () => {
    let out = {}
    try {
      const body = JSON.parse(raw)
      const url = String(body.url || "")
      if (!/^https?:\/\//i.test(url)) throw new Error("url 不合法")
      const r = await undiciFetch(url, {
        method: body.method || "GET",
        headers: body.headers || {},
        body: body.body,
        dispatcher,
        redirect: body.redirect || "follow",
      })
      out = {
        status: r.status,
        body: await r.text(),
        setCookie: r.headers.getSetCookie(),
        location: r.headers.get("location") || undefined,
      }
    } catch (e) {
      out = { error: String(e?.message || e) }
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" })
    res.end(JSON.stringify(out))
  })
})

server.listen(PORT, "127.0.0.1", () => {
  console.log(`v2ex 代理桥已启动：http://127.0.0.1:${PORT}/  →  ${UPSTREAM}`)
})

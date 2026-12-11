const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { timingSafeEqual } = require("node:crypto");

const HOST = "127.0.0.1";
const POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

function listen(server, port) {
  return new Promise((resolve, reject) => {
    function failed(error) { reject(error); }
    server.once("error", failed);
    server.listen({ port, host: HOST, exclusive: true }, () => {
      server.off("error", failed);
      resolve(server.address().port);
    });
  });
}

function ensureDatabase(dataDir, seedPath) {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, "assessment.db");
  if (!fs.existsSync(target)) {
    const staged = path.join(dataDir, `assessment-${process.pid}.tmp`);
    fs.copyFileSync(seedPath, staged, fs.constants.COPYFILE_EXCL);
    fs.renameSync(staged, target);
  }
  return target;
}

async function start(options) {
  const { product, dataDir, mode, apiKey, adminSecret, requestSecret, preferredPort, onBusy } = options;
  const frontendDir = path.join(product, "frontend");
  const backendDir = path.join(product, "backend");
  const dbFile = ensureDatabase(dataDir, path.join(product, "baseline.db"));
  const examplePath = path.join(product, "report-example.json");
  const example = mode === "offline" && fs.existsSync(examplePath)
    ? JSON.parse(fs.readFileSync(examplePath, "utf8"))
    : null;
  process.chdir(dataDir);
  Object.assign(process.env, {
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    DATABASE_URL: `file:${dbFile.replaceAll("\\", "/")}`,
    USE_MOCK_LLM: mode === "real" ? "false" : "true",
    DEEPSEEK_API_KEY: mode === "real" ? apiKey : "",
    DEEPSEEK_BASE_URL: "https://api.deepseek.com",
    DEEPSEEK_FAST_MODEL: "deepseek-v4-flash",
    DEEPSEEK_STRONG_MODEL: "deepseek-v4-flash",
    DEEPSEEK_JUDGE_MODEL: "deepseek-v4-flash",
    ADMIN_SECRET: adminSecret,
  });
  if (mode === "real" && !apiKey) throw new Error("联网测评需要配置 DeepSeek API Key");

  const secret = Buffer.from(requestSecret);
  let port;
  let backend;
  let handlePage;
  let activeWrites = 0;
  const server = http.createServer((req, res) => {
    const presented = Buffer.from(String(req.headers["x-macst-window"] ?? ""));
    if (req.headers.host !== `${HOST}:${port}` || presented.length !== secret.length || !timingSafeEqual(secret, presented)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" }).end("MACST 桌面应用专用入口");
      return;
    }
    delete req.headers["x-macst-window"];
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", POLICY);

    const route = (req.url ?? "/").split("?", 1)[0];
    if (example && (req.method === "GET" || req.method === "HEAD")) {
      const sessionId = example.session.id;
      const body = route === `/api/assessment/session/${sessionId}` ? example
        : route === `/api/assessment/report/${sessionId}` ? example.report
        : null;
      if (body) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
          .end(req.method === "HEAD" ? undefined : JSON.stringify(body));
        return;
      }
    }
    if (route.startsWith("/api/") || route === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        activeWrites += 1;
        if (activeWrites === 1) onBusy?.(true);
        let released = false;
        function release() {
          if (released) return;
          released = true;
          activeWrites -= 1;
          if (activeWrites === 0) onBusy?.(false);
        }
        res.once("finish", release);
        res.once("close", release);
      }
      backend(req, res);
      return;
    }
    handlePage(req, res).catch((error) => {
      console.error("Page rendering failed", error);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("页面暂时无法加载。请刷新页面。");
    });
  });

  try {
    try {
      port = await listen(server, preferredPort || 17947);
    } catch (error) {
      if (error.code !== "EADDRINUSE" && error.code !== "EACCES") throw error;
      port = await listen(server, 0);
    }
    const origin = `http://${HOST}:${port}`;
    process.env.CORS_ORIGIN = origin;
    process.env.SITE_URL = origin;
    backend = require(path.join(backendDir, "src", "app.js")).app;
    const { prisma } = require(path.join(backendDir, "src", "db", "prisma.js"));
    if (await prisma.scenario.count() < 1) throw new Error("数据库缺少情境配置");
    const next = require(path.join(frontendDir, "node_modules", "next"));
    const web = next({ dev: false, dir: frontendDir, hostname: HOST, port, httpServer: server });
    await web.prepare();
    handlePage = web.getRequestHandler();
    return { port, origin, server, web, prisma, exampleId: example?.session.id };
  } catch (error) {
    server.close();
    throw error;
  }
}

if (process.parentPort) {
  process.parentPort.once("message", async ({ data }) => {
    try {
      const service = await start({
        ...data,
        onBusy: (busy) => process.parentPort.postMessage({ type: "busy", busy }),
      });
      process.parentPort.postMessage({
        type: "ready", port: service.port, origin: service.origin, exampleId: service.exampleId,
      });
    } catch (error) {
      process.parentPort.postMessage({ type: "error", message: String(error.message || error) });
    }
  });
}

module.exports = { start };

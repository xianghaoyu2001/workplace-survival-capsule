const {
  app, BrowserWindow, Menu, clipboard, dialog, ipcMain, protocol, safeStorage, session, shell, utilityProcess,
} = require("electron");
const { randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const home = path.resolve(process.env.MACST_DESKTOP_HOME || path.join(app.getPath("appData"), "MACST"));
const workspace = path.join(home, "data");
const product = path.join(process.resourcesPath, "product");
const icon = path.join(__dirname, "macst.png");
const preferences = path.join(workspace, "preferences.json");
const SETTINGS = "macst-settings://local/";
let config;
let mode;
let window;
let settings;
let service;
let origin;
let activeWrite = false;
let exiting = false;

app.setName("MACST");
app.setAppUserModelId("MACST.Desktop");
fs.mkdirSync(workspace, { recursive: true });
app.setPath("userData", path.join(home, "profile"));
protocol.registerSchemesAsPrivileged([{
  scheme: "macst-settings",
  privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);

function savePreferences(next) {
  const staged = path.join(workspace, `preferences-${randomUUID()}.tmp`);
  fs.writeFileSync(staged, JSON.stringify(next, null, 2), { encoding: "utf8", flag: "wx" });
  fs.renameSync(staged, preferences);
  config = next;
}

function readPreferences() {
  if (fs.existsSync(preferences)) {
    const saved = JSON.parse(fs.readFileSync(preferences, "utf8"));
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(saved.adminSecret || "")) throw new Error("本机管理口令配置无法读取");
    return saved;
  }
  savePreferences({
    mode: "offline", encryptedKey: "", adminSecret: randomBytes(21).toString("base64url"), port: 17947,
  });
  return config;
}

function startService(options) {
  return new Promise((resolve, reject) => {
    service = utilityProcess.fork(path.join(__dirname, "service.cjs"), [], {
      serviceName: "MACST",
      stdio: "ignore",
      env: {
        SystemRoot: process.env.SystemRoot,
        WINDIR: process.env.WINDIR,
        TEMP: workspace,
        TMP: workspace,
        LOCALAPPDATA: home,
        NODE_ENV: "production",
      },
    });
    const timer = setTimeout(() => reject(new Error("启动等待超时。请重新打开 MACST。")), 45000);
    service.on("message", (message) => {
      if (message.type === "busy") activeWrite = message.busy;
      if (message.type === "error") {
        clearTimeout(timer);
        reject(new Error(message.message));
      }
      if (message.type === "ready") {
        clearTimeout(timer);
        resolve(message);
      }
    });
    service.once("exit", () => {
      clearTimeout(timer);
      if (!origin) reject(new Error("本地测评服务提前退出"));
      else if (!exiting) {
        exiting = true;
        dialog.showErrorBox("MACST", "本地测评服务已停止。请重新打开应用。");
        app.quit();
      }
    });
    service.once("spawn", () => service.postMessage(options));
  });
}

function showBusy() {
  if (!activeWrite) return false;
  dialog.showMessageBox(window, {
    type: "info", title: "MACST",
    message: "正在保存作答或处理请求",
    detail: "请等待当前操作结束，再退出或切换使用模式。",
    buttons: ["知道了"],
  }).catch(() => {});
  return true;
}

function quit() {
  if (showBusy()) return;
  exiting = true;
  app.quit();
}

function openPage(route) {
  if (activeWrite) { showBusy(); return; }
  if (window && origin) window.loadURL(new URL(route, origin).href).catch(() => {});
}

function toggleFullScreen() {
  if (window) window.setFullScreen(!window.isFullScreen());
}

function isAppUrl(value) {
  try { return new URL(value).origin === origin; } catch { return false; }
}

function lockDown(contents, allowed) {
  contents.on("will-navigate", (event, url) => { if (!allowed(url)) event.preventDefault(); });
  contents.on("will-redirect", (event, url) => { if (!allowed(url)) event.preventDefault(); });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

function installMenu(exampleId) {
  const demo = exampleId
    ? [{ label: "打开八维报告示例", click: () => openPage(`/report/${exampleId}`) }]
    : [];
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "应用", submenu: [
      { label: "模型与管理口令…", accelerator: "Ctrl+,", click: openSettings },
      { label: "打开数据文件夹", click: () => { void shell.openPath(workspace); } },
      { type: "separator" },
      { label: "退出", accelerator: "Alt+F4", click: quit },
    ] },
    { label: "演示", submenu: [
      { label: "返回首页", click: () => openPage("/") },
      { label: "测评情境", click: () => openPage("/scenarios") },
      { label: "管理端", click: () => openPage("/admin") },
      ...demo,
      { type: "separator" },
      { label: "切换全屏", accelerator: "F11", click: toggleFullScreen },
      { role: "zoomIn", label: "放大" },
      { role: "zoomOut", label: "缩小" },
      { role: "resetZoom", label: "恢复默认大小" },
    ] },
  ]));
}

function openSettings() {
  if (!origin) return;
  if (settings) { settings.focus(); return; }
  settings = new BrowserWindow({
    title: "MACST · 应用设置",
    parent: window,
    modal: true,
    width: 580, height: 570, minWidth: 500, minHeight: 500,
    show: false, maximizable: false, minimizable: false,
    backgroundColor: "#101722", icon,
    webPreferences: {
      partition: "macst-settings",
      preload: path.join(__dirname, "settings-preload.cjs"),
      nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false,
    },
  });
  settings.setMenu(null);
  lockDown(settings.webContents, (url) => url === SETTINGS);
  settings.on("closed", () => { settings = null; });
  settings.once("ready-to-show", () => settings?.show());
  settings.loadURL(SETTINGS).catch(() => {
    settings?.destroy();
    dialog.showErrorBox("MACST", "设置窗口暂时无法打开。");
  });
}

function installSettings() {
  const local = session.fromPartition("macst-settings");
  local.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  local.setPermissionCheckHandler(() => false);
  local.protocol.handle("macst-settings", (request) => {
    const url = new URL(request.url);
    const assets = {
      "/": ["settings.html", "text/html; charset=utf-8"],
      "/settings.css": ["settings.css", "text/css; charset=utf-8"],
      "/settings.js": ["settings.js", "text/javascript; charset=utf-8"],
    };
    const asset = Object.hasOwn(assets, url.pathname) ? assets[url.pathname] : null;
    if (!asset || url.host !== "local") return new Response(null, { status: 404 });
    return new Response(fs.readFileSync(path.join(__dirname, asset[0])), {
      headers: {
        "Content-Type": asset[1],
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'",
      },
    });
  });

  function handle(name, callback) {
    ipcMain.handle(`macst-settings:${name}`, (event, argument) => {
      if (!settings || event.sender !== settings.webContents || event.senderFrame?.url !== SETTINGS) {
        throw new Error("请从 MACST 应用菜单打开设置");
      }
      return callback(argument);
    });
  }
  handle("read", () => ({ mode: config.mode, liveMode: mode, hasKey: Boolean(config.encryptedKey) }));
  handle("copy-admin", () => { clipboard.writeText(config.adminSecret); });
  handle("save", (draft) => {
    if (!draft || !["offline", "real"].includes(draft.mode) || typeof draft.key !== "string") {
      return { error: "请选择一个使用模式。" };
    }
    const key = draft.key.trim();
    if (key && !/^[\x21-\x7e]{8,512}$/.test(key)) return { error: "请检查 API Key 的格式。" };
    let encryptedKey = draft.clearKey ? "" : config.encryptedKey;
    if (key) {
      if (!safeStorage.isEncryptionAvailable()) return { error: "此 Windows 账户暂时无法安全保存密钥。" };
      encryptedKey = safeStorage.encryptString(key).toString("base64");
    }
    if (draft.mode === "real" && !encryptedKey) return { error: "请先填写 DeepSeek API Key，再启用联网测评。" };
    try {
      savePreferences({ ...config, mode: draft.mode, encryptedKey });
      return { ok: true, hasKey: Boolean(encryptedKey) };
    } catch {
      return { error: "设置暂时无法保存。请检查当前 Windows 账户的存储权限。" };
    }
  });
  handle("restart", () => {
    if (showBusy()) return false;
    exiting = true;
    app.relaunch({ args: [] });
    app.quit();
    return true;
  });
}

async function launch() {
  config = readPreferences();
  mode = config.mode === "real" ? "real" : "offline";
  let apiKey = "";
  if (mode === "real") {
    try {
      apiKey = safeStorage.decryptString(Buffer.from(config.encryptedKey, "base64"));
    } catch {
      mode = "offline";
      dialog.showMessageBoxSync({
        type: "info", title: "MACST", buttons: ["打开离线演示"],
        message: "无法读取此账户的 DeepSeek 密钥",
        detail: "请在应用设置中重新填写密钥。现在可以进入离线演示。",
      });
    }
  }
  const requestSecret = randomBytes(32).toString("hex");
  const serviceReady = await startService({
    product, dataDir: path.join(workspace, mode), mode, apiKey,
    adminSecret: config.adminSecret, requestSecret, preferredPort: config.port,
  });
  origin = serviceReady.origin;

  const desktopSession = session.defaultSession;
  desktopSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  desktopSession.setPermissionCheckHandler(() => false);
  desktopSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    callback({ cancel: !(isAppUrl(url) || url.startsWith(`blob:${origin}/`) || url.startsWith("data:image/")) });
  });
  desktopSession.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    callback({ requestHeaders: { ...details.requestHeaders, "X-MACST-Window": requestSecret } });
  });
  installSettings();
  installMenu(serviceReady.exampleId);

  const title = mode === "real" ? "MACST · 联网测评" : "MACST · 离线演示";
  window = new BrowserWindow({
    title, icon, width: 1440, height: 900, minWidth: 780, minHeight: 560,
    show: false, backgroundColor: "#0a0e15",
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false },
  });
  window.on("page-title-updated", (event) => event.preventDefault());
  window.on("close", (event) => { if (!exiting && showBusy()) event.preventDefault(); });
  window.on("closed", () => { window = null; });
  window.on("enter-full-screen", () => window?.setMenuBarVisibility(false));
  window.on("leave-full-screen", () => window?.setMenuBarVisibility(true));
  lockDown(window.webContents, isAppUrl);
  window.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "Escape" && window?.isFullScreen()) {
      event.preventDefault();
      window.setFullScreen(false);
    }
  });
  await window.loadURL(`${origin}/`);
  window.maximize();
  window.show();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const target = settings || window;
    if (!target) return;
    if (target.isMinimized()) target.restore();
    target.focus();
  });
  app.on("window-all-closed", () => { exiting = true; app.quit(); });
  app.on("before-quit", () => { exiting = true; service?.kill(); });
  app.whenReady().then(launch).catch((error) => {
    exiting = true;
    const message = String(error.message || error);
    try { fs.appendFileSync(path.join(workspace, "desktop-startup.log"), `${new Date().toISOString()} ${message}\n`); } catch {}
    dialog.showErrorBox("MACST 启动失败", `请重新打开 MACST。\n\n${message}`);
    app.quit();
  });
}

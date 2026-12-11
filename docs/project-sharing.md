# MACST 源码与本地运行

默认分支 `main` 包含棱镜视觉版、统一八维后端及 Windows 桌面版打包源码。通过仓库页面的 **Code → Download ZIP** 下载，或执行 `git clone https://github.com/AlisLanner/workplace-survival-capsule.git`。

| 目录 | 内容 |
| --- | --- |
| `prism-next/` | 当前网页视觉版，含情境、作答、报告及管理界面 |
| `backend/` | Express 接口、对话与评分流程、提示词、Prisma 数据结构和迁移 |
| `desktop-windows/` | Windows 应用窗口、启动器、打包和验收源码 |
| `frontend/`、`portable-release/` | Vite 参考界面及历史便携包启动代码 |
| `scripts/` | 初始化、测试及版本恢复工具 |

## 启动网页视觉版

准备 Node.js 24、npm 和 pnpm 11。在仓库根目录执行以下 PowerShell 命令，创建独立的演示数据库。

```powershell
npm ci
npm run prisma:generate -w backend
npm run backend:build
New-Item -ItemType Directory -Path .local-data -Force
$demoDb = Join-Path (Get-Location).Path '.local-data/macst-demo.db'
node scripts/init-ge8.cjs $demoDb
```

在第一个 PowerShell 窗口启动后端。此处的 `change-this-local-password` 是示例，请自设管理端口令。

```powershell
$demoDb = Join-Path (Get-Location).Path '.local-data/macst-demo.db'
$env:DATABASE_URL = 'file:' + ($demoDb -replace '\\','/')
$env:USE_MOCK_LLM = 'true'
$env:ADMIN_SECRET = 'change-this-local-password'
Set-Location backend
node -e "require('./dist/src/app.js').app.listen(17877,'127.0.0.1')"
```

在第二个 PowerShell 窗口从仓库根目录启动视觉前端。

```powershell
Set-Location prism-next
pnpm install --frozen-lockfile
pnpm dev
```

访问 [本机 MACST](http://127.0.0.1:17927/)。前端也可运行 `pnpm build` 和 `pnpm start`。可在构建或开发启动前设置 `BACKEND_ORIGIN` 来指定后端地址。

联网测评须为本机后端配置 `DEEPSEEK_API_KEY`，设定 `USE_MOCK_LLM=false` 后重启服务。部署时使用自己创建的数据目录和管理口令。模板在 `backend/.env.example` 和 `prism-next/.env.example`。

## 构建 Windows 桌面版

从 [桌面版构建说明](../desktop-windows/README.md) 开始。首次打开时应用会为当前 Windows 账户创建数据和管理口令，默认进入离线演示。

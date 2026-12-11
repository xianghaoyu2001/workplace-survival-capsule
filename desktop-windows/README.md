# MACST Windows 桌面版源码

桌面版复用仓库中的棱镜视觉版前端和 Express/Prisma 后端。应用窗口自带运行环境，首次打开从内置默认情境初始化本机数据。菜单「演示」提供全屏和八维模拟报告示例，菜单「应用」提供本机管理口令和 DeepSeek Flash 联网选项。

| 路径 | 用途 |
| --- | --- |
| `desktop/` | Electron 窗口、设置界面、本机测评服务 |
| `launcher/` | Windows 单文件启动器 |
| `tools/` | 装配依赖、初始化包校验、离线流程验收 |
| `build.ps1` | Windows x64 构建入口 |

## 在 Windows x64 上构建

准备 Node.js 24、npm、pnpm 11、Python 3.12 或更新版本及 Pillow。在新检出的仓库根目录运行以下命令。构建会从版本锁文件安装依赖，桌面构建使用 Electron 45.5.0 和 Next.js 16.4.6。

```powershell
npm ci
pnpm --dir prism-next install --frozen-lockfile
python -m pip install Pillow
& ./desktop-windows/build.ps1
```

输出位于 `desktop-windows/.build/MACST_Windows_x64.exe`。可用 `-WorkDirectory` 指定新的工作目录，用 `-ElectronArchive` 复用已下载的官方 Windows x64 运行时压缩包。指定 `-StageOnly` 会准备运行内容并执行离线验收，退出时可查看工作目录下的 `test-result.json`。默认演示库由迁移、内置情境和初始化程序生成，示例报告由预设作答经模拟流程生成。

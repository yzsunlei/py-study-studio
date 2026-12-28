# 发布流程

面向维护者。目标：任意一次发布都能按同样步骤复现，且「纯本地、无遥测」在交付物层面可验证。

## 版本策略

- 语义化版本 `MAJOR.MINOR.PATCH`，安装包版本与 `package.json` 的 `version` 完全一致（electron-builder 读取同一字段）。
- `0.x` 阶段：`MINOR` 用于功能模块交付，`PATCH` 用于修复；发生不兼容的数据结构变更时提升 `MINOR` 并在 CHANGELOG 标注迁移说明。
- 每次发布在 `CHANGELOG.md` 增加一段，格式见 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## 发布步骤

1. **冻结范围**：确认本次包含的模块与提交，更新 `CHANGELOG.md`。
2. **改版本**：`npm version <x.y.z> --no-git-tag-version`，提交「chore: 版本号提升到 x.y.z」。
3. **本地质量门禁**：

   ```bash
   npm run lint
   npm test
   npm run build
   npm run smoke
   npm run verify:native
   npm run check:telemetry
   npm run licenses
   ```

4. **多平台矩阵构建**：推送 `v*` 标签或手动触发 `.github/workflows/build.yml`，产出 win-x64、win-arm64、mac-x64、mac-arm64 与 linux-x64 五个产物（V2 起支持 Linux）。
5. **手动冒烟**：按下文清单在至少一个平台上完整走一遍，把结果记录到本文末尾。
6. **上传 GitHub Releases**：手动上传四个安装包，正文粘贴 CHANGELOG 对应段落；不做自动更新，不配置更新服务端。
7. **打标签**：`git tag v<x.y.z>` 并推送（若第 2 步已生成标签则跳过）。

## macOS 签名与公证

- 默认**不签名、不公证**：`electron-builder.json5` 中 `mac.identity` 为 `null`。
- 本地构建后可执行 `scripts/mac-adhoc-sign.sh` 做 ad-hoc 签名，降低（但不消除）Gatekeeper 拦截：

  ```bash
  npm run dist
  ./scripts/mac-adhoc-sign.sh release/<version>/mac-arm64/PyStudy.app
  ```

- 为什么未公证：Apple Developer Program 年费 99 美元，且公证需要 Apple ID、专用密码与 `notarytool` 流程；当前为开源项目，成本由维护者承担。
- 后续可选方案：
  1. 购买开发者账号，用 `electron-builder` 的 `notarize` 配置接入 `notarytool`；
  2. 仅做 ad-hoc 签名 + README 指引（当前方案）；
  3. 通过 Homebrew Cask 分发，由 Cask 处理 quarantine 属性。
- 用户遇到「无法验证开发者」时，按 README 的两种方式放行：右键 → 打开，或 `xattr -cr /Applications/PyStudy.app`。

## 无遥测验证

自动检查（每次发布必跑）：

```bash
node scripts/check-no-telemetry.mjs
```

人工确认（至少每次 MINOR 发布做一次）：

1. 断网启动安装包，停留 5 分钟不做任何操作；
2. 用系统防火墙出站日志或抓包工具（如 Windows 上的 `netsh trace`、macOS 上的 `tcpdump`）确认无外部请求；
3. 打开设置页，确认没有「检查更新」之外的自动请求；本产品不含更新检查，升级靠手动下载；
4. 检查工作区 `.pystudy/logs/`，确认只有本地日志，且不含 Key 与项目绝对路径。

## 发布前冒烟清单

在一台干净机器（或新用户账户）上执行：

- [ ] 安装并启动，首次进入四步引导
- [ ] 选择工作区，确认生成 `.pystudy/`
- [ ] 配置模型并测试连接成功
- [ ] 导入一个项目，索引完成且无 `cannot find module`
- [ ] 发起一次带工具调用的对话，引用可点击
- [ ] 让 Agent 写文件，拒绝审批，确认文件未变化
- [ ] 启动一个 dev server，端口显示正确，停止后端口释放
- [ ] 生成一个 lab 并验证失败，确认状态 `failed` 且回灌真实报错
- [ ] 生成一篇会话笔记与一个知识页提案，应用后 hash 更新
- [ ] 断网后重新启动，确认应用可用（云端模型报错需可读）

## 常见打包错误

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Could not find any Python installation to use` | electron-builder 试图从源码重建原生模块 | 配置已设 `npmRebuild: false`；需要重建时执行 `npm run rebuild:electron`，并安装 Python + VS Build Tools |
| 下载 Electron / winCodeSign 超时 | 直连 GitHub 失败 | `npm run pack` / `npm run dist` 默认走 npmmirror；可用 `ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR` 覆盖 |
| `spawn UNKNOWN`（`computeScriptAndSignUninstaller`） | 生成卸载器时需要执行临时安装器 `PyStudy-<version>-win.exe`，被系统应用控制策略（WDAC / AppLocker）拦截 | 在无策略限制的机器或 CI 上构建；或把构建输出目录与 `%LOCALAPPDATA%\electron-builder\Cache` 加入白名单。本机可先用 `npm run pack` 产出免安装目录做验证 |
| `An Application Control policy has blocked this file`（运行产物时） | 同上，未签名 exe 被策略阻止 | 换机器验证，或为产物签名并加入策略允许列表 |

## 本轮记录（v0.1.0 · 2026-12-17 · Windows）

- 代码层面：`node --test test/` 309 项（308 通过、1 跳过——符号链接环境限制）；`npx eslint .` 0 问题；`npx vite build` 通过；`npx electron . --smoke` 输出 `SMOKE_OK`。
- 发布检查：`node scripts/check-no-telemetry.mjs` 通过（101 个源文件）；`node scripts/license-report.mjs` 通过（19 个直接依赖）；`node scripts/verify-native-modules.mjs` 在本机按预期失败，报出 `better-sqlite3`、`node-pty` 缺失。
- 未完成：多平台矩阵真实构建（本机无 macOS / Linux 与 ARM 环境、无原生模块编译工具链）、Linux 安装包实机启动、安装包安装启动、断网抓包、macOS ad-hoc 签名实机执行。
- 结论：v0.1.0 具备源码构建与冒烟启动能力；正式对外发布前必须补完上述未完成项。

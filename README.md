# PyStudy · AI 全栈学习工作台

一个纯本地的桌面学习工作台：把「读代码 → 让 AI 讲解 → 动手改 → 跑起来验证 → 沉淀成笔记与知识页」放进同一个窗口。数据、日志、密钥全部留在你自己的机器上。

> 定位：面向正在学 Python / 前端全栈的开发者，用真实项目而不是玩具片段学习。

## 界面预览

![首次启动引导](docs/assets/screenshot.png)

## 能做什么

- **项目空间**：导入本地目录或 Git 克隆，自动识别技术栈并建立代码索引（文件、符号、依赖边）。
- **对话工作台**：带工具的单层 Agent 循环，回答里的 `path:12-18` 是可点击引用；思考过程与工具调用全程可见。
- **可控执行**：命令先过策略判决（放行 / 询问 / 拒绝），写文件与执行都需要人工审批；长驻进程可停止并回收端口。
- **学习产物**：lab / scaffold / exercise / review 四类产物，必须带来源；lab 与 exercise 用真实命令验证，失败原因回灌给会话。
- **笔记与知识页**：会话/产物一键转成 Markdown 笔记，支持检索与导出；知识页由人编辑，AI 只能提交带来源的改动提案，冲突或来源失效会被拒绝。
- **无遥测**：没有统计 SDK、没有自动更新检查，日志只写工作区本地。

## 安装

从 GitHub Releases 下载对应平台的安装包：

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| Windows x64 / arm64 | `PyStudy-<version>-win-<arch>.exe` | 未签名，首次运行可能出现 SmartScreen 提示，选择「更多信息 → 仍要运行」 |
| macOS x64 / arm64 | `PyStudy-<version>-mac-<arch>.dmg` | 未签名、未公证，首次打开需按下方方式放行 |

### macOS 首次打开被 Gatekeeper 拦截

任选一种：

1. 在「访达」中找到 App，**右键 → 打开**，在弹窗中再点「打开」；
2. 终端执行：

   ```bash
   xattr -cr /Applications/PyStudy.app
   ```

未公证的原因与后续可选方案见 [docs/release.md](docs/release.md#macos-签名与公证)。

### 从源码运行

需要 Node.js ≥ 20（推荐 22+）与对应平台的编译工具链（Windows：Python + VS Build Tools；macOS：Xcode Command Line Tools）。

```bash
npm install          # postinstall 会执行 electron-builder install-app-deps
npm run dev          # 开发模式
npm test             # 单元测试
npm run dist         # 产出当前平台安装包到 release/<version>/
```

原生模块（`better-sqlite3`、`node-pty`）为可选依赖：缺失时数据库会退回 `node:sqlite`，PTY 能力降级；打包前可用 `npm run verify:native` 检查。

## 首次配置

首次启动会自动进入四步引导，每一步都可以「稍后配置」：

1. **选择工作区**：数据写入该目录下的 `.pystudy/`（数据库、索引、日志、密钥引用）。
2. **配置模型**：填写 API 格式、模型名、Base URL 与 Key，先「测试连接」再保存。
3. **导入项目**：选择本地目录或克隆 Git 仓库，导入后自动索引。
4. **三条可试命令**：`git status`、`npm test`、`npm run dev`，用来确认环境与审批链路。

引导完成标记保存在本地 `localStorage`；可从左侧「新手引导」随时重看。

## 支持的模型

| API 格式 | 适用 | 说明 |
| --- | --- | --- |
| Chat Completions | OpenAI 兼容端点 | OpenAI、DeepSeek、Moonshot、Ollama、LM Studio 等 |
| Responses | OpenAI 新接口 | 支持 `reasoning.effort` 思考参数 |
| Anthropic Messages | Claude | 思考预算自动换算，且不超过最大输出 - 256 |

本地端点示例：Ollama `http://127.0.0.1:11434/v1`，LM Studio `http://127.0.0.1:1234/v1`。本地模型属于降级选项，复杂任务建议使用云端模型。

## 已知限制

- **未签名分发**：Windows 有 SmartScreen 提示；macOS 未公证，需要手动放行。ad-hoc 签名脚本见 `scripts/mac-adhoc-sign.sh`。
- **无云端、无账号、无同步**：所有数据在本机，换机需自行迁移工作区目录。
- **无自动更新**：升级需要手动下载新安装包。
- **索引解析以正则为主**：tree-sitter 为可选增强，未安装时标记 degraded，符号抽取精度有限。
- **不执行安装脚本**：克隆或导入项目不会自动 `npm install`，需要你在工作台里显式执行并经审批。
- **中文检索**：FTS5 对中文按 bigram 切分，召回可用但排序不如英文标识符精确。

## 开发与文档

- 设计记录：[docs/design/decisions.md](docs/design/decisions.md)
- clean-room 说明：[docs/design/clean-room.md](docs/design/clean-room.md)
- 发布流程与检查单：[docs/release.md](docs/release.md)
- 依赖许可清单：[docs/third-party-licenses.md](docs/third-party-licenses.md)

质量门禁：`npm run lint`、`npm test`、`npm run build`、`npm run smoke`、`npm run check:telemetry`。

## 许可证

[MIT](LICENSE)

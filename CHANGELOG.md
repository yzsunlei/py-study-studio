# 更新日志

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循语义化版本。

## [Unreleased]

## [0.1.0] - 2026-12-17

首个可运行版本，覆盖 M0–M3 的十个模块。

### 新增

- **应用外壳与设置**：侧边导航、工作区状态、模型配置（Chat Completions / Responses / Anthropic）与连通性测试、日志脱敏。
- **项目空间**：导入本地目录、Git 克隆（经审批）、技术栈识别、项目切换与移除。
- **代码索引与检索**：忽略规则、文件/符号/依赖边、FTS5 检索与中文 bigram 兜底，正则解析为主并标记降级。
- **对话工作台**：单层工具循环、思考过程与工具调用可见、引用可点击、事件流取消与用量统计。
- **可控执行**：命令三级判决（放行 / 询问 / 拒绝）、审批超时、长驻进程注册与端口反查、残留进程清理。
- **学习产物**：lab / scaffold / exercise / review 契约校验、真实命令验证、失败回灌会话、Markdown 导出。
- **笔记与知识页**：笔记增删改查、目录与检索、会话/产物转笔记、Markdown 导出；知识页 hash 版本与提案制改动（`pending` / `applied` / `rejected` / `conflict`）。
- **打包与发布**：electron-builder 四矩阵配置、原生模块校验脚本、CI 工作流、macOS ad-hoc 签名脚本、首次启动四步引导、无遥测检查与发布检查单。

### 已知限制

- 安装包未签名、未公证：Windows 有 SmartScreen 提示，macOS 需右键打开或 `xattr -cr`。
- 无自动更新：升级需手动下载。
- 本版本在 Windows 上完成源码构建与冒烟验证；四矩阵安装包与 macOS 实机冒烟尚未执行。
- tree-sitter 为可选增强，默认正则解析在复杂语法上可能漏抽符号。

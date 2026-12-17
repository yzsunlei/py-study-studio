# 依赖许可清单

> 对应版本：v0.1.0。由 `node scripts/license-report.mjs --write` 生成，请勿手改。
> 允许范围：MIT / Apache-2.0 / BSD-2-Clause / BSD-3-Clause / ISC。

| 包 | 版本范围 | 类型 | 许可证 |
| --- | --- | --- | --- |
| @langchain/anthropic | ^0.3.34 | dependencies | MIT |
| @langchain/core | ^0.3.80 | dependencies | MIT |
| @langchain/openai | ^0.3.17 | dependencies | MIT |
| openai | ^4.104.0 | dependencies | Apache-2.0 |
| pinia | ^2.3.0 | dependencies | MIT |
| vue | ^3.5.13 | dependencies | MIT |
| vue-router | ^4.5.0 | dependencies | MIT |
| better-sqlite3 | ^11.8.1 | optionalDependencies | MIT |
| node-pty | ^1.0.0 | optionalDependencies | 未安装（本机跳过） |
| @eslint/js | ^9.17.0 | devDependencies | MIT |
| @vitejs/plugin-vue | ^5.2.1 | devDependencies | MIT |
| electron | ^33.2.1 | devDependencies | MIT |
| electron-builder | ^25.1.8 | devDependencies | MIT |
| eslint | ^9.17.0 | devDependencies | MIT |
| eslint-plugin-vue | ^9.32.0 | devDependencies | MIT |
| globals | ^15.14.0 | devDependencies | MIT |
| prettier | ^3.4.2 | devDependencies | MIT |
| vite | ^5.4.11 | devDependencies | MIT |
| vite-plugin-electron | ^0.28.8 | devDependencies | MIT |

## 校验结论

已安装依赖全部落在允许范围内。未安装项（例如需要本地编译的原生模块）在 CI 安装后由同一脚本复核。

# ADR-0002：彻底去 DSH 宿主依赖，重构为独立开源 Web 工作台（`packages/workbench`）

- **日期**：2026-12-09
- **状态**：已采纳（Accepted，覆盖 ADR-0001 中保留 DSH Cordis 插件壳的决策）

## 背景

项目初期从既有工具迁移了 `dsh-serial` 源码至 `packages/dsh-plugin`，其 `package.json` 依赖了 7 个 `@deepseek-ai/*` 宿主包（`@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-client-ui-*` 等）与 `cordis.patch.yml`。但在本次嘉立创 EDA 生态热身赛中：
1. 项目本身无需运行在 DSH 客户端内；
2. 保留 `@deepseek-ai/*` 私有/宿主依赖会导致未安装 DSH 的专家评委、大众评委和开源社区用户连 `pnpm install` 都无法直接跑通；
3. 原代码 95% 以上已经是纯 Node + React + TypeScript（串口、TCP/UDP/WS/MQTT、WebUSB/WebHID、BLE GATT、协议剖析引擎、LVGL 模拟器），仅不到 5% 属于 DSH 注册胶水。

## 决策

1. **彻底移除 DSH / Cordis 宿主绑定**：删除所有 `@deepseek-ai/*` 依赖、`cordis.patch.yml` 及 DSH 侧边栏注入代码，将 `packages/dsh-plugin` 重构为完全独立、零私有依赖的 **`packages/workbench`（`@omnilab-eda/workbench`）**。
2. **极简标准 `node:http` + `ws` 独立服务内核**：
   - 使用 Node 标准 `node:http` 与 `ws` 提供本地回环（仅监听 `127.0.0.1`）HTTP API、静态前端页面与 WebSocket 实时推送，保留 `trust-fence` 回环安全围栏与优雅关闭释放资源机制；
   - 提供轻量进程内 `ToolRegistry` 替代 `@deepseek-ai/dsh-tools`，供本地 Agent 与 `packages/mcp-hub` 统一复用。
3. **同步修补独立 Web 入口安全面**：
   - 开放独立 Web 服务前，将 `lvgl-bridge` 快照路由的模拟器可执行路径锁定到服务端启动配置（严禁从 HTTP 请求体任意指定可执行文件路径），并统一使用有界 JSON 请求体读取。

## 收益与影响

- 任何评委和硬件开发者只需 Node.js 20+ 与 pnpm，即可 `pnpm install && pnpm dev:web` 零门槛启动完整硬件开发与调试工作台；
- 仍通过 `packages/mcp-hub` 与 `packages/agent-router` 开放兼容 DSH、Codex、Claude Code、Antigravity、嘉立创专用 Agent 及全球主流大模型，不再绑定任何单一宿主。

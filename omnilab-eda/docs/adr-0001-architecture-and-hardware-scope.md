# ADR-0001：核心引擎与 DSH 宿主解耦及精简硬件架构取舍

- **日期**：2026-12-09
- **状态**：已采纳（Accepted）

## 背景

项目需在 **9 周内（截至 2027-02-12）** 完成全链路 AI 硬件开发平台研发、全球多模型横向评测以及一块自举真板（`OmniProbe-AI`）的设计、打样与实板联调。原有 `dsh-serial` 插件强耦合 `@deepseek-ai/cordis` 宿主，且初期硬件构想曾考虑引入独立 `RP2040` 实现硬件旁路 USB Host 总线抓包。

## 决策

1. **软件侧：采用「零宿主核心包 + 标准 MCP Hub + DSH 插件/独立 Web 入口」分层解耦**
   - 将嘉立创 EDA 读写（`eda-bridge`）、多模联调与 Virtual HIL（`hil-core`）、LVGL 工具链（`lvgl-studio`）独立为纯 Node/TS 包，统一由 `mcp-hub` 与 `agent-router` 对外开放 BYO-Agent 与 MCP 接口。
   - **收益**：未安装 DSH 的评委和外部 Agent（Claude Code / Codex / Antigravity / 嘉立创专用 Agent）均可零门槛一键复现并评测；同时完整保留 `dsh-plugin` 的既有能力与可视化体验。
2. **硬件侧：取消独立 `RP2040` 硬件旁路 USB 抓包，改为软件侧专项强化 USB 模块**
   - `OmniProbe-AI` 定版为 `ESP32-S3-WROOM-1-N16R8` + `CH343P` + `ST7789` 彩屏 + `INA219` + 3 组故障跳线 + 预留 `nRF52840` 邮票孔位（0Ω 隔离）。
   - USB 分析与抓包聚焦优化现有 `UsbPanel`（WebUSB 描述符合规审查、USB-CDC/Bulk 帧剖析、新增 `usb_inspect` / `usb_capture_read` Agent 工具），并以 ESP32-S3 原生 USB 口作为真机联调靶板。
   - **收益**：大幅降低 PCB 高速 90Ω 旁路布线难度、双 MCU 联调复杂度与 BOM 风险，确保首板高成功率并于 2027-01 中旬前拿回真板完成全闭环演示。

## 后果与约束

- 硬件侧 v1 不支持“无感知串接在两台第三方设备之间抓取原始 12Mbps/480Mbps USB 总线电信号”，文档与演示视频须如实说明定位边界（软件侧 WebUSB/WebHID 协议与描述符分析 + 板载原生 USB-CDC/HID 联调）。
- 若后期迭代有需要，仍可通过外部 USB 分析仪接入 `hil-core` 的可插拔 Dissector 接口扩展。

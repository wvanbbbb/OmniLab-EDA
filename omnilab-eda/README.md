# OmniLab-EDA

> **#嘉立创EDA AI生态热身赛**  
> 基于 **嘉立创 EDA CLI** 与 **`.eprj3` 工程文件** 的开放式多 Agent 软硬件开发与在环联调闭环平台（**BYO-Agent + MCP Hub + 多模调试工作台 + 自举实板验证**）。

## 项目愿景与核心闭环

`OmniLab-EDA` 以嘉立创 `.eprj3` 工程文件与 EDA CLI 为统一事实源（Single Source of Truth），打通硬件研发六大阶段，并开放支持自选接入任意 Agent、第三方框架（DSH / Claude Code / Codex / Trae / Google Antigravity / 嘉立创专用 Agent）与全球主流大模型厂商：

1. **器件选型（Component Selection）**：基于立创基础库/高频料与电气约束输出结构化 BOM 与替代建议；
2. **原理图生成与深度电路分析（Schematic Gen & Circuit Audit）**：通过 EDA CLI 生成/增量修改原理图，执行超越基础 ERC 的电源树、电平域、上拉/去耦与 ESD 语义审查；
3. **MCP Layout 接入（`layout-mcp`）**：标准化暴露 PCB 板框、规则写入、分区布局与 DRC 核验接口，支持挂载外部 Layout MCP Server；
4. **3D 外壳与产品外观生成（`enclosure-3d`）**：自动提取 `.eprj3` PCB 板框、Type-C、彩屏窗口与排针 3D 坐标，生成精确开孔的参数化 OpenSCAD/STL 可打印外壳及产品级 3D 外观效果图；
5. **固件 & 板载彩屏 LVGL 生成（`lvgl-studio`）**：自动抽取引脚生成 `board_pins.h`、驱动骨架与板载 ST7789 彩屏 LVGL 代码（内置无头真 LVGL 模拟器出图）；
6. **多模在环联调与故障反推 ECO（`hil-core` + `workbench`）**：独立开源的 Web 硬件开发与调试工作台（零私有宿主依赖），集成物理串口、无线串口（TCP/WS/MQTT）、WebUSB/WebHID 与 **Virtual HIL 无硬件虚拟故障仿真桩**；捕获异常后联合 `.eprj3` 网表反推物理根因，调用 EDA CLI 自动修复/批注、输出 ECO 并重跑 ERC 归零。

同时，本项目使用自身工具链设计并打样一块开源多功能调试开发板 **`OmniProbe-AI`**（`ESP32-S3-WROOM-1` + `CH343P` + `ST7789` IPS 彩屏 + `INA219` 供电监测 + 全功能 IO 排针 + 物理故障注入跳线 + 预留 `nRF52840` BLE Sniffer 位），完成真实物理世界自举闭环验证。

---

## 仓库目录结构

```text
omnilab-eda/
├── packages/
│   ├── eda-bridge/       # 嘉立创 EDA CLI 封装 + .eprj3 双向解析/修改/ECO/ERC 事务层
│   ├── mcp-hub/          # 标准化硬件 MCP Server（EDA / 选型 / Layout 适配 / 3D 板壳 / HIL）
│   ├── agent-router/     # BYO-Agent 自选接入路由 + 全球多模型 Provider 与横向 Benchmark
│   ├── hil-core/         # 串口/无线/USB/BLE 联调与协议剖析内核 + Virtual HIL 虚拟故障桩
│   ├── lvgl-studio/      # 板载彩屏 LVGL Spec→Code 生成与无头真 LVGL 模拟器封装
│   └── workbench/        # 独立开源多模硬件开发与调试 Web 工作台（零 DSH 依赖，127.0.0.1 开箱即用）
├── hardware/
│   └── omniprobe-ai/     # 本工具自举设计的 OmniProbe-AI .eprj3 工程、BOM、3D 外壳与 ECO 记录
├── firmware/
│   └── omniprobe-fw/     # 由 .eprj3 引脚映射驱动生成的 OmniProbe-AI 固件与 LVGL 仪表盘
├── eval/
│   ├── cases/            # ≥5 个标准化可一键运行测试案例（含正常与异常闭环）
│   └── benchmark/        # 全球多模型厂商同口径实测脚本与可审计运行 Trace
└── docs/                 # 目标验收表、立项说明、大众评审任务卡与开发日志
```

---

## 目标验收表（对标立项目标 · 持续更新）

| ID | 核心目标 | 权重 | 状态 | 验收证据位置 |
| --- | --- | --- | --- | --- |
| **G1** | 嘉立创 EDA 双向桥接底座（`.eprj3` + CLI 事务级读写/ERC） | 20% | 进行中 | `packages/eda-bridge` |
| **G2** | 开放式 BYO-Agent 路由与 6 阶段硬件 MCP Hub（≥6 家全球模型实测） | 20% | 进行中 | `packages/agent-router`, `packages/mcp-hub`, `eval/benchmark` |
| **G3** | 器件选型 + 原理图生成/语义审查 + MCP Layout 规则 + 3D 板壳/外观生成 | 20% | 进行中 | `eval/cases/tc-01`, `eval/cases/tc-02` |
| **G4** | `.eprj3` 驱动的固件/LVGL 彩屏生成与独立多模联调工作台（零宿主依赖 + Virtual HIL） | 20% | 进行中 | `packages/hil-core`, `packages/workbench`, `eval/cases/tc-03` |
| **G5** | 异常故障反推 → EDA CLI 自动改版闭环 & `OmniProbe-AI` 真板自举验证 | 20% | 进行中 | `hardware/omniprobe-ai`, `eval/cases/tc-04`, `eval/cases/tc-05` |

---

## 快速开始（开发环境）

```bash
# 环境要求：Node.js >= 20, pnpm >= 10
pnpm install
pnpm test
```

> 详细的一键复现案例、多模型 Benchmark 运行命令与 `OmniProbe-AI` 真机演示视频将随各阶段迭代持续补齐于本 README 与 `docs/`。

---

## 许可证

MIT License.

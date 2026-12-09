# Tech Spec — OmniLab-EDA 技术架构与硬件设计规范

- **版本**：v1.0
- **状态**：Baseline
- **关联文档**：[prd.md](./prd.md) · [api.md](./api.md) · [task.md](./task.md)

---

## 1. 总体软件架构

采用 **pnpm Monorepo + 分层内核解耦 + MCP 标准化协议** 架构，完全**去除 DSH / Cordis 私有宿主依赖**（见 `docs/adr-0002-standalone-workbench.md`），实现“一套零私有依赖的核心引擎同时服务独立 Web 硬件调试工作台（`packages/workbench`）、独立 CLI 与任意外部 Agent（经由 MCP）”。

```mermaid
flowchart TB
    subgraph Clients["独立交互与开放接入层（零私有宿主依赖）"]
        CLI["独立 CLI & 评测 Runner"]
        WebUI["独立 Web 硬件开发与调试工作台<br/>(packages/workbench · node:http + React)"]
        ExtAgent["任意外部 Agent / 宿主<br/>(Codex / Claude Code / Antigravity / DSH / 嘉立创Agent)"]
    end

    subgraph Orchestration["开放编排层"]
        Router["BYO-Agent Router & Multi-LLM Provider<br/>(packages/agent-router)"]
        MCP["Hardware MCP Hub<br/>(packages/mcp-hub)<br/>EDA / 选型 / Layout适配 / 3D板壳 / HIL"]
    end

    subgraph Core["零宿主依赖核心能力层"]
        EDA["EDA Bridge (.eprj3 解析 + EDA CLI 事务层)<br/>(packages/eda-bridge)"]
        HIL["HIL Core (串口/无线/USB/BLE + Virtual HIL)<br/>(packages/hil-core)"]
        LVGL["LVGL Studio (Spec→C + 真LVGL无头渲染)<br/>(packages/lvgl-studio)"]
    end

    subgraph Physical["真实工程与硬件载体"]
        JLC["嘉立创 EDA 专业版 CLI & .eprj3"]
        Board["OmniProbe-AI 实板 / Virtual HIL 仿真桩"]
    end

    CLI & WebUI --> Router
    ExtAgent --> MCP
    Router --> MCP
    MCP --> EDA & HIL & LVGL
    WebUI --> HIL & LVGL & EDA
    EDA <--> JLC
    HIL <--> Board
```

### 1.1 依赖方向规则（严禁循环依赖）
- `eda-bridge`、`hil-core`、`lvgl-studio` 为底层纯 TypeScript/Node 核心包，**严禁反向依赖** `mcp-hub`、`agent-router` 或 `workbench`。
- `mcp-hub` 仅依赖核心层包，对外暴露标准 MCP stdio / HTTP-SSE 协议。
- `agent-router` 负责阶段路由、提示词模板、多厂商模型 Provider 适配与 Benchmark 记录，通过统一接口调用 `mcp-hub` 与外部用户自选 MCP（如外部 Layout MCP）。
- `workbench` 为独立开源 Web 调试与开发工作台（零 `@deepseek-ai/*` 依赖，内置极薄 `node:http` + `ws` 服务端与 React 前端），逐步将串口、网络、USB 剖析、LVGL 逻辑下沉复用至 `hil-core` 与 `lvgl-studio`，保持 100% 单元测试通过。

---

## 2. 各核心包技术设计

### 2.1 `packages/eda-bridge`（嘉立创 EDA 双向桥接与事务层）
1. **`.eprj3` 解析器（Read Side）**：
   - 解析 `.eprj3` 压缩包/文档结构，提取原理图页、器件（位号、器件名、封装、立创料号、引脚列表）、网络表（Net → `[{ refDes, pinNumber, pinName }]`）、PCB 板框多边形、器件 2D/3D 放置坐标与外设限高。
   - 生成紧凑的 **Hardware Context Graph（HCG）**，支持按子系统切片（如 `power` / `uart` / `i2c` / `spi_display` / `usb`），防止大工程撑爆大模型上下文窗口。
2. **嘉立创 EDA CLI 适配层（Write & Verify Side）**：
   - 封装对本机嘉立创 EDA 专业版 CLI（及 `easyeda-cli-skill` 暴露能力）的调用，严格检测本机安装状态与版本，不静默伪造输出。
   - **原子事务保护（Snapshot → Dry-Run → Apply → Verify → Rollback）**：
     - 每次写操作前自动备份原 `.eprj3` 至 `.omnilab-snapshots/<txId>/`；
     - 先输出结构化 `EcoPatchPlan`（预览受影响器件、网络与属性变更）；
     - 执行写入后自动拉起 ERC / DRC 校验；若命令异常或引入致命破坏，支持一键回滚至快照。
3. **语义级电路分析器（Rule + AI 混合架构）**：
   - **确定性规则层（高置信、零幻觉）**：检查 UART TX-TX / RX-RX 未交叉、I2C 总线缺少上拉电阻、跨电压域（如 5V 直连 3.3V 非耐压脚）、电源引脚未接去耦电容、USB D+/D- 缺少 ESD 保护或串联电阻异常。
   - **AI 深度语义层**：将 HCG 子图 + 确定性规则发现交给自选电路分析 Agent，结合器件规格书推理电源时序、功率余量与隐性设计隐患。

### 2.2 `packages/mcp-hub`（六阶段标准硬件 MCP 中枢）
提供模块化 MCP Server（支持单进程聚合启动或按域独立启动）：
- `eda-mcp`：项目解析、子图切片、原理图生成/增量修改、ECO 写回、ERC 查询、事务回滚。
- `bom-mcp`：按电气需求与立创基础库/高频料规则检索与校验 BOM。
- `layout-mcp`：读写 PCB 板框/器件位置/规则约束（线宽、间距、差分对）与 DRC 报告；**支持配置代理转发至外部第三方 Layout MCP Server**。
- `enclosure-mcp`：从 HCG 提取板框、固定孔、Type-C、ST7789 屏幕窗口与排针 3D 坐标，生成精确开孔的 OpenSCAD 脚本（`.scad`），若本机装有 OpenSCAD CLI 则编译导出 `.stl` 并校验几何对齐偏差 `< 0.2mm`；同时生成多模态 3D 产品外观渲染请求。
- `hil-mcp`：串口/无线/USB/BLE 读流、受控诊断命令执行、Virtual HIL 故障场景加载、软硬联合根因诊断触发。

### 2.3 `packages/agent-router`（BYO-Agent 路由与多模型评测）
- **配置驱动的阶段路由（`omnilab.config.json`）**：
  - 6 个阶段（`component-select` / `schematic-audit` / `layout-mcp` / `enclosure-3d` / `firmware-lvgl` / `hil-debug-eco`）均可独立指定 `provider`、`model`、`baseUrl`、`apiKeyEnv` 或外部 `agentEndpoint` / `mcpServer`。
- **统一 Provider 抽象**：
  - 核心走标准 OpenAI-Compatible Chat Completions + Tool Calling 协议（一次适配覆盖 DeepSeek、OpenAI、Qwen、GLM、Kimi、Doubao、MiniMax、xAI、OpenRouter、本地 Ollama 等），另提供 Anthropic / Gemini 原生或兼容适配。
- **同口径 Benchmark Runner**：
  - 锁定同一代码版本与同一组 `eval/cases/tc-01..05`，依次遍历已配置的多家模型厂商，自动记录每次调用的 `modelName`、`modelVersion`、Token/耗时、工具调用轨迹（JSONL Trace）与客观 Pass/Fail 判定，导出 `eval/benchmark/report.md`。

### 2.4 `packages/hil-core` 与 `packages/workbench`（独立多模联调与 USB 专项优化）
1. **Virtual HIL 虚拟故障仿真桩**：
   - 基于真实的 `.eprj3` 拓扑生成确定性虚拟设备会话，支持 4 类核心故障注入模式：
     - `uart_tx_rx_swapped`（TX/RX 未交叉导致握手静默超时）
     - `i2c_missing_pullup`（INA219 读取全 `0xFF` / NAK）
     - `power_rail_droop`（目标板供电跌落触发欠压复位日志循环）
     - `baud_mismatch_garbage`（晶振/波特率偏差导致乱码帧）
   - 保证所有评委在无实体硬件环境下 100% 复现闭环。
2. **软件侧 USB 模块专项优化（替代硬件 USB 抓包）**：
   - 在 `packages/workbench/src/client/usb.ts`、`UsbPanel.tsx` 与 `protocol/dissectors/` 基础上：
     - 修复配置号写死、切换接口未重算端点、`setInterval` 重叠读与忽略写入返回值等已知问题；
     - 增加 **USB 描述符异常核查器**（规范感知的 `bMaxPower` 校验、端点最大包长与接口类合规性）；
     - 新增 **USB-CDC 与通用 Bulk/Interrupt 帧剖析器**及实时吞吐速率统计；
     - 在用户显式开启会话共享后向 Agent 暴露安全工具 `usb_inspect` 与 `usb_capture_read`（默认排除键鼠原始键击上传）。
3. **零 DSH 依赖独立 Web 服务端**：
   - `packages/workbench` 直接基于 `node:http` + `ws` 启动（仅监听 `127.0.0.1`，支持优雅退出释放串口/网络资源），通过 `pnpm dev:web` 即可在浏览器直接打开完整调试台；
   - 同步加固 `/serial/api/lvgl/snapshot`：模拟器可执行路径锁死在服务端启动配置（严禁从请求体传入任意 `simPath`）并统一使用有界 JSON 读取。

### 2.5 `packages/lvgl-studio`（板载彩屏 UI 工具链）
- 渐进抽离 `workbench/src/lvgl-bridge.ts`、`src/client/lvgl/*` 与 `sim/`：
  - 输入 `.eprj3` 提取的屏幕型号（`ST7789 240×320` 或 `240×280`）与监控指标清单 → 自动生成 LVGL Spec JSON → 编译为 LVGL v8/v9 C 代码 → 调用无头真 LVGL 模拟器输出 PNG 快照并同步写入 `firmware/omniprobe-fw/`。

---

## 3. 自举硬件架构：`OmniProbe-AI`（精简稳健版）

### 3.1 设计目标与关键取舍
- **尺寸**：≤ `100mm × 60mm`，2 层或 4 层沉金板，全部选用立创基础库/高频高库存料，确保 **2026-12 下旬完成打样、2027-01 中旬前拿回实板调试**。
- **关键取舍**：**不引入 RP2040 / FPGA 做硬件 USB Host 旁路抓包**，避免 90Ω 差分旁路布线与额外芯片固件拖累周期；USB 分析全部由上位机升级版 USB 插件承接。

### 3.2 硬件功能框图与核心芯片

| 模块 | 选型 | 关键电气与接口设计 |
| --- | --- | --- |
| **主控核** | `ESP32-S3-WROOM-1-N16R8` | 16MB Flash + 8MB PSRAM；负责 Wi-Fi 无线串口、原生 USB-CDC/HID、ST7789 SPI 彩屏驱动、INA219 读取与全功能 IO 二次开发 |
| **独立 USB-UART 桥** | `CH343P` | 独立 Type-C 口，支持自动下载与外部目标板高速串口调试（跳线切换“本板下载/外部串口工具”双模式） |
| **板载彩屏** | `ST7789V` 2.0" / 1.69" IPS SPI 彩屏 | 4 线 SPI（最高 40MHz）+ 背光 PWM 控制，实时显示模式、串口吞吐、无线 IP、供电曲线 |
| **供电与监测** | 双 Type-C + `SY8089`/`ME6211` 3.3V LDO/Buck + `INA219` + `USBLC6-2SC6` | 实时测量目标供电电压/电流/功率；USB D+/D- 均配低容值 ESD 防护 |
| **故障注入区（演示核心）** | 3 组 2.54mm 跳线帽 | ① `JP_UART_SWAP`（正常交叉 vs 故意 TX-TX 直连）；② `JP_I2C_PU`（I2C 4.7kΩ 上拉通断）；③ `JP_TGT_PWR`（目标供电限流/断开） |
| **BLE Sniffer 扩展位（P1）** | 预留 `nRF52840` 邮票孔模组焊盘/排针位 | 独立 `0Ω` 电阻供电隔离，主板点亮不受其影响；焊接后可刷 BLE 5.3 空口 Sniffer 固件 |
| **二次开发排针** | 两侧标准 2.54mm 排针 | 引出剩余 GPIO、UART、I2C、SPI、ADC、PWM、3.3V、5V、GND |

---

## 4. 安全与容错策略

1. **Trust Fence**：沿用并覆盖所有新增 `/eda/api/*`、`/hil/api/*` 路由，仅放行本地回环可信来源，拒绝跨站请求。
2. **凭据隔离**：所有模型 API Key 与 MQTT 凭据仅存于内存/环境变量，严禁写入 `.omnilab-snapshots`、Benchmark Trace 或日志。
3. **写操作护栏**：所有 EDA CLI 写操作默认先产出 Dry-Run Diff；`hil-core` 默认对未授权物理串口保持只读，主动发包/改配置须经会话显式允许。

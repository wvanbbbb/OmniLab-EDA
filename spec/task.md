# Task Plan — OmniLab-EDA 里程碑与 WBS 任务拆解

- **周期**：2026-12-08 → 2027-02-12（9 周冲刺）
- **状态图例**：`[ ]` 待开始 · `[/]` 进行中 · `[x]` 已完成
- **原则**：优先确保所有 **P0 核心任务** 100% 闭环落地（保证加权完成度远超 80%），严守 [AGENTS.md](../AGENTS.md) 中的卡帕西原则与红线。

---

## Milestone 0：工程冷启动与官方前置验证（Week 1 · 12.08 – 12.14）

- [x] **T0.1** 建立 `omnilab-eda` Monorepo 骨架并完整迁移 `dsh-serial` 干净源码至 `packages/dsh-plugin`
- [x] **T0.2** 完成项目 `AGENTS.md`、`spec/*` 全套规格与 `docs/*` 工程文档初始化
- [x] **T0.3（P0 · 去 DSH 化独立工作台重构）** 已由 Codex（`gpt-6.1-sol`）将 `packages/dsh-plugin` 干净重构为零 `@deepseek-ai/*` 私有依赖的独立开源工作台 `packages/workbench`（`@omnilab-eda/workbench`），以 `node:http` + `ws` + `ToolRegistry` 替代 Cordis 宿主、同步加固 `lvgl-bridge` 快照路径安全面，并经架构师验证 `pnpm install / typecheck / build / test`（44 文件 / 713 项全绿，源码与锁文件私有引用均为 0，独立 HTTP 冒烟通过）
- [x] **T0.4a（P0 · 环境与 CLI Explore）** 安装 `easyeda-cli` Skill（同步 `.agents`/`.codex`/`.claude`），升级至 `JLCEDA Pro 4.1.126.e878aa07`，实测 `doctor`、`--help`、`format validate`、`--mcp` 并沉淀至 `docs/eda-cli-notes.md` 与 `spec/api.md`
- [x] **T0.4b（P0 · 官方前置练习 & Golden Fixture）** 已由 Codex Subagent 实机整改完成 `eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6/`（4 大边框分区模块、19 类真实立创料号、25 器件、117 段正交直连导线、30 个规范电源/地符号；ERC 0 错误、`OBJECTOUTSIDESHEET = 0`、`NETOBJECTONGRID = 0`、0 器件重叠、PADS 80/80 零不匹配、5 个源文件严格 `format validate` 0 错、CLI 会话 0 残留），并经架构师视觉审图（`schematic.png`）签收通过
- [ ] **T0.5（P0）** 人类开发者创建 GitHub 公开仓库并提交官网《报名立项申报表》

**M0 DoD**：`packages/workbench` 零私有依赖、独立可启动且基线测试全绿；`F-555` Golden Fixture 验收签收；完成官网立项提交。

---

## Milestone 1：嘉立创 EDA 双向桥接底座（Week 2–3 · 12.15 – 12.28）

- [x] **T1.1（P0）** 在 `packages/eda-bridge` 实现 `.eprj3` 真实解析器（`record-stream.ts` + `eprj3-parser.ts`），输出符合 `spec/api.md` 的 `HardwareContextGraph`（已通过 F-555 真样本 25 器件 / 18 网络与黄金 PADS 网表 100% 交叉断言，无 PCB 数据也可仅凭原理图几何重建全量网表，并支持 `BOARD` mil 路径板框提取）
- [x] **T1.2（P0）** 实现 `sliceSubgraph` 子图切片器（按电源/UART/I2C/SPI/USB/屏幕切片控制上下文体积）
- [x] **T1.3（P0）** 原子事务与 CLI 适配已完成：`createSnapshot` / `rollbackSnapshot`（SHA-256 校验、Windows 文件锁重试、全事务互斥锁 `withProjectTransactionLock`）、`CliRunner`（零拉起安装版本前哨 `inspectCliInstallation >= 4.1.118` / `doctor` / `validateSourceFile` / `runErc` / `runDrc`，兼容扁平 ERC 与真实嵌套 PCB DRC 树）、真实 `.eprj3` 源文件 ECO 编辑器（`planSourceEco` 先规划后写回，支持 `update_param`、`add_annotation` 与孤立网络标签 `swap_net`；`add_component` / `set_pcb_rule` 明确报 `UNSUPPORTED_OP`），以及“快照 → 修改 → `format validate` → ERC → 失败整体回滚”闭环，默认 `dryRun: true` 先执行真实预检。真机验证（JLCEDA Pro 4.1.126，F-555 副本）ERC 0 错 1 警、R1 改写成功、无会话残留；单测已覆盖 UART `swap_net` 闭环与 71 条真实 PCB DRC 树解析。
- [x] **T1.4（P0）** 实现 6 条确定性语义级电路审查规则集（`UART_TX_RX_NOT_CROSSED`、`I2C_MISSING_PULLUP`、`CROSS_VOLTAGE_DOMAIN`、`MISSING_DECOUPLING_CAP`、`USB_MISSING_ESD`、`ESP32S3_OCTAL_PSRAM_CONFLICT`，14 项正反例单测全绿）
- [ ] **T1.5（P0）** 使用本工具链与嘉立创 EDA 设计 **`OmniProbe-AI` v1 原理图与 PCB**（ESP32-S3 + CH343P + ST7789 + INA219 + 3 组故障跳线 + 预留 nRF52840 模组位），完成 ERC=0 / DRC=0 并**于 12 月底前发嘉立创打样/SMT**

**M1 DoD**：`eda-bridge` 单测全绿，能真实解析并事务级修改 `.eprj3` 且复跑 ERC；`OmniProbe-AI` 首版投板打样发出。

---

## Milestone 2：开放 MCP Hub、3D 板壳与 BYO-Agent 路由（Week 3–4 · 12.22 – 01.04）

- [/] **T2.1（P0）** 在 `packages/mcp-hub` 实现标准 MCP Server：已注册 **11 个真实工具**（5 EDA + 2 Layout + 2 外壳原型 + 2 HIL：`hil_run_diag` / `board_fault_diagnose`）与 stdio 服务，默认 Dry-Run、结构化错误、快照与回滚复用真实 EdaBridge；`bom_select_components`、`layout_*`、`firmware_gen_pins`、`lvgl_generate_dashboard`、`hil_read_stream`、`usb_inspect` 待后续实现，不注册伪工具。
- [x] **T2.2（P0）** 已在 `packages/mcp-hub` 实现 `layout_read_constraints` / `layout_write_rules` 适配器（支持板框/原点/分区/总线读取、SHA-256 快照与全事务锁原子写入 `pcb/omnilab-layout-rules.json`、可选 DRC 复验与失败回滚，以及外部 Streamable HTTP Layout MCP 代理与超时自动降级；注：本地 sidecar 规则与原生 `.epcb2` 布线修改边界已明确标注）
- [/] **T2.3（P0）** `enclosure-3d` 已完成几何精度升级与独立验收：板框非零原点归一化、封装/屏幕尺寸推导、旋转与正反面适配、M2–M5 安装孔立柱生成、独立解析 `.scad` 文本的 `< 0.2mm` 开孔偏差断言与非空 STL 校验全部通过（真机 OpenSCAD `.stl` 编译与多模态成图调用待有环境时实跑）
- [x] **T2.4（P0）** 已在 `packages/agent-router` 实现 6 阶段 BYO-Agent 路由配置校验、4 协议多厂商 Provider 适配器（`openai-compatible` / `anthropic` / `gemini` / `custom-agent-http`）、环境变量凭据守卫与脱敏器、对接 `mcp-hub` 的真实 Tool Calling 循环、去重计分多模型 Benchmark Runner、`.env.example` / `omnilab.config.example.json` 模板与 `pnpm eval:benchmark` 入口（4 文件 / 15 项测试全绿）

**M2 DoD**：任意 MCP 客户端或自选 Agent 可按阶段调通选型、电路分析、Layout 规则写入与 3D 外壳生成。

---

## Milestone 3：HIL 内核抽离、软件 USB 强化与 LVGL/固件闭环（Week 4–5 · 12.29 – 01.11）

- [ ] **T3.1（P0）** 从 `workbench` 渐进抽离可复用的串口/网络/协议剖析逻辑至 `packages/hil-core`，并保证 `workbench` 原有测试 100% 通过
- [x] **T3.2（P0）** 已在 `packages/hil-core` 实现 **Virtual HIL 虚拟故障仿真桩**（覆盖 `uart_tx_rx_swapped`、`i2c_missing_pullup`、`power_rail_droop`、`baud_mismatch_garbage` 四类故障与 `auto` / `healthy` 模式，全部显式标记 `backend: 'virtual'`）及 `diagnoseBoardFaults` HCG 根因诊断器（16 项单测全绿）
- [ ] **T3.3（P0）** 专项优化 `workbench` 软件侧 USB 模块：修复配置/端点与轮询问题、规范感知的 `bMaxPower`/端点核查、USB-CDC/Bulk 帧剖析、以及经显式会话授权的 `usb_inspect` / `usb_capture_read` 工具
- [ ] **T3.4（P0）** 抽离/增强 `packages/lvgl-studio` 与 `firmware_gen_pins`：从 `OmniProbe-AI` `.eprj3` 自动生成 `board_pins.h` 与 ST7789 彩屏 LVGL 仪表盘代码，经真 LVGL 无头模拟器输出 PNG 快照
- [/] **T3.5（P0）** 在 `packages/workbench` 中新增 EDA 拓扑查看、语义电路审查、3D 板壳预览与故障反推 ECO 面板（已完成工业级 Studio Shell + 接入 `@omnilab-eda/eda-bridge`：`/eda/api/doctor`、`/eda/api/inspect`、`/eda/api/audit`、`eda_inspect_project` / `eda_circuit_audit` 工具与 `EdaPanel` 实时 `.eprj3` 网表/子图/BOM/6 规则审查；待接入 3D 板壳预览与故障反推 ECO）

**M3 DoD**：零私有宿主依赖、不接硬件也能一键启动 `pnpm dev:web` / CLI 跑通完整“解析 → 生成 → Virtual HIL 故障捕获 → 反推修图 ECO”闭环。

---

## Milestone 4：真板回板 Bring-up 与 5 大标准测试案例固化（Week 6 · 01.12 – 01.18）

- [ ] **T4.1（P0）** `OmniProbe-AI` 实板回板焊接与分阶段点亮（电源 → INA219 → CH343P 串口 → ESP32-S3 无线串口/原生 USB → ST7789 LVGL 彩屏 → 3 组故障跳线验证）
- [ ] **T4.2（P0）** 编写 `firmware/omniprobe-fw` 完整联调固件（使用自动生成的 `board_pins.h` 与 LVGL 界面，实现无线串口透传、INA219 遥测上报、USB-CDC/HID 测试模式）
- [/] **T4.3（P0）** 在 `eval/cases/` 固化 **TC-01 ~ TC-05** 五大一键可运行标准测试案例与自动断言脚本（已完成 `eval/cases/run.mjs` 入口与 **`TC-02`（Layout 规则 + 非零原点 3D 外壳独立 `<0.2mm` 校验）** + **`TC-04`（故障反推闭环）** 两个完整案例均实测 PASS；TC-01/03/05 待补齐）
- [ ] **T4.4（P1 进阶）** 若进度宽裕，焊接预留的 `nRF52840` 模组并接入 BLE 5.3 空口 Sniffer 剖析视图

**M4 DoD**：实板完成全功能联调与跳线故障闭环演示；`eval/cases/` 五大案例自动化验证全绿。

---

## Milestone 5：全球多模型横向评测与社区提前内测（Week 7 · 01.19 – 01.25）

- [ ] **T5.1（P0）** 使用同一版本代码与 TC-01~05 跑通 **≥6 家（冲刺 8–12 家）全球主流模型厂商**，固化精确模型名/版本号、运行命令与 JSONL Trace 至 `eval/benchmark/`
- [ ] **T5.2（P0 · 社区影响力关键动作）** 在 OSHWHub 论坛、GitHub 等开源社区提前发布内测版与 `OmniProbe-AI` 开源资料，收集真实用户复现试用反馈与 Issue 并快速迭代修复

**M5 DoD**：产出完整可审计的多模型横向评测矩阵；获得真实社区试用反馈与迭代闭环。

---

## Milestone 6：大众任务卡打磨、演示视频与最终提交（Week 8–9 · 01.26 – 02.12）

- [ ] **T6.1（P0）** 按“大众评审任务卡”标准完善根目录中文 `README.md`、一键复现命令与《目标验收表》（核验核心目标加权完成度 ≥ 95%）
- [ ] **T6.2（P0）** 录制清晰演示视频（含目标场景、正常闭环、真板跳线注入故障反推改版闭环、限制与复现说明，简介带 `#嘉立创EDA AI生态热身赛`）
- [ ] **T6.3（P0）** 截稿前 2–3 天完成官网最终作品提交，并交叉检查 GitHub 仓库与视频链接匿名公开可访问性

### WO-02 (T3.2 / T2.1 / T4.3)

Implement explicit virtual HIL diagnostics, topology-correlated fault diagnosis, two HIL MCP tools, and TC-04 source ECO closure. DoD: four fault scenarios, topology-derived executable UART and spare I2C pull-up rewiring, snapshot/dry-run verification, and honest offline structural reporting without fabricated ERC. Host runs the workspace acceptance commands; sandbox must not execute pnpm or the EDA CLI.

### WO-03 (T2.4 / T5.1)

Implement six-stage BYO-Agent routing, four native HTTP provider adapters, bounded MCP tool loops, credential-safe JSONL traces, and vendor-deduplicated TC-04 benchmarks. Missing credentials produce skipped records, never PASS. Host retains pnpm and EDA CLI verification.


### WO-04 (T2.2 / T2.3 / TC-02)

Implement T2.2 local layout constraints/rule sidecar transactions and bounded external MCP fallback; T2.3 board-local geometry, independent emitted-SCAD alignment and non-empty STL validation; T4.3 TC-02 fixture and runner. Host runs pnpm acceptance; no sandbox pnpm or EDA CLI execution.

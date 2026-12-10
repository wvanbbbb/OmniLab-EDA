# OmniLab-EDA 项目交接文档

> **交接时间**：2026-12-11 07:55 (UTC+8)  
> **当前仓库根目录**：`c:\Users\went\Desktop\Pro_Jlc\OmniLab-EDA`（pnpm Monorepo，无嵌套子仓库）  
> **赛事截稿**：**2027-02-12**（剩余约 9 周；公开仓库 `README.md` 与演示视频简介必须保留 `#嘉立创EDA AI生态热身赛`，核心目标加权完成度须 ≥ 80%）  
> **适用对象**：后续接手的人类开发者或任意 AI Coding Agent（Antigravity / Codex / Claude Code / Cursor 等）

---

## 1. 项目定位与 5 条不可逾越的红线

- **项目定位**：以 **嘉立创 EDA CLI + `.eprj3`** 为唯一事实源，构建开放式 **BYO-Agent + 6 阶段硬件 MCP 生态工作台**（器件选型 → 原理图生成与语义审查 → Layout MCP → 3D 板壳与外观 → 固件/LVGL 彩屏 → 多模 HIL 联调与故障反推 ECO 修复），并由自研开发/调试板 **`OmniProbe-AI`**（`ESP32-S3-WROOM-1-N16R8` + `CH343P` + `ST7789 IPS 彩屏` + `INA219` + 3 组物理故障跳线 + 预留 `nRF52840` BLE Sniffer 焊盘；**硬件侧不引入 RP2040 USB 抓包，USB 分析统一在软件侧深化**）完成软硬自举验证。
- **最高行为规范**：开工前必读 [AGENTS.md](../AGENTS.md)，严格遵守 5 条红线：
  1. **🚫 严禁执行任何 `git` 命令**，严禁读写或删除 `.git/` 目录（一切 Git 操作仅由人类开发者手动执行）。
  2. **🚫 严禁造假与硬编码伪造结果**（解析、ERC/DRC、3D 几何偏差、STL、多模型评测均须真实执行；Virtual HIL 必须显式标记 `backend: 'virtual'`；离线或无 API Key 时严禁伪造 PASS）。
  3. **🚫 严禁削弱安全围栏或泄露凭据**（保留 `packages/workbench/src/trust-fence.ts`，所有 API Key 一律经环境变量名 `apiKeyEnv` 注入且落盘 Trace 全量脱敏；所有 `.eprj3`/规则写操作须默认 `dryRun: true`、全事务互斥锁 + SHA-256 快照、失败自动回滚）。
  4. **🚫 严禁弱化赛事 P0 目标或删除参赛话题标签**。
  5. **🚫 严禁引入 `@deepseek-ai/*` / `cordis` 私有宿主依赖**，严禁删除根目录 [pnpm-workspace.yaml](../pnpm-workspace.yaml) 中的 `allowBuilds: { '@serialport/bindings-cpp': false }`。

---

## 2. 当前工程全景与实装进度（截至 2026-12-11）

### 2.1 六大工作区包状态（5/6 已实装，1/6 待抽离）

| 包名 | 状态 | 测试规模 | 核心能力与边界 |
| --- | --- | ---: | --- |
| `@omnilab-eda/eda-bridge` | **已实装** | 5 文件 / 61 项 | `.eprj3` 文本记录流解析（输出 HCG，含板框与无 PCB 原理图网表重建）、6 域子图切片、6 条确定性电路审查规则、SHA-256 原子快照与全事务互斥锁（`withProjectTransactionLock`）、`planSourceEco` 真预检 `dryRun`、`update_param` / `add_annotation` / 孤立支线 `swap_net`、`inspectCliInstallation` 零拉起版本前哨（`>= 4.1.118`）、扁平 ERC + 嵌套 PCB DRC 树解析（已覆盖 71 条真实 PCB 报告）。`add_component` / `set_pcb_rule` 明确报 `UNSUPPORTED_OP`。 |
| `@omnilab-eda/hil-core` | **已实装** | 2 文件 / 16 项 | 仅单向依赖 `eda-bridge`；落地 4 类故障 **Virtual HIL 仿真桩**（`uart_tx_rx_swapped` / `i2c_missing_pullup` / `power_rail_droop` / `baud_mismatch_garbage` + `auto` / `healthy` + `createVirtualHilSession`，全部显式标记 `backend: 'virtual'`）与 HCG 驱动的 `diagnoseBoardFaults` 根因诊断器（含电压域安全校验）。注：`workbench` 既有串口/网络剖析代码尚未下沉至此包（T3.1 待做）。 |
| `@omnilab-eda/mcp-hub` | **已实装** | 3 文件 / 24 项 | 标准 JSON-RPC 2.0 `stdio` MCP Server（`omnilab-mcp`），统一 `{ ok, data \| error }` 响应信封，已注册 **11 个真实工具**（无伪工具）：<br>• **EDA (5)**：`eda_doctor`、`eda_inspect_project`、`eda_circuit_audit`、`eda_apply_eco`、`eda_rollback`<br>• **Layout (2)**：`layout_read_constraints`、`layout_write_rules`（全事务快照写回 sidecar 规则 + 可选 DRC + 外部 Streamable HTTP Layout MCP 代理超时降级）<br>• **3D 板壳 (2)**：`enclosure_generate_scad`（非零原点归一化、封装/屏幕尺寸推导、旋转与正反面、M2–M5 安装孔、独立 `.scad` 文本 `<0.2mm` 解析校验、非空 STL 检查）、`enclosure_render_prompt`<br>• **HIL (2)**：`hil_run_diag`（`physical` 诚实报 `HIL_UNAVAILABLE`）、`board_fault_diagnose` |
| `@omnilab-eda/agent-router` | **已实装** | 4 文件 / 15 项 | 6 阶段 BYO-Agent 路由配置校验、`apiKeyEnv` 环境变量名守卫、全链路递归脱敏器（含报错与失败 Trace）、4 协议统一适配器（`openai-compatible` / `anthropic` / `gemini`[仅走 `x-goog-api-key` 请求头] / `custom-agent-http`）、对接 `mcp-hub`（内存或外部 Streamable HTTP）的真实 Tool Calling 循环、同厂商去重计分 Benchmark Runner。 |
| `@omnilab-eda/workbench` | **已实装** | 46 文件 / 741 项 | 零私有依赖独立开源 Web 调试工作台（`node:http` + `ws` + React Studio 11 视图，完整保留串口/无线 TCP·UDP·MQTT/USB·HID/BLE/LVGL 与 `trust-fence`）；已接入只读 `EdaPanel` 与 `/eda/api/doctor|inspect|audit`（已移除 15s 自动轮询，改为手动按需探测且零弹窗）。待办：T3.3 软件 USB 5 项缺陷修复、T3.5 接入 3D 预览与故障反推 ECO 面板。 |
| `@omnilab-eda/lvgl-studio` | **待抽离** | 0 项 | 仅 `package.json` 占位；LVGL Spec→C、Image2C 与无头真模拟器源码当前仍在 `packages/workbench/` 中，待 T3.4 抽离并补齐 `.eprj3 → board_pins.h` 链路。 |

### 2.2 硬件、固件、夹具与标准验收案例状态

| 目录 | 状态 | 核心事实 |
| --- | --- | --- |
| `eval/fixtures/jlc-555-breath/` | **已完成** | 官方前置黄金夹具 F-555（4 分区边框、19 立创料号、25 器件、18 网络、ERC 0 错、PADS 80/80 零不匹配、视觉审图通过；PCB 未布线留存 71 条 Connection Error 用于 DRC 树测试）。 |
| `eval/cases/tc-02/` | **已完成并 PASS** | `omniprobe-layout.eprj3`（非零原点 `(10, 20)`、`80×50mm` PCB、4 个 M3 安装孔、`J1`/`DS1`/`J2`）；`pnpm.cmd eval:run tc-02` < 1s PASS。 |
| `eval/cases/tc-04/` | **已完成并 PASS** | `omniprobe-faulty.eprj3`（注入 UART 未交叉 + I2C 上拉断开）；`pnpm.cmd eval:run tc-04 --backend virtual` < 1s PASS（`offline-structural`，支持 `--live-erc` 真机 ERC）。 |
| `eval/cases/tc-01 / 03 / 05` | **待实现** | 尚未固化；其中 `TC-03` 紧随 WO-05（`lvgl-studio` + `board_pins.h`）即可打通。 |
| `eval/benchmark/` | **底座就绪** | 已落地 [eval/benchmark/run.mjs](../eval/benchmark/run.mjs)、[.env.example](../.env.example)、[omnilab.config.example.json](../omnilab.config.example.json)（8 家独立厂商模板）；待填入真实多厂商 API Key 跑通 T5.1 实测并固化 `results/*.jsonl`。 |
| `hardware/omniprobe-ai/` | **未开始（⚠️ 时间红线）** | 仅 `.gitkeep`。**必须在 2026-12 底前完成原理图/PCB 设计并投板嘉立创打样/SMT**（T1.5），否则影响 2027-01 中旬实板 Bring-up 与演示视频。 |
| `firmware/omniprobe-fw/` | **未开始** | 仅 `.gitkeep`，依赖 `board_pins.h` 生成与实板硬件定义。 |

### 2.3 最新宿主机全量验收基线（2026-12-11 00:33，100% 绿灯）

- `pnpm.cmd build`：**0 错误**（`eda-bridge`、`hil-core`、`mcp-hub`、`agent-router`、`workbench` ESM & IIFE）
- `pnpm.cmd typecheck`：**0 错误**（5 个实装包）
- `pnpm.cmd test`：**60 个测试文件 / 857 项测试全部通过**（0 失败、0 回归）
- `pnpm.cmd check:eda`：**60ms** 零拉起版本检测通过
- `pnpm.cmd eval:run tc-02`：**`# TC-02 PASS`**（< 1s，0 弹窗）
- `pnpm.cmd eval:run tc-04 --backend virtual`：**`# TC-04 PASS`**（0.79s，0 弹窗）
- `pnpm.cmd eval:benchmark -- --dry-check`：8 家独立厂商校验通过（无密钥时零网络请求、不伪造 PASS）

---

## 3. 一键验证与常用命令（Windows PowerShell）

> ⚠️ 本机 PowerShell 默认执行策略禁止加载 `.ps1` 脚本，所有命令请使用 **`pnpm.cmd`** 和 **`codex.cmd`**（或 `npm.cmd run <script>`）。

```powershell
# 进入项目根目录
cd c:\Users\went\Desktop\Pro_Jlc\OmniLab-EDA
$env:CI='true'

# 1. 全工作区构建 → 类型检查 → 857 项单元测试（首次拉取请先 build 再 typecheck）
pnpm.cmd build
pnpm.cmd typecheck
pnpm.cmd test

# 2. 零弹窗检测本机嘉立创 EDA CLI 版本状态（通用工具不依赖嘉立创客户端）
pnpm.cmd check:eda
# 如需强门禁（版本 < 4.1.118 返回退出码 1）：
pnpm.cmd check:eda -- --strict

# 3. 运行已贯通的标准验收案例（无需实体板，均 < 1 秒完成）
pnpm.cmd eval:run tc-02
pnpm.cmd eval:run tc-02 --json
pnpm.cmd eval:run tc-04 --backend virtual
pnpm.cmd eval:run tc-04 --backend virtual --json
# 若本机升级到 JLCEDA Pro >= 4.1.118 并打开客户端，可加 --live-erc 实跑真机 ERC：
# pnpm.cmd eval:run tc-04 --backend virtual --live-erc

# 4. 校验多模型评测配置（零网络请求、零密钥泄漏）
pnpm.cmd eval:benchmark -- --dry-check

# 5. 启动独立 Web 硬件调试与 EDA 工作台（监听 127.0.0.1，0 弹窗）
pnpm.cmd dev:web
```

---

## 4. 下一阶段待办与推荐工单排期

### 4.1 人类开发者手动项（最高优先级关注）
- [ ] **手动 Git 提交存档**：当前已连续交付 WO-01 / WO-02 / WO-02b / WO-03 / WO-04（857 项测试全绿），请人类开发者尽快手动 `git status` 检查并提交存档。
- [ ] **T0.5（公开仓库与官网报名立项）**：创建 GitHub 公开仓库、手动推送代码并在大赛官网提交《报名立项申报表》。
- [ ] **T1.5（⚠️ 12 月底硬件投板红线）**：尽快冻结 `OmniProbe-AI` v1 原理图引脚与器件选型，在 12 月底前发嘉立创打样/SMT。
- [ ] **（按需）升级本机嘉立创客户端**：当前本机 `D:\Program Files\LCEDA-Pro\lceda-pro.exe` 为 **`3.2.149.88089769`**，通用调试、离线 `.eprj3` 解析与 Virtual HIL 均完全不受影响；仅当需要在这台电脑跑真机 ERC/DRC 或官方 CLI 选型时，请升级至 **`>= 4.1.118`（推荐 `4.1.126+`）** 并切至 **`HALF_OFFLINE`** 模式。

### 4.2 后续软件编码工单建议（继续按「架构师出单 + Codex 6.1 编码 + 宿主机验收」推进）

| 优先级 | 工单建议 | 核心目标 | 验收标准 |
| --- | --- | --- | --- |
| **P0** | **WO-05（T3.4 + TC-03）** | 抽离 `packages/lvgl-studio`（6/6 核心包清零空包），实现 `.eprj3 → board_pins.h` 自动生成与 `firmware_gen_pins` / `lvgl_generate_dashboard` MCP 工具，贯通 `TC-03` | 6/6 包 build/typecheck/test 全绿；`pnpm.cmd eval:run tc-03 --backend virtual` PASS |
| **P0** | **WO-06（T3.3 + T3.1）** | 修复 `workbench` 软件侧 USB 5 项已知缺陷（配置号写死、切接口未重算端点、`setInterval` 重叠读、忽略 `bytesWritten`、`bMaxPower` 固定倍率），补充 USB-CDC/Bulk 剖析器与显式授权 `usb_inspect` / `usb_capture_read`；渐进抽离串口/协议剖析核心到 `hil-core` | `workbench` 与 `hil-core` 单测全绿，5 项 USB 缺陷均有回归用例锁定 |
| **P0** | **WO-07（TC-01 & TC-05 + Studio 面板闭环）** | 补齐 `bom_select_components`、`hil_read_stream` MCP 工具；落地 `TC-01`（选型/审查）与 `TC-05`（引脚同步 Diff + 回滚保护 + 故障降级）；在 `workbench` Studio UI 接通 3D 外壳预览与故障反推 ECO 面板 | `TC-01 ~ TC-05` 五大案例全部一键 PASS |
| **P0** | **T5.1（多模型实测）** | 在本地 `.env` 填入 ≥ 6 家（冲刺 8–12 家）主流厂商 API Key，运行 `pnpm.cmd eval:benchmark` 产出真实可审计的 `eval/benchmark/report.md` 与脱敏 `results/*.jsonl` | 独立通过厂商数 ≥ 6，零密钥泄漏 |
| **P0** | **M4 / M6（真板与终稿）** | `OmniProbe-AI` 实板焊接 Bring-up + `firmware/omniprobe-fw` 联调固件 + 社区提前内测（T5.2）+ 演示视频与大众任务卡（T6.1–T6.3） | 2027-02-12 前完成公开提交 |

---

## 5. 本机环境与架构协作踩坑备忘（接手必读）

1. **Windows ExecutionPolicy 限制**：
   - 本机禁止直接执行 `.ps1`（`pnpm` / `codex` 会报 `PSSecurityException`），统一调用 **`pnpm.cmd`** 与 **`codex.cmd`** 即可，严禁尝试绕过系统策略。
2. **嘉立创 EDA 版本与零弹窗守卫**：
   - 本机已安装 `D:\Program Files\LCEDA-Pro\lceda-pro.exe` 版本为 `3.2.149.88089769`（读自同目录 `resources/app/package.json`），不支持 `4.1.118+` CLI；直接对旧版执行 `lceda-pro.exe doctor` 会拉起桌面 GUI 窗口。
   - **已根治**：[cli-runner.ts](../packages/eda-bridge/src/cli-runner.ts) 的 `inspectCliInstallation()` 在 `execFile` 前先做 <1ms 只读版本检查，`< 4.1.118` 绝不拉起进程；[StudioShell.tsx](../packages/workbench/src/client/StudioShell.tsx) 已移除 15s 自动轮询，改为点击手动检测。
3. **pnpm 非 TTY 策略与构建顺序**：
   - 运行 `pnpm.cmd install` 务必加 `$env:CI='true'`；修改过 `package.json` 依赖时加 `--no-frozen-lockfile`。
   - 新环境或新增跨包导出后，**必须先运行 `pnpm.cmd build` 再运行 `pnpm.cmd typecheck`**（下游包通过上游包的 `dist/index.d.ts` 解析类型）。
   - `zod` 保持 `^3.25.76` 以上（避免旧版缺 `dist/`）。
4. **架构师 + Codex 6.1 (`gpt-6.1-sol`) 协作模式**：
   - **分工约定**：主 Agent 担任**架构师**（读/改 Spec、维护 `package.json` 与 `pnpm.cmd install`、撰写精确工单、代码审阅、宿主机独立全量验收），编码实现派发 **Codex 6.1（`gpt-6.1-sol`）** 执行。
   - **标准派发命令（PowerShell UTF-8 管道，无需绕过策略）**：
     ```powershell
     $OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
     Get-Content -Raw -Encoding UTF8 "<workorder.md>" | codex.cmd exec -m gpt-6.1-sol -s workspace-write --skip-git-repo-check --ephemeral --color never -C "c:\Users\went\Desktop\Pro_Jlc\OmniLab-EDA" -o "<result.md>" -
     ```
   - **沙箱边界**：工单中必须明令 Codex 禁止执行 `git`、`pnpm` 和 `lceda-pro.exe`；Codex 可直接用 `node` 调本包 `node_modules/typescript/bin/tsc` 与 `vitest/vitest.mjs` 做局部自检，最终全工作区 `pnpm.cmd build / typecheck / test / eval:run` 一律由主 Agent 在宿主机独立验收。

---

## 6. 已知未真机验证项与边界说明

以下能力均已通过单元测试/结构化桩验证，但**尚未在本机做真实外部工具/实板验证**，交接时明确保留口径，不得夸大为已真机验收：
1. **真机嘉立创 `4.1.118+` CLI**：本机当前为 `3.2.149`，因此 `TC-04 --live-erc`、真实 PCB `runDrc` 及“ERC 报错触发整包自动回滚”需在升级客户端或切换到 `4.1.126+` 机器后补做真机复核。
2. **真机 OpenSCAD `.stl` 编译**：本机未安装 `openscad` CLI，目前 `.scad` 生成与 `<0.2mm` 独立几何校验已实测通过，真实 `.stl` 网格导出待装 OpenSCAD 后复核。
3. **真实多厂商大模型评测（T5.1）**：`agent-router` 与 `eval/benchmark/run.mjs` 均已通过 4 协议与真实 MCP 闭环单测，尚待注入真实 API Key 跑出 ≥ 6 家厂商实测成绩。
4. **Layout 规则边界**：`layout_write_rules` 当前通过全事务快照读写 `pcb/omnilab-layout-rules.json` sidecar 规则文件（并支持转发至外部第三方 Layout MCP），不直接篡改原生 `.epcb2` 走线记录。
5. **`swap_net` 边界**：支持孤立支线网络标签/端口换网；直接多脚铜线直连或需新增库器件（`add_component`）仍诚实返回 `UNSUPPORTED_OP`。

---

## 7. 核心文档索引

- 工程规范与红线：[AGENTS.md](../AGENTS.md)
- 产品需求（PRD）：[spec/prd.md](../spec/prd.md)
- 技术架构（Tech）：[spec/tech.md](../spec/tech.md)
- 接口与协议契约（API）：[spec/api.md](../spec/api.md)
- 工业级 UI 规格（UI）：[spec/ui.md](../spec/ui.md)
- 里程碑与 WBS（Task）：[spec/task.md](../spec/task.md)
- 测试与验收规范（Test）：[spec/test.md](../spec/test.md)
- 嘉立创 CLI 实测笔记：[docs/eda-cli-notes.md](./eda-cli-notes.md)
- 架构决策记录：[ADR-0001](./adr-0001-architecture-and-hardware-scope.md)、[ADR-0002](./adr-0002-standalone-workbench.md)
- 硬件 Bring-up 计划：[docs/hardware-bringup.md](./hardware-bringup.md)

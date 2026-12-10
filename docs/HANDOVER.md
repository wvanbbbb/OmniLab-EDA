# OmniLab-EDA 项目交接文档

> **交接时间**：2026-12-11 00:10 (UTC+8)  
> **仓库根目录**：`c:\Users\went\Desktop\Pro_Jlc\OmniLab-EDA`（pnpm Monorepo，无嵌套子仓库）  
> **适用对象**：后续接手的人类开发者或任意 AI Coding Agent（Antigravity / Codex / Claude Code / Cursor 等）

---

## 1. 项目定位与不可逾越的红线

- **项目名称**：`OmniLab-EDA`
- **目标赛事**：嘉立创 EDA AI 驱动硬件开发工具生态热身赛 — **AI Agent 赛道**（截稿：**2027-02-12**，公开仓库 `README.md` 与视频简介必须保留 `#嘉立创EDA AI生态热身赛`，核心目标加权完成度须 ≥ 80%）。
- **核心价值闭环**：以 **嘉立创 EDA CLI + `.eprj3`** 为唯一事实源，构建开放式 **BYO-Agent + 6 阶段硬件 MCP 生态工作台**（器件选型 → 原理图生成与语义审查 → Layout MCP → 3D 板壳与外观 → 固件/LVGL 彩屏 → 多模 HIL 联调与故障反推 ECO 修复），并由自研开发/调试板 **`OmniProbe-AI`**（ESP32-S3-WROOM-1-N16R8 + CH343P + ST7789 IPS 彩屏 + INA219 + 3 组物理故障跳线 + 预留 nRF52840 BLE Sniffer 邮票孔位；**硬件侧不引入 RP2040 USB 抓包，USB 能力统一在软件侧深化**）完成软硬自举验证。
- **最高行为规范**：开工前必读 [AGENTS.md](../AGENTS.md)，严格遵守 5 条红线：
  1. **🚫 严禁执行任何 `git` 命令**，严禁读写/删除 `.git/` 目录（所有 Git 操作仅由人类开发者手动执行）。
  2. **🚫 严禁造假与硬编码伪造结果**（解析、ERC/DRC、3D 坐标、STL、Benchmark 均须真实执行；Virtual HIL 必须显式标记 `backend: 'virtual'`）。
  3. **🚫 严禁削弱安全围栏或泄露凭据**（保留 `packages/workbench/src/trust-fence.ts`，凭据一律环境变量注入；任何 `.eprj3`/CLI/硬件写操作须快照、默认 `dryRun: true`、失败自动回滚）。
  4. **🚫 严禁弱化赛事 P0 目标或删除参赛话题标签**。
  5. **🚫 严禁引入 `@deepseek-ai/*` / `cordis` 私有宿主依赖**，严禁删除根目录 `pnpm-workspace.yaml` 中的 `allowBuilds: { '@serialport/bindings-cpp': false }`。

---

## 2. 当前进度总览（截至 2026-12-11）

### 2.1 已完成并经独立验收的模块

| 里程碑 | 任务 ID | 核心交付物与验收状态 | 关键入口文件 |
| --- | --- | --- | --- |
| **M0** | T0.1–T0.2 | Monorepo 骨架、`AGENTS.md`、全套 `spec/*` 与 `docs/*` | [spec/prd.md](../spec/prd.md)、[spec/api.md](../spec/api.md)、[spec/task.md](../spec/task.md) |
| **M0** | T0.3 | 零 `@deepseek-ai/*` 依赖的独立开源 Web 硬件工作台 + 工业级暗色 Studio UI（11 视图框架，串口/网络/USB/BLE/LVGL 全套能力完整保留；移除 15s 自动轮询，改为手动按需探测 LCEDA CLI） | [packages/workbench/src/index.ts](../packages/workbench/src/index.ts)、[StudioShell.tsx](../packages/workbench/src/client/StudioShell.tsx) |
| **M0** | T0.4a–b | 官方 `easyeda-cli` Skill 探索与 4 分区边框 **F-555 黄金夹具**（19 立创料号、25 器件、18 网络、ERC 0 错、PADS 80/80 零不匹配、视觉审图通过） | `eval/fixtures/jlc-555-breath/jlc-555-breath-3c390f815db6/`、[docs/eda-cli-notes.md](./eda-cli-notes.md) |
| **M1** | T1.1–T1.2 | `.eprj3` 文本记录流解析器（输出 `HardwareContextGraph`，无 PCB 数据也能从原理图几何重建全量网表，支持 `BOARD` mil 路径板框提取）+ 6 域子图切片器 | [eprj3-parser.ts](../packages/eda-bridge/src/eprj3-parser.ts)、[subgraph-slicer.ts](../packages/eda-bridge/src/subgraph-slicer.ts) |
| **M1** | T1.3 | SHA-256 原子快照与全事务互斥锁（`withProjectTransactionLock`）+ 零拉起安装版本前哨（`inspectCliInstallation >= 4.1.118`，防旧版 3.x 客户端拉起 GUI）+ 真实 `.eprj3` ECO 编辑器（`planSourceEco` 真预检 `dryRun`、`update_param` / `add_annotation` / 孤立支线 `swap_net`；`add_component` / `set_pcb_rule` 明确报 `UNSUPPORTED_OP`）+ 兼容扁平 ERC 与真实嵌套 PCB DRC 树解析（已覆盖 71 条真实 PCB DRC 报告） | [snapshot.ts](../packages/eda-bridge/src/snapshot.ts)、[eco-editor.ts](../packages/eda-bridge/src/eco-editor.ts)、[cli-runner.ts](../packages/eda-bridge/src/cli-runner.ts) |
| **M1** | T1.4 | 6 条确定性语义级电路审查规则（UART 交叉 / I2C 上拉 / 跨电压域 / 去耦电容 / USB ESD / ESP32-S3 Octal PSRAM 冲突） | [circuit-auditor.ts](../packages/eda-bridge/src/circuit-auditor.ts) |
| **M2** | T2.1 *(进行中)* | `packages/mcp-hub` 标准 JSON-RPC 2.0 `stdio` MCP Server（`omnilab-mcp`），统一 `{ ok, data \| error }` 响应信封，已注册 **9 个真实工具**（5 EDA + 2 3D 板壳原型 + 2 HIL：`hil_run_diag` / `board_fault_diagnose`） | [server.ts](../packages/mcp-hub/src/server.ts)、[eda-tools.ts](../packages/mcp-hub/src/tools/eda-tools.ts)、[hil-tools.ts](../packages/mcp-hub/src/tools/hil-tools.ts) |
| **M2** | T2.3 *(原型进行中)* | `enclosure-3d` 原型已生成参数化 `.scad` 与 4 风格外观提示词并注册 MCP；**尚未通过 P0 精度验收**（待修复板框原点归一化、独立 `<0.2mm` 开孔偏差校验、旋转/安装孔/高度提取与真实 STL 校验） | [geometry.ts](../packages/mcp-hub/src/enclosure/geometry.ts)、[scad-generator.ts](../packages/mcp-hub/src/enclosure/scad-generator.ts) |
| **M2** | T2.4 | `packages/agent-router` 正式落地：6 阶段 BYO-Agent 路由配置、4 协议 Provider（OpenAI-Compatible / Anthropic / Gemini / Custom Agent HTTP）、环境变量凭据守卫、全链路秘密脱敏、真实 MCP Tool Calling 循环、厂商去重 Benchmark Runner 与 `pnpm eval:benchmark` | [packages/agent-router/src/index.ts](../packages/agent-router/src/index.ts)、[omnilab.config.example.json](../omnilab.config.example.json)、[eval/benchmark/run.mjs](../eval/benchmark/run.mjs) |
| **M3** | T3.2 | `packages/hil-core` 正式落地：4 类故障 **Virtual HIL 虚拟仿真桩**（全部显式标注 `backend: 'virtual'`）+ HCG 驱动的 `diagnoseBoardFaults` 根因诊断器（含电压域兼容保护） | [virtual-hil.ts](../packages/hil-core/src/virtual-hil.ts)、[fault-diagnoser.ts](../packages/hil-core/src/fault-diagnoser.ts) |
| **M3** | T3.5 *(进行中)* | `packages/workbench` 已接通 `@omnilab-eda/eda-bridge`：`/eda/api/doctor`（按需零弹窗探测）、`/eda/api/inspect`、`/eda/api/audit`、`EdaPanel` 实时网表/子图/6 规则审查/BOM CSV；待接入 3D 预览与故障反推 ECO 面板 | [eda-routes.ts](../packages/workbench/src/eda-routes.ts)、[EdaPanel.tsx](../packages/workbench/src/client/EdaPanel.tsx) |
| **M4** | T4.3 *(TC-04 已通)* | `eval/cases/run.mjs` 与首个标准案例 **`TC-04`**（`omniprobe-faulty.eprj3`）：`pnpm eval:run tc-04 --backend virtual` 0.8s 跑通“Virtual HIL 抓故障 → 根因定位 → Dry-Run → 快照改写 `.esch2` → 审查清零 → 重测 PASS”，支持 `--live-erc` 实机 ERC | [eval/cases/run.mjs](../eval/cases/run.mjs)、`eval/cases/tc-04/omniprobe-faulty/`、[scripts/check-eda.mjs](../scripts/check-eda.mjs) |

### 2.2 自动化验证基线（全部 100% 绿灯）

最近一次全工作区完整验收结果（2026-12-11 00:20）：
- `pnpm.cmd build`：**0 错误**（`eda-bridge` + `hil-core` + `mcp-hub` + `agent-router` + `workbench` ESM & IIFE）
- `pnpm.cmd typecheck`：**0 错误**（5 个实装包）
- `pnpm.cmd test`：**59 个测试文件 / 845 项测试全部通过**
  - `packages/eda-bridge`：5 文件 / 61 项
  - `packages/hil-core`：2 文件 / 16 项
  - `packages/mcp-hub`：2 文件 / 12 项
  - `packages/agent-router`：4 文件 / 15 项
  - `packages/workbench`：46 文件 / 741 项
- `pnpm.cmd check:eda`：60ms 零拉起检出本机版本状态；`pnpm.cmd eval:run tc-04 --backend virtual`：0.79s `# TC-04 PASS`（0 弹窗）；`pnpm.cmd eval:benchmark -- --dry-check`：8 家独立厂商配置校验通过（无密钥时诚实跳过，不伪造 PASS）。

---

## 3. 待办事项与建议推进顺序

### 3.1 人类开发者手动项
- [ ] **T0.5（立项提交）**：创建 GitHub 公开仓库、手动提交当前代码，并在官网提交《报名立项申报表》（已起草好可直接粘贴的 4 段申报稿：`notes/报名立项申报表_草稿.md`）。
- [ ] **切换嘉立创模式**：当前 JLCEDA Pro 处于 `OFFLINE` 模式；后续做立创库器件选型与 `OmniProbe-AI` 设计前，请切回 **`HALF_OFFLINE`**。

### 3.2 下一阶段开发排期（按优先级）
1. **T2.4（建议紧接下一步）**：实现 `packages/agent-router`（6 阶段 BYO-Agent 路由配置 + OpenAI-Compatible / Anthropic / Gemini 多厂商 Provider 抽象 + 环境变量安全注入），让右侧 ACP 抽屉与外部大模型真正驱动 `mcp-hub` 干活，并为 M5 多模型横向评测打底座。
2. **T2.2**：在 `packages/mcp-hub` 实现 `layout-mcp` 适配器（`layout_read_constraints` / `layout_write_rules` + 外部第三方 Layout MCP 代理转发）。
3. **T1.5（⚠️ 硬件时间红线：2026-12 底前发打样）**：结合嘉立创 EDA CLI 完成 `OmniProbe-AI` v1 原理图与 PCB 设计（ERC=0 / DRC=0），发嘉立创打样/SMT。
4. **M3（T3.1–T3.5）**：抽离 `packages/hil-core` + 实现 **Virtual HIL 虚拟故障仿真桩**（4 类故障，显式 `backend: 'virtual'`）+ 深化软件侧 USB 模块 + 抽离 `packages/lvgl-studio` 与 `firmware_gen_pins`（自动生成 `board_pins.h` 与 ST7789 彩屏界面）+ 在 Studio UI 接入 3D 预览与故障反推 ECO 面板。
5. **M4–M6**：`OmniProbe-AI` 实板 Bring-up → 固化 `eval/cases/tc-01..05` → 跑通 ≥6 家（冲刺 8–12 家）全球大模型横向评测 → OSHWHub/GitHub 提前内测 → 录制演示视频并于 2027-02-12 前最终提交。

---

## 4. 一键验证与启动命令

在 `D:\rea\jlc` 根目录（PowerShell）执行：

```powershell
# 1. 全工作区类型检查 + 构建 + 全部 793 项测试
$env:CI='true'
pnpm typecheck
pnpm build
pnpm test

# 2. 启动独立工业级 Web 硬件调试与 EDA 工作台（127.0.0.1）
pnpm dev:web
# 打开浏览器后切到左侧「EDA 拓扑」或「BOM 选型」→ 点「填入 F-555 样本」→「加载并审查」

# 3. 实机验证标准 MCP Server（omnilab-mcp，通过真实 stdio 协议拉起）
node --input-type=module -e "
import { Client } from './packages/mcp-hub/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from './packages/mcp-hub/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
const client = new Client({ name: 'handover-check', version: '0.1.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['packages/mcp-hub/dist/cli.js'] }));
console.log('TOOLS:', (await client.listTools()).tools.map(t => t.name));
console.log('DOCTOR:', (await client.callTool({ name: 'eda_doctor', arguments: {} })).content[0].text);
await client.close();
"
```

---

## 5. 本机环境与关键踩坑备忘（接手必读）

1. **Node / pnpm（Windows 非 TTY 策略）**
   - 环境：`Node v24.15.0`、`pnpm 11.7.0`。
   - 跑 `pnpm install` 时务必先 `$env:CI='true'`，改过 `package.json` 依赖时加 `--no-frozen-lockfile`，避免 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`。
   - `zod` 请保持 `^3.25.76` 以上（`3.25.0` 上游包缺失 `dist/` 目录会导致 `tsc` 找不到模块）。
2. **嘉立创 EDA Pro CLI (`4.1.126.e878aa07`)**
   - 路径：`D:\Program Files\LCEDA-Pro\lceda-pro.exe`（可通过 `OMNILAB_LCEDA_CLI` 覆盖）。
   - PowerShell 直接 `$x = & lceda-pro.exe ...` 会丢失 stdout，必须加 `| Out-String`，或在 Node 中用 `child_process.execFile`。
   - ERC/DRC 无独立子命令，必须走 `open --path` → `invoke`（先等工程树就绪再 `openDocument` 打开原理图/PCB，否则报 `doctype(-1) not support check`）→ `session close --destroy`（必要时 `abort` 释放目录锁，否则 Windows 重命名回滚报 `EPERM`）。以上细节已全部封装在 [cli-runner.ts](../packages/eda-bridge/src/cli-runner.ts)。
3. **架构师 + Codex Subagent 协作约定**
   - 用户偏好：**主 Agent 做架构师**（读/改 Spec、设计契约、安装依赖、编写工单、独立验收），编码实现派发 **Codex（`gpt-6.1-sol`）** 执行。
   - **务必调用新版 Codex Desktop 二进制**：`C:\Users\Dell-PC\AppData\Local\OpenAI\Codex\bin\79f2a96ec42073e9\codex.exe`（不要调用 `PATH` 上的旧版 npm `0.80.0`，它会报 `gpt-5.2-codex` 不可用）。
   - 标准派发模板（纯英文 ASCII 提示词通过管道传入，防止 PowerShell 中文乱码）：
     ```powershell
     $codex = 'C:\Users\Dell-PC\AppData\Local\OpenAI\Codex\bin\79f2a96ec42073e9\codex.exe'
     $prompt = 'Read notes/workorder-XXXX.md (UTF-8) and execute it completely. Do not run git or pnpm.'
     $prompt | & $codex exec -m gpt-6.1-sol -s workspace-write -c 'approval_policy="never"' -C 'D:\rea\jlc' - *> 'D:\rea\jlc\notes\codex-XXXX.log'
     ```
   - **关键限制**：Codex 在 Windows `workspace-write` 沙箱里**不能运行 `pnpm`**（会误触发 `Recreating node_modules`）且**不能启动 `lceda-pro.exe`**（`spawn EPERM`）。依赖安装、全量测试与真机 CLI 验收一律由主 Agent 在宿主机执行。
4. **企业透明文件加密（TSD/DLP）说明**
   - 本机开启了企业透明加密；PowerShell 在白名单内可透明读写 UTF-8 明文。若非白名单进程读取某些文档出现 `%TSD-Header-###%`，改用 PowerShell `[IO.File]::ReadAllText(path, [Text.UTF8Encoding]::new($false))` 读写即可。

---

## 6. 已知未测项与待清理杂项

- **尚未真机验证的 3 条路径**（均已有注入执行器单测覆盖）：
  1. OpenSCAD 真实 `.stl` 导出（本机未安装 OpenSCAD CLI）。
  2. 嘉立创真机 PCB `runDrc`（仅原理图 ERC 跑过真机）。
  3. 嘉立创真机“ERC 报错触发整包自动回滚”完整链路（真机已测通 ERC 通过+写回成功及校验失败回滚）。
- **可按需清理的临时文件**：
  - `notes/` 目录下的过程脚本与工单日志（`workorder-*.md`、`run-codex-*.ps1`、`codex-*.log`、`patch-t13*.ps1`、`live-erc-check.ps1`；`notes/` 已在 `.gitignore` 中忽略）。
  - `packages/eda-bridge/.omnilab-snapshots`（早期测试遗留目录，建议手动清理或确保 `.omnilab-snapshots` 已加入 `.gitignore`）。

---

## 7. 核心文档索引

- 行为规范与红线：[AGENTS.md](../AGENTS.md)
- 产品需求（PRD）：[spec/prd.md](../spec/prd.md)
- 技术架构：[spec/tech.md](../spec/tech.md)
- 接口与 MCP 契约：[spec/api.md](../spec/api.md)
- 工业级 UI 规格：[spec/ui.md](../spec/ui.md)
- 里程碑与 WBS：[spec/task.md](../spec/task.md)
- 测试与验收规范：[spec/test.md](../spec/test.md)
- 嘉立创 CLI 实测笔记：[docs/eda-cli-notes.md](./eda-cli-notes.md)
- 架构决策记录：[ADR-0001](./adr-0001-architecture-and-hardware-scope.md)、[ADR-0002](./adr-0002-standalone-workbench.md)

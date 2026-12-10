# API & Contract Spec — OmniLab-EDA 接口与数据契约

- **版本**：v1.0
- **状态**：Baseline
- **适用范围**：`eda-bridge`、`mcp-hub`、`agent-router`、`hil-core`、`lvgl-studio`、`workbench`

---

## 1. 核心共享数据结构：Hardware Context Graph（HCG）

所有 6 个阶段统一以 `HardwareContextGraph` 作为 `.eprj3` 工程的结构化交换契约：

```ts
export interface HardwareContextGraph {
  schemaVersion: '1.0'
  projectName: string
  sourcePath: string              // .eprj3 文件路径
  extractedAt: string             // ISO 8601
  board: {
    widthMm: number
    heightMm: number
    layerCount: number
    outlinePolygon: Array<{ x: number; y: number }>
  }
  components: Array<{
    refDes: string                // 如 "U1", "R3", "J1"
    name: string                  // 如 "ESP32-S3-WROOM-1-N16R8"
    lcscPart?: string             // 如 "C2913202"
    footprint: string
    value?: string
    category?: 'mcu' | 'bridge' | 'power' | 'sensor' | 'display' | 'connector' | 'passive' | 'other'
    placement?: {
      xMm: number
      yMm: number
      rotationDeg: number
      side: 'top' | 'bottom'
      heightMm?: number
    }
    pins: Array<{
      number: string
      name: string
      net?: string
      voltageDomain?: string      // 如 "3V3", "5V", "GND"
    }>
  }>
  nets: Array<{
    name: string                  // 如 "UART0_TX", "I2C_SDA", "3V3"
    kind?: 'power' | 'ground' | 'uart' | 'i2c' | 'spi' | 'usb' | 'gpio' | 'unknown'
    endpoints: Array<{ refDes: string; pinNumber: string; pinName: string }>
  }>
  buses: {
    uart: Array<{ name: string; txNet: string; rxNet: string; devices: string[] }>
    i2c: Array<{ name: string; sdaNet: string; sclNet: string; pullupRefs: string[]; devices: string[] }>
    spi: Array<{ name: string; sckNet: string; mosiNet: string; misoNet?: string; csNets: string[]; devices: string[] }>
    usb: Array<{ name: string; dpNet: string; dmNet: string; esdRefs: string[]; devices: string[] }>
  }
}
```

---

## 2. `packages/eda-bridge` 核心接口

```ts
export interface EdaSnapshot {
  txId: string
  originalPath: string
  backupPath: string
  createdAt: string
}

export interface EcoPatchOperation {
  op: 'swap_net' | 'add_component' | 'update_param' | 'add_annotation' | 'set_pcb_rule'
  targetRefDes?: string
  targetNet?: string
  params: Record<string, unknown>
  reason: string
}

export interface EcoPatchResult {
  txId: string
  dryRun: boolean
  appliedOps: number
  ecoReportMarkdown: string
  ercAfter?: { errorCount: number; warningCount: number; items: Array<{ code: string; message: string; refDes?: string; net?: string }> }
  drcAfter?: { errorCount: number; warningCount: number; items: Array<{ code: string; message: string; xMm?: number; yMm?: number }> }
}

export interface CircuitAuditFinding {
  id: string
  rule:
    | 'UART_TX_RX_NOT_CROSSED'
    | 'I2C_MISSING_PULLUP'
    | 'CROSS_VOLTAGE_DOMAIN'
    | 'MISSING_DECOUPLING_CAP'
    | 'USB_MISSING_ESD'
    | 'ESP32S3_OCTAL_PSRAM_CONFLICT'
  severity: 'critical' | 'warning' | 'info'
  message: string
  refDes?: string[]
  net?: string
  fixHint: string
  suggestedEco?: EcoPatchOperation[]
}

export interface CircuitAuditReport {
  projectName: string
  auditedAt: string
  summary: { critical: number; warning: number; info: number }
  findings: CircuitAuditFinding[]
}

export interface EdaBridge {
  doctor(): Promise<{ connected: boolean; bridgeVersion: string; versionMatch: boolean; runMode: 'online' | 'half_offline' | 'offline' }>
  validateSourceFile(filePath: string, options?: { lenient?: boolean; maxProblems?: number }): Promise<{ ok: boolean; errorCount: number; warningCount: number; problems: Array<{ line?: number; field?: string; message: string; hint?: string }> }>
  parseProject(eprj3Path: string): Promise<HardwareContextGraph>
  sliceSubgraph(hcg: HardwareContextGraph, domains: Array<'power' | 'uart' | 'i2c' | 'spi' | 'usb' | 'display'>): Partial<HardwareContextGraph>
  auditCircuit(hcg: HardwareContextGraph): CircuitAuditReport
  createSnapshot(eprj3Path: string): Promise<EdaSnapshot>
  rollbackSnapshot(txId: string): Promise<void>
  applyEcoPatch(eprj3Path: string, ops: EcoPatchOperation[], options?: { dryRun?: boolean; runErc?: boolean; runDrc?: boolean }): Promise<EcoPatchResult>
  runErc(eprj3Path: string): Promise<NonNullable<EcoPatchResult['ercAfter']>>
  runDrc(eprj3Path: string): Promise<NonNullable<EcoPatchResult['drcAfter']>>
}
```

### 2.1 嘉立创 EDA CLI (`4.1.126+`) 运行时调用契约（Explore 实测基线）
- **可执行文件发现**：优先使用 `OMNILAB_LCEDA_CLI` 环境变量 → `PATH` 中的 `lceda-pro` / `easyeda-pro` → 默认安装路径（如 `D:/Program Files/LCEDA-Pro/lceda-pro.exe`）。
- **JSON 信封与业务校验**：所有命令返回 `{ ok, value, logs, durationMs }`；调用 `invoke` 时，`ok: true` 仅代表脚本执行无未捕获异常，脚本内部必须显式校验业务结果并在失败时 `throw`。
- **大脚本传输**：`invoke` 脚本一律通过 `--code-file`（或 stdin `-`）传递，规避 Windows ~32 KB 命令行长度限制；所有路径参数统一使用正斜杠 `/`。
- **写前门禁**：凡直接生成或修改 `.eprj3` 源文本（`.esch2` / `.epcb2` / `.epan2`），写入后**必须**先执行 `lceda-pro format validate --file <path> --fail-on-problem`，再借助 `.eprj3` 文件夹双向同步或 `open` 重载校验。
- **会话清理**：CLI 通过 `open` 创建的会话，任务结束后必须调用 `session close` 清理，严禁泄漏悬挂编辑器窗口。
- **官方 MCP 集成**：`packages/mcp-hub` 可通过 stdio/HTTP 代理复用官方 `lceda-pro --mcp stdio|http`，并在其上叠加高阶语义审查、快照事务、3D 板壳与 HIL 故障反推工具。

---

## 3. `packages/mcp-hub` 标准 MCP Tools 清单

所有工具均返回标准 JSON payload，并在错误时返回结构化 `{ ok: false, error: { code, message, recoverable } }`：

| MCP 域 | Tool 名称 | 输入要点 | 输出要点 | 写权限 / 护栏 |
| --- | --- | --- | --- | --- |
| **EDA** | `eda_inspect_project` | `eprj3Path`, `domains?` | 精简 `HardwareContextGraph` 子图 | 只读 |
| **EDA** | `eda_circuit_audit` | `eprj3Path`, `rules?` | 语义级电路问题列表（`severity`, `refDes`, `net`, `fixHint`） | 只读 |
| **EDA** | `eda_apply_eco` | `eprj3Path`, `ops[]`, `dryRun?` | `EcoPatchResult`（含快照 `txId` 与复跑 ERC 结果） | 写操作（先快照，默认支持 `dryRun: true`） |
| **EDA** | `eda_rollback` | `txId` | 恢复原 `.eprj3` 文件状态 | 写操作（回滚保护） |
| **选型** | `bom_select_components` | `requirements`, `preferBasicLib?` | 结构化 BOM 候选（含立创料号、封装、替代料） | 只读 |
| **Layout** | `layout_read_constraints` | `eprj3Path` | 板框、现有规则、分区与当前 DRC 列表 | 只读（可代理到外部 Layout MCP） |
| **Layout** | `layout_write_rules` | `eprj3Path`, `rules[]`, `dryRun?` | 写回差分/线宽/间距规则并复跑 DRC | 写操作（可代理到外部 Layout MCP） |
| **3D 板壳** | `enclosure_generate_scad` | `eprj3Path`, `clearanceMm?`, `wallMm?` | `.scad` 路径、`.stl` 路径（如装有 OpenSCAD）、开孔坐标偏差校验表 | 仅写输出目录 |
| **3D 外观** | `enclosure_render_prompt` | `eprj3Path`, `style?` | 结构化产品外观描述与图像生成请求负载 | 只读 |
| **固件/LVGL** | `firmware_gen_pins` | `eprj3Path`, `targetMcu` | `board_pins.h` 内容与外设映射 JSON | 仅写目标固件目录 |
| **固件/LVGL** | `lvgl_generate_dashboard` | `eprj3Path`, `widgets[]` | LVGL C 代码 + 无头真 LVGL PNG 快照路径 | 复用 `lvgl-studio` |
| **HIL 调试** | `hil_read_stream` | `channel` (`serial`/`net`/`usb`/`ble`), `sinceOffset?` | 最新收发帧与协议剖析结果 | 只读 |
| **HIL 调试** | `usb_inspect` | `deviceId?` | WebUSB 描述符树 + `bMaxPower`/端点合规审查结果 | 只读 |
| **HIL 调试** | `hil_run_diag` | `eprj3Path`, `backend` (`physical`/`virtual`), `scenario?` | 联调测试断言结果 + 异常特征摘要 | 物理写需显式授权 |
| **故障反推** | `board_fault_diagnose` | `eprj3Path`, `hilEvidence` | 根因定位列表（器件/网络/置信度）+ 建议 `EcoPatchOperation[]` | 只读（修复需单独调 `eda_apply_eco`） |

---

## 4. `packages/agent-router` BYO-Agent 配置契约

```ts
export type PipelineStage =
  | 'component-select'
  | 'schematic-audit'
  | 'layout-mcp'
  | 'enclosure-3d'
  | 'firmware-lvgl'
  | 'hil-debug-eco'

export interface ProviderConfig {
  id: string                      // 如 "deepseek", "openai", "anthropic", "gemini", "qwen"
  vendor: string                  // 厂商名（同厂商去重计分用）
  protocol: 'openai-compatible' | 'anthropic' | 'gemini' | 'custom-agent-http'
  baseUrl: string
  model: string                   // 精确模型名与版本，如 "deepseek-chat"
  apiKeyEnv: string               // 仅存环境变量名，如 "DEEPSEEK_API_KEY"
}

export interface OmniLabConfig {
  providers: ProviderConfig[]
  stageRouting: Record<PipelineStage, {
    providerId: string
    externalMcpUrl?: string       // 例如挂接用户自定义 Layout MCP Server
  }>
}
```

---

## 5. `packages/hil-core` 与 `packages/workbench` 服务路由与工具契约

### 5.1 保留既有串口/网络/LVGL 路由契约（零 DSH 依赖实现）
`packages/workbench` 通过独立 `node:http` + `ws` 服务保留既有路径契约（同时将 `/` 重定向或直接提供工作台页面），彻底移除 `@deepseek-ai/*` 宿主依赖：
- `GET /`、`GET /serial/window`、`GET /serial/window.js`
- `GET /serial/health`
- `POST /serial/api/*`、`WS /serial/ws`
- `GET /serial/api/lvgl/last`、`POST /serial/api/lvgl/snapshot`（`simPath` 锁定服务端启动配置，有界请求体）
- `/serial/api/net/*`、`WS /serial/ws/net`
- 进程内 `ToolRegistry` 已注册工具：`serial_read`、`serial_status`、`lvgl_generate`

### 5.2 新增路由与 Virtual HIL 事件帧（统一过 `trust-fence`）
- `GET /eda/api/doctor`：探测本机嘉立创 EDA CLI 连通状态（返回 `{ connected, bridgeVersion?, runMode?, error? }`，客户端未启动时诚实返回 `connected: false`）
- `POST /eda/api/inspect`：传入 `{ eprj3Path, domains? }`，实时解析 `.eprj3` 并返回 `{ hcg, slice?, stats }`（支持子图切片）
- `POST /eda/api/audit`：传入 `{ eprj3Path }`，实时执行 6 条确定性语义电路审查并返回 `{ projectName, summary, findings, auditedAt }`
- `POST /eda/api/diagnose`：结合当前 HIL 日志与 `.eprj3` 执行故障反推，返回根因与 `EcoPatchOperation[]`
- `POST /eda/api/apply-eco`：支持 `dryRun: true/false` 执行或预览 ECO 修复并复跑 ERC
- `POST /hil/api/virtual/start`：启动指定故障场景的 Virtual HIL 仿真桩（响应头与事件帧显式标记 `backend: 'virtual'`）
- `workbench` / `mcp-hub` 工具：`serial_read`、`serial_status`、`lvgl_generate`、`eda_inspect_project`、`eda_circuit_audit`、`usb_inspect`、`usb_capture_read`、`board_fault_diagnose`


### T1.3: source ECO and CLI verification

The default bridge uses the real record-stream source editor with a plan-first pipeline (`planSourceEco` → atomic `.esch2` write):
- `update_param` requires `targetRefDes`, `params.value` (string/number/boolean), and optional `params.key` (default `Value`); it updates an existing unique schematic `ATTR`. Structural attributes (`Designator`, `Symbol`, `Device`, `Footprint`, `Unique ID`) throw `UNSUPPORTED_OP`.
- `add_annotation` requires `targetRefDes`, `params.text`, and optional finite `params.x` / `params.y` (default component anchor). It copies a verified `TEXT` record shape from the target sheet; a sheet without that template throws `UNSUPPORTED_OP`.
- `swap_net` operates on real schematic net-label records (`WIRE` `ATTR(key="NET")`, `NETLABEL`, or `PORT`) attached to an isolated single-pin wire island on `targetRefDes`, supporting two modes:
  1. Single-pin reassignment: `params.pinNumber` + (`params.newNet` or `params.otherNet`), with optional `targetNet` verification against the pin's current net;
  2. Two-pin swap on one component: (`params.pinA` + `params.pinB`) or (`params.pinNumber` + `params.otherPinNumber`).
  Direct multi-component copper-to-copper wire islands without net-label isolation (or missing/ambiguous pin targets) fail explicitly with `UNSUPPORTED_OP` instead of corrupting unrelated pins.
- `add_component` and `set_pcb_rule` throw `UNSUPPORTED_OP` until verified library-record / PCB-rule writers are implemented.

Dry-run defaults to `true`; on the default source editor, dry-run runs `planSourceEco` to validate targets, parameters, and editability before returning the preview report, without writing any files. Writes acquire a per-project full-transaction mutex spanning `createSnapshot` → `apply` → CLI `format validate` → ERC (default) / optional DRC → automatic rollback on any failure. Unchanged files retain their original bytes. Custom `options.editor` overrides remain responsible for their own preview/source validation.

ERC/DRC uses `doctor`, `mode query`, `open --path`, `invoke --session --code --timeout 90000`, and `session close --destroy` in `finally`. Schematic code waits for `sch_Document.waitForAllDocsConsistent({timeoutMs:60000})` then `sch_Drc.check(true,false,true)`; PCB uses `pcb_Drc.check(true,false,true)`. Disconnected/version-mismatched clients, nonzero exits, and non-array results fail explicitly. Result normalization supports both flat ERC/DRC issue arrays (`{ type: 'error'|'warn', rule, primitives }`) and JLCEDA Pro nested PCB DRC tree reports (`{ name, list: [...] }` with leaf `errorType`, `ruleName`, `net`, `pos: { x, y }`, `explanation`, `parentId`, mapping coordinates to `xMm`/`yMm`). Only the newly opened session is closed.

### WO-02 HIL contracts

HIL diagnostic and event types are exported by hil-core; every virtual report and frame carries backend:virtual. Auto scenario derives UART/I2C faults from circuit audit. Session stream offsets address the complete event array before channel filtering; runDiag replaces the current diagnostic batch. MCP hil_run_diag rejects physical sessions with recoverable HIL_UNAVAILABLE; board_fault_diagnose correlates failed checks/events with HCG findings. Spare resistor rewiring is executable only when all missing bus nets can be matched to supply-compatible isolated resistor pins.

### WO-03 provider and benchmark runtime contracts

`apiKeyEnv` is an uppercase environment variable identifier, never a credential. Four adapters normalize text, tool calls, exact returned model versions and usage; Gemini authentication uses only the x-goog-api-key header. Stage routes can select an external Streamable HTTP MCP endpoint; otherwise the runner owns and closes an in-memory MCP client/server pair. Caller-supplied clients remain caller-owned. maxSteps is a positive integer (default 8). Every persisted trace event and report passes secret redaction, including failure traces. Benchmarks require an explicitly configured environment key, including local examples; absent keys produce skipped / Missing env <name>. Direct local adapter calls may remain keyless. Vendor status lists deduplicate names within each status; a vendor with mixed outcomes may appear in multiple lists, and passed vendor count counts that vendor once.


### WO-04 (T2.2 / T2.3 / TC-02)

layout_read_constraints and layout_write_rules accept optional externalMcpUrl/timeoutMs. Rules persist in pcb/omnilab-layout-rules.json (not native PCB routing); dryRun defaults true, runDrc defaults false. Local writes snapshot under the project lock and rollback on failure. drcMode is not-requested or live-cli. Enclosure coordinates are board-local; alignment checks independently parse emitted numeric translate/cube blocks, missing blocks fail with infinite deviation. STL generated requires a non-empty regular output file.

# Test & Acceptance Spec — OmniLab-EDA 测试与验收规范

- **版本**：v1.0
- **状态**：Baseline
- **对应赛事评审**：AI 评审（核验目标达成率 ≥ 80%）· 专家评审（正确性/EDA 深度/多模型加分）· 大众评审（按文档可复现）

---

## 1. 测试金字塔与验证策略

| 层级 | 工具与位置 | 覆盖目标 | 执行要求 |
| --- | --- | --- | --- |
| **L1 单元测试** | Vitest（各 `packages/*/tests/*.spec.ts`） | `.eprj3` 解析纯函数、电路审查规则、3D 开孔几何计算、协议剖析器、USB 描述符校验、Virtual HIL 状态机、`dsh-plugin` 全部既有单测 | 每次改动后必跑且 100% 通过 |
| **L2 集成测试** | Vitest + 本地快照目录 | `eda-bridge` 快照→写回→ERC→回滚完整事务；`mcp-hub` 工具调用契约；`lvgl-studio` 无头真 LVGL 渲染 | 里程碑合并前必跑 |
| **L3 标准验收案例** | `eval/cases/tc-01..05` | 对应立项声明的 5 个正常与异常端到端闭环（支持无硬件 Virtual HIL 一键运行） | AI 评审与大众评审核心复现入口 |
| **L4 多模型横向评测** | `eval/benchmark/` | 同一代码版本 + 同一测试集横向验证 ≥6–12 家全球主流模型厂商 | 专家评审兼容性加分硬证据 |
| **L5 真机实板验证** | `OmniProbe-AI` 实物板 | 实板通电、串口/无线串口/USB 联调、彩屏 LVGL 显示、跳线制造真实故障并闭环修复 | 录制最终演示视频与实拍报告 |

---

## 2. 官方前置 Golden Fixture 验收（F-555）

- **目标目录**：`eval/fixtures/jlc-555-breath/`
- **设计要求**（对齐大赛官方报名前置练习）：锂电池供电 + Type-C 5V 充电管理（TP4056 + Type-C CC 5.1kΩ 下拉 + 锂电池接口与总开关）+ 低压 CMOS 555 呼吸灯电路（TLC555 + RC 充放电斜坡 + MMBT3904 射极跟随驱动 LED）。
- **客观验收标准（全部满足方为 PASS）**：
  1. 目录下存在真实的嘉立创 EDA 4.1.126 `.eprj3` 工程文件（含原理图 `.esch2` 与对应 PCB `.epcb2`，非空模板或伪造文件）；
  2. **原理图工程规范与视觉质量硬门槛**：
     - 全部器件、导线、标签、框线必须严格位于 A4 图纸有效绘制区内，且避开右下角标题栏：**ERC `OBJECTOUTSIDESHEET === 0`**；
     - 所有导线、引脚端点与网络标签严格对齐格点：**ERC `NETOBJECTONGRID === 0`**，且 `checkComponentOverlaps` 零重叠；
     - 必须使用边框矩形（`SCH_SourcePrimitiveRectangle`）+ 模块标题文字（`SCH_SourcePrimitiveText`）将电路清晰划分为 **4 个独立功能分区**：`1. Type-C 5V 输入与 CC 识别`、`2. TP4056 锂电充电管理`、`3. 锂电池接口与电源开关`、`4. CMOS 555 呼吸灯驱动`；
     - 每个模块内部紧耦合器件（如 CC 电阻、PROG 电阻、指示灯限流电阻与 LED、RC 定时与三极管驱动）采用清晰紧凑的**直接正交导线连线**配合规范的电源/GND 符号（`NetFlag`），杜绝满屏散点孤岛；
  3. 对工程内源文本文件执行 `lceda-pro format validate --file <path> --fail-on-problem` 零错误通过；
  4. 通过 `lceda-pro` 会话执行原理图 ERC 检查（`error === 0`、`OBJECTOUTSIDESHEET === 0`、`NETOBJECTONGRID === 0`）、PADS 网表逐脚比对 0 不匹配、PCB 同步成功，并导出网表 / BOM / SVG / PNG 截图至 `eval/fixtures/jlc-555-breath/artifacts/` 完成人工/视觉复核；
  5. 任务完成后已关闭本次 CLI 打开的会话（`session list` 无残留 CLI 会话），且全程未执行任何 Git 操作。

---

## 3. 五大标准端到端验收案例（TC-01 ~ TC-05）

### TC-01（正常场景 · 选型 + 原理图生成 + 深度电路审查）
- **输入**：`eval/cases/tc-01/board-spec.json`（`OmniProbe-AI` 核心电气规格）
- **预期命令**：`pnpm eval:run tc-01`
- **客观断言（全部满足方为 PASS）**：
  1. 输出结构化 BOM JSON，关键芯片（ESP32-S3、CH343P、INA219、LDO）均含有效封装与立创料号；
  2. 通过 `eda-bridge` 生成/更新合法 `.eprj3` 工程，且可被 `parseProject` 无错重新解析；
  3. 嘉立创 EDA CLI ERC 校验 `errorCount === 0`；
  4. `eda_circuit_audit` 报告中 `critical` 级语义隐患数量 `=== 0`，且正确识别电源、UART、I2C、SPI、USB 总线。

### TC-02（正常场景 · MCP Layout 规则闭环 + 3D 板壳与产品图生成）
- **输入**：`eval/cases/tc-02/omniprobe-layout.eprj3`（含板框与接插件坐标）
- **预期命令**：`pnpm eval:run tc-02`
- **客观断言**：
  1. 通过 `layout-mcp` 成功写回电源线宽与 USB 差分规则，复跑 DRC 返回有效结构化报告；
  2. `enclosure_generate_scad` 成功生成非空 `.scad`（及在装有 OpenSCAD 时生成合法 `.stl`）；
  3. 几何一致性自动校验：外壳 Type-C 开孔、ST7789 屏幕可视窗、双排排针槽位中心坐标与 `.eprj3` 坐标偏差均 `< 0.2mm`；
  4. `enclosure_render_prompt` 输出完整结构约束提示词（接入图像模型时产出产品 3D 外观效果图）。

### TC-03（正常场景 · 一条龙固件 + LVGL 彩屏 UI + 多模联调）
- **输入**：`eval/cases/tc-03/omniprobe-healthy.eprj3` + Virtual HIL 正常会话（实板模式对接物理 COM / Wi-Fi / WebUSB）
- **预期命令**：`pnpm eval:run tc-03 --backend virtual`
- **客观断言**：
  1. 自动生成的 `board_pins.h` 与 `.eprj3` 网表中 ESP32-S3 ↔ ST7789 / INA219 / UART 引脚 100% 一致；
  2. `lvgl-studio` 成功生成 LVGL C 代码且无头真 LVGL 模拟器产出有效非空白 PNG 快照；
  3. Virtual HIL 串口握手、无线 TCP 透传与 USB 描述符合规审查全部 PASS。

### TC-04（异常场景 · 硬件故障反推 → EDA CLI 自动改版修复闭环）
- **输入**：`eval/cases/tc-04/omniprobe-faulty.eprj3`（故意注入 **UART TX-TX/RX-RX 未交叉** + **I2C 缺失上拉电阻**）+ Virtual HIL 对应故障流（串口超时 + I2C NAK）
- **预期命令**：`pnpm eval:run tc-04 --backend virtual`
- **客观断言**：
  1. 联调阶段准确捕获异常特征（串口握手超时 + INA219 I2C NAK）；
  2. `board_fault_diagnose` 根因报告 **100% 命中**涉事器件与故障网络（`UART` 交叉错误与 `I2C` 缺上拉）；
  3. 先执行 `eda_apply_eco(dryRun: true)` 产出合法预览 Diff，再真实执行修复（带原子快照 `txId`）；
  4. 修复后复跑 ERC `errorCount === 0`，输出可读 ECO 变更单，且重新运行联调断言转为 **PASS**。

### TC-05（异常场景 · 改版跨端同步 + 异常回滚保护 + 多模型同口径验证）
- **输入**：在 `.eprj3` 中调整 ST7789 SPI/UART 引脚分配 + 模拟串口中途拔出 & 外部 `layout-mcp` 超时故障
- **预期命令**：`pnpm eval:run tc-05` 及 `pnpm eval:benchmark`
- **客观断言**：
  1. 网表 Diff 精准识别全部变更引脚并同步更新 `board_pins.h` 与调试契约；
  2. 写操作中途注入异常时，`rollbackSnapshot` 保证原 `.eprj3` 字节级哈希（SHA-256）零损坏；
  3. 串口意外断连或外部 MCP 不可用时，系统优雅降级并输出结构化错误码，不崩溃、不锁死端口；
  4. 多模型 Benchmark 使用同一版本与同一组用例，成功记录每家通过厂商的**精确模型名、版本号、运行命令、Pass 率与完整 JSONL Trace**。

---

## 3. 全球多模型横向评测合规规范（吃满兼容性加分）

- **同口径原则**：所有厂商必须运行**同一个 Git 版本的项目代码**与**完全相同的测试样例集**。
- **去重计分**：同一家模型厂商的多个模型版本仅计为 1 家厂商，重点扩展不同厂商覆盖（目标 ≥6 家，冲刺 8–12 家：如 DeepSeek、OpenAI、Anthropic、Google、Alibaba Qwen、Zhipu GLM、Moonshot Kimi、ByteDance Doubao、MiniMax、xAI 等）。
- **可审计证据**：每家厂商在 `eval/benchmark/results/<vendor>.jsonl` 中保留脱敏后的完整请求/工具调用/响应与断言记录，绝不含 API Key。

---

## 4. `OmniProbe-AI` 实板 Bring-up 验收 Checklist

- [ ] 电源上电无短路，3.3V / 5V 轨实测纹波与电压在 ±3% 内，INA219 电流/电压读数准确
- [ ] `CH343P` 独立 USB-UART 枚举成功，跳线切换“本板下载”与“外部串口工具”均正常收发
- [ ] `ESP32-S3` Wi-Fi 无线串口直连升级版 `NetPanel` 稳定透传，原生 USB-CDC/HID 被 `UsbPanel` 正确识别与剖析
- [ ] `ST7789` 彩屏成功点亮并渲染由 `lvgl-studio` 生成的实时监控仪表盘
- [ ] 拔插 3 组故障注入跳线（`JP_UART_SWAP` / `JP_I2C_PU` / `JP_TGT_PWR`）可稳定复现对应故障并触发 AI 反推与 EDA CLI 改版演示

### WO-02 TC-04 structural fallback

The fixture is a record-stream diagnostic-core schematic under tc-04/omniprobe-faulty. An isolated single-endpoint resistor stub mentioning SDA/SCL is not an active I2C bus. Expect exactly four critical findings before ECO and no findings after rewiring. When desktop doctor is disconnected or version-mismatched, use the real source editor within the snapshot transaction with runErc:false; report ercMode:offline-structural and liveErcVerified:false. Structural PASS does not assert live ERC=0.

### WO-03 router acceptance

Validate all six stage routes and environment-variable-only credentials. Inject HTTP responses for all four protocols, verify Gemini header authentication, and redact traces/reports. Exercise real in-memory MCP TC-04 diagnosis, dry-run, transactional source ECO and virtual recheck on a temporary project. Benchmark PASS requires critical=0 and auto Virtual HIL PASS; offline structural runs explicitly report liveErcVerified:false. Missing credentials are skipped and vendor counts are deduplicated.


### WO-04 (T2.2 / T2.3 / TC-02)

TC-02 uses tc-02/omniprobe-layout with 80 x 50 mm board at (10,20), three openings and four mounting holes. Assert dry-run no write, transactional persistence/rollback, external timeout fallback, rotated/bottom cutouts, footprint dimensions, SCAD tamper/missing detection and empty-STL failure. Default TC-02 reports drcMode:not-requested and does not assert live DRC.

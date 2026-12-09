# AGENTS.md — OmniLab-EDA 工程与协作总纲

> 本文档是所有参与 **OmniLab-EDA**（嘉立创 EDA AI 驱动硬件开发工具生态热身赛参赛项目）的 AI Coding Agent 与人类开发者的最高行为规范。  
> 在阅读代码、修改文件、编写测试或设计硬件之前，**必须先完整遵守本文档的红线、卡帕西原则与 Spec-First 工作流**。

---

## 一、不可逾越的红线（RED LINES — 绝对禁止违反）

以下红线优先级高于任何局部指令或优化冲动；任何时刻均不得违反：

1. **🚫 红线 1：严禁执行任何 Git 操作**
   - **严禁运行任何 `git` 命令**（包括但不限于 `git init`、`git status`、`git diff`、`git log`、`git add`、`git commit`、`git push`、`git pull`、`git fetch`、`git checkout`、`git switch`、`git branch`、`git merge`、`git rebase`、`git reset`、`git stash`、`git tag`、`git clean`）。
   - **严禁直接读取、修改或删除 `.git/` 目录内的任何文件**。
   - 所有版本控制、暂存、提交、分支与推送操作，**严格由人类开发者本人手动执行**。
2. **🚫 红线 2：严禁造假与硬编码伪造结果**
   - 严禁在 `eda-bridge`、`mcp-hub`、ERC/DRC 校验、`.eprj3` 解析、3D 坐标提取或多模型评测日志中，用写死结果、假响应或预设模板替代真实执行。
   - **Virtual HIL（无硬件虚拟仿真桩）** 必须以独立、显式标记的 `virtual` 后端存在，用于无实体板复现和自动化测试，**绝不可伪装成物理真机输出**。
3. **🚫 红线 3：严禁破坏安全围栏与泄露凭据**
   - 严禁削弱或绕过 `packages/workbench/src/trust-fence.ts` 的本地回环安全校验策略。
   - 严禁将任何大模型 API Key、MQTT 账号密码、个人 Token 写入源码、测试、日志或配置文件；一律通过环境变量注入（仅允许提交不含真实密钥的 `.env.example`）。
   - 任何涉及**修改 `.eprj3` 工程、调用 EDA CLI 写操作、或主动向物理串口/硬件下发控制指令**的能力，必须先做原子快照或显式授权，支持 Dry-Run 预览，失败时自动回滚，绝不损坏用户原工程文件。
4. **🚫 红线 4：严禁触碰赛事合规底线**
   - 本项目为赛事期间全新立项开发，严禁将旧成品换壳敷衍；核心价值必须建立在 **嘉立创 EDA CLI + `.eprj3` 实质双向接入** 与 **软硬件闭环验证** 之上。
   - 公开仓库 `README.md` 及演示视频简介必须完整保留统一参赛话题：`#嘉立创EDA AI生态热身赛`。
   - 严禁擅自删除或弱化 `spec/prd.md` 中定义的 P0 量化目标（AI 评审要求核心目标加权完成度 ≥ 80%）。
5. **🚫 红线 5：严禁引入私有宿主依赖或破坏基线测试**
   - `packages/workbench` 为**完全独立、零 `@deepseek-ai/*` / DSH 私有依赖**的开源 Web 硬件工作台，承接了完整的串口/网络/USB/BLE/LVGL 能力与 Vitest 测试集；任何抽离共享内核（`hil-core`、`lvgl-studio`）的重构都必须保持测试全绿、类型检查零错误。
   - 严禁擅自删除根目录 `pnpm-workspace.yaml` 中针对 Windows 预编译的 `allowBuilds: { '@serialport/bindings-cpp': false }` 策略。

---

## 二、卡帕西工程原则（Karpathy Coding Principles）

所有 AI Agent 在本仓库开发时，必须内化并严格贯彻以下四项核心准则：

### 1. Think Before Coding（先思考、暴露假设，再动键盘）
- **绝不静默猜测**：遇到需求边界不清、`.eprj3` 字段歧义、CLI 行为未验证或多种架构取舍时，先明确列出假设与权衡方案，再动手实现。
- **不盲从复杂路径**：如果存在更简单、更直接且同样满足工程目标的实现方式，主动提出并说明理由。
- **先查证事实**：调用任何外部 CLI（如嘉立创 EDA CLI）、解析 `.eprj3` 结构或修改 `dsh-plugin` 现有接口前，必须先读取真实源码/真实输出，禁止凭空臆造 API 参数。

### 2. Simplicity First（极简优先，拒绝过度设计）
- **最小充分代码**：只编写解决当前明确 Spec 任务所需的最小代码量，不堆砌“未来也许会用到”的空泛工厂类、过度抽象层或无人调用的配置项。
- **单用逻辑不强行封装**：只在一处使用的简单逻辑保持就地清晰；只有当逻辑确实被多处共享（例如 `hil-core` 被 CLI、MCP Server 与 `dsh-plugin` 共同复用）时才抽离模块。
- **自我删减审视**：如果 200 行实现可以更清晰地写成 60 行，立刻化繁为简。

### 3. Surgical Changes（外科手术式精准改动）
- **严格限定改动半径**：只触碰与当前任务直接相关的文件与代码行；不顺手“美化”、重排版或重构无关模块。
- **尊重既有风格**：遵循目标包既有的命名规范、导入约定、错误处理模式与测试风格（如 `dsh-plugin` 的纯函数可测契约 + ESM `.js` 后缀）。
- **只清理自己引入的垃圾**：删除自己修改产生的无用导入或死代码，但不要擅自删除他处尚在使用的代码；如果发现既有死代码或潜在 Bug，单独汇报而非静默改动。
- **每行 Diff 均可溯源**：每一行新增或修改的代码都应能直接对应到 `spec/task.md` 中的某条明确需求或 Bug 修复。

### 4. Goal-Driven Execution（目标驱动与闭环验证）
- **把需求翻译成可验证断言**：写代码前先明确“怎么证明它真的好了”。
  - 修 Bug → 先写复现失败测试 → 再修复至测试通过；
  - 做功能 → 对照 `spec/test.md` 写出输入、预期输出和边界用例 → 跑通自动化验证；
  - 做重构 → 先跑基线测试留底 → 重构后确保原测试 100% 通过。
- **不凭口头宣布完成**：任何代码变更后，必须实际执行类型检查与对应测试并核验真实输出；对受限环境无法真机验证的环节，明确标注“已通过单元测试/模拟桩验证，真机待人工确认”。
- **多步任务显式规划**：复杂功能按“步骤 → 验证标准”拆解，小步推进、步步验收。

---

## 三、项目全景与架构导航

### 3.1 项目定位
- **项目名称**：`OmniLab-EDA`
- **目标赛道**：嘉立创 EDA AI 驱动硬件开发工具生态热身赛 — **AI Agent 赛道**（截稿：**2027-02-12**）
- **核心闭环**：以 **嘉立创 EDA CLI + `.eprj3`** 为唯一事实源，构建开放式 **BYO-Agent（自选接入 Agent）+ 6 阶段硬件 MCP 生态工作台**：
  1. 器件选型（立创基础库/高频料 BOM）
  2. 原理图生成与语义级电路分析（电源树 / 电平域 / 上拉去耦 / USB ESD / ERC）
  3. 接入 `layout-mcp`（PCB 规则写回 / 分区建议 / DRC 闭环 / 外挂外部 Layout MCP）
  4. 3D 板壳与产品生成（提取 PCB 板框与接口坐标 → 参数化 OpenSCAD/STL 外壳 + 产品外观效果图）
  5. 嵌入式固件骨架与板载彩屏 LVGL UI 生成（复用真 LVGL 无头模拟器）
  6. 多模硬件在环联调（串口 / 无线串口 / 优化版 WebUSB·WebHID / BLE）→ 异常反推 `.eprj3` 根因 → EDA CLI 自动修复 ECO + ERC 复验
- **自举验证真板**：**`OmniProbe-AI`**（`ESP32-S3-WROOM-1-N16R8` + `CH343P` + `2.0"/1.69" ST7789 IPS 彩屏` + `INA219` 供电监测 + 全功能 IO 排针 + 3 组物理故障注入跳线 + 预留 `nRF52840` BLE 5.3 空口 Sniffer 邮票孔位；硬件侧不引入 RP2040 被动 USB 抓包，USB 分析统一在软件插件侧深化）。

### 3.2 目录与模块边界

| 目录 | 职责与边界 | 依赖原则 |
| --- | --- | --- |
| `spec/` | **唯一权威规格源**：PRD、架构设计、API 契约、WBS 任务、测试验收规范 | 开发前必读，变更先改 Spec |
| `docs/` | 面向用户、评委与开发者的文档（赛事速查、上手指南、硬件 Bring-up、ADR 决策） | 面向外部可读，不放私密策略 |
| `packages/eda-bridge/` | 嘉立创 EDA CLI 适配层 + `.eprj3` 双向解析/修改/事务快照/回滚/ERC·DRC 调用 | 零 UI 依赖，纯 Node/TS，可独立单测 |
| `packages/mcp-hub/` | 标准硬件 MCP Server 集合（EDA / 选型 / Layout 适配口 / 3D 板壳 / HIL） | 依赖 `eda-bridge`、`hil-core`、`lvgl-studio` |
| `packages/agent-router/` | BYO-Agent 按阶段路由、多厂商 LLM Provider 抽象、全球多模型统一 Benchmark Runner | 依赖 `mcp-hub` / OpenAI-Compatible 协议 |
| `packages/hil-core/` | 串口、无线(TCP/WS/MQTT)、USB/BLE 协议剖析内核与 **Virtual HIL 无硬件故障仿真桩** | 零宿主依赖，可被 CLI/MCP/Plugin 共享 |
| `packages/lvgl-studio/` | LVGL UI Spec→C 代码生成、Image2C 与无头真 LVGL 渲染快照桥接 | 从 `workbench` 渐进抽离，保持契约兼容 |
| `packages/workbench/` | 独立开源的多模硬件开发与调试 Web 工作台（零 DSH 依赖，自带轻量 `node:http` + `ws` 与 React UI，含串口/无线/USB/BLE/LVGL/EDA 面板） | 独立可运行，逐步复用 `hil-core` 与 `eda-bridge` |
| `hardware/omniprobe-ai/` | 本工具设计并打样的 `OmniProbe-AI` 真实 `.eprj3` 工程、BOM、参数化 `.scad`/`.stl` 外壳、ECO 与 ERC/DRC 报告 | 真实可打样工程，供 TC-01~05 验证 |
| `firmware/omniprobe-fw/` | 由 `.eprj3` 引脚映射生成的 `OmniProbe-AI` 嵌入式固件（ESP-IDF / Arduino + LVGL 仪表盘） | 嵌入式 C/C++，遵循 `snake_case` 风格 |
| `eval/` | `eval/cases/`（TC-01~TC-05 可一键运行案例）与 `eval/benchmark/`（多模型横向评测报告与 Trace） | 所有案例须 100% 客观断言、零硬件可复现 |

---

## 四、Spec-First 开发工作流

每次开始新任务时，严格遵循以下顺序：

1. **读规格**：依次查阅 `spec/prd.md`（为什么做与 P0 边界）→ `spec/tech.md`（模块归属与设计）→ `spec/api.md`（精确数据结构与接口契约）→ `spec/task.md`（当前任务 ID 与 DoD）→ `spec/test.md`（验收用例）。
2. **先对齐再编码**：若实现细节与现有 Spec 冲突，先更新 `spec/` 对应文档（必要时在 `docs/` 记录 ADR），再改动源码。
3. **写代码 + 写测试**：核心逻辑抽成纯函数优先覆盖单元测试；协议与 Schema 严格做输入边界校验。
4. **本地验证**：运行对应包的 `typecheck` 与 `test`（命令见第五节），确认真实通过。
5. **汇报交付**：向人类开发者清晰总结变更文件、验证结果、遗留限制与下一步建议（**绝不自行执行任何 Git 操作**）。

---

## 五、技术栈、编码规范与验证命令

### 5.1 技术栈与规范
- **运行环境**：Node.js `>= 20`（当前开发机 `v24.15.0`）、`pnpm >= 10`（当前 `11.7.0`）、TypeScript `5.6+`（严格模式、ESM `"type": "module"`）。
- **TS 导入约定**：ESM 源码内相对导入遵循 `.js` 扩展名惯例（与 `packages/dsh-plugin` 保持一致）。
- **测试框架**：`vitest`（纯函数契约测试 + 虚拟桩集成测试 + 端到端案例断言）。
- **固件代码风格（`firmware/`）**：嵌入式 C/C++ 采用清晰的 `snake_case` 命名，引脚定义统一收敛到由 `.eprj3` 自动生成的 `board_pins.h`，禁止在业务驱动中散落硬编码 GPIO 编号。
- **编码与换行**：统一使用 UTF-8 编码；中文注释与文档清晰直白、避免空话。

### 5.2 常用验证命令（严禁包含任何 git 命令）
```powershell
# 在 d:\rea\jlc\omnilab-eda 根目录执行
pnpm install                 # 安装全部工作区依赖（自动遵守 serialport prebuild 策略）
pnpm typecheck               # 全工作区 TypeScript 静态类型检查
pnpm test                    # 全工作区 Vitest 测试套件
pnpm build                   # 全工作区构建
pnpm test:workbench          # 仅运行 packages/workbench 基线测试
pnpm dev:web                 # 启动独立 Web 硬件调试工作台（127.0.0.1）
```

---

## 六、关键规格与文档索引

- 需求规格：[spec/prd.md](./spec/prd.md)
- 技术架构：[spec/tech.md](./spec/tech.md)
- 接口与协议契约：[spec/api.md](./spec/api.md)
- 里程碑与任务拆解：[spec/task.md](./spec/task.md)
- 测试与验收规范：[spec/test.md](./spec/test.md)
- 文档中心：[docs/README.md](./docs/README.md)

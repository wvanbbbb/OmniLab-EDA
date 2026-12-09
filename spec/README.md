# OmniLab-EDA 工程规格中心（Spec）

本目录是 **OmniLab-EDA** 的单一权威规格源（Single Source of Truth）。所有架构演进、接口新增、功能编码与测试验证均遵循 **Spec-First** 原则：先对齐规格，再实现代码。

## 文档索引

| 文件 | 作用 | 何时必读 |
| --- | --- | --- |
| [prd.md](./prd.md) | 产品需求规格书（用户痛点、6 阶段功能、P0/P1 边界、G1–G5 量化验收矩阵、硬件需求） | 确认需求范围、立项边界与优先级时 |
| [tech.md](./tech.md) | 技术架构设计书（Monorepo 分层、EDA 事务机制、BYO-Agent、Virtual HIL、新板卡硬件架构） | 设计模块拆分、依赖方向与容错策略时 |
| [ui.md](./ui.md) | 工业级硬件 Studio UI 视觉与 App Shell 规范（Saleae Logic 2 + Zed/AionUi 风格，双主题 Token） | 改造或新增 `packages/workbench` 界面组件与样式时 |
| [api.md](./api.md) | 接口与数据契约（Hardware Context Graph Schema、MCP Tool 清单、Router/HIL/HTTP/WS API） | 编写跨包调用、MCP 工具、UI 面板或测试桩时 |
| [task.md](./task.md) | WBS 里程碑与可执行任务列表（M0–M6、任务 ID、依赖关系与完成定义 DoD） | 认领开发任务与跟踪周进度时 |
| [test.md](./test.md) | 测试与验收规格书（测试金字塔、TC-01~TC-05 精确输入与断言、多模型评测与真板验收规范） | 编写单测、端到端用例、Benchmark 与交付核验时 |

## 变更约定

- 修改任何跨包数据结构或 MCP Tool 参数时，须同步更新 `api.md` 与对应单测。
- 严禁降低 `prd.md` 中 P0 量化目标的验收标准（须保证 AI 评审核心目标加权完成度 ≥ 80%）。
- 严格遵守仓库根目录 [AGENTS.md](../AGENTS.md) 中的所有红线（**严禁任何 Git 操作**）。

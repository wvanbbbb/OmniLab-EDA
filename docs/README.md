# OmniLab-EDA 文档中心（Docs）

本目录存放面向贡献者、评审专家、大众评审与硬件复刻者的公开工程文档（需求与接口权威规格见 [`spec/`](../spec/README.md)，AI 工程协作规范见 [`AGENTS.md`](../AGENTS.md)）。

## 文档导航

| 文档 | 内容说明 |
| --- | --- |
| [HANDOVER.md](./HANDOVER.md) | 项目交接文档：截至当前最新进度、已验证基线、待办排期、一键验证命令与本机避坑备忘 |
| [onboarding.md](./onboarding.md) | 开发者与评委快速上手：环境依赖、嘉立创 EDA 专业版 CLI 验证、测试运行指引 |
| [competition-guide.md](./competition-guide.md) | 嘉立创 EDA AI 生态热身赛关键节点、提交交付清单与官方技术资源链接 |
| [hardware-bringup.md](./hardware-bringup.md) | 自举硬件 `OmniProbe-AI` 多功能调试开发板选型基线、引脚规划、分阶段点亮与故障跳线指南 |
| [adr-0001-architecture-and-hardware-scope.md](./adr-0001-architecture-and-hardware-scope.md) | ADR-0001：核心引擎分层及精简硬件架构（软件侧强化 USB 分析）的决策记录 |
| [adr-0002-standalone-workbench.md](./adr-0002-standalone-workbench.md) | ADR-0002：彻底去除 DSH / Cordis 宿主依赖，重构为独立开源工作台 `packages/workbench` |
| [eda-cli-notes.md](./eda-cli-notes.md) | 嘉立创 EDA 专业版 `4.1.126` CLI 与 `.eprj3` 格式实测笔记 |

## 计划持续补充的文档

- `docs/eda-cli-notes.md`：嘉立创 EDA 专业版 CLI 实测命令清单与 `.eprj3` 字段解析笔记（M0 阶段产出）
- `docs/public-judge-task-card.md`：大众评审 3 分钟一键复现任务卡（M6 阶段产出）
- `docs/demo-video-script.md`：最终项目演示视频分镜与录制检查表（M6 阶段产出）

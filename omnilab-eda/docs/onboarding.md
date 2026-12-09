# 快速上手与环境搭建指南（Onboarding）

## 1. 基础环境要求

- **操作系统**：Windows 10/11（优先完整支持；核心纯逻辑包兼容 Linux / macOS）
- **Node.js**：`>= 20`（推荐 Node 24 LTS）
- **包管理器**：`pnpm >= 10`（当前工作区锁定 `pnpm@11.7.0`）
- **嘉立创 EDA 专业版**：最新版（用于真实运行 EDA CLI 与打开 `.eprj3` 工程，[官方下载](https://lceda.cn/page/download)）
- **可选工具**：
  - OpenSCAD CLI（用于将生成的 `.scad` 参数化外壳直接编译为 `.stl`）
  - MinGW / GCC（用于编译 `packages/dsh-plugin/sim/` 无头真 LVGL 模拟器）

## 2. 安装与运行基线测试

```powershell
# 1. 进入仓库根目录安装依赖
pnpm install

# 2. 运行类型检查与基线测试
pnpm typecheck
pnpm test
```

> **Windows 串口预编译说明**：根目录 `pnpm-workspace.yaml` 已显式配置 `allowBuilds: { '@serialport/bindings-cpp': false }`，以直接使用 `serialport` 自带的 N-API 预编译二进制，无需额外安装 C++ 编译工具链。

## 3. 嘉立创 EDA CLI 前置验证（报名前必做）

1. 安装并打开最新版**嘉立创 EDA 专业版**；
2. 参考官方仓库 [`easyeda/easyeda-cli-skill`](https://github.com/easyeda/easyeda-cli-skill) 与[官方图文教程](https://oshwhub.com/article/article_lbarnkya)完成 CLI 连通性配置；
3. 使用官方练习提示词验证端到端连通：
   > `请先安装并使用嘉立创EDA CLI Skill，做一块锂电池供电的 555 呼吸灯板，要能 Type-C 充电。`

## 4. 环境变量配置（BYO-Agent 与多模型评测）

请仅通过本地 `.env` 或系统环境变量注入模型 API Key，**严禁将任何密钥提交至仓库**：

```bash
# 示例环境变量（按需填写已启用的厂商）
DEEPSEEK_API_KEY=
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
GEMINI_API_KEY=
QWEN_API_KEY=
GLM_API_KEY=
KIMI_API_KEY=
```

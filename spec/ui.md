# UI Design Spec — OmniLab-EDA Studio 工业级硬件工作台规范

- **版本**：v1.1（已通过 11 视图交互预览 `notes/omnilab-ui-preview.html` 用户签收）
- **状态**：Approved Baseline
- **设计参考**：**Saleae Logic 2**（硬件仪器画布、通道与协议帧密度）+ **Zed / AionUi**（ACP Agent 抽屉、工具调用卡片与极简工程美学）
- **适用范围**：`packages/workbench` 独立 Web 工作台（`pnpm dev:web`）

---

## 1. 视觉与主题规范（零外部 CDN，100% 离线自包含）

1. **双主题 Design Token（`localStorage` 持久化，默认 Obsidian Dark）**：
   - **Obsidian Dark（默认 · 工业仪器深色）**：
     - 背景画布 `#0c0f14` · 表面卡片 `#131820` · 顶栏/侧栏 `#0f131a` · 浮层控件 `#1a212d` · 代码/日志区 `#090c10`
     - 发丝描边 `#252e3d`（1px）· 主文字 `#e6edf3` · 次文字 `#8b949e`
     - 强调色 `#38bdf8` · 正常 `#3fb950` · 警告 `#d29922` · 故障 `#f85149`
   - **Clean Lab Light（浅色实验室）**：
     - 背景画布 `#f3f5f8` · 表面卡片 `#ffffff` · 顶栏/侧栏 `#eaedf2` · 浮层控件 `#f8fafc` · 代码/日志区 `#f1f5f9`
     - 发丝描边 `#d5dce6`（1px）· 主文字 `#111827` · 次文字 `#5b6577`
     - 强调色 `#0284c7` · 正常 `#16a34a` · 警告 `#ca8a04` · 故障 `#dc2626`
2. **排版与密度**：
   - 正文使用系统无衬线字体栈；波特率、端口、HEX、协议帧、引脚号、时间戳与统计数字统一等宽字体 + `font-variant-numeric: tabular-nums`。
   - 将既有 `serial.css` 中依赖旧宿主变量的边框/背景/按钮/输入/标签/滚动条全部映射到 `--st-*` Token，彻底消除宽屏下白底拉伸与廉价表单感。

---

## 2. 三段式 App Shell 与 11 个工作区信息架构

### 2.1 顶部仪器栏（44px）
- `OL` 标识 + `OmniLab-EDA STUDIO` 品牌徽章
- 本地服务端实时健康态绿点（真实请求 `/serial/health`，失败如实显红）
- **ACP Agent / Provider 选择器**（`Codex · gpt-6.1-sol` / `Claude Code · ACP` / `Gemini CLI · ACP` / `DeepSeek · API`，持久化到 `localStorage`）
- **深色仪器 / 浅色实验** 主题一键切换
- **ACP 抽屉折叠按钮**

### 2.2 左侧图标导航栏（56px Icon Rail，分 3 组共 11 个入口）
- **分组 A · EDA 全链路（5 入口，当前阶段如实展示接口契约与 M1/M2 待接入状态，严禁伪造假运行结果）**：
  1. `bom` — 器件选型（BOM）
  2. `eda` — 原理图 & 电路审查（`.eprj3`）
  3. `layout` — MCP Layout 规则与外挂配置
  4. `enclosure` — 3D 板壳 & 产品外观协同
  5. `firmware` — 固件 `board_pins.h`（并快捷联动至真 LVGL 工坊）
- **分组 B · HIL 多模硬件联调（5 入口，100% 绑定并驱动现有 `SerialPanel` 全部真实后端与硬件能力！）**：
  6. `serial` — 串口 & NuttX NSH 终端（真实 `serialport` + WS 流）
  7. `net` — 无线 / 网络串口（真实 TCP Client/Server、UDP、WS、MQTT）
  8. `usb` — USB / HID 剖析（真实 WebUSB 描述符树/端点轮询 + WebHID 键盘流/鼠标轨迹）
  9. `ble` — 蓝牙 BLE & Sniffer（真实 Web Bluetooth GATT 探索器 + 广播发现与白名单）
  10. `lvgl` — LVGL 彩屏工坊 & 协议分析（真实 Image2C、Spec→C 代码生成、预览与真 LVGL 快照；串口/协议剖析面板无缝可达）
- **分组 C · 开放生态（1 入口）**：
  11. `agents` — BYO-Agent 6 阶段路由与全球多模型 Benchmark 视图（展示配置框架与 M2 接入位，不伪造评测结果）

### 2.3 右侧可折叠 ACP Agent 抽屉（340px）
- 显示当前选中的 ACP Agent 标签与本地已注册工具徽章（`serial_read`、`serial_status`、`lvgl_generate`）；
- 承接 `SerialPanel` 发送来的真实串口/日志上下文片段，以 Zed 风格卡片展示并支持一键复制、清空与提示词草稿输入（M2 接通真实 ACP/MCP 流式执行）。

### 2.4 底部状态栏（24px）
- 显示回环地址、`Trust Fence ON` 标识与 `#嘉立创EDA AI生态热身赛`。

---

## 3. 验收与红线约束

1. **零假结果（Red Line #2）**：尚未接入 M1 `eda-bridge` / M2 `mcp-hub` / `agent-router` 的 EDA/3D/Benchmark 视图必须明确标注“待接入后端引擎（M1/M2）”并展示真实接口配置位，**严禁伪造假的 ERC 报告、假网表或假模型评测结果**。
2. **零回归**：既有 44 个测试文件 / 713 项测试全部保持通过；新增 `tests/studio-shell.spec.ts` 覆盖主题偏好、11 视图导航与 HIL 模式联动、ACP Agent 选择持久化与抽屉状态纯函数逻辑。
3. **构建验收**：`pnpm typecheck`、`pnpm build`、`pnpm test` 全部零错误通过，`lib/window.js` 100% 离线自包含。

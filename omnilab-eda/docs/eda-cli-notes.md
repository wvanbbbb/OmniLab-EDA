# 嘉立创 EDA 专业版 CLI 实测笔记（`JLCEDA Pro 4.1.126`）

> **实测时间**：2026-12-09  
> **客户端路径**：`D:/Program Files/LCEDA-Pro/lceda-pro.exe`  
> **实测版本**：`JLCEDA Pro 4.1.126.e878aa07`（已满足并超过 `easyeda-cli-skill` 推荐的 `v4.1.118+`）  
> **说明**：所有命令与签名均以本机 `lceda-pro --help` 与 `lceda-pro doc` 运行时输出为唯一事实源。

---

## 1. 连通性验证结果（`doctor`）

```json
{
  "ok": true,
  "value": {
    "endpoint": "JLCEDAProf3d3d113",
    "connected": true,
    "bridgeVersion": "4.1.126.e878aa07",
    "versionMatch": true,
    "resultChannel": true
  },
  "logs": [],
  "durationMs": 11
}
```

---

## 2. 核心命令族速查（基于 `4.1.126.e878aa07` 实测 `--help`）

| 命令 | 核心能力 | 在 `OmniLab-EDA` 中的用途 |
| --- | --- | --- |
| `lceda-pro doctor` | 探测本地编辑器 Bridge 连通性与版本匹配 | `eda-bridge` 启动自检与健康状态上报 |
| `lceda-pro open [--path <dir>] [--headless]` | 打开项目返回 `sessionId`；**`.eprj3` 文件夹工程支持与编辑器双向热同步**（磁盘改动自动重载、编辑器保存自动落盘） | 双向读写 `.eprj3` 工程与无头自动化验证 |
| `lceda-pro session list / close / abort` | 管理 CLI 或 GUI 打开的会话窗口 | 严格关闭 CLI 建出的会话，防止窗口泄漏 |
| `lceda-pro mode query / switch` | 查询/切换离线与半离线模式（在线模式固定） | 离线/半离线环境适配 |
| `lceda-pro invoke` | 调用编辑器命令空间内已注册的扩展函数（默认 `extUuid = eda`）；注意 `ok:true` 仅代表代码执行完成，需核验返回值 | 执行原理图/PCB 读取、修改、ERC/DRC 检查、导出网表/BOM/截图 |
| `lceda-pro functions` | 列出当前会话可见的扩展函数索引 | 运行时动态能力发现 |
| `lceda-pro doc api / external / format` | 渐进式查询 `eda` API、`external` 扩展 API 与 `.eprj3` 设计文件格式（支持 `--search`） | 零幻觉获取精确 API 签名与 `.esch2`/`.epcb2` 字段规范 |
| `lceda-pro format validate` | 校验生成的完整 `.eprj3` 源文本（`.esch2`/`.epcb2`/`.epan2`）：结构、JSON、头字段、跨图元引用与分组，精准报行号/字段/提示 | **写前必跑门禁**：在打开/落盘前先拦截格式错误 |
| `lceda-pro --mcp stdio \| http` | 直接以官方 MCP Server 启动（支持 `--host`、`--port`、`--token`、`--cors`） | 可无缝对接 `packages/mcp-hub` 与 BYO-Agent |

---

## 3. Windows PowerShell 关键调用坑（必读！）

`lceda-pro.exe` 是 Windows GUI/Electron 可执行程序，**PowerShell 直接变量赋值或重定向会拿到空输出**：

```powershell
# ❌ 错误：拿不到 stdout
$x = & "D:\Program Files\LCEDA-Pro\lceda-pro.exe" --help
& "D:\Program Files\LCEDA-Pro\lceda-pro.exe" --help > out.txt

# ✅ 正确：使用管道 Out-String 或 Start-Process 重定向，或在 Node.js 中用 child_process.spawn / execFile
$x = & "D:\Program Files\LCEDA-Pro\lceda-pro.exe" doctor | Out-String
```

此外：
- 传递给 CLI 和 JSON 参数的路径统一使用**正斜杠**（如 `D:/rea/jlc/omnilab-eda/...`）；
- 本机内置官方权威参考位于：`D:/Program Files/LCEDA-Pro/docs/cli-for-ai.md` 与 `D:/Program Files/LCEDA-Pro/docs/easyeda-cli.md`；
- 建议将 `D:\Program Files\LCEDA-Pro` 加入用户环境变量 `PATH`，方便直接调用 `lceda-pro`。

---

## 4. F-555 实机探索沉淀（`packages/eda-bridge` 架构关键事实）

通过实机跑通 [eval/fixtures/jlc-555-breath/](../eval/fixtures/jlc-555-breath/README.md) Golden Fixture，验证了以下 4 条直接决定 `packages/eda-bridge` 设计的关键事实：

1. **必须处于 `HALF_OFFLINE`（半离线）模式**：才能同时检索立创在线器件库，并将 `.eprj3` 以本地文件夹形式实时双向落盘（全在线模式 `ONLINE` 工程存于云端，且 CLI 不支持从在线模式切换，需在客户端界面一次性切为半离线）。
2. **`DMT_Project.createProject` 落盘路径行为**：该方法不接收自定义磁盘路径参数，默认在客户端配置的本地工程目录（如 `C:/Users/Dell-PC/Documents/LCEDA-Pro/projects`）下创建文件夹；自动化脚本可结合唯一运行标记发现并原子复制到目标工作区。
3. **`.eprj3` 真实目录与纯文本记录格式**（源自官方生成的 `eprj3-intro.md` 与实测产物）：
   - 根目录含 `<ProjectName>.eprj3`（JSON 清单）、`sch/<SchName>/<Sheet>.esch2`、`sch/<SchName>/<SchName>.ecfg`、`pcb/<PcbName>.epcb2`、`panel/<PanelName>.epan2`；
   - `.esch2` / `.epcb2` / `.epan2` 为逐行记录流，格式为 `headerJSON||bodyJSON|`，常见 `type`：`DOCHEAD`、`META`、`COMPONENT`、`ATTR`、`WIRE`、`NETLABEL`、`PORT`、`TEXT`、`OBJ`。
4. **严格 `format validate` 已知边界**：`4.1.126` 客户端首次落盘未布线 PCB 时可能省略个别可选配置字段或 `CANVAS` 伴随段（`eda-bridge` 在校验与生成时须区分 `error` 与 `warning`/`info`，并对新生成文档补齐规范必需字段）。

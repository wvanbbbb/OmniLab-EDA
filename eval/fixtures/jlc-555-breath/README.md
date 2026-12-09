# F-555 · USB-C 充电与 555 呼吸灯

F-555 原理图整改已通过实机验收。JLCEDA Pro `4.1.126.e878aa07` 在 `HALF_OFFLINE` 下生成 4 个功能分区，放置 25 个器件，写入 117 段正交导线和 30 个电源及地符号。

## 立创料号

| 用途 | 位号 | 立创料号 | 客户端器件名 |
| --- | --- | --- | --- |
| USB-C | J1 | C165948 | TYPE-C-31-M-12 |
| CC 下拉 5.1 kΩ | R1、R2 | C23186 | 0603WAF5101T5E |
| 10 µF | C1、C2、C3、C7 | C15850 | CL21A106KAYNNNE_C15850 |
| 充电 IC | U1 | C16581 | TP4056-42-ESOP8 |
| 1.2 kΩ | R3 | C22765 | 0603WAF1201T5E |
| 12 kΩ | R8 | C22790 | 0603WAF1202T5E |
| 1 kΩ | R4、R5 | C21190 | 0603WAF1001T5E |
| 充电指示 LED | D1 | C84256 | NCD0805R1 |
| 待机指示 LED | D2 | C72043 | 19-217/GHC-YR1S2/3T |
| 电池连接器 | J2 | C131337 | B2B-PH-K-S(LF)(SN) |
| 滑动开关 | SW1 | C431541 | MSK12C02-HB |
| 555 定时器 | U2 | C6986 | TLC555CDR |
| 100 nF | C4、C5 | C14663 | CC0603KRX7R9BB104 |
| 100 kΩ | R6 | C25803 | 0603WAF1003T5E |
| 10 kΩ | R9 | C25804 | 0603WAF1002T5E |
| 47 µF | C6 | C16780 | CL21A476MQYNNNE |
| NPN 三极管 | Q1 | C20526 | MMBT3904(RANGE:100-300) |
| 220 Ω | R7 | C22962 | 0603WAF2200T5E |
| 呼吸灯 LED | D3 | C72044 | 19-217/R6C-AL1M2VY/3T |

## A4 分区与走线

从 SVG 内框矩形和标题栏表格线测得，图纸坐标以右、上为正，A4 内框为 X=10–1160、Y=10–815，标题栏外接范围为 X=460–1160、Y=10–190。四个模块框距内边框至少 40 单位。右侧呼吸灯框的下沿 Y=230，距标题栏上沿 40 单位。

| 功能分区 | 框线坐标 `[左, 下, 右, 上]` | 主通路 |
| --- | --- | --- |
| 1. Type-C 5V Input & CC | `[50, 510, 410, 770]` | J1 的 CC1、CC2 分别直连 R1、R2 |
| 2. TP4056 Li-Ion Charger | `[50, 50, 410, 490]` | R3–R8 串联设定充电电流，R4–D1 与 R5–D2 直连状态输出 |
| 3. Battery & Power Switch | `[440, 610, 1120, 770]` | J2 的 VBAT 经 SW1 接 VCC_SYS，C4 跨接 VCC_SYS 与 GND |
| 4. CMOS 555 Breathing LED | `[440, 230, 1120, 590]` | OUT 经 R6 接 RC_RAMP，TRIG、THRES、C3、C7 接该网。经 R9 接入 C6 与 Q1 基极，Q1 射极经 R7、D3 至 GND |

脚本对工程内嵌符号的 31 个引脚端点做了格点校正，保留引脚身份、编号和器件库关联。布线前通过 `SCH_SourcePin.getGeometry` 回读校正后的实际坐标。模块框和标题由 Source API 创建，正交导线由画布 API 写成实际电气连通的 `WIRE` 组。交付前复核落盘的器件锚点、引脚、导线折点、有效网络标签和电源符号均在 10 单位整数格点上。 [格点校正](artifacts/jlc-555-breath-3c390f815db6/pin-alignment.json) · [落盘几何报告](artifacts/jlc-555-breath-3c390f815db6/geometry-validation.json)

## 复现

在仓库根目录执行本机 CLI 检查和构建。构建接入已有的 JLCEDA Pro 客户端，在授权的默认工程目录创建带唯一后缀的新工程，验收通过后将副本发布到夹具目录。

```powershell
& 'D:/Program Files/LCEDA-Pro/lceda-pro.exe' doctor | Out-String
& 'D:/Program Files/LCEDA-Pro/lceda-pro.exe' mode query | Out-String
node ./eval/fixtures/jlc-555-breath/scripts/run-host.mjs
& 'D:/Program Files/LCEDA-Pro/lceda-pro.exe' session list | Out-String
```

## 实机验收

| 验收项 | 本次结果 |
| --- | --- |
| `SCH_Drc.check` | 0 错误，`OBJECTOUTSIDESHEET` 0 条，`NETOBJECTONGRID` 0 条。唯一警告为 `ATTRMATCHCODE` 1 条，涉及 C4、C5、R6。 [ERC](artifacts/jlc-555-breath-3c390f815db6/erc-report.json) |
| `checkComponentOverlaps` | 检查 25 个器件，0 重叠、0 漏检。 [建板结果](artifacts/jlc-555-breath-3c390f815db6/build-result.json) |
| PADS 逐脚比对 | 80/80 个焊盘映射，0 不匹配。 [网表](artifacts/jlc-555-breath-3c390f815db6/schematic.pads.asc) |
| PCB 同步及 DRC | PCB2 同步成功。未布线的 PCB 有 71 条 `Connection Error`。 [PCB DRC](artifacts/jlc-555-breath-3c390f815db6/pcb-drc-report.json) |
| `format validate --fail-on-problem` | 2 个原理图、2 个 PCB 和 1 个面板均通过，合计 0 错误、4 条 `COMPANION_MISSING` 警告和 4 条 `REF_UNVERIFIABLE` 信息。 [校验报告](artifacts/jlc-555-breath-3c390f815db6/format-validation.json) |
| 客户端导出 | 通过 `getPngFile` 导出 3600 × 2563 PNG。 [PNG](artifacts/jlc-555-breath-3c390f815db6/schematic.png) · [SVG](artifacts/jlc-555-breath-3c390f815db6/svg.svg) · [BOM](artifacts/jlc-555-breath-3c390f815db6/bom.csv) · [EPro2](artifacts/jlc-555-breath-3c390f815db6/project.epro2) |
| CLI 会话 | 最终残留 0 个，原有用户 GUI 会话仍在线 |

## 工程文件树

```text
jlc-555-breath-3c390f815db6/
  jlc-555-breath-3c390f815db6.eprj3
  eprj3-intro.md
  panel/Panel1.epan2
  pcb/PCB1.epcb2
  pcb/PCB2.epcb2
  sch/Schematic1/P1.esch2
  sch/Schematic1/Schematic1.ecfg
  sch/Schematic1_1/P1.esch2
  sch/Schematic1_1/Schematic1_1.ecfg
```

`.eprj3` 是含 `format: "folder"` 的 JSON 清单。有效原理图为 `sch/Schematic1/P1.esch2`，同步目标为 `pcb/PCB2.epcb2`。两张图页同名，解析时应保留工程相对路径，并根据文档 UUID 关联。记录流可按 `DOCHEAD` 分段，PCB2 包含 SYMBOL、FOOTPRINT、DEVICE 和 PCB 文档段。交付副本补齐了客户端写盘缺失的 PCB 偏好及显示配置字段，发布后在最终路径对 5 个源文件重新通过了严格校验。

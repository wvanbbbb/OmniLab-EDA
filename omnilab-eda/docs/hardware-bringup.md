# `OmniProbe-AI` 自举硬件设计与 Bring-up 指南

`OmniProbe-AI` 是使用 **OmniLab-EDA** 全程参与选型、原理图生成/审查、规则/3D 外壳协同并投嘉立创打样的开源多功能调试开发板，用于完成“软件 + 硬件 + 调试 + 故障反推改版”的真实物理世界闭环验证。

---

## 1. 硬件规格与核心 BOM 基线

- **目标尺寸**：≤ `100mm × 60mm`（2 层或 4 层沉金板，优先选用立创基础库/高频高库存料）
- **核心架构**：`ESP32-S3-WROOM-1-N16R8` 单主核 + `CH343P` 独立 USB-UART + `ST7789` IPS 彩屏 + `INA219` 电流电压计 + 3 组故障注入跳线 + 预留 `nRF52840` 模组扩展位

| 子系统 | 关键器件（立创常用料） | 主要作用 | 优先级 |
| --- | --- | --- | --- |
| 主控核心 | `ESP32-S3-WROOM-1-N16R8` | Wi-Fi 无线串口、原生 USB-CDC/HID、ST7789 LVGL 彩屏主控、二次开发主控 | P0 |
| 独立 USB-UART | `CH343P` + Type-C（Port A） | 高速稳定串口桥，支持自动下载与外部目标板串口调试双模式 | P0 |
| 原生 USB 口 | Type-C（Port B）+ `USBLC6-2SC6` | 直连 ESP32-S3 USB D+/D-，供上位机升级版 WebUSB/WebHID 模块联调 | P0 |
| 板载彩屏 | `ST7789V` 2.0"/1.69" IPS SPI 彩屏 | 实时可视化串口吞吐、无线连接、供电曲线（由 `lvgl-studio` 生成界面） | P0 |
| 电源与监测 | 3.3V Buck/LDO（`SY8089`/`ME6211`）+ `INA219` | 实时采集目标板电压/电流/功率，上屏并为 AI 提供电源故障诊断证据 | P0 |
| 故障注入区 | 3 组 2.54mm 跳线帽 | `JP_UART_SWAP`、`JP_I2C_PU`、`JP_TGT_PWR`（现场复现硬件缺陷闭环） | P0 |
| 二次开发排针 | 双排标准 2.54mm 排针 | 引出剩余 GPIO / UART / I2C / SPI / ADC / PWM / 3.3V / 5V / GND | P0 |
| BLE Sniffer 扩展位 | 预留 `nRF52840` 邮票孔焊盘/排针 + 0Ω 电源隔离 | 进阶扩展专业级 BLE 5.3 空口 Sniffer，完全不阻塞主板点亮 | P1 |

---

## 2. 初步引脚分配规划（最终以 `.eprj3` 自动生成的 `board_pins.h` 为唯一事实源）

| 外设模块 | 信号线 | 建议 ESP32-S3 GPIO（待原理图定稿校验 Strapping 脚） | 备注 |
| --- | --- | --- | --- |
| `CH343P` 串口 0 | `TXD0 / RXD0` | `GPIO43 / GPIO44` | 经 `JP_UART_SWAP` 跳线区接入外部目标排针 |
| 原生 USB | `USB_D- / USB_D+` | `GPIO19 / GPIO20` | 串联保护 + `USBLC6-2SC6` ESD |
| `ST7789` SPI 屏 | `SCK / MOSI / CS / DC / RST / BL` | `GPIO12 / GPIO11 / GPIO10 / GPIO9 / GPIO14 / GPIO13` | 40MHz SPI + PWM 背光 |
| `INA219` I2C | `SDA / SCL` | `GPIO4 / GPIO5` | 4.7kΩ 上拉电阻经 `JP_I2C_PU` 跳线控制通断 |
| 用户串口 / 扩展 IO | `UART1 / ADC / GPIO` | 其余未占用非 Strapping/非 PSRAM 引脚 | 避开 `GPIO35–37`（Octal PSRAM 占用） |

> **关键硬件避坑提醒**：`ESP32-S3-WROOM-1-N16R8` 内置 8MB Octal PSRAM，**`GPIO35 / GPIO36 / GPIO37` 已被内部 PSRAM 占用，严禁引出或复用于外设！** 该规则也将直接写入 `eda-bridge` 的语义电路审查规则库。

---

## 3. 分阶段回板点亮（Bring-up）步骤

1. **阶段 1（电源体检）**：不焊 `nRF52840` 0Ω 隔离电阻，万用表测 5V / 3.3V 对地阻值无短路后上电，实测 3.3V 轨在 `3.20V–3.40V` 范围。
2. **阶段 2（串口与下载验证）**：接入 Port A，确认系统识别 `CH343P` COM 口；刷入最小串口回环 + `INA219` 读数测试固件。
3. **阶段 3（无线串口 + 原生 USB + 彩屏点亮）**：接入 Port B，验证 `UsbPanel` 枚举与描述符核查；验证 Wi-Fi 透传直连 `NetPanel`；点亮 `ST7789` 显示 LVGL 实时监控页。
4. **阶段 4（物理故障注入闭环演示）**：依次切换 `JP_UART_SWAP` / `JP_I2C_PU` / `JP_TGT_PWR` 跳线，触发工作台异常捕获 → AI 反推定位 `.eprj3` 缺陷 → EDA CLI 自动修复并重跑 ERC。

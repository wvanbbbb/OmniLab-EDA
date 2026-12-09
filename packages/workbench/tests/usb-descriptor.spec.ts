import { describe, it, expect } from 'vitest'
import {
  formatBcdUsb,
  usbClassName,
  bmAttributesFlags,
  maxPowerLabel,
  decodeEndpointAddress,
  transferTypeName,
  endpointLabel,
  describeConfiguration,
  treeToText,
  usbAvailable,
  isUsbUserCancel,
  usbValueToBytes,
} from '../src/client/usb.js'
import type {
  UsbConfigurationFace,
  UsbDeviceInfoFace,
  DescriptorNode,
} from '../src/client/usb.js'

// 任务 7.19（USB/HID 任务 3 步骤 1）：WebUSB 描述符树失败测试（TDD 先红）。
// 向量来自计划：bcdUSB 格式化 / class 名 / bmAttributes 位标注 / MaxPower 换算 /
// 端点地址 IN/OUT / transferType 名。describeConfiguration 输入以最小形状接口
// 建模（结构化 USBConfiguration 面），不 mock navigator.usb。

describe('formatBcdUsb（bcdUSB 格式化）', () => {
  it('计划向量：major.minor 两位补零（BCD 半字节拆分）→ 2.00 / 1.10 / 2.10 / 1.12', () => {
    expect(formatBcdUsb(2, 0, 0)).toBe('2.00')
    expect(formatBcdUsb(1, 1, 0)).toBe('1.10')
    expect(formatBcdUsb(2, 1, 0)).toBe('2.10')
    expect(formatBcdUsb(1, 1, 2)).toBe('1.12')
  })
})

describe('usbClassName（class 名）', () => {
  it('计划向量：0x02 CDC / 0x03 HID / 0x08 MSC / 0x01 Audio / 0xFF Vendor', () => {
    expect(usbClassName(0x02)).toBe('CDC')
    expect(usbClassName(0x03)).toBe('HID')
    expect(usbClassName(0x08)).toBe('MSC')
    expect(usbClassName(0x01)).toBe('Audio')
    expect(usbClassName(0xff)).toBe('Vendor')
  })
  it('0x00（类在接口级声明）→ —；未知名 → 两位大写十六进制 0xNN', () => {
    expect(usbClassName(0x00)).toBe('—')
    expect(usbClassName(0x0a)).toBe('0x0A')
    expect(usbClassName(0x09)).toBe('0x09')
  })
})

describe('bmAttributesFlags（bmAttributes 位标注）', () => {
  it('计划向量：bit6 self-powered / bit5 remote wakeup；0x80 基线无标注', () => {
    expect(bmAttributesFlags(0x80)).toEqual([])
    expect(bmAttributesFlags(0xc0)).toEqual(['自供电'])
    expect(bmAttributesFlags(0xa0)).toEqual(['远程唤醒'])
    expect(bmAttributesFlags(0xe0)).toEqual(['自供电', '远程唤醒'])
  })
})

describe('maxPowerLabel（MaxPower 2mA 单位换算）', () => {
  it('计划向量：50 → 100mA；0 → 0mA；1 → 2mA', () => {
    expect(maxPowerLabel(50)).toBe('100mA')
    expect(maxPowerLabel(0)).toBe('0mA')
    expect(maxPowerLabel(1)).toBe('2mA')
  })
})

describe('decodeEndpointAddress（bEndpointAddress）', () => {
  it('计划向量：0x81 → IN1 / 0x01 → OUT1；0x86 → IN6 / 0x0F → OUT15', () => {
    expect(decodeEndpointAddress(0x81)).toEqual({ direction: 'IN', number: 1 })
    expect(decodeEndpointAddress(0x01)).toEqual({ direction: 'OUT', number: 1 })
    expect(decodeEndpointAddress(0x86)).toEqual({ direction: 'IN', number: 6 })
    expect(decodeEndpointAddress(0x0f)).toEqual({ direction: 'OUT', number: 15 })
  })
})

describe('transferTypeName（bmAttributes 低 2 位）', () => {
  it('官方规范向量：0 Control / 1 Iso / 2 Bulk / 3 Interrupt（R59）', () => {
    expect(transferTypeName(0)).toBe('Control')
    expect(transferTypeName(1)).toBe('Iso')
    expect(transferTypeName(2)).toBe('Bulk')
    expect(transferTypeName(3)).toBe('Interrupt')
  })
})

describe('endpointLabel（IN3/Bulk/64B 形态）', () => {
  it('原始描述符面：bEndpointAddress + bmAttributes + packetSize（transferType 按官方位域）', () => {
    expect(endpointLabel({ bEndpointAddress: 0x81, bmAttributes: 0x00, packetSize: 64 })).toBe('IN1/Control/64B')
    expect(endpointLabel({ bEndpointAddress: 0x01, bmAttributes: 0x00, packetSize: 64 })).toBe('OUT1/Control/64B')
    expect(endpointLabel({ bEndpointAddress: 0x82, bmAttributes: 0x02, packetSize: 8 })).toBe('IN2/Bulk/8B')
    expect(endpointLabel({ bEndpointAddress: 0x83, bmAttributes: 0x03, packetSize: 8 })).toBe('IN3/Interrupt/8B')
    expect(endpointLabel({ bEndpointAddress: 0x84, bmAttributes: 0x01, packetSize: 16 })).toBe('IN4/Iso/16B')
  })
  it('结构化 API 面：endpointNumber + direction + type + packetSize（同形态输出）', () => {
    expect(endpointLabel({ endpointNumber: 3, direction: 'in', type: 'bulk', packetSize: 64 })).toBe('IN3/Bulk/64B')
    expect(endpointLabel({ endpointNumber: 4, direction: 'out', type: 'interrupt', packetSize: 16 })).toBe('OUT4/Interrupt/16B')
    expect(endpointLabel({ endpointNumber: 5, direction: 'in', type: 'isochronous', packetSize: 256 })).toBe('IN5/Iso/256B')
    expect(endpointLabel({ endpointNumber: 0, direction: 'in', type: 'control', packetSize: 64 })).toBe('IN0/Control/64B')
  })
})

// —— describeConfiguration：树 + 选取用 interfaces 投影 ——

/** CDC 形态最小配置面（接口 0 = CDC 控制 Interrupt IN；接口 1 = 数据 Bulk 双向）。 */
const cdcConfig: UsbConfigurationFace = {
  configurationValue: 1,
  bMaxPower: 50,
  bmAttributes: 0xa0,
  interfaces: [
    {
      interfaceNumber: 0,
      alternate: {
        interfaceClass: 0x02,
        endpoints: [{ bEndpointAddress: 0x81, bmAttributes: 0x03, packetSize: 8 }],
      },
    },
    {
      interfaceNumber: 1,
      alternate: {
        interfaceClass: 0x0a,
        endpoints: [
          { endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 32 },
          { endpointNumber: 2, direction: 'out', type: 'bulk', packetSize: 32 },
        ],
      },
    },
  ],
}

const ch340Device: UsbDeviceInfoFace = {
  usbVersionMajor: 2,
  usbVersionMinor: 0,
  usbVersionSubminor: 0,
  deviceClass: 0x02,
  vendorId: 0x1a86,
  productId: 0x7523,
  manufacturerName: 'WCH',
  productName: 'CH340',
}

describe('describeConfiguration（纯函数树）', () => {
  it('设备级 + 配置级 + 接口级 + 端点级全链投影', () => {
    const tree = describeConfiguration(cdcConfig, ch340Device)
    expect(tree.device).toEqual({
      version: '2.00',
      className: 'CDC',
      vidPid: '1a86:7523',
      vendor: 'WCH',
      product: 'CH340',
    })
    expect(tree.config).toEqual({ value: '1', name: null, attributes: ['远程唤醒'], maxPower: '100mA' })
    expect(tree.interfaces).toEqual([
      {
        number: 0,
        className: 'CDC',
        endpoints: [{ label: 'IN1/Interrupt/8B', direction: 'IN', number: 1, type: 'Interrupt', packetSize: 8 }],
      },
      {
        number: 1,
        className: '0x0A',
        endpoints: [
          { label: 'IN2/Bulk/32B', direction: 'IN', number: 2, type: 'Bulk', packetSize: 32 },
          { label: 'OUT2/Bulk/32B', direction: 'OUT', number: 2, type: 'Bulk', packetSize: 32 },
        ],
      },
    ])
    // 树：设备 → 配置 → 接口 → 端点 四级缩进
    const root = tree.root
    expect(root.label).toBe('设备')
    expect(root.detail).toContain('1a86:7523')
    expect(root.detail).toContain('CH340')
    const cfgNode = root.children[0]!
    expect(cfgNode.label).toBe('配置 1（当前）')
    const if0 = cfgNode.children[0]!
    expect(if0.label).toBe('接口 0')
    expect(if0.detail).toBe('CDC')
    expect(if0.children[0]!.label).toBe('IN1/Interrupt/8B')
    const if1 = cfgNode.children[1]!
    expect(if1.label).toBe('接口 1')
    expect(if1.children.map(n => n.label)).toEqual(['IN2/Bulk/32B', 'OUT2/Bulk/32B'])
  })

  it('仅配置面（无 device 参数）：device 为 null，根 = 配置节点', () => {
    const tree = describeConfiguration({ configurationValue: 2, interfaces: [] })
    expect(tree.device).toBe(null)
    expect(tree.config.value).toBe('2')
    expect(tree.root.label).toBe('配置 2')
    expect(tree.root.children).toEqual([])
    expect(tree.interfaces).toEqual([])
  })

  it('bMaxPower/bmAttributes 缺省（结构化 API 不暴露原始字段）：config 值回落', () => {
    const tree = describeConfiguration({ configurationValue: 1, interfaces: [] })
    expect(tree.config.attributes).toEqual([])
    expect(tree.config.maxPower).toBe(null)
  })
})

describe('usb.ts 服务面（Node 测试环境）', () => {
  it('usbAvailable：无 navigator.usb → false（能力检测半边；Electron 叠加判定在面板层）', () => {
    expect(usbAvailable()).toBe(false)
  })
  it('isUsbUserCancel：NotFoundError + cancel 语义 → true；其余 → false（同 hid 口径）', () => {
    expect(isUsbUserCancel({ name: 'NotFoundError', message: 'User cancelled the requestDevice() chooser.' })).toBe(true)
    expect(isUsbUserCancel({ name: 'NotFoundError', message: 'No devices found' })).toBe(false)
    expect(isUsbUserCancel({ name: 'NotAllowedError', message: 'cancelled' })).toBe(false)
    expect(isUsbUserCancel('boom')).toBe(false)
  })
  it('usbValueToBytes：DataView 取窗口字节；undefined/null → 空字节', () => {
    const buf = new Uint8Array([0xde, 0xad, 0xbe, 0xef])
    const view = new DataView(buf.buffer, 1, 2)
    expect([...usbValueToBytes(view)]).toEqual([0xad, 0xbe])
    expect(usbValueToBytes(undefined).length).toBe(0)
    expect(usbValueToBytes(null).length).toBe(0)
  })
})

// 树节点类型冒烟（DescriptorNode 结构被面板缩进渲染递归消费）
const _nodeShape: DescriptorNode = { label: 'x', children: [] }
void _nodeShape

describe('describeConfiguration 增强（R83 USB 树详情）+ treeToText', () => {
  it('端点节点 detail：类型/包大小/interval（face 直读，投影面零触碰）', () => {
    const cfg: UsbConfigurationFace = {
      configurationValue: 1,
      interfaces: [{
        interfaceNumber: 0,
        alternate: {
          interfaceClass: 0x09,
          endpoints: [{ bEndpointAddress: 0x81, bmAttributes: 0x03, packetSize: 64, interval: 5 }],
        },
      }],
    }
    const tree = describeConfiguration(cfg)
    // 无 device 参：root 即配置节点——epNode = root.children[0]（接口）.children[0]（端点）
    const epNode = tree.root.children[0]!.children[0]!
    expect(epNode.label).toBe('IN1/Interrupt/64B')
    expect(epNode.detail).toBe('Interrupt · 64 字节 · interval 5')
    // 投影面不变（interval 不进 DescriptorEndpointInfo——既有 toEqual 钉保持）
    expect(tree.interfaces[0]!.endpoints[0]).toEqual({ label: 'IN1/Interrupt/64B', direction: 'IN', number: 1, type: 'Interrupt', packetSize: 64 })
  })
  it('接口节点 detail：alt/子类/协议存在才追加（无字段夹具保持精确基线）', () => {
    const cfg: UsbConfigurationFace = {
      configurationValue: 1,
      interfaces: [{
        interfaceNumber: 0,
        alternate: { interfaceClass: 0x08, alternateSetting: 1, interfaceSubclass: 6, interfaceProtocol: 80 },
      }],
    }
    const node = describeConfiguration(cfg).root.children[0]!
    expect(node.detail).toBe('MSC · alt 1 · 子类 6 · 协议 80')
  })
  it('设备级增强：bcdDevice/速度/序列号进根 detail（toContain 语义）', () => {
    const dev: UsbDeviceInfoFace = {
      usbVersionMajor: 2, usbVersionMinor: 0, usbVersionSubminor: 0,
      deviceVersionMajor: 1, deviceVersionMinor: 2, deviceVersionSubminor: 3,
      vendorId: 0x1a86, productId: 0x7523, serialNumber: 'ABC123', speed: 'full',
    }
    const tree = describeConfiguration({ configurationValue: 1, interfaces: [] }, dev)
    expect(tree.root.detail).toContain('bcdDevice 1.23')
    expect(tree.root.detail).toContain('速度 full')
    expect(tree.root.detail).toContain('S/N ABC123')
  })
  it('多配置：当前在前标（当前），其余标（非当前）——children[0] 契约不破', () => {
    const cfgA: UsbConfigurationFace = { configurationValue: 1, interfaces: [] }
    const cfgB: UsbConfigurationFace = { configurationValue: 2, interfaces: [] }
    const dev = {
      usbVersionMajor: 2, usbVersionMinor: 0, usbVersionSubminor: 0,
      vendorId: 0x1, productId: 0x2,
      configuration: cfgA,
      configurations: [cfgA, cfgB],
    } as unknown as Parameters<typeof describeConfiguration>[1]
    const tree = describeConfiguration(cfgA, dev)
    expect(tree.root.children[0]!.label).toBe('配置 1（当前）')
    expect(tree.root.children[1]!.label).toBe('配置 2（非当前）')
  })
  it('treeToText：缩进两空格/层 + detail 接续', () => {
    const tree = describeConfiguration(cdcConfig, ch340Device)
    const text = treeToText(tree)
    const lines = text.split('\n')
    expect(lines[0]).toBe('设备 — USB 2.00 · CDC · 1a86:7523 · WCH CH340')
    expect(lines[1]).toBe('  配置 1（当前） — 远程唤醒 · 100mA')
    expect(lines[2]).toBe('    接口 0 — CDC')
    expect(lines[3]).toBe('      IN1/Interrupt/8B — Interrupt · 8 字节')
  })
})

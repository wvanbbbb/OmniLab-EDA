/**
 * 任务 7.18（USB/HID 任务 1）：HID 键码表——USB HID Usage Page 0x07
 * （Keyboard/Keypad）usage → 键名。纯数据 + 纯函数（TDD：tests/usb-usage.spec.ts），
 * hid-keyboard 剖析器与 hid.ts 服务共用；未知键码如实以 'KC(0xNN)' 显示，
 * 0x00（无键槽）为空串。boot keyboard 修饰键位图名表（bit0-7）同表维护。
 *
 * 映射依据 USB-IF HID Usage Tables（W3C WebHID 同源）；0x32 为 Non-US # 键
 * （美式布局无此键，按标准命名）。0x53/0x63 取标准键名（NumLock/KP.）。
 */

/** boot keyboard 报告 byte0 位图名表：bit0-7 = LCtrl/LShift/LAlt/LGui/RCtrl/RShift/RAlt/RGui。 */
export const MODIFIER_NAMES: readonly ['LCtrl', 'LShift', 'LAlt', 'LGui', 'RCtrl', 'RShift', 'RAlt', 'RGui'] =
  ['LCtrl', 'LShift', 'LAlt', 'LGui', 'RCtrl', 'RShift', 'RAlt', 'RGui']

const KEY_NAMES: Record<number, string> = {}

// 0x04-0x1D：a-z（连续区段）
for (let i = 0; i < 26; i++) KEY_NAMES[0x04 + i] = String.fromCharCode(97 + i)
// 0x1E-0x27：1-9, 0（连续区段）
for (let i = 0; i < 9; i++) KEY_NAMES[0x1e + i] = String(i + 1)
KEY_NAMES[0x27] = '0'

// 0x28-0x39：控制区 + 标点区（美式印字）
Object.assign(KEY_NAMES, {
  0x28: 'Enter', 0x29: 'Esc', 0x2a: 'Backspace', 0x2b: 'Tab', 0x2c: 'Space',
  0x2d: '-', 0x2e: '=', 0x2f: '[', 0x30: ']', 0x31: '\\', 0x32: 'NonUS#',
  0x33: ';', 0x34: "'", 0x35: '`', 0x36: ',', 0x37: '.', 0x38: '/',
  0x39: 'CapsLock',
})

// 0x3A-0x45：F1-F12（连续区段）
for (let i = 0; i < 12; i++) KEY_NAMES[0x3a + i] = `F${i + 1}`

// 0x46-0x52：导航区（PrintScreen..Up）
Object.assign(KEY_NAMES, {
  0x46: 'PrintScreen', 0x47: 'ScrollLock', 0x48: 'Pause',
  0x49: 'Insert', 0x4a: 'Home', 0x4b: 'PageUp', 0x4c: 'Delete',
  0x4d: 'End', 0x4e: 'PageDown', 0x4f: 'Right', 0x50: 'Left', 0x51: 'Down', 0x52: 'Up',
})

// 0x53-0x63：Keypad（数字按印字显示，运算符按符号；0x53/0x58/0x63 带前缀防歧义）
Object.assign(KEY_NAMES, {
  0x53: 'NumLock', 0x54: '/', 0x55: '*', 0x56: '-', 0x57: '+', 0x58: 'KPEnter',
  0x62: '0', 0x63: 'KP.',
})
for (let i = 0; i < 9; i++) KEY_NAMES[0x59 + i] = String(i + 1)

// 0x65：Application（菜单键）
KEY_NAMES[0x65] = 'Application'

// 0xE0-0xE7：修饰键（与 MODIFIER_NAMES 同源）
for (let i = 0; i < 8; i++) KEY_NAMES[0xe0 + i] = MODIFIER_NAMES[i]

/**
 * 键码 → 键名：已映射键返回表内名称（字母为小写印字）；未映射键码如实返回
 * 'KC(0xNN)'（两位大写十六进制，超出两位的值自然展宽）；0x00 = 无键槽 → ''。
 */
export function hidKeyName(code: number): string {
  if (code === 0x00) return ''
  const name = KEY_NAMES[code]
  if (name !== undefined) return name
  return `KC(0x${code.toString(16).toUpperCase().padStart(2, '0')})`
}

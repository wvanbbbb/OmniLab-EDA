// 任务 7.16：CRC 纯函数库（协议解析引擎）——无依赖、无查表（位循环，帧长 ≤4096 足够快）。
// 语义与标准目录对齐：
// - CRC-16/MODBUS:   poly 0x8005（反射 0xA001）、init 0xFFFF、refin/refout=true、xorout 0
// - CRC-16/CCITT-FALSE: poly 0x1021、init 0xFFFF、无反射、xorout 0
// - sum8: 字节加法和 & 0xFF

/** CRC-16/MODBUS（反射算法：寄存器右移，多项式 0xA001）。 */
export function crc16Modbus(data: Uint8Array): number {
  let crc = 0xffff
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i]!
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
    }
  }
  return crc & 0xffff
}

/** CRC-16/CCITT-FALSE（非反射：寄存器左移，多项式 0x1021，初值 0xFFFF）。 */
export function crc16CcittFalse(data: Uint8Array): number {
  let crc = 0xffff
  for (let i = 0; i < data.length; i++) {
    crc ^= (data[i]! << 8) & 0xffff
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
  }
  return crc & 0xffff
}

/** sum8 校验和：字节加法和截断 8bit。 */
export function sum8(data: Uint8Array): number {
  let sum = 0
  for (let i = 0; i < data.length; i++) sum = (sum + data[i]!) & 0xff
  return sum & 0xff
}

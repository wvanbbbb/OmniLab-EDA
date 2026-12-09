import { describe, it, expect } from 'vitest'
import { bytesToBase64, base64ToBytes, bytesToHex, hexToBytes } from '../src/client/codec.js'

describe('codec', () => {
  it('base64 round trip', () => {
    const bytes = new Uint8Array([0, 1, 2, 254, 255])
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes))
  })
  it('hex formatting', () => {
    expect(bytesToHex(new Uint8Array([0x0a, 0x1f, 0xab]))).toBe('0A 1F AB')
  })
  it('hex parse with separators and lowercase', () => {
    expect(Array.from(hexToBytes('0a 1f ab'))).toEqual([0x0a, 0x1f, 0xab])
  })
  it('hex parse rejects odd length', () => {
    expect(() => hexToBytes('0a1')).toThrow(/even/)
  })
})

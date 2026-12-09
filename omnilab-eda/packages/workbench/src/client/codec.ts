/** Base64 encode bytes using binary string round trip (browser-safe). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function bytesToHex(bytes: Uint8Array): string {
  const parts: string[] = []
  for (const b of bytes) parts.push(b.toString(16).padStart(2, '0').toUpperCase())
  return parts.join(' ')
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[\s,]+/g, '')
  if (clean.length % 2 !== 0) throw new Error('hex length must be even')
  const bytes = new Uint8Array(clean.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

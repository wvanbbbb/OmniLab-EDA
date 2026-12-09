import { describe, it, expect } from 'vitest'
import { isTrustedApiRequest, isLoopbackHostname } from '../src/trust-fence.js'

describe('isLoopbackHostname', () => {
  it('accepts localhost and IPv4 loopback', () => {
    expect(isLoopbackHostname('localhost')).toBe(true)
    expect(isLoopbackHostname('127.0.0.1')).toBe(true)
    expect(isLoopbackHostname('127.42.7.9')).toBe(true)
  })
  it('rejects non-loopback and malformed', () => {
    expect(isLoopbackHostname('example.com')).toBe(false)
    expect(isLoopbackHostname('10.0.0.1')).toBe(false)
    expect(isLoopbackHostname('127.0.0')).toBe(false)
  })
})

describe('isTrustedApiRequest', () => {
  it('accepts loopback Host with no origin', () => {
    const req = { headers: { host: '127.0.0.1:51418' } }
    expect(isTrustedApiRequest(req, [])).toBe(true)
  })
  it('accepts loopback Host with same-origin origin', () => {
    const req = { headers: { host: '127.0.0.1:51418', origin: 'http://127.0.0.1:51418' } }
    expect(isTrustedApiRequest(req, [])).toBe(true)
  })
  it('rejects cross-site browser marker', () => {
    const req = { headers: { host: '127.0.0.1:51418', 'sec-fetch-site': 'cross-site' } }
    expect(isTrustedApiRequest(req, [])).toBe(false)
  })
  it('rejects foreign origin on a loopback host', () => {
    const req = { headers: { host: '127.0.0.1:51418', origin: 'http://evil.example' } }
    expect(isTrustedApiRequest(req, [])).toBe(false)
  })
  it('rejects missing Host header', () => {
    expect(isTrustedApiRequest({ headers: {} }, [])).toBe(false)
  })
  it('accepts a configured trusted authority', () => {
    const req = { headers: { host: '192.168.1.5:51418', origin: 'http://192.168.1.5:51418' } }
    expect(isTrustedApiRequest(req, ['192.168.1.5'])).toBe(true)
  })
  it('rejects a same-host cross-port origin', () => {
    const req = { headers: { host: '127.0.0.1:51418', origin: 'http://127.0.0.1:9999' } }
    expect(isTrustedApiRequest(req, [])).toBe(false)
  })
  it('accepts an origin with identical host and port', () => {
    const req = { headers: { host: '127.0.0.1:51418', origin: 'http://127.0.0.1:51418' } }
    expect(isTrustedApiRequest(req, [])).toBe(true)
  })
})

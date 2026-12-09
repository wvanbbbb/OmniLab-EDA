import { describe, it, expect } from 'vitest'
import { sanitizeAssistantMode, sanitizeNetConfig, sanitizeNetMqttPref } from '../src/client/prefs.js'
import { sourceTagLabel, printableUtf8, renderMqttPayload } from '../src/client/console-logic.js'

// —— 任务 7.25：MQTT payload 双显（utf8 可打印含中文 + hex；不可打印回落 hex）——

describe('printableUtf8 / renderMqttPayload', () => {
  const entry = (bytes: number[]) => ({ kind: 'rx' as const, source: 'net' as const, netKind: 'mqtt' as const, peer: 't/u', bytes: new Uint8Array(bytes), at: 1 })
  it('printableUtf8 accepts ascii and chinese, rejects invalid or control bytes', () => {
    expect(printableUtf8(new TextEncoder().encode('hello'))).toBe('hello')
    expect(printableUtf8(new TextEncoder().encode('温度26℃'))).toBe('温度26℃')
    expect(printableUtf8(new Uint8Array([0xff, 0xfe]))).toBeNull()
    expect(printableUtf8(new Uint8Array([0x41, 0x00, 0x42]))).toBeNull()
    expect(printableUtf8(new Uint8Array([0x1b, 0x5b, 0x30, 0x6d]))).toBeNull() // ESC 序列
    expect(printableUtf8(new Uint8Array([]))).toBe('')
  })
  it('renderMqttPayload shows utf8 beside hex in text mode, hex-only when unprintable', () => {
    const e = entry([0x48, 0x69]) // "Hi"
    expect(renderMqttPayload(e, false)).toBe('Hi\u300048 69')
    expect(renderMqttPayload(e, true)).toBe('48 69')
    expect(renderMqttPayload(entry([0xff]), false)).toBe('FF') // 非法 UTF-8 → hex-only
    const zh = entry([...new TextEncoder().encode('温')])
    expect(renderMqttPayload(zh, false)).toContain('温')
  })
})

// —— 任务 7.25：MQTT broker 地址簿偏好（session-only 凭据纪律的钉死向量）——

describe('sanitizeNetMqttPref', () => {
  it('keeps only url + topics whitelist fields', () => {
    const cleaned = sanitizeNetMqttPref({
      id: 'b1',
      url: 'mqtt://broker.test:1883',
      topics: [{ topic: 'sensor/#', qos: 1 }, { topic: 'cmd/+', qos: 0 }],
    })
    expect(cleaned).toEqual({
      id: 'b1',
      url: 'mqtt://broker.test:1883',
      topics: [{ topic: 'sensor/#', qos: 1 }, { topic: 'cmd/+', qos: 0 }],
    })
  })
  it('drops credential-bearing entries entirely (password/user/token in url userinfo are refused)', () => {
    // parseMqttUrl 语义之外的东西一律不产出入盘；含 userinfo 的 url 视为脏数据丢弃整条
    for (const dirty of [
      { id: 'x', url: 'mqtt://u:pw@broker:1883', topics: [] },
      { id: '', url: 'mqtt://ok:1883', topics: [] },
      { id: 'x', url: 'http://ok', topics: [] },
      { id: 'x', url: 'mqtt://ok:1883', topics: [{ topic: 'a', qos: 3 }] }, // 唯一订阅脏 → 空表仍拒
      { id: 'x', url: 'mqtt://ok:1883', topics: 'nope' },
      'junk', null, undefined,
    ]) {
      expect(sanitizeNetMqttPref(dirty)).toBeUndefined()
    }
  })
  it('whitelist rebuild never carries extra keys even when valid-shaped', () => {
    const cleaned = sanitizeNetMqttPref({
      id: 'b1', url: 'ws://h:8083', topics: [{ topic: 't', qos: 2, secret: 's' }, { topic: 'u', qos: 1 }], clientId: 'c',
    }) as unknown as Record<string, unknown>
    expect(Object.keys(cleaned).sort()).toEqual(['id', 'topics', 'url'])
    expect(Object.keys((cleaned.topics as Array<Record<string, unknown>>)[0]!).sort()).toEqual(['qos', 'topic'])
    // 顶层凭据键出现 → 整条拒绝（宁可丢配置，不落任何凭据痕迹）；嵌套脏键容忍并重建剔除
    expect(sanitizeNetMqttPref({ id: 'b1', url: 'ws://h:8083', topics: [{ topic: 't', qos: 0 }], password: 'p' })).toBeUndefined()
    expect(sanitizeNetMqttPref({ id: 'b1', url: 'ws://h:8083', topics: [{ topic: 't', qos: 0 }], username: 'u' })).toBeUndefined()
    expect(sanitizeNetMqttPref({ id: 'b1', url: 'ws://h:8083', topics: [{ topic: 't', qos: 0 }], pass: 'p' })).toBeUndefined()
    expect(sanitizeNetMqttPref({ id: 'b1', url: 'ws://h:8083', topics: [{ topic: 't', qos: 0 }], clientId: 'c' })).toBeDefined() // clientId 明文会话标签：容忍但重建后不产出
  })
})

// ---------------------------------------------------------------------------
// 任务 7.24 任务 3：net 偏好清洗 + source 枚举扩 'net' 的纯函数 TDD 向量。
// ---------------------------------------------------------------------------

describe('sanitizeNetConfig', () => {
  it('passes through well-formed targets', () => {
    const cleaned = sanitizeNetConfig({
      targets: [
        { id: 'esp32', kind: 'tcp', host: '10.0.0.5', port: 9000 },
        { id: 'log', kind: 'udp', host: '', port: 5353 },
      ],
    })
    expect(cleaned).toEqual({
      targets: [
        { id: 'esp32', kind: 'tcp', host: '10.0.0.5', port: 9000 },
        { id: 'log', kind: 'udp', host: '', port: 5353 },
      ],
    })
  })
  it('drops malformed targets and keeps the valid rest', () => {
    const cleaned = sanitizeNetConfig({
      targets: [
        { id: 'ok', kind: 'tcp', host: 'h', port: 80 },
        { id: '', kind: 'tcp', host: 'h', port: 80 }, // 空 id
        { id: 'k', kind: 'mqtt', host: 'h', port: 80 }, // 未知 kind（7.25 前不合法）
        { id: 'p', kind: 'tcp', host: 'h', port: 0 }, // 端口下界
        { id: 'p', kind: 'tcp', host: 'h', port: 65536 }, // 端口上界
        { id: 'p', kind: 'tcp', host: 'h', port: 1.5 }, // 非整数端口
        { id: 'p', kind: 'tcp', host: 42, port: 80 }, // 脏 host
        'not-an-object', // 脏项
      ],
    })
    expect(cleaned).toEqual({ targets: [{ id: 'ok', kind: 'tcp', host: 'h', port: 80 }] })
  })
  it('drops the targets key when absent/dirty and returns undefined when empty', () => {
    expect(sanitizeNetConfig({ targets: 'nope' })).toBeUndefined()
    expect(sanitizeNetConfig({ targets: [] })).toBeUndefined()
    expect(sanitizeNetConfig({ targets: [{ id: 'x', kind: 'tcp', host: 'h', port: 0 }] })).toBeUndefined()
    expect(sanitizeNetConfig('junk')).toBeUndefined()
    expect(sanitizeNetConfig(null)).toBeUndefined()
  })
  it('never carries credential fields (whitelist copy)', () => {
    const cleaned = sanitizeNetConfig({
      targets: [{ id: 'a', kind: 'tcp', host: 'h', port: 80, password: 'hunter2', user: 'u', pass: 'p', secret: 's' }],
      brokerPassword: 'x',
    }) as { targets: Array<Record<string, unknown>> } | undefined
    expect(cleaned).toBeDefined()
    expect(Object.keys(cleaned!.targets[0]).sort()).toEqual(['host', 'id', 'kind', 'port'])
    expect(Object.keys(cleaned as unknown as Record<string, unknown>)).toEqual(['targets'])
  })
})

describe('sanitizeAssistantMode net value', () => {
  it('accepts the fifth mode and still falls back for unknown values', () => {
    expect(sanitizeAssistantMode('net')).toBe('net')
    expect(sanitizeAssistantMode('serial')).toBe('serial')
    expect(sanitizeAssistantMode('ble')).toBe('ble')
    expect(sanitizeAssistantMode('usb')).toBe('usb')
    expect(sanitizeAssistantMode('tools')).toBe('tools')
    expect(sanitizeAssistantMode('mqtt')).toBe('serial')
    expect(sanitizeAssistantMode(undefined)).toBe('serial')
  })
})

describe('sourceTagLabel net kinds', () => {
  it('maps net+kind to TCP/UDP tags', () => {
    expect(sourceTagLabel('net', 'tcp')).toBe('TCP')
    expect(sourceTagLabel('net', 'udp')).toBe('UDP')
  })
  it('maps net+mqtt to the MQTT tag (任务 7.25)', () => {
    expect(sourceTagLabel('net', 'mqtt')).toBe('MQTT')
  })
  it('falls back to NET when the kind is missing/unknown', () => {
    expect(sourceTagLabel('net')).toBe('NET')
    expect(sourceTagLabel('net', 'coap' as never)).toBe('NET')
  })
  it('keeps the legacy tags untouched', () => {
    expect(sourceTagLabel('ble')).toBe('BLE')
    expect(sourceTagLabel('usb')).toBe('USB')
    expect(sourceTagLabel('serial')).toBe('COM')
    expect(sourceTagLabel(undefined)).toBe('COM')
  })
})

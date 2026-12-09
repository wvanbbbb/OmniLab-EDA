export interface Eprj3Record {
  header: { type: string; id?: string; ticket?: number; [key: string]: unknown }
  body: Record<string, unknown>
  line: number
}
export interface Eprj3Document {
  docType: string
  uuid?: string
  head: Record<string, unknown>
  records: Eprj3Record[]
}
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Source streams contain multiple embedded library documents and deletion records. */
export function parseRecordStream(source: string): Eprj3Document[] {
  const documents: Eprj3Document[] = []
  let current: Eprj3Document | undefined
  let tickets = new Map<string, number>()
  for (const [index, raw] of source.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line) continue
    try {
      // Find the boundary outside JSON strings (ids may themselves contain pipes).
      let quoted = false, escaped = false, boundary = -1
      for (let i = 0; i < line.length - 1; i++) {
        const ch = line[i]
        if (escaped) { escaped = false; continue }
        if (quoted && ch === '\\') { escaped = true; continue }
        if (ch === '"') quoted = !quoted
        if (!quoted && ch === '|' && line[i + 1] === '|') { boundary = i; break }
      }
      if (boundary < 0) throw new Error('missing || separator')
      const header: unknown = JSON.parse(line.slice(0, boundary))
      if (!isObject(header) || typeof header.type !== 'string') throw new Error('invalid record header')
      let payload = line.slice(boundary + 2).trim()
      if (payload.endsWith('|')) payload = payload.slice(0, -1).trim()
      const parsed: unknown = payload ? JSON.parse(payload) : null
      const body = parsed === '' ? null : parsed
      if (header.type === 'DOCHEAD') {
        if (!isObject(body) || typeof body.docType !== 'string') throw new Error('invalid DOCHEAD')
        current = { docType: body.docType, uuid: typeof body.uuid === 'string' ? body.uuid : undefined, head: body, records: [] }
        documents.push(current)
        tickets = new Map()
      } else {
        if (!current) throw new Error('record before DOCHEAD')
        if (body !== null && !isObject(body)) throw new Error('record body must be an object')
        if (typeof header.id === 'string') {
          const key = `${header.type}:${header.id}`
          const ticket = typeof header.ticket === 'number' ? header.ticket : 0
          if ((tickets.get(key) ?? -Infinity) > ticket) continue
          tickets.set(key, ticket)
          const previous = current.records.findIndex(r => r.header.id === header.id && r.header.type === header.type)
          if (previous >= 0) current.records.splice(previous, 1)
        }
        if (body !== null) current.records.push({ header: header as Eprj3Record['header'], body, line: index + 1 })
      }
    } catch (error) {
      throw new Error(`Invalid EPRJ3 record at line ${index + 1}: ${(error as Error).message}`)
    }
  }
  return documents
}

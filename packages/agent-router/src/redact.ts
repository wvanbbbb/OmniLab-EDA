export function redactString(text: string, secrets: string[] = []): string {
  for (const secret of secrets.filter(s => s.length >= 4).sort((a,b) => b.length-a.length)) text = text.split(secret).join('[REDACTED]')
  return text.replace(/sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{8,}|x-(?:goog-)?api-key["']?\s*[:=]\s*["']?[^"'\s,}]+/gi, '[REDACTED]')
}
export function redactSecrets(value: unknown, secrets: string[] = []): unknown {
  if (typeof value === 'string') return redactString(value, secrets)
  if (Array.isArray(value)) return value.map(v => redactSecrets(v, secrets))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [redactString(k,secrets), redactSecrets(v,secrets)]))
  return value
}

export class HttpError extends Error {
  constructor(
    message: string,
    public code: number,
  ) {
    super(message)
  }
}
export async function api<T>(path: string, body?: object, key?: string, method?: 'GET' | 'POST' | 'PUT'): Promise<T> {
  const r = await fetch('/api/' + path, {
    method: method || (body ? 'POST' : 'GET'),
    cache: 'no-store',
    signal: AbortSignal.timeout(18000),
    headers: body ? { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  const result = await r.json().catch(() => null)
  if (!r.ok || !result)
    throw new HttpError(result?.error || '中台暂时无法连接，请稍后重试', r.status)
  return result
}

export const localKey = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) => x.toString(16).padStart(8, '0')).join('')

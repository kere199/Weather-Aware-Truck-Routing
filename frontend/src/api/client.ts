import type { Heatmap, Place, TripPlan, TripPlanRequest } from './types'

/** Error carrying the backend's {error: {code, message, details}} envelope. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly details: Record<string, unknown> | undefined
  readonly retryAfterS: number | undefined

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
    retryAfterS?: number,
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
    this.retryAfterS = retryAfterS
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw new ApiError(0, 'network_error', 'Cannot reach the server. Check your connection.')
  }
  if (res.ok) return (await res.json()) as T

  let code = 'http_error'
  let message = `Request failed (HTTP ${res.status}).`
  let details: Record<string, unknown> | undefined
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> }
    }
    code = body.error?.code ?? code
    message = body.error?.message ?? message
    details = body.error?.details
  } catch {
    /* non-JSON error body: keep the generic message */
  }
  const retry = Number(res.headers.get('Retry-After'))
  throw new ApiError(
    res.status,
    code,
    message,
    details,
    Number.isFinite(retry) && retry > 0 ? retry : undefined,
  )
}

export const api = {
  suggestPlaces: (q: string, signal?: AbortSignal) =>
    request<{ results: Place[] }>(`/api/v1/places/suggest?q=${encodeURIComponent(q)}`, { signal }).then(
      (r) => r.results,
    ),
  reversePlace: (lat: number, lon: number, signal?: AbortSignal) =>
    request<{ result: Place }>(`/api/v1/places/reverse?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`, {
      signal,
    }).then((r) => r.result),
  planTrip: (body: TripPlanRequest) =>
    request<TripPlan>('/api/v1/trip-plans', { method: 'POST', body: JSON.stringify(body) }),
  heatmap: (planId: string, signal?: AbortSignal) =>
    request<Heatmap>(`/api/v1/trip-plans/${encodeURIComponent(planId)}/heatmap`, { signal }),
}

/** Flatten validation details into "field: message" lines for display. */
export function describeError(err: unknown): string[] {
  if (!(err instanceof ApiError)) return ['Something went wrong.']
  if (err.code !== 'validation_error' || !err.details) return [err.message]
  const lines: string[] = []
  const walk = (value: unknown, path: string) => {
    if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
      lines.push(`${path.replace('non_field_errors', '').trim().replaceAll('_', ' ')}: ${value.join(' ')}`)
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, path ? `${path} ${k}` : k)
    }
  }
  walk(err.details, '')
  return lines.length ? lines : [err.message]
}

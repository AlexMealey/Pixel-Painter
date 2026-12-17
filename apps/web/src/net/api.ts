/** JSON API client. Every call sends X-PP so the server's CSRF check passes (cross-site requests can't set it). */
export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly body: Record<string, unknown> = {}) {
    super(message);
  }
  get offline() { return this.status === 0; }
}

export async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { 'X-PP': '1', ...(body !== undefined && !(body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}),
        ...(body instanceof Blob ? { 'Content-Type': body.type } : {}) },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'You are offline or the server cannot be reached.');
  }
  const isJson = res.headers.get('content-type')?.includes('json');
  // a proxy/static host answering with HTML means there is no API behind it
  if (!isJson && !res.ok) throw new ApiError(res.status >= 500 || res.status === 404 ? 0 : res.status, 'The server cannot be reached.');
  const data = isJson ? await res.json() : {};
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `Request failed (${res.status})`, data);
  return data as T;
}

export interface User {
  id: string;
  username: string;
  isAdmin: boolean;
  totpEnabled: boolean;
  passkeys: number;
}

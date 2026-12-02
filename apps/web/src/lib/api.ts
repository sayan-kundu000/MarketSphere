export interface ApiResponse<T> {
  ok: boolean;
  requestId?: string;
  replayed?: boolean;
  data: T;
  meta?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
}

const TOKEN_STORAGE_KEY = 'ms_access_token';
const REFRESH_STORAGE_KEY = 'ms_refresh_token';
const USER_STORAGE_KEY = 'ms_user';

export function getStoredToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function saveAuthSession(data: {
  accessToken: string;
  refreshToken: string;
  user: unknown;
}) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(TOKEN_STORAGE_KEY, data.accessToken);
  localStorage.setItem(REFRESH_STORAGE_KEY, data.refreshToken);
  localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(data.user));
}

export function clearAuthSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_STORAGE_KEY);
  localStorage.removeItem(REFRESH_STORAGE_KEY);
  localStorage.removeItem(USER_STORAGE_KEY);
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { idempotencyKey?: string } = {}
): Promise<ApiResponse<T>> {
  const token = getStoredToken();
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.idempotencyKey) {
    headers.set('Idempotency-Key', options.idempotencyKey);
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const payload = (await res.json().catch(() => ({
    ok: false,
    error: { code: 'PARSE_ERROR', message: `HTTP ${res.status}` },
  }))) as ApiResponse<T>;

  if (!res.ok || !payload.ok) {
    const errMsg = payload.error?.message || `Request failed (${res.status})`;
    const err = new Error(errMsg) as Error & { code?: string; status?: number };
    err.code = payload.error?.code;
    err.status = res.status;
    throw err;
  }

  return payload;
}

export function formatCurrency(cents: number | null | undefined): string {
  const safe = Number(cents ?? 0);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(safe / 100);
}

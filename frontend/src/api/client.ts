export class ApiError extends Error {
  constructor(public status: number, public detail: string) {
    super(detail);
  }
}

let orgOverride: number | null = null;
const orgOverrideListeners = new Set<() => void>();

export function getOrgOverride(): number | null {
  return orgOverride;
}

const orgOverrideKey = 'kicker:acting-organisation';

export function readOrgOverride(): { accountId: number; orgId: number } | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(orgOverrideKey) ?? 'null');
    if (Number.isSafeInteger(saved?.accountId) && saved.accountId > 0 &&
        Number.isSafeInteger(saved?.orgId) && saved.orgId > 0) return saved;
  } catch { /* Organisation switching works without session storage. */ }
  return null;
}

export function setOrgOverride(orgId: null): void;
export function setOrgOverride(orgId: number, accountId: number): void;
export function setOrgOverride(orgId: number | null, accountId?: number) {
  try {
    if (orgId === null) sessionStorage.removeItem(orgOverrideKey);
    else sessionStorage.setItem(orgOverrideKey, JSON.stringify({ accountId, orgId }));
  } catch { /* Keep the active selection in memory. */ }
  orgOverride = orgId;
  orgOverrideListeners.forEach((cb) => cb());
}

export function onOrgOverrideChange(cb: () => void): () => void {
  orgOverrideListeners.add(cb);
  return () => orgOverrideListeners.delete(cb);
}

function applyOrgOverride(path: string, override = orgOverride): string {
  if (override === null) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}org_id=${override}`;
}

async function fetchApi(path: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(path, options);
  } catch {
    throw new ApiError(0, 'Could not connect to Kicker. Check your connection and try again.');
  }
}

async function request<T>(method: string, path: string, body?: unknown, override = orgOverride): Promise<T> {
  const res = await fetchApi(applyOrgOverride(path, override), {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return handle<T>(res);
}

async function requestForm<T>(method: string, path: string, form: FormData): Promise<T> {
  const res = await fetchApi(applyOrgOverride(path), {
    method,
    credentials: 'include',
    body: form,
  });
  return handle<T>(res);
}

async function handle<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `Kicker could not complete the request (HTTP ${res.status}).`;
    try {
      const data = (await res.json()) as { detail?: string | { loc: string[]; msg: string }[] };
      if (typeof data.detail === 'string') detail = data.detail;
      else if (data.detail?.length) {
        detail = data.detail.map((item) => `${item.loc.slice(1).join('.')}: ${item.msg}`).join(' · ');
      }
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, override?: number | null) => request<T>('GET', path, undefined, override),
  post: <T>(path: string, body?: unknown, override?: number | null) => request<T>('POST', path, body, override),
  postForm: <T>(path: string, form: FormData) => requestForm<T>('POST', path, form),
  put: <T>(path: string, body?: unknown, override?: number | null) => request<T>('PUT', path, body, override),
  patch: <T>(path: string, body?: unknown, override?: number | null) => request<T>('PATCH', path, body, override),
  delete: <T>(path: string, override?: number | null) => request<T>('DELETE', path, undefined, override),
};

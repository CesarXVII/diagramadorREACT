// src/api/http.js
// Requiere definir VITE_API_URL en .env(.local) del front
if (!import.meta.env.VITE_API_URL) {
  throw new Error('Falta VITE_API_URL en el .env del frontend');
}
const API = import.meta.env.VITE_API_URL.replace(/\/+$/, '');
console.info('[API_BASE]', API);

let _accessToken = localStorage.getItem('accessToken') || null;

export function setAccessToken(token) {
  _accessToken = token || null;
  if (token) localStorage.setItem('accessToken', token);
  else localStorage.removeItem('accessToken');
}
export function getAccessToken() { return _accessToken; }

function getShareToken() {
  return localStorage.getItem('shareToken') || null;
}

function buildUrl(path) {
  const p = (path || '').startsWith('/') ? path : `/${path}`;
  return p.startsWith('/api') ? `${API}${p}` : `${API}/api${p}`;
}

export async function apiFetch(
  path,
  { method='GET', body, headers={}, auth=true, timeoutMs=15000 } = {}
) {
  const url = buildUrl(path);
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort('timeout'), timeoutMs);

  const opts = {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    credentials: 'include',         // si usas cookies (refresh, etc.)
    signal: controller.signal,
  };

  if (body !== undefined) {
    opts.body = typeof body === 'string' ? body : JSON.stringify(body);
  }

  const at = getAccessToken();
  if (auth && at) opts.headers.Authorization = `Bearer ${at}`;

  const share = getShareToken();
  if (!at && share) {
    opts.headers['X-Share-Token'] = share;
  }

  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    clearTimeout(t);
    // Mensaje más claro cuando es conexión rechazada / CORS / timeout
    const hint = e?.name === 'AbortError' ? ' (timeout)' : '';
    throw new Error(`No se pudo conectar con el backend${hint}: ${e?.message || e}`);
  }
  clearTimeout(t);

  // Manejo de 401 para limpiar token y permitir re-login
  if (res.status === 401) {
    setAccessToken(null);
  }

  if (!res.ok) {
    // Intenta parsear JSON de error, si no, deja el status
    try {
      const j = await res.json();
      throw new Error(j?.error || `HTTP ${res.status}`);
    } catch {
      throw new Error(`HTTP ${res.status}`);
    }
  }

  // 204 No Content
  if (res.status === 204) return null;

  // Si la respuesta no es JSON válido, no revienta
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
}

export { API };

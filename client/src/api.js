const API_BASE = import.meta.env.VITE_API_BASE || '';

export function getStoredToken() {
  return localStorage.getItem('krikbuzz_token') || '';
}

export function setStoredAuth(token, user) {
  if (token) {
    localStorage.setItem('krikbuzz_token', token);
    localStorage.setItem('krikbuzz_user', JSON.stringify(user));
  } else {
    localStorage.removeItem('krikbuzz_token');
    localStorage.removeItem('krikbuzz_user');
  }
}

export function getStoredUser() {
  try {
    const raw = localStorage.getItem('krikbuzz_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function request(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const activeToken = token ?? getStoredToken();
  if (activeToken) headers.Authorization = `Bearer ${activeToken}`;

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const api = {
  health: () => request('/api/health'),
  signup: (payload) => request('/api/auth/signup', { method: 'POST', body: payload }),
  login: (payload) => request('/api/auth/login', { method: 'POST', body: payload }),
  me: () => request('/api/auth/me'),
  listMatches: () => request('/api/matches'),
  getMatch: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}`),
  getBallsSince: (id = 'demo', since = 0) =>
    request(`/api/matches/${encodeURIComponent(id)}/balls?since=${encodeURIComponent(since)}`),
  getPredictions: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}/predictions`),
  submitPrediction: (id = 'demo', payload) =>
    request(`/api/matches/${encodeURIComponent(id)}/predictions`, { method: 'POST', body: payload }),
  getLeaderboard: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}/leaderboard`),
  getChat: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}/chat?limit=60`),
  sendChat: (id = 'demo', text) =>
    request(`/api/matches/${encodeURIComponent(id)}/chat`, { method: 'POST', body: { text } }),
  askMatch: (id = 'demo', question) =>
    request(`/api/matches/${encodeURIComponent(id)}/ask`, { method: 'POST', body: { question } }),
  simulate: (id = 'demo', payload) =>
    request(`/api/matches/${encodeURIComponent(id)}/simulate`, { method: 'POST', body: payload }),
};

export function buildWsUrl(matchId, sinceSeq) {
  const explicit = import.meta.env.VITE_WS_URL;
  if (explicit) {
    const base = explicit.replace(/\/$/, '');
    return `${base}/ws?matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(sinceSeq)}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(sinceSeq)}`;
}

import { PAPER_COLORS, PAPER_PATTERNS } from '../cards/cardStore.js';

const API_ORIGIN = (import.meta.env.VITE_API_ORIGIN || '').replace(/\/+$/, '');
const apiFetch = (path, options) => fetch(`${API_ORIGIN}${path}`, options);
const TOKEN_KEY = 'river-post-session-v1';
const MAX_CARDS = 200;
const MAX_EVENT_LENGTH = 1024 * 1024;
const REQUEST_TIMEOUT = 12000;
const DELIVERY_TIMEOUT = 45000;

function readToken() {
  try { return localStorage.getItem(TOKEN_KEY) || null; } catch { return null; }
}

function writeToken(value) {
  try {
    if (value === null) localStorage.removeItem(TOKEN_KEY);
    else localStorage.setItem(TOKEN_KEY, value);
  } catch {}
}

function removeToken(expected) {
  if (expected && readToken() === expected) writeToken(null);
}

function isWellFormed(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function validateStrings(value) {
  if (typeof value === 'string') {
    if (!isWellFormed(value)) throw new ApiError(400, 'INVALID_TEXT', '文本包含无效字符，请修正后重试');
  } else if (Array.isArray(value)) value.forEach(validateStrings);
  else if (value && typeof value === 'object') Object.values(value).forEach(validateStrings);
}

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function staleError() {
  return new ApiError(0, 'STALE_REQUEST', '登录会话已变化，请重试');
}

async function parseResponse(response) {
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error?.code || 'REQUEST_FAILED',
      data?.error?.message || '邮局服务暂时无法完成请求',
    );
  }
  if (!data || typeof data !== 'object') throw new ApiError(response.status, 'INVALID_RESPONSE', '邮局服务返回了无法识别的内容');
  return data;
}

function normalizeCard(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('贺卡格式无效');
  const text = (key, max, required = true) => {
    const text = value[key];
    if (text === undefined && !required) return '';
    if (typeof text !== 'string' || !isWellFormed(text)) throw new Error('贺卡文本无效');
    const trimmed = text.trim();
    if ((required && !trimmed) || trimmed.length > max) throw new Error('贺卡文本无效');
    return trimmed;
  };
  if (typeof value.id !== 'string' || !value.id.trim() || value.id.length > 128 || typeof value.anonymous !== 'boolean') {
    throw new Error('贺卡格式无效');
  }
  if (typeof value.createdAt !== 'string') throw new Error('贺卡时间无效');
  const time = Date.parse(value.createdAt);
  if (!Number.isFinite(time)) throw new Error('贺卡时间无效');
  const color = PAPER_COLORS.find((item) => item.color === value.paper?.color);
  const pattern = PAPER_PATTERNS.find((item) => item.pattern === value.paper?.pattern);
  if (!color || !pattern) throw new Error('贺卡卡纸无效');
  const authorName = text('authorName', 20, !value.anonymous);
  let authorUser;
  if (value.authorUser !== undefined) {
    if (!value.authorUser || typeof value.authorUser !== 'object' || typeof value.authorUser.id !== 'string' ||
        !value.authorUser.id || typeof value.authorUser.name !== 'string' || !value.authorUser.name) {
      throw new Error('贺卡作者账号信息无效');
    }
    authorUser = { id: value.authorUser.id, name: value.authorUser.name };
  }
  return {
    id: value.id,
    ...(authorUser ? { authorUser } : {}),
    createdAt: new Date(time).toISOString(),
    recipient: text('recipient', 20),
    subject: text('subject', 40),
    body: text('body', 600),
    anonymous: value.anonymous,
    ...(value.anonymous ? {} : { authorName }),
    paper: { color: color.color, colorName: color.colorName, pattern: pattern.pattern, patternName: pattern.patternName },
  };
}

function normalizeCards(cards) {
  if (!Array.isArray(cards) || cards.length > MAX_CARDS) throw new Error('贺卡列表无效');
  return cards.map(normalizeCard);
}

function mergeCards(...lists) {
  const cards = new Map();
  lists.flat().forEach((card) => cards.set(card.id, card));
  return [...cards.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id)).slice(0, MAX_CARDS);
}

export function createCardSession({
  onCards = () => {},
  onStatus = () => {},
  onExpired = () => {},
  onExternalSession = () => {},
  onExternalLogout = () => {},
} = {}) {
  let token = readToken();
  let current = null;
  let destroyed = false;
  let epoch = 0;
  let operationSequence = 0;
  const activeOperations = new Map();
  let refreshSequence = 0;
  let requestAbort = new AbortController();
  let eventAbort = null;
  let retryTimer = null;
  let retryResolve = null;
  let channel = null;

  function emitCards(cards) { onCards(cards); }

  function stopEvents() {
    eventAbort?.abort();
    eventAbort = null;
    clearTimeout(retryTimer);
    retryTimer = null;
    retryResolve?.();
    retryResolve = null;
  }

  function invalidate() {
    epoch += 1;
    operationSequence += 1;
    activeOperations.clear();
    refreshSequence += 1;
    requestAbort.abort();
    requestAbort = new AbortController();
    stopEvents();
  }

  function broadcast(message) {
    try { channel?.postMessage(message); } catch {}
  }

  function clearSession(expectedToken = token, { shared = true, notify = false } = {}) {
    const oldToken = token;
    invalidate();
    token = null;
    current = null;
    if (shared) removeToken(expectedToken);
    emitCards([]);
    onStatus('anonymous');
    if (notify && oldToken) broadcast({ type: 'logout' });
  }

  function expire(expectedToken = token, expectedEpoch = epoch) {
    if (expectedToken !== token || expectedEpoch !== epoch || (!token && !current)) return false;
    const profile = current ? { displayName: current.user.name } : null;
    clearSession(expectedToken, { notify: true });
    onExpired(profile);
    return true;
  }

  function operation(authenticated) {
    const active = {
      token: authenticated ? token : null,
      epoch,
      sequence: ++operationSequence,
      authenticated,
      signal: requestAbort.signal,
    };
    activeOperations.set(active.sequence, active);
    return active;
  }

  function isActive(active) {
    return !destroyed && activeOperations.get(active.sequence) === active
      && active.epoch === epoch && active.token === (active.authenticated ? token : null);
  }

  function assertActive(active) {
    if (!isActive(active)) throw staleError();
  }

  async function request(path, { method = 'GET', body, authenticated = true, timeout = REQUEST_TIMEOUT } = {}) {
    if (destroyed) throw staleError();
    validateStrings(body);
    const active = operation(authenticated);
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (authenticated && active.token) headers.Authorization = `Bearer ${active.token}`;
    const controller = new AbortController();
    const abort = () => controller.abort();
    active.signal.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    try {
      let response;
      try {
        response = await apiFetch(path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          credentials: 'same-origin',
          signal: controller.signal,
        });
      } catch (error) {
        assertActive(active);
        if (error.name === 'AbortError' && timedOut) throw new ApiError(0, 'TIMEOUT', '请求超时，请检查网络后重试');
        if (error.name === 'AbortError') throw error;
        throw new ApiError(0, 'NETWORK_ERROR', '无法连接邮局服务，请检查网络后重试');
      }
      try {
        const data = await parseResponse(response);
        assertActive(active);
        return { data, active };
      } catch (error) {
        if (authenticated && error.status === 401 && expire(active.token, active.epoch)) throw error;
        assertActive(active);
        throw error;
      }
    } finally {
      clearTimeout(timer);
      active.signal.removeEventListener('abort', abort);
      activeOperations.delete(active.sequence);
    }
  }

  function applySession(data, { merge = false } = {}) {
    if (!data?.user?.id || typeof data.user.name !== 'string' || !data?.group?.id || typeof data.group.name !== 'string'
      || typeof data.inviteCode !== 'string' || !Array.isArray(data.cards)) {
      throw new ApiError(500, 'INVALID_RESPONSE', '登录响应不完整，请重试');
    }
    validateStrings(data);
    const groups = (Array.isArray(data.groups) ? data.groups : [data.group]).map((group) => ({ id: group.id, name: group.name }));
    if (groups.some((group) => typeof group.id !== 'string' || !group.id || typeof group.name !== 'string' || !group.name) ||
        new Set(groups.map((group) => group.id)).size !== groups.length || !groups.some((group) => group.id === data.group.id)) {
      throw new ApiError(500, 'INVALID_RESPONSE', '分组列表不完整，请重试');
    }
    const cards = normalizeCards(data.cards);
    current = {
      user: { id: data.user.id, name: data.user.name },
      group: { id: data.group.id, name: data.group.name },
      groups,
      isAdmin: Boolean(data.isAdmin),
      inviteCode: data.inviteCode,
      inviteExpiresAt: data.inviteExpiresAt ?? null,
      totpEnabled: Boolean(data.totpEnabled),
      phoneMasked: typeof data.phoneMasked === 'string' && data.phoneMasked ? data.phoneMasked : null,
      cards: merge ? mergeCards(cards, current?.cards || []) : mergeCards(cards),
    };
    emitCards(current.cards);
    return current;
  }

  function acceptSession(data, sessionToken = token, { external = false, notify = false } = {}) {
    if (destroyed) return null;
    applySession(data);
    token = sessionToken;
    if (token) {
      writeToken(token);
      if (notify) broadcast({ type: 'session' });
    }
    onStatus('connecting', current);
    connectEvents();
    if (external) onExternalSession(current);
    return current;
  }

  function applyRotatedSession(data) {
    const next = applySession(data, {});
    if (typeof data.token === 'string' && data.token && data.token !== token) {
      token = data.token;
      writeToken(token);
      broadcast({ type: 'session' });
      connectEvents();
    }
    return next;
  }

  async function restore(external = false) {
    if (!token || destroyed) return null;
    try {
      const { data } = await request('/api/session');
      return acceptSession(data, token, { external });
    } catch (error) {
      if (error.status === 401 || error.code === 'STALE_REQUEST') return null;
      throw error;
    }
  }

  async function login(details) {
    invalidate();
    const { data } = await request('/api/session', { method: 'POST', body: details, authenticated: false });
    if ((data.mfaRequired === true || data.groupSelectionRequired === true) && typeof data.preAuthToken === 'string' &&
        /^[A-Za-z0-9_-]{43}$/.test(data.preAuthToken) && Array.isArray(data.groups) &&
        data.groups.every((group) => typeof group?.id === 'string' && group.id && typeof group.name === 'string' && group.name)) return data;
    if (typeof data.token !== 'string' || !data.token) throw new ApiError(500, 'INVALID_RESPONSE', '登录响应缺少会话凭证');
    return acceptSession(data, data.token, { notify: true });
  }

  async function register(details) {
    return (await request('/api/register', { method: 'POST', body: details, authenticated: false })).data;
  }

  async function getAuthConfig() {
    return (await request('/api/auth-config', { authenticated: false, timeout: 8000 })).data;
  }

  async function sendSmsCode(details) {
    const needsAuth = details?.purpose === 'bind' || details?.purpose === 'bind_old';
    return (await request('/api/sms/send', { method: 'POST', body: details, authenticated: needsAuth, timeout: 20000 })).data;
  }

  async function resetPasswordBySms(details) {
    return (await request('/api/password/reset', { method: 'POST', body: details, authenticated: false, timeout: 20000 })).data;
  }

  async function updatePhone(details) {
    const { data } = await request('/api/profile/phone', { method: 'PUT', body: details, timeout: 20000 });
    return applySession(data, {});
  }

  async function deleteRemoteSession(logoutToken) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      await apiFetch('/api/session', {
        method: 'DELETE',
        headers: { Accept: 'application/json', Authorization: `Bearer ${logoutToken}` },
        credentials: 'same-origin',
        signal: controller.signal,
      });
    } catch {} finally { clearTimeout(timer); }
  }

  async function logout() {
    const logoutToken = token;
    clearSession(logoutToken, { notify: true });
    if (logoutToken) void deleteRemoteSession(logoutToken);
  }

  function mergeCard(value) {
    const card = normalizeCard(value);
    if (!current) return card;
    current = { ...current, cards: mergeCards([card], current.cards) };
    emitCards(current.cards);
    return card;
  }

  async function saveCard(card, clientId) {
    const expectedGroupId = current?.group.id;
    if (!token || !expectedGroupId) throw new ApiError(401, 'AUTH_REQUIRED', '请先登录');
    const { data } = await request('/api/cards', {
      method: 'POST',
      body: { ...card, clientId, expectedGroupId },
      timeout: DELIVERY_TIMEOUT,
    });
    if (data.groupId !== expectedGroupId || current?.group.id !== expectedGroupId) {
      await refresh(true);
      throw new ApiError(409, 'GROUP_CONTEXT_CHANGED', '分组已变化，请确认当前分组后重新投递');
    }
    return mergeCard(data.card);
  }

  function applyGroupSession(data) {
    const next = applySession(data);
    broadcast({ type: 'group' });
    connectEvents();
    return next;
  }

  async function createGroup(name) {
    const { data } = await request('/api/admin/groups', { method: 'POST', body: { name } });
    return applyGroupSession(data);
  }

  async function listAdminGroups() {
    return (await request('/api/admin/groups')).data;
  }

  async function readAdminGroup(groupId, params = {}) {
    const query = new URLSearchParams({ groupId });
    for (const key of ['cardsOffset', 'auditOffset', 'auditEvent', 'invitationsOffset']) {
      if (params[key]) query.set(key, String(params[key]));
    }
    return (await request(`/api/admin/group?${query}`)).data;
  }

  async function listAdminArchive(groupId, { type = 'audit', cursor = '', limit = 50 } = {}) {
    const query = new URLSearchParams({ groupId, type, limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    return (await request(`/api/admin/archive?${query}`)).data;
  }

  async function renameAdminGroup(groupId, name) {
    return (await request('/api/admin/groups', { method: 'PATCH', body: { groupId, name } })).data;
  }

  async function deleteAdminGroup(groupId, confirmName) {
    return (await request('/api/admin/groups', { method: 'DELETE', body: { groupId, confirmName } })).data;
  }

  async function removeAdminMember({ userId, groupId }) {
    return (await request('/api/admin/members', { method: 'DELETE', body: { userId, groupId } })).data;
  }

  async function resetAdminUserPassword({ userId, password, confirmPassword }) {
    return (await request('/api/admin/users/password', {
      method: 'PUT',
      body: { userId, password, confirmPassword },
    })).data;
  }

  async function deleteAdminUser({ userId, confirmName }) {
    return (await request('/api/admin/users', { method: 'DELETE', body: { userId, confirmName } })).data;
  }

  async function clearAdminUserPhone({ userId, confirmName }) {
    return (await request('/api/admin/users/phone', { method: 'DELETE', body: { userId, confirmName } })).data;
  }

  async function rotateAdminInvite({ userId, groupId }) {
    return (await request('/api/admin/invites', { method: 'POST', body: { userId, groupId } })).data;
  }

  async function deleteAdminCard({ cardId, groupId }) {
    return (await request('/api/admin/cards', { method: 'DELETE', body: { cardId, groupId } })).data;
  }

  async function listAdminUniversalInvites() {
    return (await request('/api/admin/universal-invites')).data;
  }

  async function createAdminUniversalInvite({ groupId, durationMs }) {
    return (await request('/api/admin/universal-invites', { method: 'POST', body: { groupId, durationMs } })).data;
  }

  async function deleteAdminUniversalInvite({ id }) {
    return (await request('/api/admin/universal-invites', { method: 'DELETE', body: { id } })).data;
  }

  async function switchGroup(groupId) {
    const { data } = await request('/api/profile/group', { method: 'PUT', body: { groupId } });
    return applyGroupSession(data);
  }

  async function joinGroup(inviteCode) {
    const { data } = await request('/api/profile/groups', { method: 'POST', body: { inviteCode } });
    return applyGroupSession(data);
  }

  function removeCard(cardId) {
    if (!current) return;
    current = { ...current, cards: current.cards.filter((card) => card.id !== cardId) };
    emitCards(current.cards);
  }

  async function refresh(external = false) {
    if (!token || destroyed) return null;
    const sequence = ++refreshSequence;
    const { data } = await request('/api/session');
    if (sequence !== refreshSequence) throw staleError();
    const next = applySession(data, {});
    if (external) onExternalSession(next);
    return next;
  }

  async function updateProfile(displayName) {
    refreshSequence += 1;
    const { data } = await request('/api/profile', { method: 'PATCH', body: { displayName } });
    return applySession(data, {});
  }

  async function updatePassword(details) {
    refreshSequence += 1;
    const { data } = await request('/api/profile/password', { method: 'PUT', body: details });
    return applyRotatedSession(data);
  }

  async function setupTotp(currentPassword) {
    refreshSequence += 1;
    return (await request('/api/profile/totp', { method: 'POST', body: { currentPassword } })).data;
  }

  async function enableTotp(code) {
    refreshSequence += 1;
    const { data } = await request('/api/profile/totp', { method: 'PUT', body: { code } });
    if (!Array.isArray(data.recoveryCodes) || data.recoveryCodes.length !== 8 ||
        data.recoveryCodes.some((code) => typeof code !== 'string' || !/^(?:[0-9A-F]{4}-){4}[0-9A-F]{4}$/.test(code))) {
      throw new ApiError(500, 'INVALID_RESPONSE', '动态验证启用响应缺少有效恢复码');
    }
    return { session: applyRotatedSession(data), recoveryCodes: data.recoveryCodes };
  }

  async function disableTotp(details) {
    refreshSequence += 1;
    const { data } = await request('/api/profile/totp', { method: 'DELETE', body: details });
    return applyRotatedSession(data);
  }

  async function rotateInvite(currentPassword) {
    refreshSequence += 1;
    const { data } = await request('/api/profile/invite', { method: 'POST', body: { currentPassword } });
    if (data.user && data.group && Array.isArray(data.cards)) return applySession(data, {});
    if (typeof data.inviteCode !== 'string' || !current) throw new ApiError(500, 'INVALID_RESPONSE', '邀请码响应不完整，请刷新重试');
    current = { ...current, inviteCode: data.inviteCode, inviteExpiresAt: data.inviteExpiresAt ?? null };
    return current;
  }

  function parseEvent(block) {
    let name = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') name = value;
      else if (field === 'data') data.push(value);
    }
    return { name, data: data.join('\n') };
  }

  async function eventLoop(activeEpoch, activeToken, controller) {
    const active = () => !destroyed && epoch === activeEpoch && token === activeToken && eventAbort === controller;
    let reconnect = false;
    while (active()) {
      try {
        onStatus('connecting', current);
        const response = await apiFetch('/api/events', {
          headers: { Authorization: `Bearer ${activeToken}`, Accept: 'text/event-stream' },
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!active()) return;
        if (response.status === 401) {
          expire(activeToken, activeEpoch);
          return;
        }
        const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if (!response.ok || !response.body || contentType !== 'text/event-stream') throw new Error('事件连接不可用');
        onStatus('online', current);
        if (reconnect) {
          try { await refresh(); } catch {}
          if (!active()) return;
        }
        reconnect = true;
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let buffer = '';
        try {
          while (active()) {
            const { done, value } = await reader.read();
            if (!active()) return;
            if (done) break;
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
            let boundary;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
              if (!active()) return;
              const block = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              if (block.length > MAX_EVENT_LENGTH) throw new Error('事件内容过大');
              const event = parseEvent(block);
              if (!['cards', 'card', 'cardDeleted', 'ready'].includes(event.name) || !event.data) continue;
              try {
                const data = JSON.parse(event.data);
                if (event.name === 'card') mergeCard(data.card);
                else if (event.name === 'cardDeleted' && typeof data.cardId === 'string') removeCard(data.cardId);
                else if (data.cards !== undefined) {
                  const cards = normalizeCards(data.cards);
                  if (!active()) return;
                  current = current ? { ...current, cards: mergeCards(cards) } : current;
                  if (current) emitCards(current.cards);
                }
              } catch {}
            }
            if (buffer.length > MAX_EVENT_LENGTH) throw new Error('事件内容过大');
          }
        } finally { reader.releaseLock(); }
      } catch (error) {
        if (error.name === 'AbortError' || !active()) return;
        reconnect = true;
      }
      if (!active()) return;
      onStatus('offline', current);
      try { await refresh(true); } catch {}
      if (!active()) return;
      await new Promise((resolve) => {
        retryResolve = resolve;
        retryTimer = setTimeout(() => { retryTimer = null; retryResolve = null; resolve(); }, 2500);
      });
    }
  }

  function connectEvents() {
    stopEvents();
    if (!token || destroyed) return;
    const activeEpoch = epoch;
    const activeToken = token;
    const controller = new AbortController();
    eventAbort = controller;
    eventLoop(activeEpoch, activeToken, controller).catch(() => {
      if (!destroyed && epoch === activeEpoch && token === activeToken) onStatus('offline', current);
    });
  }

  function externalLogout(logoutToken = null) {
    if (destroyed || (logoutToken && token !== logoutToken) || (!token && !current)) return;
    clearSession(null, { shared: false });
    onExternalLogout();
  }

  async function externalSession(nextToken) {
    if (destroyed || !nextToken || nextToken === token) return;
    invalidate();
    token = nextToken;
    current = null;
    emitCards([]);
    onExternalLogout(null, true);
    onStatus('connecting');
    try { await restore(true); } catch (error) {
      if (error.code !== 'STALE_REQUEST') onStatus('offline');
    }
  }

  async function externalGroup(groupToken) {
    if (destroyed || groupToken !== token) return;
    invalidate();
    current = null;
    emitCards([]);
    onExternalLogout(null, true);
    onStatus('connecting');
    try { await restore(true); } catch (error) {
      if (error.code !== 'STALE_REQUEST') onStatus('offline');
    }
  }

  function onStorage(event) {
    if (event.key !== TOKEN_KEY) return;
    if (event.newValue) void externalSession(event.newValue);
    else externalLogout(event.oldValue);
  }

  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel('river-post-session-v1');
      channel.addEventListener('message', (event) => {
        const sharedToken = readToken();
        if (event.data?.type === 'session' && sharedToken) void externalSession(sharedToken);
        else if (event.data?.type === 'group' && sharedToken) void externalGroup(sharedToken);
        else if (event.data?.type === 'logout' && !sharedToken) externalLogout();
      });
    } catch { channel = null; }
  }

  return {
    restore,
    login,
    register,
    getAuthConfig,
    sendSmsCode,
    resetPasswordBySms,
    updatePhone,
    logout,
    updateProfile,
    updatePassword,
    setupTotp,
    enableTotp,
    disableTotp,
    rotateInvite,
    saveCard,
    createGroup,
    listAdminGroups,
    readAdminGroup,
    listAdminArchive,
    renameAdminGroup,
    deleteAdminGroup,
    removeAdminMember,
    resetAdminUserPassword,
    deleteAdminUser,
    clearAdminUserPhone,
    rotateAdminInvite,
    deleteAdminCard,
    listAdminUniversalInvites,
    createAdminUniversalInvite,
    deleteAdminUniversalInvite,
    switchGroup,
    joinGroup,
    refresh,
    get current() { return current; },
    get hasToken() { return Boolean(token); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      invalidate();
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
      try { channel?.close(); } catch {}
      channel = null;
    },
  };
}

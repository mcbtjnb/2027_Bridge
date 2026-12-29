import { randomUUID } from 'node:crypto';

export function appendAudit(draft, event, actor, { group, target, cardId, sessionHash, ip, fromName, toName,
  oldPhoneMasked, newPhoneMasked, phoneAction, challengeId, providerMessageId, authMethod, userAgent } = {}) {
  const record = {
    id: randomUUID(),
    event,
    at: new Date().toISOString(),
    actorUserId: actor.id,
    actorName: actor.name,
    ...(group ? { groupId: group.id, groupName: group.name } : {}),
    ...(target ? { targetUserId: target.id, targetUserName: target.name } : {}),
    ...(cardId ? { cardId } : {}),
    ...(sessionHash ? { sessionHash } : {}),
    ...(ip ? { ip } : {}),
    ...(fromName ? { fromName } : {}),
    ...(toName ? { toName } : {}),
    ...(oldPhoneMasked ? { oldPhoneMasked } : {}),
    ...(newPhoneMasked ? { newPhoneMasked } : {}),
    ...(phoneAction ? { phoneAction } : {}),
    ...(challengeId ? { challengeId } : {}),
    ...(providerMessageId ? { providerMessageId } : {}),
    ...(authMethod ? { authMethod } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
  draft.auditLog.push(record);
  return record;
}

export function invalidateChallenges(draft, predicate) {
  const now = Date.now();
  for (const ch of draft.smsChallenges || []) {
    if (!ch.consumed && predicate(ch)) {
      ch.consumed = true;
      ch.consumedAt = now;
    }
  }
}

export function cstDateKey(now = Date.now()) {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function pruneCardCounters(state) {
  if (!state.cardCounters || typeof state.cardCounters !== 'object' || Array.isArray(state.cardCounters)) state.cardCounters = {};
  const today = cstDateKey();
  const minBucket = Math.floor(Date.now() / 60_000);
  for (const key of Object.keys(state.cardCounters)) {
    if (key.startsWith('d:')) {
      if (!key.endsWith(`:${today}`)) delete state.cardCounters[key];
    } else if (Number(key.slice(key.lastIndexOf(':') + 1)) < minBucket - 1) {
      delete state.cardCounters[key];
    }
  }
}

export function consumeCardQuota(draft, { userId, groupId, now = Date.now(), userDailyLimit, groupDailyLimit, userMinuteLimit, groupMinuteLimit }) {
  if (!draft.cardCounters || typeof draft.cardCounters !== 'object') draft.cardCounters = {};
  const today = cstDateKey(now);
  const minBucket = Math.floor(now / 60_000);
  const keys = {
    userDay: `d:u:${userId}:${today}`,
    groupDay: `d:g:${groupId}:${today}`,
    userMin: `m:u:${userId}:${minBucket}`,
    groupMin: `m:g:${groupId}:${minBucket}`,
  };
  const c = draft.cardCounters;
  const uMin = c[keys.userMin] || 0;
  const gMin = c[keys.groupMin] || 0;
  if (uMin >= userMinuteLimit || gMin >= groupMinuteLimit) {
    const retryMs = (minBucket + 1) * 60_000 - now;
    return { status: 429, code: 'CARD_RATE_LIMITED', message: '贺卡发布过于频繁，请稍后重试', retryAfterSec: Math.max(1, Math.ceil(retryMs / 1000)) };
  }
  if ((c[keys.userDay] || 0) >= userDailyLimit) {
    return { status: 429, code: 'CARD_QUOTA_EXCEEDED', message: `今日投递数量已达个人上限（${userDailyLimit} 张），请明天再试`, retryAfterSec: 3600 };
  }
  if ((c[keys.groupDay] || 0) >= groupDailyLimit) {
    return { status: 429, code: 'CARD_QUOTA_EXCEEDED', message: `本组今日投递数量已达上限（${groupDailyLimit} 张），请明天再试`, retryAfterSec: 3600 };
  }
  c[keys.userMin] = uMin + 1;
  c[keys.groupMin] = gMin + 1;
  c[keys.userDay] = (c[keys.userDay] || 0) + 1;
  c[keys.groupDay] = (c[keys.groupDay] || 0) + 1;
  return null;
}

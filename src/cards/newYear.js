export const NEW_YEAR_AT = new Date(2027, 0, 1, 0, 0, 0).getTime();

export function newYearPreviewRequested() {
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(globalThis.location?.hostname);
  return local && new URLSearchParams(globalThis.location.search).get('new-year-preview') === '1';
}

const pad2 = (value) => String(value).padStart(2, '0');

export function formatNewYearCountdown(remainingMs) {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return { done: true, time: '00:00:00' };
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const clock = `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  return { done: false, time: days > 0 ? `${days} 天 ${clock}` : clock };
}

export function scheduleNewYearUnlock(callback) {
  let fired = false;
  const check = () => {
    if (fired || Date.now() < NEW_YEAR_AT) return;
    fired = true;
    cleanup();
    callback();
  };
  const cleanup = () => {
    clearInterval(interval);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', check);
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
    }
  };
  const interval = setInterval(check, 500);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', check);
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
  }
  check();
  return cleanup;
}

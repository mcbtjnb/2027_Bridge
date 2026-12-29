export const NEW_YEAR_AT = new Date(2027, 0, 1, 0, 0, 0).getTime();

export function newYearPreviewRequested() {
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(globalThis.location?.hostname);
  return local && new URLSearchParams(globalThis.location.search).get('new-year-preview') === '1';
}

export function scheduleNewYearUnlock(callback) {
  let timer = 0;
  const arm = () => {
    const remaining = NEW_YEAR_AT - Date.now();
    if (remaining <= 0) callback();
    else timer = setTimeout(arm, Math.min(remaining, 2147483647));
  };
  arm();
  return () => clearTimeout(timer);
}

import { NEW_YEAR_AT, formatNewYearCountdown } from './newYear.js';

const TRACK_WINDOW_MS = 24 * 60 * 60 * 1000;

export function createNewYearCountdown({ root, target = NEW_YEAR_AT }) {
  const element = document.createElement('div');
  element.className = 'ny-countdown';
  element.setAttribute('role', 'timer');
  element.setAttribute('aria-live', 'off');

  const row = document.createElement('div');
  row.className = 'ny-countdown-row';
  const left = document.createElement('div');
  left.className = 'ny-countdown-left';
  const label = document.createElement('span');
  label.className = 'ny-countdown-label';
  const time = document.createElement('span');
  time.className = 'ny-countdown-time';
  const note = document.createElement('span');
  note.className = 'ny-countdown-note';
  left.append(label, time);
  row.append(left, note);

  const track = document.createElement('div');
  track.className = 'ny-countdown-track';
  const fill = document.createElement('div');
  fill.className = 'ny-countdown-fill';
  track.append(fill);

  element.append(row, track);
  root.append(element);

  let destroyed = false;
  let celebrated = false;
  let lastTime = '';
  let lastWidth = '';
  let hideTimer = 0;
  let fadeTimer = 0;

  function hide() {
    element.hidden = true;
  }

  function dismiss(fade = false) {
    if (destroyed || element.hidden) return;
    clearInterval(tickInterval);
    clearTimeout(fadeTimer);
    clearTimeout(hideTimer);
    if (!fade) {
      hide();
      return;
    }
    element.classList.add('is-fading');
    hideTimer = setTimeout(hide, 1200);
  }

  function celebrate() {
    if (destroyed || celebrated) return;
    celebrated = true;
    clearInterval(tickInterval);
    element.classList.add('is-open');
    label.textContent = '新年快乐 · 你好，2027';
    fill.style.width = '100%';
    note.textContent = '小屋已打开，可打开邮局查看贺卡';
    const announcement = root.querySelector('#announcement');
    if (announcement) announcement.textContent = '新年快乐！小屋已打开，可以打开邮局查看贺卡了';
    fadeTimer = setTimeout(() => dismiss(true), 20000);
  }

  function tick() {
    if (destroyed || celebrated) return;
    const remaining = target - Date.now();
    if (remaining <= 0) {
      celebrate();
      return;
    }
    const next = formatNewYearCountdown(remaining);
    if (next.time !== lastTime) {
      lastTime = next.time;
      label.textContent = '距离 2027 元旦';
      time.textContent = next.time;
      note.textContent = '0 点以后可以打开邮局查看贺卡';
    }
    const progress = Math.max(0, Math.min(1, 1 - remaining / TRACK_WINDOW_MS));
    const width = `${(progress * 100).toFixed(2)}%`;
    if (width !== lastWidth) {
      lastWidth = width;
      fill.style.width = width;
    }
  }

  const tickInterval = setInterval(tick, 200);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('focus', tick);
  tick();

  return {
    celebrate,
    dismiss,
    setSuppressed(value) {
      if (!destroyed) element.classList.toggle('is-suppressed', Boolean(value));
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearInterval(tickInterval);
      clearTimeout(fadeTimer);
      clearTimeout(hideTimer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
      element.remove();
    },
  };
}

import { NEW_YEAR_AT, formatNewYearCountdown } from './newYear.js';

export function createNewYearCountdown({ root, target = NEW_YEAR_AT }) {
  const element = document.createElement('div');
  element.className = 'ny-countdown';
  element.setAttribute('role', 'timer');
  element.setAttribute('aria-live', 'off');

  const label = document.createElement('div');
  label.className = 'ny-countdown-label';
  const time = document.createElement('div');
  time.className = 'ny-countdown-time';
  const note = document.createElement('div');
  note.className = 'ny-countdown-note';
  element.append(label, time, note);
  root.append(element);

  root.classList.add('has-countdown');
  let destroyed = false;
  let celebrated = false;
  let lastKey = '';
  let hideTimer = 0;
  let fadeTimer = 0;

  function hide() {
    element.hidden = true;
    root.classList.remove('has-countdown');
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
    time.textContent = '邮局已开放';
    note.textContent = '小屋已打开，可以打开邮局查看贺卡';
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
    if (next.time === lastKey) return;
    lastKey = next.time;
    label.textContent = '距离 2027 年元旦还有';
    time.textContent = next.time;
    note.textContent = '0 点以后可以打开邮局查看贺卡（按本机时间）';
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
      root.classList.remove('has-countdown');
      element.remove();
    },
  };
}

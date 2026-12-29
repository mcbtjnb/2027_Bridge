import './cards.css';
import { PAPER_COLORS, PAPER_PATTERNS } from './cardStore.js';
import { corkTextureUrl } from './corkTexture.js';

 const FOCUSABLE = [
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');
const MAX_CARDS = 200;

let instanceCount = 0;

function focusNode(node) {
  if (!node || typeof node.focus !== 'function') return;
  try {
    node.focus({ preventScroll: true });
  } catch {
    node.focus();
  }
}

function normalizePaper(paper) {
  if (!paper || typeof paper !== 'object') return null;
  const color = PAPER_COLORS.find((item) => item.color === paper.color);
  const pattern = PAPER_PATTERNS.find((item) => item.pattern === paper.pattern);
  if (!color || !pattern) return null;
  return {
    color: color.color,
    colorName: color.colorName,
    pattern: pattern.pattern,
    patternName: pattern.patternName,
  };
}

function normalizeRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.recipient !== 'string' || !value.recipient.trim()) return null;
  if (typeof value.subject !== 'string' || !value.subject.trim()) return null;
  if (typeof value.body !== 'string' || !value.body.trim()) return null;
  if (value.anonymous !== undefined && typeof value.anonymous !== 'boolean') return null;
  if (typeof value.createdAt !== 'string') return null;
  const time = Date.parse(value.createdAt);
  const paper = normalizePaper(value.paper);
  if (Number.isNaN(time) || !paper) return null;
  const createdAt = new Date(time).toISOString();
  const authorUser = value.authorUser && typeof value.authorUser.id === 'string' && typeof value.authorUser.name === 'string'
    ? { id: value.authorUser.id, name: value.authorUser.name }
    : null;
  return {
    key: typeof value.id === 'string' && value.id ? value.id : `${createdAt}|${value.recipient}|${value.subject}`,
    authorUser,
    recipient: value.recipient.trim(),
    subject: value.subject.trim(),
    body: value.body.trim(),
    anonymous: Boolean(value.anonymous),
    authorName: typeof value.authorName === 'string' ? value.authorName.trim().slice(0, 20) : '',
    createdAt,
    paper,
  };
}

function formatDate(iso) {
  const date = new Date(iso);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function createCardLibrary({
  root,
  onOpen = () => {},
  onClose = () => {},
  onDelete = async () => {},
} = {}) {
  if (!root || typeof root.appendChild !== 'function') {
    throw new TypeError('createCardLibrary 需要一个有效的 root 容器。');
  }

  const openCallback = typeof onOpen === 'function' ? onOpen : () => {};
  const closeCallback = typeof onClose === 'function' ? onClose : () => {};
  const deleteCallback = typeof onDelete === 'function' ? onDelete : async () => {};
  let admin = false;

  const uid = `cl-${++instanceCount}`;
  const id = (name) => `${uid}-${name}`;

  let cards = [];
  let renderedSignature = '';
  let isOpen = false;
  let sessionNotified = false;
  let destroyed = false;
  let pressedOnOverlay = false;
  let returnFocus = null;

  const abort = new AbortController();
  const { signal } = abort;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = 'view-cards';
  trigger.className = 'cl-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.textContent = '查看全部贺卡';

  const overlay = document.createElement('div');
  overlay.className = 'cl-overlay';
  overlay.id = id('overlay');
  overlay.hidden = true;
  trigger.setAttribute('aria-controls', overlay.id);

  overlay.innerHTML = `
    <section class="cl-panel" role="dialog" aria-modal="true" aria-labelledby="${id('title')}" aria-describedby="${id('count')}" tabindex="-1">
      <div class="cl-heading">
        <h2 class="cl-title cl-sr-only" id="${id('title')}">新年贺卡</h2>
        <p class="cl-count cl-sr-only" id="${id('count')}" data-total>共 0 张</p>
      </div>
      <div class="cl-panel-head">
        <button type="button" class="cl-return" data-cl-action="close">返回河畔</button>
      </div>
      <div class="cl-scroll" data-library-body tabindex="0" aria-label="贺卡列表">
        <div class="cl-empty" data-empty hidden>
          <p class="cl-empty-title">还没有新年贺卡</p>
          <p class="cl-empty-note">投入信箱的贺卡会收在这里。</p>
        </div>
        <ul class="cl-grid" data-card-list></ul>
      </div>
    </section>
  `;

  root.append(trigger, overlay);

  const panel = overlay.querySelector('.cl-panel');
  const scrollBox = overlay.querySelector('[data-library-body]');
  const corkUrl = corkTextureUrl();
  if (corkUrl) scrollBox.style.setProperty('--cork-texture', `url("${corkUrl}")`);
  const list = overlay.querySelector('[data-card-list]');
  const empty = overlay.querySelector('[data-empty]');
  const total = overlay.querySelector('[data-total]');
  const closeButton = overlay.querySelector('[data-cl-action="close"]');

  function syncTriggerState() {
    const ready = trigger.classList.contains('is-ready') && !isOpen && !destroyed;
    trigger.disabled = false;
    trigger.tabIndex = ready ? 0 : -1;
    trigger.setAttribute('aria-hidden', ready ? 'false' : 'true');
    trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    trigger.classList.toggle('is-suppressed', isOpen);
  }

  function focusableIn(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE)).filter((node) => (
      !node.disabled && !node.closest('[hidden]') && node.getAttribute('aria-hidden') !== 'true'
    ));
  }

  function makeCardNode(card) {
    const item = document.createElement('li');
    item.className = 'cl-card-item';
    item.dataset.cardKey = card.key;

    const article = document.createElement('article');
    article.className = 'cl-card cl-paper-surface';
    article.style.backgroundColor = card.paper.color;
    article.dataset.pattern = card.paper.pattern;

     const recipient = document.createElement('p');
    recipient.className = 'cl-recipient';
    recipient.textContent = `致：${card.recipient}`;

    const subject = document.createElement('h3');
    subject.className = 'cl-subject';
    subject.textContent = card.subject;

    const body = document.createElement('p');
    body.className = 'cl-card-body';
    body.textContent = card.body;

    const foot = document.createElement('div');
    foot.className = 'cl-card-foot';

    const senderWrap = document.createElement('span');
    senderWrap.className = 'cl-sender-wrap';
    const senderLabel = document.createElement('span');
    senderLabel.className = 'cl-sender-label';
    senderLabel.textContent = '署名';
    const sender = document.createElement('span');
    sender.className = 'cl-sender';
    sender.textContent = card.anonymous ? '匿名' : card.authorName || '河畔来信者';
    senderWrap.append(senderLabel, sender);

    const dateLabel = document.createElement('p');
    dateLabel.className = 'cl-date';
    const datePrefix = document.createElement('span');
    datePrefix.textContent = '投递于 ';
    const time = document.createElement('time');
    time.dateTime = card.createdAt;
    time.textContent = formatDate(card.createdAt);
    dateLabel.append(datePrefix, time);

    foot.append(senderWrap, dateLabel);
    article.append(recipient, subject, body, foot);
    if (admin) {
      const account = document.createElement('p');
      account.className = 'cl-author-account';
      account.textContent = `实际用户：${card.authorUser?.name || '账号已移除'}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'cl-delete';
      remove.dataset.clDelete = card.key;
      remove.textContent = '撤下贺卡';
      article.append(account, remove);
    }
    item.append(article);
    return item;
  }

  function renderCards() {
    const preserveScroll = isOpen;
    const oldScrollTop = scrollBox.scrollTop;
    const oldBoxRect = preserveScroll ? scrollBox.getBoundingClientRect() : null;
    let anchorKey = null;
    let anchorOffset = 0;

    if (preserveScroll && oldBoxRect) {
      for (const item of list.children) {
        const rect = item.getBoundingClientRect();
        if (rect.bottom > oldBoxRect.top + 1) {
          anchorKey = item.dataset.cardKey;
          anchorOffset = rect.top - oldBoxRect.top;
          break;
        }
      }
    }

    list.replaceChildren(...cards.map(makeCardNode));
    const hasCards = cards.length > 0;
    list.hidden = !hasCards;
    empty.hidden = hasCards;
    total.textContent = `共 ${cards.length} 张`;

    if (!preserveScroll) return;
    if (anchorKey !== null) {
      const anchorNode = Array.from(list.children).find((node) => node.dataset.cardKey === anchorKey);
      if (anchorNode) {
        const nextBoxRect = scrollBox.getBoundingClientRect();
        const nextOffset = anchorNode.getBoundingClientRect().top - nextBoxRect.top;
        scrollBox.scrollTop = scrollBox.scrollTop + (nextOffset - anchorOffset);
        return;
      }
    }
    scrollBox.scrollTop = oldScrollTop;
  }

  let pendingCards = [];
  let sourceSignature = null;
  let dirty = true;

  function renderLatest() {
    if (!dirty || destroyed) return;
    dirty = false;
    const next = pendingCards
      .map(normalizeRecord)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, MAX_CARDS);
    const signature = JSON.stringify(next);
    if (signature === renderedSignature) return;
    cards = next;
    renderedSignature = signature;
    renderCards();
  }

  function setAdmin(value) {
    admin = Boolean(value);
    renderedSignature = null;
    sourceSignature = null;
    dirty = true;
    if (isOpen) renderLatest();
  }

  function update(nextCards) {
    if (destroyed) return;
    const input = Array.isArray(nextCards) ? nextCards : [];
    const signature = JSON.stringify(input.map((card) => [
      card?.id, card?.recipient, card?.subject, card?.body, card?.anonymous,
      card?.authorName, card?.authorUser?.id, card?.authorUser?.name, card?.createdAt, card?.paper?.color, card?.paper?.pattern,
    ]));
    if (signature === sourceSignature) return;
    sourceSignature = signature;
    pendingCards = input;
    dirty = true;
    if (isOpen) renderLatest();
  }

  function open() {
    if (destroyed) return;
    if (isOpen) {
      if (!panel.contains(document.activeElement)) focusNode(closeButton);
      return;
    }
    const active = document.activeElement;
    returnFocus = active && active !== document.body && active !== document.documentElement && !overlay.contains(active)
      ? active
      : trigger;
    overlay.hidden = false;
    isOpen = true;
    renderLatest();
    syncViewport();
    syncTriggerState();
    if (!sessionNotified) {
      sessionNotified = true;
      try { openCallback(); } catch {}
    }
    focusNode(closeButton);
  }

  function close() {
    if (destroyed || !isOpen) return;
    overlay.hidden = true;
    isOpen = false;
    syncTriggerState();
    if (sessionNotified) {
      sessionNotified = false;
      try { closeCallback(); } catch {}
    }

    const target = returnFocus;
    returnFocus = null;
    if (
      target
      && target !== trigger
      && typeof target.focus === 'function'
      && target.isConnected !== false
      && !target.disabled
      && !(typeof target.closest === 'function' && target.closest('[hidden]'))
    ) {
      focusNode(target);
      return;
    }
    focusNode(trigger);
  }

  function onKeydown(event) {
    if (!isOpen || destroyed) return;
    if (event.key === 'Escape') {
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;

    const items = focusableIn(panel);
    if (!items.length) {
      event.preventDefault();
      focusNode(panel);
      return;
    }
    const index = items.indexOf(document.activeElement);
    if (event.shiftKey && index <= 0) {
      event.preventDefault();
      focusNode(items[items.length - 1]);
    } else if (!event.shiftKey && (index === -1 || index === items.length - 1)) {
      event.preventDefault();
      focusNode(items[0]);
    }
  }

  function onFocusIn(event) {
    if (!isOpen || destroyed) return;
    if (event.target && panel.contains(event.target)) return;
    focusNode(focusableIn(panel)[0] || panel);
  }

  trigger.addEventListener('click', () => {
    if (!isOpen) open();
  }, { signal });

  overlay.addEventListener('pointerdown', (event) => {
    pressedOnOverlay = event.target === overlay;
  }, { signal });

  overlay.addEventListener('click', async (event) => {
    const target = event.target && typeof event.target.closest === 'function' ? event.target : null;
    const deleteNode = admin && target ? target.closest('[data-cl-delete]') : null;
    if (deleteNode) {
      deleteNode.disabled = true;
      deleteNode.textContent = '正在撤下';
      try {
        await deleteCallback(deleteNode.dataset.clDelete);
      } catch {
        deleteNode.disabled = false;
        deleteNode.textContent = '撤下贺卡';
      }
      return;
    }
    const actionNode = target ? target.closest('[data-cl-action="close"]') : null;
    if (actionNode && overlay.contains(actionNode)) {
      pressedOnOverlay = false;
      close();
      return;
    }
    if (event.target === overlay && pressedOnOverlay) close();
    pressedOnOverlay = false;
  }, { signal });

  document.addEventListener('keydown', onKeydown, { capture: true, signal });
  document.addEventListener('focusin', onFocusIn, { signal });
  function syncViewport() {
    if (!isOpen || destroyed) return;
    const viewport = window.visualViewport;
    const height = viewport ? viewport.height : window.innerHeight;
    const top = viewport ? viewport.offsetTop : 0;
    overlay.style.height = `${Math.round(height)}px`;
    overlay.style.top = `${Math.round(top)}px`;
  }

  const readyObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(syncTriggerState)
    : null;
  if (readyObserver) readyObserver.observe(trigger, { attributes: true, attributeFilter: ['class'] });

  window.addEventListener('resize', syncViewport, { signal });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewport, { signal });
    window.visualViewport.addEventListener('scroll', syncViewport, { signal });
  }

  function destroy() {
    if (destroyed) return;
    const wasNotified = sessionNotified;
    destroyed = true;
    isOpen = false;
    pendingCards = [];
    dirty = false;
    sessionNotified = false;
    if (readyObserver) readyObserver.disconnect();
    abort.abort();
    trigger.remove();
    overlay.remove();
    if (wasNotified) {
      try { closeCallback(); } catch {}
    }
  }

  update([]);
  syncTriggerState();

  return {
    trigger,
    open,
    close,
    update,
    setAdmin,
    destroy,
    get isOpen() {
      return isOpen;
    },
  };
}

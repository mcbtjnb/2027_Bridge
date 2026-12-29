import './cards.css';
import { PAPER_COLORS, PAPER_PATTERNS } from './cardStore.js';

const FIELDS = {
  recipient: { max: 20, label: '给谁？', error: '请填写收信人称呼。', placeholder: '输入收信人称呼' },
  subject: { max: 40, label: '主题', error: '请填写贺卡的主题。', placeholder: '给这张贺卡写一个主题' },
  body: { max: 600, label: '正文', error: '请写下贺卡正文。', placeholder: '把新年的祝福写在这里…' },
  signature: { max: 20, label: '署名', error: '请填写署名，或选择匿名寄出。', placeholder: '输入贺卡署名' },
};

const DEFAULTS = {
  recipient: '',
  subject: '',
  body: '',
  signature: '',
  anonymous: false,
  paperColor: PAPER_COLORS[0].color,
  paperPattern: PAPER_PATTERNS[0].pattern,
};

const CLOSE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const FOCUSABLE = [
  'button:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

let instanceCount = 0;

function focusNode(node) {
  if (!node || typeof node.focus !== 'function') return;
  try {
    node.focus({ preventScroll: true });
  } catch {
    node.focus();
  }
}

function applyPaperSurface(node, color, pattern) {
  node.style.backgroundColor = color;
  node.dataset.pattern = pattern;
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

export function createCardComposer({
  root,
  onDeliver,
  onOpen = () => {},
  onClose = () => {},
  announce = () => {},
  username: initialUsername = '河畔来信者',
} = {}) {
  if (!root || typeof root.appendChild !== 'function') {
    throw new TypeError('createCardComposer 需要一个有效的 root 容器。');
  }

  const deliverCallback = typeof onDeliver === 'function' ? onDeliver : () => Promise.resolve();
  const openCallback = typeof onOpen === 'function' ? onOpen : () => {};
  const closeCallback = typeof onClose === 'function' ? onClose : () => {};
  const announceCallback = typeof announce === 'function' ? announce : () => {};

  const uid = `cc-${++instanceCount}`;
  const id = (name) => `${uid}-${name}`;
  let username = String(initialUsername).trim().slice(0, 20) || '河畔来信者';
  const state = { ...DEFAULTS, signature: username };

  let isOpen = false;
  let isDelivering = false;
  let sessionNotified = false;
  let destroyed = false;
  let step = 'edit';
  let deliveryToken = 0;
  let viewportRaf = 0;
  let pressedOnOverlay = false;
  let returnFocus = null;

  const abort = new AbortController();
  const { signal } = abort;

  const swatchMarkup = () => PAPER_COLORS.map((item) => `<label class="cc-swatch"><input type="radio" name="${id('paper-color')}" value="${item.color}" data-paper-kind="color"><span class="cc-swatch-body"><span class="cc-swatch-dot" style="background-color:${item.color}" aria-hidden="true"></span><span class="cc-swatch-name">${item.colorName}</span></span></label>`).join('');

  const patternMarkup = () => PAPER_PATTERNS.map((item) => `<label class="cc-pattern-option"><input type="radio" name="${id('paper-pattern')}" value="${item.pattern}" data-paper-kind="pattern"><span class="cc-pattern-body"><span class="cc-paper-surface cc-pattern-sample" data-pattern="${item.pattern}" aria-hidden="true"></span><span class="cc-pattern-name">${item.patternName}</span></span></label>`).join('');

  const fieldMarkup = (key) => {
    const cfg = FIELDS[key];
    const inputId = id(key);
    const counterId = id(`${key}-count`);
    const errorId = id(`${key}-error`);
    const noteId = key === 'signature' ? id('signature-note') : '';
    const describedBy = `${counterId} ${errorId}${noteId ? ` ${noteId}` : ''}`;
    const control = key === 'body'
      ? `<textarea class="cc-input" id="${inputId}" name="${key}" rows="5" maxlength="${cfg.max}" aria-describedby="${describedBy}" aria-invalid="false" placeholder="${cfg.placeholder}" data-field="${key}"></textarea>`
      : `<input class="cc-input" id="${inputId}" name="${key}" type="text" maxlength="${cfg.max}" autocomplete="off" aria-describedby="${describedBy}" aria-invalid="false" placeholder="${cfg.placeholder}" data-field="${key}">`;
    const note = noteId ? `<p class="cc-field-note" id="${noteId}">建议使用您的用户名</p>` : '';
    return `<div class="cc-field"${noteId ? ' data-signature-block' : ''}><div class="cc-field-head"><label for="${inputId}">${cfg.label}</label><span class="cc-counter" id="${counterId}"><span aria-hidden="true" data-count="${key}">0/${cfg.max}</span><span class="cc-sr-only" data-count-sr="${key}">当前 0 字，最多 ${cfg.max} 字</span></span></div>${control}${note}<p class="cc-error" id="${errorId}" data-error="${key}" hidden></p></div>`;
  };

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = 'write-card';
  trigger.className = 'cc-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.textContent = '写一张贺卡';

  const overlay = document.createElement('div');
  overlay.className = 'cc-overlay';
  overlay.id = id('overlay');
  overlay.hidden = true;
  trigger.setAttribute('aria-controls', overlay.id);

  overlay.innerHTML = `
    <form class="cc-panel cc-editor" id="${id('editor')}" role="dialog" aria-modal="true" aria-labelledby="${id('title')}" aria-describedby="${id('edit-desc')}" tabindex="-1" novalidate>
      <div class="cc-panel-head">
        <div>
          <p class="cc-eyebrow">RIVER POST · 雪夜邮局</p>
          <h2 class="cc-title" id="${id('title')}">写一张贺卡给TA</h2>
          <p class="cc-subtitle" id="${id('edit-desc')}">写下祝福，挑一张喜欢的卡纸，把心意交给河畔信箱。</p>
        </div>
        <button type="button" class="cc-icon-btn" data-cc-action="close" aria-label="关闭写贺卡窗口">${CLOSE_SVG}</button>
      </div>
      <div class="cc-editor-body" data-editor-body>
        <div class="cc-fields">
          ${fieldMarkup('recipient')}
          ${fieldMarkup('subject')}
          ${fieldMarkup('body')}
          ${fieldMarkup('signature')}
          <div class="cc-anonymous-block">
            <label class="cc-anon-label" for="${id('anonymous')}">
              <input class="cc-anon-input" type="checkbox" id="${id('anonymous')}" data-anonymous>
              <span class="cc-anon-copy"><span class="cc-anon-title">匿名寄出</span><span class="cc-anon-note" data-anon-note>当前署名：河畔来信者</span></span>
            </label>
          </div>
        </div>
        <div class="cc-paper-options" role="group" aria-label="卡纸选择">
          <fieldset class="cc-option-group">
            <legend>卡纸颜色</legend>
            <div class="cc-swatches">${swatchMarkup()}</div>
          </fieldset>
          <fieldset class="cc-option-group">
            <legend>卡纸花纹</legend>
            <div class="cc-patterns">${patternMarkup()}</div>
          </fieldset>
        </div>
        <aside class="cc-preview" aria-label="贺卡实时预览">
          <div class="cc-preview-bar"><span>贺卡预览</span><span data-paper-combo></span></div>
          <article class="cc-paper-surface cc-preview-paper" data-preview-paper data-pattern="plain">
            <p class="cc-preview-recipient" data-preview-recipient></p>
            <h3 class="cc-preview-subject" data-preview-subject></h3>
            <p class="cc-preview-body" data-preview-body></p>
            <div class="cc-preview-footer"><span class="cc-preview-sender-label">署名</span><span class="cc-preview-sender" data-preview-sender></span></div>
          </article>
        </aside>
      </div>
      <div class="cc-panel-foot cc-edit-foot">
        <p class="cc-foot-note">关闭或按 Esc 会保留未投递草稿</p>
        <button type="submit" class="cc-btn cc-btn-primary" data-confirm-content>确认内容</button>
      </div>
    </form>

    <section class="cc-panel cc-confirm-panel" id="${id('confirm')}" role="dialog" aria-modal="true" aria-labelledby="${id('confirm-title')}" aria-describedby="${id('confirm-summary')}" tabindex="-1" hidden>
      <div class="cc-panel-head">
        <p class="cc-eyebrow">FINAL CHECK · 投递确认</p>
        <button type="button" class="cc-icon-btn" data-cc-action="close" aria-label="关闭确认窗口">${CLOSE_SVG}</button>
      </div>
      <div class="cc-confirm-body">
        <h2 class="cc-confirm-warning" id="${id('confirm-title')}" tabindex="-1">确认投入吗？放入信箱后无法更改。</h2>
        <div class="cc-confirm-summary" id="${id('confirm-summary')}">
          <dl class="cc-confirm-list">
            <div><dt>给谁</dt><dd data-summary-recipient></dd></div>
            <div><dt>主题</dt><dd data-summary-subject></dd></div>
            <div><dt>卡纸</dt><dd data-summary-paper></dd></div>
            <div><dt>署名</dt><dd data-summary-sender></dd></div>
          </dl>
        </div>
        <p class="cc-deliver-error" id="${id('deliver-error')}" data-deliver-error role="alert" hidden></p>
      </div>
      <div class="cc-panel-foot cc-confirm-foot">
        <button type="button" class="cc-btn cc-btn-secondary" data-cc-action="review" data-review-button>再检查一下</button>
        <button type="button" class="cc-btn cc-btn-primary" data-cc-action="deliver" data-deliver-button>确认投入</button>
      </div>
    </section>
  `;

  root.append(trigger, overlay);

  const $ = (selector) => overlay.querySelector(selector);
  const editorPanel = $(`#${id('editor')}`);
  const confirmPanel = $(`#${id('confirm')}`);
  const editorBody = $('[data-editor-body]');
  const deliverButton = $('[data-deliver-button]');
  const reviewButton = $('[data-review-button]');
  const deliverError = $('[data-deliver-error]');
  const confirmTitle = $(`#${id('confirm-title')}`);

  const inputs = {
    recipient: $(`#${id('recipient')}`),
    subject: $(`#${id('subject')}`),
    body: $(`#${id('body')}`),
    signature: $(`#${id('signature')}`),
  };
  const counters = {};
  const countSr = {};
  const errors = {};
  for (const key of Object.keys(FIELDS)) {
    counters[key] = $(`[data-count="${key}"]`);
    countSr[key] = $(`[data-count-sr="${key}"]`);
    errors[key] = $(`[data-error="${key}"]`);
  }

  const anonymousInput = $('[data-anonymous]');
  const anonNote = $('[data-anon-note]');
  const previewPaper = $('[data-preview-paper]');
  const previewRecipient = $('[data-preview-recipient]');
  const previewSubject = $('[data-preview-subject]');
  const previewBody = $('[data-preview-body]');
  const previewSender = $('[data-preview-sender]');
  const paperCombo = $('[data-paper-combo]');

  function paperColorOption() {
    return PAPER_COLORS.find((item) => item.color === state.paperColor) || PAPER_COLORS[0];
  }

  function patternOption() {
    return PAPER_PATTERNS.find((item) => item.pattern === state.paperPattern) || PAPER_PATTERNS[0];
  }

  function refreshVisuals() {
    for (const key of Object.keys(FIELDS)) {
      const length = state[key].length;
      counters[key].textContent = `${length}/${FIELDS[key].max}`;
      countSr[key].textContent = `当前 ${length} 字，最多 ${FIELDS[key].max} 字`;
    }

    const signatureBlock = $('[data-signature-block]');
    signatureBlock.hidden = state.anonymous;
    inputs.signature.disabled = state.anonymous;
    inputs.signature.required = !state.anonymous;
    if (state.anonymous) setFieldError('signature', '');

    const paperColor = paperColorOption();
    const paperPattern = patternOption();
    const sender = state.anonymous ? '匿名' : state.signature.trim() || '署名待填写';
    const recipientEmpty = !state.recipient.trim();
    const subjectEmpty = !state.subject.trim();
    const bodyEmpty = !state.body.trim();

    previewRecipient.textContent = recipientEmpty ? '致：待填写的称呼' : `致：${state.recipient}`;
    previewSubject.textContent = subjectEmpty ? '主题会显示在这里' : state.subject;
    previewBody.textContent = bodyEmpty ? '写下的祝福会在这里呈现。' : state.body;
    previewRecipient.classList.toggle('is-placeholder', recipientEmpty);
    previewSubject.classList.toggle('is-placeholder', subjectEmpty);
    previewBody.classList.toggle('is-placeholder', bodyEmpty);
    previewSender.textContent = sender;
    previewSender.classList.toggle('is-placeholder', !state.anonymous && !state.signature.trim());
    anonNote.textContent = state.anonymous ? '不显示署名' : `当前署名：${sender}`;
    paperCombo.textContent = `${paperColor.colorName} · ${paperPattern.patternName}`;

    applyPaperSurface(previewPaper, paperColor.color, paperPattern.pattern);

    $('[data-summary-recipient]').textContent = state.recipient.trim() || '—';
    $('[data-summary-subject]').textContent = state.subject.trim() || '—';
    $('[data-summary-paper]').textContent = `${paperColor.colorName} · ${paperPattern.patternName}`;
    $('[data-summary-sender]').textContent = sender;
  }

  function syncControlsFromState() {
    for (const key of Object.keys(FIELDS)) inputs[key].value = state[key];
    anonymousInput.checked = state.anonymous;
    const values = { color: state.paperColor, pattern: state.paperPattern };
    overlay.querySelectorAll('input[type="radio"][data-paper-kind]').forEach((input) => {
      input.checked = input.value === values[input.dataset.paperKind];
    });
    refreshVisuals();
  }

  function syncStateFromInputs() {
    for (const key of Object.keys(FIELDS)) state[key] = inputs[key].value;
    state.anonymous = anonymousInput.checked;
  }

  function setFieldError(key, message) {
    errors[key].hidden = !message;
    errors[key].textContent = message || '';
    inputs[key].setAttribute('aria-invalid', message ? 'true' : 'false');
  }

  function clearAllFieldErrors() {
    for (const key of Object.keys(FIELDS)) setFieldError(key, '');
  }

  function clearDeliveryError() {
    deliverError.hidden = true;
    deliverError.textContent = '';
    deliverButton.removeAttribute('aria-describedby');
  }

  function syncTriggerState() {
    const ready = trigger.classList.contains('is-ready') && !isOpen && !isDelivering && !destroyed;
    trigger.disabled = isDelivering;
    trigger.tabIndex = ready ? 0 : -1;
    trigger.setAttribute('aria-hidden', ready ? 'false' : 'true');
    trigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    trigger.classList.toggle('is-suppressed', isOpen || isDelivering);
  }

  function activeDialog() {
    return step === 'confirm' ? confirmPanel : editorPanel;
  }

  function focusableIn(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE)).filter((node) => (
      !node.disabled && !node.closest('[hidden]') && node.getAttribute('aria-hidden') !== 'true'
    ));
  }

  function setStep(next) {
    step = next;
    editorPanel.hidden = next !== 'edit';
    confirmPanel.hidden = next !== 'confirm';
  }

  function notifyOpen() {
    isOpen = true;
    syncTriggerState();
    if (!sessionNotified) {
      sessionNotified = true;
      try { openCallback(); } catch {}
    }
  }

  function notifyClose() {
    isOpen = false;
    syncTriggerState();
    if (sessionNotified) {
      sessionNotified = false;
      try { closeCallback(); } catch {}
    }
  }

  function restoreFocus() {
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

  function cancelViewportRaf() {
    if (!viewportRaf) return;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(viewportRaf);
    else clearTimeout(viewportRaf);
    viewportRaf = 0;
  }

  function syncViewport(scrollFocus = false) {
    const viewport = window.visualViewport;
    const height = viewport ? viewport.height : window.innerHeight;
    const top = viewport ? viewport.offsetTop : 0;
    overlay.style.height = `${Math.round(height)}px`;
    overlay.style.top = `${Math.round(top)}px`;
    if (scrollFocus && isOpen) {
      const active = document.activeElement;
      if (active && active.classList.contains('cc-input') && !editorPanel.hidden) {
        try { active.scrollIntoView({ block: 'nearest' }); } catch {}
      }
    }
  }

  function scheduleViewportSync(event) {
    if (!isOpen || destroyed) return;
    cancelViewportRaf();
    const isResize = event?.type === 'resize';
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (callback) => setTimeout(callback, 16);
    viewportRaf = raf(() => {
      viewportRaf = 0;
      syncViewport(isResize);
    });
  }

  function validateFields() {
    syncStateFromInputs();
    const invalidKeys = [];
    for (const key of Object.keys(FIELDS)) {
      if (key === 'signature' && state.anonymous) {
        setFieldError(key, '');
        continue;
      }
      const empty = !state[key].trim();
      const malformed = !isWellFormed(state[key]);
      setFieldError(key, malformed ? '文本包含无效字符，请修正后重试。' : empty ? FIELDS[key].error : '');
      if (empty || malformed) invalidKeys.push(key);
    }
    if (!invalidKeys.length) return true;

    const first = inputs[invalidKeys[0]];
    focusNode(first);
    try { first.scrollIntoView({ block: 'nearest' }); } catch {}
    try { announceCallback(`请补充必填内容：${invalidKeys.map((key) => FIELDS[key].label).join('、')}。`); } catch {}
    return false;
  }

  function goToConfirm() {
    if (!isOpen || isDelivering || step !== 'edit') return;
    if (!validateFields()) return;
    clearDeliveryError();
    refreshVisuals();
    setStep('confirm');
    syncViewport();
    focusNode(confirmTitle);
    try { announceCallback('请确认贺卡内容与卡纸，确认后投入信箱。'); } catch {}
  }

  function backToEdit(message) {
    clearDeliveryError();
    setStep('edit');
    editorBody.scrollTop = 0;
    focusNode(inputs.recipient);
    if (message) {
      try { announceCallback(message); } catch {}
    }
  }

  function buildPayload() {
    const paperColor = paperColorOption();
    const paperPattern = patternOption();
    return {
      recipient: state.recipient.trim(),
      subject: state.subject.trim(),
      body: state.body.trim(),
      anonymous: Boolean(state.anonymous),
      authorName: state.anonymous ? '' : state.signature.trim(),
      paper: {
        color: paperColor.color,
        colorName: paperColor.colorName,
        pattern: paperPattern.pattern,
        patternName: paperPattern.patternName,
      },
    };
  }

  function formatDeliverError(error) {
    if (error?.syncPending) return '贺卡已投入，但还未同步到本组。保持内容不变并再次确认，即可重试同步。';
    const raw = error && typeof error.message === 'string' ? error.message.trim() : '';
    const cleaned = raw.replace(/[。！？.!?\s]+$/, '');
    if (cleaned && /[一-龥]/.test(cleaned) && cleaned.length <= 60) {
      return `投入未完成：${cleaned}。贺卡内容已保留，请重试。`;
    }
    return '投入未完成，贺卡内容已为你保留。请再试一次。';
  }

  async function deliverCard() {
    if (!isOpen || destroyed || isDelivering || step !== 'confirm') return;
    syncStateFromInputs();
    for (const key of Object.keys(FIELDS)) {
      if (key === 'signature' && state.anonymous) continue;
      if (!state[key].trim() || !isWellFormed(state[key])) {
        backToEdit();
        validateFields();
        return;
      }
    }

    const payload = buildPayload();
    isDelivering = true;
    deliveryToken += 1;
    const token = deliveryToken;
    clearDeliveryError();
    deliverButton.disabled = true;
    reviewButton.disabled = true;
    cancelViewportRaf();
    overlay.hidden = true;
    setStep('edit');
    notifyClose();
    try { announceCallback('已确认投入，贺卡即将送入信箱。'); } catch {}

    try {
      const delivered = await deliverCallback(payload);
      if (destroyed || token !== deliveryToken || !isDelivering) return;
      if (delivered === false) throw new Error('贺卡尚未投入信箱。');

      isDelivering = false;
      Object.assign(state, DEFAULTS, { signature: username });
      clearAllFieldErrors();
      clearDeliveryError();
      syncControlsFromState();
      deliverButton.disabled = false;
      reviewButton.disabled = false;
      syncTriggerState();
      focusNode(trigger);
      try { announceCallback('贺卡已投递。'); } catch {}
    } catch (error) {
      if (destroyed || token !== deliveryToken || !isDelivering) return;
      isDelivering = false;
      deliverButton.disabled = false;
      reviewButton.disabled = false;
      syncControlsFromState();
      deliverError.textContent = formatDeliverError(error);
      deliverError.hidden = false;
      deliverButton.setAttribute('aria-describedby', deliverError.id);
      overlay.hidden = false;
      syncViewport();
      setStep('confirm');
      notifyOpen();
      focusNode(deliverButton);
      try { announceCallback(deliverError.textContent); } catch {}
    }
  }

  function open() {
    if (destroyed || isDelivering) return;
    if (isOpen) {
      const dialog = activeDialog();
      if (!dialog.contains(document.activeElement)) focusNode(focusableIn(dialog)[0] || dialog);
      return;
    }

    const active = document.activeElement;
    returnFocus = active && active !== document.body && active !== document.documentElement && !overlay.contains(active)
      ? active
      : trigger;
    clearAllFieldErrors();
    clearDeliveryError();
    syncControlsFromState();
    overlay.hidden = false;
    setStep('edit');
    syncViewport();
    notifyOpen();
    focusNode(inputs.recipient);
    try { announceCallback('写贺卡窗口已打开。'); } catch {}
  }

  function close() {
    if (destroyed || !isOpen || isDelivering) return;
    cancelViewportRaf();
    overlay.hidden = true;
    setStep('edit');
    notifyClose();
    restoreFocus();
    try { announceCallback('写贺卡窗口已关闭，未投递草稿已保留。'); } catch {}
  }

  function onKeydown(event) {
    if (!isOpen || isDelivering || destroyed) return;
    if (event.key === 'Escape') {
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;

    const dialog = activeDialog();
    const items = focusableIn(dialog);
    if (!items.length) {
      event.preventDefault();
      focusNode(dialog);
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
    if (!isOpen || isDelivering || destroyed) return;
    const dialog = activeDialog();
    if (event.target && dialog.contains(event.target)) return;
    const items = focusableIn(dialog);
    focusNode(items[0] || dialog);
  }

  trigger.addEventListener('click', () => {
    if (!isDelivering && !isOpen) open();
  }, { signal });

  editorPanel.addEventListener('submit', (event) => {
    event.preventDefault();
    goToConfirm();
  }, { signal });

  editorPanel.addEventListener('input', (event) => {
    const target = event.target;
    const key = target && target.dataset ? target.dataset.field : '';
    if (!key || !FIELDS[key]) return;
    state[key] = target.value;
    if (state[key].trim()) setFieldError(key, '');
    refreshVisuals();
  }, { signal });

  overlay.addEventListener('change', (event) => {
    const target = event.target;
    if (!target || target.tagName !== 'INPUT') return;
    if (target.hasAttribute('data-anonymous')) {
      state.anonymous = target.checked;
      refreshVisuals();
      return;
    }
    const kind = target.dataset.paperKind;
    if (!kind || !target.checked) return;
    if (kind === 'color' && PAPER_COLORS.some((item) => item.color === target.value)) {
      state.paperColor = target.value;
    } else if (kind === 'pattern' && PAPER_PATTERNS.some((item) => item.pattern === target.value)) {
      state.paperPattern = target.value;
    }
    refreshVisuals();
  }, { signal });

  overlay.addEventListener('pointerdown', (event) => {
    pressedOnOverlay = event.target === overlay;
  }, { signal });

  overlay.addEventListener('click', (event) => {
    const target = event.target && typeof event.target.closest === 'function' ? event.target : null;
    const actionNode = target ? target.closest('[data-cc-action]') : null;
    if (actionNode && overlay.contains(actionNode)) {
      const action = actionNode.dataset.ccAction;
      if (action === 'close') close();
      else if (action === 'review' && step === 'confirm') backToEdit('已返回贺卡编辑，所有内容已保留。');
      else if (action === 'deliver') deliverCard();
      pressedOnOverlay = false;
      return;
    }
    if (event.target === overlay && pressedOnOverlay) close();
    pressedOnOverlay = false;
  }, { signal });

  document.addEventListener('keydown', onKeydown, { capture: true, signal });
  document.addEventListener('focusin', onFocusIn, { signal });
  window.addEventListener('resize', scheduleViewportSync, { signal });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', scheduleViewportSync, { signal });
    window.visualViewport.addEventListener('scroll', scheduleViewportSync, { signal });
  }

  const readyObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(syncTriggerState)
    : null;
  if (readyObserver) readyObserver.observe(trigger, { attributes: true, attributeFilter: ['class'] });

  function reset() {
    if (destroyed) return;
    deliveryToken += 1;
    isDelivering = false;
    cancelViewportRaf();
    Object.assign(state, DEFAULTS, { signature: username });
    clearAllFieldErrors();
    clearDeliveryError();
    syncControlsFromState();
    deliverButton.disabled = false;
    reviewButton.disabled = false;
    overlay.hidden = true;
    setStep('edit');
    returnFocus = null;
    pressedOnOverlay = false;
    notifyClose();
    syncTriggerState();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    isOpen = false;
    isDelivering = false;
    deliveryToken += 1;
    cancelViewportRaf();
    if (sessionNotified) {
      sessionNotified = false;
      try { closeCallback(); } catch {}
    }
    if (readyObserver) readyObserver.disconnect();
    abort.abort();
    trigger.remove();
    overlay.remove();
  }

  syncControlsFromState();
  clearAllFieldErrors();
  clearDeliveryError();
  syncTriggerState();

  return {
    trigger,
    open,
    close,
    reset,
    setUsername(name) {
      const nextUsername = String(name).trim().slice(0, 20) || '河畔来信者';
      const updateSignature = !state.signature.trim() || state.signature === username;
      username = nextUsername;
      if (updateSignature) state.signature = nextUsername;
      syncControlsFromState();
    },
    destroy,
    get isOpen() {
      return isOpen;
    },
    get isDelivering() {
      return isDelivering;
    },
  };
}

import './admin.css';
import { PASSWORD_RULES, PASSWORD_SUGGESTION, passwordIsStrong } from './password.js';

const TABS = [
  ['groups', '分组'],
  ['members', '成员'],
  ['cards', '贺卡'],
  ['invitations', '邀请记录'],
  ['audit', '操作记录'],
];
const AUDIT_EVENT_LABELS = {
  card_create: '投递贺卡',
  card_delete: '撤下贺卡',
  group_create: '创建分组',
  group_rename: '重命名分组',
  group_delete: '删除分组',
  user_rename: '修改用户名',
  user_delete: '删除账号',
  member_remove: '移出成员',
  password_reset: '重置密码',
  password_reset_sms: '短信找回重置密码',
  password_change: '修改密码',
  phone_bind: '绑定/换绑手机号',
  phone_unbind: '管理员解绑手机号',
  login_success: '密码登录',
  mfa_success: '动态验证登录',
  logout: '退出登录',
  totp_enable: '启用动态验证',
  totp_disable: '停用动态验证',
  group_switch: '切换分组',
  user_add: '创建账号',
  role_grant: '授予管理员权限',
  invite_rotate: '轮换邀请码',
};
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
const UNIVERSAL_DURATIONS_MS = [30, 60, 180, 720, 1440, 4320].map((minutes) => minutes * 60 * 1000);
let instanceCount = 0;

function h(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = String(text);
  return node;
}

function metaField(label, value) {
  const field = h('div', 'admin-meta-field');
  const dd = h('dd');
  if (value && typeof value.nodeType === 'number') dd.append(value);
  else dd.textContent = value == null ? '' : String(value);
  field.append(h('dt', '', label), dd);
  return field;
}

function isDeletedGroup(group) {
  return Boolean(group?.deletedAt);
}

function isWithdrawnCard(card) {
  return Boolean(card?.deletedAt);
}

function shortHash(value) {
  return String(value || '').slice(0, 12) || '—';
}

function accountLabel(name, id) {
  return id ? `${name || '未知账号'}（ID：${id}）` : (name || '未知账号');
}

function focusNode(node) {
  if (!node || typeof node.focus !== 'function') return;
  try { node.focus({ preventScroll: true }); } catch { node.focus(); }
}

function formatTime(value) {
  const time = (typeof value === 'string' || typeof value === 'number') ? new Date(value).getTime() : NaN;
  return Number.isFinite(time) ? new Date(time).toLocaleString('zh-CN') : '时间未知';
}

function formatCode(value) {
  const text = String(value || '');
  const compact = text.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return compact.length === 12 ? compact.replace(/(.{4})(?=.)/g, '$1-') : text;
}

function formatExpiry(value) {
  return value ? `有效期至：${formatTime(value)}` : '有效期：直至使用或主动轮换';
}

function formatRemaining(expiresAt) {
  const minutes = Math.max(0, Math.ceil((Number(expiresAt) - Date.now()) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  return [days ? `${days} 天` : '', hours ? `${hours} 小时` : '', !days && rest ? `${rest} 分钟` : '']
    .filter(Boolean).join(' ') || '不足 1 分钟';
}

function errorText(error, fallback) {
  return (error && typeof error.message === 'string' && error.message) || fallback;
}

export function createAdminPanel({
  root,
  session,
  onSession = () => {},
  onOpen = () => {},
  onClose = () => {},
} = {}) {
  if (!root || typeof root.appendChild !== 'function') throw new Error('管理后台缺少挂载节点');
  const uid = `admin-${++instanceCount}`;
  const abort = new AbortController();
  const { signal } = abort;

  const trigger = h('button', 'admin-trigger');
  trigger.type = 'button';
  trigger.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', `${uid}-dialog`);
  const triggerLed = h('span', 'admin-trigger-led');
  triggerLed.setAttribute('aria-hidden', 'true');
  trigger.append(triggerLed, document.createTextNode('管理后台'));

  const overlay = h('div', 'admin-overlay');
  overlay.hidden = true;
  overlay.innerHTML = `
    <section class="admin-dialog" id="${uid}-dialog" role="dialog" aria-modal="true" aria-labelledby="${uid}-title" tabindex="-1">
      <header class="admin-header">
        <div class="admin-heading">
          <span class="admin-eyebrow">SNOW NIGHT POST OFFICE</span>
          <h2 class="admin-title" id="${uid}-title">管理后台</h2>
        </div>
        <button type="button" class="admin-btn admin-btn-quiet admin-close" data-admin-close aria-label="关闭管理后台">关闭</button>
      </header>
      <div class="admin-groupbar">
        <label class="admin-group-label">管理分组<select class="admin-select admin-group-select" data-admin-group-select aria-label="选择要管理的分组"></select></label>
        <div class="admin-groupbar-meta">
          <p class="admin-group-summary" data-admin-group-summary></p>
          <p class="admin-status" data-admin-load-status role="status" aria-live="polite"></p>
        </div>
      </div>
      <div class="admin-tabs" role="tablist" aria-label="管理后台页签">
        ${TABS.map(([key, label], index) => `<button type="button" class="admin-tab" role="tab" id="${uid}-tab-${key}" aria-controls="${uid}-panel-${key}" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}" data-admin-tab="${key}">${label}</button>`).join('')}
      </div>
      <div class="admin-body" data-admin-body>
        <section class="admin-panel" role="tabpanel" id="${uid}-panel-groups" aria-labelledby="${uid}-tab-groups" data-admin-panel="groups">
          <form class="admin-create-form" data-admin-create-form novalidate>
            <label class="admin-label">新建分组名称<input class="admin-input" name="name" type="text" required maxlength="32" autocomplete="off" placeholder="输入 1–32 字的分组名称"></label>
            <button type="submit" class="admin-btn admin-btn-primary" data-admin-action>创建分组</button>
            <p class="admin-help">创建后你会自动加入并进入该分组。</p>
          </form>
          <p class="admin-status" data-admin-create-status role="alert" aria-live="polite"></p>
          <div class="admin-group-list" data-admin-group-list></div>
          <p class="admin-status" data-admin-groups-status role="status" aria-live="polite"></p>
        </section>
        <section class="admin-panel" role="tabpanel" id="${uid}-panel-members" aria-labelledby="${uid}-tab-members" data-admin-panel="members" hidden>
          <p class="admin-help" data-admin-members-desc></p>
          <div class="admin-invite-result" data-admin-invite-result hidden></div>
          <div class="admin-member-list" data-admin-member-list></div>
          <p class="admin-status" data-admin-members-status role="status" aria-live="polite"></p>
        </section>
        <section class="admin-panel" role="tabpanel" id="${uid}-panel-cards" aria-labelledby="${uid}-tab-cards" data-admin-panel="cards" hidden>
          <p class="admin-help" data-admin-cards-desc></p>
          <div class="admin-card-list" data-admin-card-list></div>
          <p class="admin-status" data-admin-cards-status role="status" aria-live="polite"></p>
        </section>
        <section class="admin-panel" role="tabpanel" id="${uid}-panel-invitations" aria-labelledby="${uid}-tab-invitations" data-admin-panel="invitations" hidden>
          <form class="admin-universal-form" data-admin-universal-form novalidate>
            <div class="admin-section-head admin-universal-heading">
              <h3 class="admin-section-title">万能邀请码</h3>
            </div>
            <label class="admin-label">加入分组<select class="admin-select" data-admin-universal-group required aria-label="选择万能邀请码分组"></select></label>
            <label class="admin-label">有效期<select class="admin-select" data-admin-universal-duration required aria-label="选择万能邀请码有效期">
              <option value="1800000">30 分钟</option>
              <option value="3600000" selected>1 小时</option>
              <option value="10800000">3 小时</option>
              <option value="43200000">12 小时</option>
              <option value="86400000">1 天</option>
              <option value="259200000">3 天</option>
            </select></label>
            <button type="submit" class="admin-btn admin-btn-primary" data-admin-action>生成万能邀请码</button>
            <p class="admin-help">有效期内可由多人重复使用，不消耗次数；撤销后立即失效。服务端仅接受上述固定时长。</p>
          </form>
          <p class="admin-status" data-admin-universal-status role="status" aria-live="polite"></p>
          <div class="admin-universal-list" data-admin-universal-list></div>
          <p class="admin-help" data-admin-invites-desc></p>
          <div class="admin-invite-list" data-admin-invite-list></div>
          <p class="admin-status" data-admin-invites-status role="status" aria-live="polite"></p>
        </section>
        <section class="admin-panel" role="tabpanel" id="${uid}-panel-audit" aria-labelledby="${uid}-tab-audit" data-admin-panel="audit" hidden>
          <p class="admin-help" data-admin-audit-desc></p>
          <div class="admin-audit-list" data-admin-audit-list></div>
          <p class="admin-status" data-admin-audit-status role="status" aria-live="polite"></p>
        </section>
        <section class="admin-panel" data-admin-archive-panel hidden>
          <div class="admin-section-head">
            <h3 class="admin-section-title" data-admin-archive-title>历史归档</h3>
            <button type="button" class="admin-btn admin-btn-quiet" data-admin-archive-close data-admin-action>收起归档</button>
          </div>
          <p class="admin-help" data-admin-archive-desc></p>
          <div class="admin-card-list" data-admin-archive-list></div>
        </section>
      </div>
    </section>`;
  root.append(trigger, overlay);

  const q = (selector) => overlay.querySelector(selector);
  const dialog = q('.admin-dialog');
  const closeButton = q('[data-admin-close]');
  const bodyEl = q('[data-admin-body]');
  const groupSelect = q('[data-admin-group-select]');
  const groupSummary = q('[data-admin-group-summary]');
  const loadStatus = q('[data-admin-load-status]');
  const createForm = q('[data-admin-create-form]');
  const createInput = createForm.elements.name;
  const createStatus = q('[data-admin-create-status]');
  const groupList = q('[data-admin-group-list]');
  const groupsStatus = q('[data-admin-groups-status]');
  const membersDesc = q('[data-admin-members-desc]');
  const inviteResult = q('[data-admin-invite-result]');
  const membersList = q('[data-admin-member-list]');
  const membersStatus = q('[data-admin-members-status]');
  const cardsDesc = q('[data-admin-cards-desc]');
  const cardsList = q('[data-admin-card-list]');
  const cardsStatus = q('[data-admin-cards-status]');
  const universalForm = q('[data-admin-universal-form]');
  const universalGroupSelect = q('[data-admin-universal-group]');
  const universalDurationSelect = q('[data-admin-universal-duration]');
  const universalStatus = q('[data-admin-universal-status]');
  const universalList = q('[data-admin-universal-list]');
  const invitesDesc = q('[data-admin-invites-desc]');
  const invitesList = q('[data-admin-invite-list]');
  const invitesStatus = q('[data-admin-invites-status]');
  const auditDesc = q('[data-admin-audit-desc]');
  const auditList = q('[data-admin-audit-list]');
  const auditStatus = q('[data-admin-audit-status]');
  const archivePanel = q('[data-admin-archive-panel]');
  const archiveTitle = q('[data-admin-archive-title]');
  const archiveDesc = q('[data-admin-archive-desc]');
  const archiveList = q('[data-admin-archive-list]');

  let current = null;
  let openState = false;
  let destroyed = false;
  let activeTab = 'groups';
  let groups = [];
  let detail = null;
  let selectedGroupId = '';
  let cardsOffset = 0;
  let auditOffset = 0;
  let invitationsOffset = 0;
  let universalInvites = [];
  let universalGroupId = '';
  let auditEventFilter = '';
  let archiveState = null;
  let archiveSeq = 0;
  let loadSeq = 0;
  let actionSeq = 0;
  let actionPending = false;
  let loading = false;
  let rotatedInvite = null;
  let returnFocus = null;
  let inerted = [];
  let prevBodyOverflow = '';

  function setStatus(node, text = '', kind = '') {
    if (!node) return;
    node.textContent = text;
    node.dataset.kind = kind;
    if (node.hasAttribute('aria-live')) node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  }

  function clearPanelStatuses() {
    [createStatus, groupsStatus, membersStatus, cardsStatus, universalStatus, invitesStatus, auditStatus].forEach((node) => setStatus(node));
  }

  function actionButton(label, onClick, className = 'admin-btn') {
    const button = h('button', `${className}`, label);
    button.type = 'button';
    button.dataset.adminAction = '';
    button.disabled = actionPending;
    if (onClick) button.addEventListener('click', onClick);
    return button;
  }

  function syncBusy() {
    dialog.setAttribute('aria-busy', String(actionPending || loading));
    overlay.querySelectorAll('[data-admin-action]').forEach((button) => { button.disabled = actionPending; });
    groupSelect.disabled = actionPending || loading || groups.length === 0;
    universalGroupSelect.disabled = actionPending || loading || !groups.some((group) => !isDeletedGroup(group));
    universalDurationSelect.disabled = actionPending || loading;
  }

  function groupNameOf(groupId) {
    return groups.find((group) => group.id === groupId)?.name
      || (detail?.group?.id === groupId ? detail.group.name : '')
      || groupId || '未知分组';
  }

  function renderGroupOptions() {
    const previous = groupSelect.value;
    const options = groups.map((group) => {
      const option = h('option', '', group.deletedAt ? `${group.name}（已删除）` : group.name);
      option.value = group.id;
      return option;
    });
    groupSelect.replaceChildren(...options);
    const value = groups.some((group) => group.id === selectedGroupId)
      ? selectedGroupId
      : (groups.some((group) => group.id === previous) ? previous : groups[0]?.id || '');
    groupSelect.value = value;
    groupSelect.disabled = actionPending || loading || groups.length === 0;
    renderGroupSummary();
  }

  function isSelectedGroupDeleted() {
    if (detail?.group?.id === selectedGroupId && isDeletedGroup(detail.group)) return true;
    return isDeletedGroup(groups.find((group) => group.id === selectedGroupId));
  }

  function renderGroupSummary() {
    const summary = groups.find((group) => group.id === selectedGroupId);
    if (detail && detail.group && detail.group.id === selectedGroupId) {
      const members = summary?.memberCount ?? (Array.isArray(detail.members) ? detail.members.length : 0);
      const allCards = Array.isArray(detail.cards) ? detail.cards : [];
      const currentCards = summary?.cardCount ?? allCards.filter((card) => !isWithdrawnCard(card)).length;
      const archivedCards = summary?.archivedCardCount ?? (allCards.length - currentCards);
      const deleted = isDeletedGroup(detail.group) || isDeletedGroup(summary);
      groupSummary.textContent = deleted
        ? `正在查看：${detail.group.name}（已删除分组 · 当前卡 ${currentCards} 张 · 已撤下 ${archivedCards} 张）`
        : `正在管理：${detail.group.name}（${members} 名成员 · 当前卡 ${currentCards} 张 · 已撤下 ${archivedCards} 张）`;
    } else if (selectedGroupId) {
      const name = summary?.name || groupNameOf(selectedGroupId);
      const currentCards = summary?.cardCount ?? '—';
      const archivedCards = summary?.archivedCardCount ?? '—';
      groupSummary.textContent = isDeletedGroup(summary)
        ? `正在查看：${name}（已删除分组 · 当前卡 ${currentCards} 张 · 已撤下 ${archivedCards} 张）`
        : `正在管理：${name}（当前卡 ${currentCards} 张 · 已撤下 ${archivedCards} 张）`;
    } else {
      groupSummary.textContent = '';
    }
  }

  function copyableId(value) {
    const text = String(value || '');
    const wrap = h('span', 'admin-id-value');
    const code = h('code', 'admin-account-id', text);
    code.tabIndex = 0;
    const btn = h('button', 'admin-btn admin-btn-small admin-btn-quiet', '复制');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {}
      }
      if (copied) {
        btn.textContent = '已复制';
      } else {
        try {
          const range = document.createRange();
          range.selectNodeContents(code);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } catch {}
        btn.textContent = '请手动复制';
      }
      setTimeout(() => { if (btn.isConnected) btn.textContent = '复制'; }, 2000);
    });
    wrap.append(code, btn);
    return wrap;
  }

  function renderInviteResult() {
    inviteResult.replaceChildren();
    inviteResult.hidden = !(rotatedInvite && rotatedInvite.groupId === selectedGroupId);
    if (inviteResult.hidden) return;
    const codeEl = h('code', 'admin-invite-code', rotatedInvite.code);
    codeEl.tabIndex = 0;
    const status = h('p', 'admin-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const head = h('div', 'admin-invite-result-head');
    head.append(
      h('strong', 'admin-invite-result-title', `「${rotatedInvite.userName}」的新邀请码`),
      h('p', 'admin-help', formatExpiry(rotatedInvite.expiresAt)),
    );
    const row = h('div', 'admin-invite-code-row');
    const copyBtn = h('button', 'admin-btn', '复制邀请码');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(codeEl.textContent);
          setStatus(status, '邀请码已复制。', 'success');
          return;
        } catch {}
      }
      try {
        const range = document.createRange();
        range.selectNodeContents(codeEl);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      } catch {}
      focusNode(codeEl);
      setStatus(status, '自动复制失败，已选中上方邀请码文本，请手动复制（Ctrl/⌘+C 或长按复制）。', 'error');
    });
    row.append(codeEl, copyBtn);
    inviteResult.append(head, row, h('p', 'admin-help', '新邀请码仅保留在本次查看中，关闭面板或切换分组后将不再显示。'), status);
  }

  function buildConfirmBox({ title, description, confirmLabel, inputLabel = '', confirmValue = null, onConfirm }) {
    const box = h('form', 'admin-confirm');
    box.noValidate = true;
    box.append(h('p', 'admin-confirm-title', title));
    if (description) box.append(h('p', 'admin-help', description));
    let input = null;
    if (inputLabel) {
      const label = h('label', 'admin-label', inputLabel);
      input = h('input', 'admin-input');
      input.type = 'text';
      input.autocomplete = 'off';
      input.spellcheck = false;
      if (confirmValue) input.placeholder = confirmValue;
      label.append(input);
      box.append(label);
    }
    const status = h('p', 'admin-status');
    status.setAttribute('role', 'alert');
    status.setAttribute('aria-live', 'polite');
    const actions = h('div', 'admin-actions');
    const cancel = h('button', 'admin-btn admin-btn-quiet', '取消');
    cancel.type = 'button';
    const ok = h('button', 'admin-btn admin-btn-danger', confirmLabel);
    ok.type = 'submit';
    ok.dataset.adminAction = '';
    ok.disabled = actionPending;
    actions.append(cancel, ok);
    box.append(status, actions);
    cancel.addEventListener('click', () => {
      if (input) input.value = '';
      const slot = box.parentNode;
      box.remove();
      if (slot?.classList?.contains('admin-inline-slot')) slot.hidden = true;
    });
    box.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = input ? input.value : '';
      if (confirmValue !== null && value !== confirmValue) {
        setStatus(status, inputLabel.includes('组') ? '输入的分组名称不一致，请输入完整分组名称。' : '输入的用户名不一致，请输入完整用户名。', 'error');
        focusNode(input);
        return;
      }
      onConfirm(value, (message) => setStatus(status, message, 'error'));
    });
    box._focusTarget = input || ok;
    return box;
  }

  function mountConfirm(slot, box) {
    slot.replaceChildren(box);
    slot.hidden = false;
    focusNode(box._focusTarget);
  }

  function buildPasswordResetBox(member, onDone) {
    const form = h('form', 'admin-confirm');
    form.noValidate = true;
    form.append(
      h('p', 'admin-confirm-title', `重置「${member.name}」的密码`),
      h('p', 'admin-help', `密码需 8–64 位，包含大写字母、小写字母和数字。${PASSWORD_SUGGESTION}。重置后该成员的动态验证将被停用，所有登录会话与未完成的短信验证挑战失效；已绑定的手机号保留（如需关闭短信找回请另用「解绑手机」）。`),
    );
    const passwordLabel = h('label', 'admin-label', '新密码');
    const passwordInput = h('input', 'admin-input');
    passwordInput.type = 'password';
    passwordInput.name = 'password';
    passwordInput.required = true;
    passwordInput.minLength = 8;
    passwordInput.maxLength = 64;
    passwordInput.autocomplete = 'new-password';
    passwordLabel.append(passwordInput);

    const rules = h('div', 'admin-rules');
    rules.setAttribute('aria-label', '密码强度要求');
    const ruleNodes = PASSWORD_RULES.map((rule) => {
      const span = h('span', '', rule.label);
      span.dataset.rule = rule.id;
      rules.append(span);
      return { rule, span };
    });
    rules.append(h('span', 'admin-rules-note', PASSWORD_SUGGESTION));

    const confirmLabelEl = h('label', 'admin-label', '确认新密码');
    const confirmInput = h('input', 'admin-input');
    confirmInput.type = 'password';
    confirmInput.name = 'confirmPassword';
    confirmInput.required = true;
    confirmInput.minLength = 8;
    confirmInput.maxLength = 64;
    confirmInput.autocomplete = 'new-password';
    confirmLabelEl.append(confirmInput);

    const status = h('p', 'admin-status');
    status.setAttribute('role', 'alert');
    status.setAttribute('aria-live', 'polite');
    const actions = h('div', 'admin-actions');
    const cancel = h('button', 'admin-btn admin-btn-quiet', '取消');
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      passwordInput.value = '';
      confirmInput.value = '';
      const slot = form.parentNode;
      form.remove();
      if (slot?.classList?.contains('admin-inline-slot')) slot.hidden = true;
    });
    const ok = h('button', 'admin-btn admin-btn-primary', '确认重置密码');
    ok.type = 'submit';
    ok.dataset.adminAction = '';
    ok.disabled = actionPending;
    actions.append(cancel, ok);
    form.append(passwordLabel, rules, confirmLabelEl, status, actions);

    passwordInput.addEventListener('input', () => {
      ruleNodes.forEach(({ rule, span }) => { span.dataset.met = String(rule.test(passwordInput.value)); });
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const password = passwordInput.value;
      if (!passwordIsStrong(password)) {
        setStatus(status, '密码须为 8–64 位，且同时包含大写字母、小写字母和数字。', 'error');
        focusNode(passwordInput);
        return;
      }
      if (password !== confirmInput.value) {
        setStatus(status, '两次输入的密码不一致。', 'error');
        focusNode(confirmInput);
        return;
      }
      onDone(password, confirmInput.value, (message) => setStatus(status, message, 'error'));
    });
    form._focusTarget = passwordInput;
    return form;
  }

  function renderGroupsTab() {
    groupList.replaceChildren();
    const summaryById = new Map(groups.map((group) => [group.id, group]));

    const list = groups.length ? groups : (detail?.group ? [{
      ...detail.group,
      memberCount: detail.members?.length,
      cardCount: (detail.cards || []).filter((card) => !isWithdrawnCard(card)).length,
      archivedCardCount: (detail.cards || []).filter(isWithdrawnCard).length,
    }] : []);
    if (!list.length) {
      groupList.append(h('div', 'admin-empty', loading ? '正在加载分组列表…' : '暂时没有可管理的分组。'));
      return;
    }
    list.forEach((group) => {
      const deleted = isDeletedGroup(group);
      const selected = group.id === selectedGroupId;
      const item = h('article', 'admin-item');
      if (selected) item.classList.add('is-selected');
      const head = h('div', 'admin-item-head');
      head.append(h('h3', 'admin-item-title', group.name));
      if (deleted) head.append(h('span', 'admin-badge admin-badge-muted', '已删除'));
      if (selected) head.append(h('span', 'admin-badge admin-badge-accent', deleted ? '当前查看' : '当前管理'));
      const meta = h('dl', 'admin-meta');
      meta.append(
        metaField('成员数', String(group.memberCount ?? '—')),
        metaField('当前卡数', String(group.cardCount ?? '—')),
        metaField('撤卡数', String(group.archivedCardCount ?? '—')),
      );
      if (group.createdAt) meta.append(metaField('创建时间', formatTime(group.createdAt)));
      if (deleted) {
        meta.append(
          metaField('删除时间', formatTime(group.deletedAt)),
          metaField('删除操作人', accountLabel(group.deletedByAccount?.name, group.deletedByAccount?.id)),
        );
      }
      const actions = h('div', 'admin-actions');
      const selectBtn = actionButton(selected ? (deleted ? '正在查看历史' : '正在管理此分组') : (deleted ? '查看历史' : '选择管理'), () => {
        if (!selected) switchGroup(group.id);
      });
      selectBtn.disabled = selected || actionPending;
      delete selectBtn.dataset.adminAction;
      selectBtn.classList.add('admin-btn-primary');
      actions.append(selectBtn);

      const itemChildren = [head, meta, actions];
      if (!deleted) {
        const slot = h('div', 'admin-inline-slot');
        slot.hidden = true;
        const renameBtn = actionButton('重命名', () => {
          const form = h('form', 'admin-confirm');
          form.noValidate = true;
          form.append(h('p', 'admin-confirm-title', `重命名「${group.name}」`));
          const label = h('label', 'admin-label', '新分组名称');
          const input = h('input', 'admin-input');
          input.type = 'text';
          input.required = true;
          input.maxLength = 32;
          input.value = group.name;
          label.append(input);
          const status = h('p', 'admin-status');
          status.setAttribute('role', 'alert');
          const row = h('div', 'admin-actions');
          const cancel = h('button', 'admin-btn admin-btn-quiet', '取消');
          cancel.type = 'button';
          cancel.addEventListener('click', () => { slot.hidden = true; slot.replaceChildren(); });
          const ok = h('button', 'admin-btn admin-btn-primary', '保存名称');
          ok.type = 'submit';
          ok.dataset.adminAction = '';
          ok.disabled = actionPending;
          row.append(cancel, ok);
          form.append(label, row, status);
          form.addEventListener('submit', (event) => {
            event.preventDefault();
            const name = input.value.trim();
            if (!name || name.length > 32) {
              setStatus(status, '分组名称须为 1–32 字。', 'error');
              return;
            }
            runMutation({
              statusEl: groupsStatus,
              pendingText: `正在将分组重命名为「${name}」…`,
              run: () => session.renameAdminGroup(group.id, name),
              successText: `分组「${group.name}」已重命名为「${name}」。`,
            });
          });
          mountConfirm(slot, form);
        });
        const deleteBtn = actionButton('删除分组', () => {
          const summary = summaryById.get(group.id);
          const extra = summary ? `（当前 ${summary.memberCount ?? '?'} 名成员、${summary.cardCount ?? '?'} 张当前贺卡、${summary.archivedCardCount ?? '?'} 张撤卡）` : '';
          mountConfirm(slot, buildConfirmBox({
            title: `确认删除分组「${group.name}」？`,
            description: `删除后该分组立即对成员隐藏并解除成员关系，之后不可重命名或继续投卡${extra}；历史贺卡与操作记录会保留为墓碑供核对。若仍有成员只属于此分组或它是最后一个有效分组，服务端会拒绝删除。请输入完整分组名称以确认。`,
            confirmLabel: '确认删除分组',
            inputLabel: '输入完整分组名称',
            confirmValue: group.name,
            onConfirm: (value, showError) => {
              if (!value.trim()) { showError('请输入完整分组名称。'); return; }
              runMutation({
                statusEl: groupsStatus,
                pendingText: `正在删除分组「${group.name}」…`,
                run: () => session.deleteAdminGroup(group.id, value),
                successText: `分组「${group.name}」已删除，当前保留选中以便立即查看墓碑历史。`,
              });
            },
          }));
        });
        deleteBtn.classList.add('admin-btn-danger');
        renameBtn.classList.add('admin-btn-quiet');
        actions.append(renameBtn, deleteBtn);
        itemChildren.push(slot);
      }
      item.append(...itemChildren);
      groupList.append(item);
    });
  }

  function renderMembers() {
    membersList.replaceChildren();
    inviteResult.replaceChildren();
    if (!detail || detail.group?.id !== selectedGroupId) {
      inviteResult.hidden = true;
      membersDesc.textContent = '';
      membersList.append(h('div', 'admin-empty', selectedGroupId && loading ? '正在加载成员…' : '请选择上方分组以查看成员。'));
      return;
    }
    const deleted = isSelectedGroupDeleted();
    if (deleted) {
      inviteResult.hidden = true;
      membersDesc.textContent = `「${detail.group.name}」已删除，原成员关系已解除，不再提供成员操作。`;
      membersList.append(h('div', 'admin-empty', '墓碑分组的成员资格已移除。历史投稿账号请在「贺卡」页签核对，成员移除与删号记录请在「操作记录」页签查看。'));
      return;
    }
    const members = Array.isArray(detail.members) ? detail.members : [];
    membersDesc.textContent = `「${detail.group.name}」共有 ${members.length} 名成员。贺卡署名由服务端使用登录用户名生成或显示为匿名。`;
    renderInviteResult();

    members.forEach((member) => {
      const isSelf = member.id === current?.user?.id;
      const item = h('article', 'admin-item admin-member');
      const head = h('div', 'admin-item-head');
      head.append(
        h('h3', 'admin-item-title', member.name),
        h('span', `admin-badge${member.isAdmin ? ' admin-badge-accent' : ''}`, member.isAdmin ? '管理员' : '普通成员'),
        h('span', `admin-badge${member.totpEnabled ? ' admin-badge-ok' : ''}`, member.totpEnabled ? 'TOTP 已启用' : 'TOTP 未启用'),
      );
      const meta = h('dl', 'admin-meta');
      meta.append(
        metaField('账号 ID', member.id),
        metaField('默认分组', groupNameOf(member.defaultGroupId)),
        metaField('所属分组数', `${member.membershipCount ?? '—'} 个`),
        metaField('注册时间', member.createdAt ? formatTime(member.createdAt) : '—'),
        metaField('绑定手机', member.phoneMasked || '未绑定'),
        metaField('手机绑定时间', member.phoneBoundAt ? formatTime(member.phoneBoundAt) : '—'),
      );
      item.append(head, meta);

      if (isSelf) {
        item.append(h('p', 'admin-self-note', '当前账号，请在个人中心管理'));
        membersList.append(item);
        return;
      }

      const actions = h('div', 'admin-actions');
      const slot = h('div', 'admin-inline-slot');
      slot.hidden = true;
      const groupId = selectedGroupId;

      const inviteBtn = actionButton('轮换本组邀请码', () => {
        mountConfirm(slot, buildConfirmBox({
          title: `轮换「${member.name}」在本组的邀请码？`,
          description: `旧邀请码将立即失效，之后使用新邀请码加入「${groupNameOf(groupId)}」。`,
          confirmLabel: '确认轮换',
          onConfirm: (_value, showError) => {
            rotatedInvite = null;
            renderInviteResult();
            runMutation({
              statusEl: membersStatus,
              pendingText: `正在为「${member.name}」轮换邀请码…`,
              run: () => session.rotateAdminInvite({ userId: member.id, groupId }),
              after: (result) => {
                if (result && typeof result.inviteCode === 'string' && result.inviteCode) {
                  rotatedInvite = { userId: member.id, userName: member.name, groupId, code: formatCode(result.inviteCode), expiresAt: result.inviteExpiresAt ?? null };
                }
              },
              successText: `已为「${member.name}」生成新邀请码，请在上方查看并复制。`,
            });
          },
        }));
      });

      const passwordBtn = actionButton('重置密码', () => {
        const form = buildPasswordResetBox(member, (password, confirmPassword) => {
          runMutation({
            statusEl: membersStatus,
            pendingText: `正在重置「${member.name}」的密码…`,
            run: () => session.resetAdminUserPassword({ userId: member.id, password, confirmPassword }),
            onSuccess: () => form.reset(),
            successText: `已重置「${member.name}」的密码，其旧会话与动态验证已失效。`,
          });
        });
        mountConfirm(slot, form);
      });

      const removeBtn = actionButton('移出本组', () => {
        mountConfirm(slot, buildConfirmBox({
          title: `将「${member.name}」移出「${groupNameOf(groupId)}」？`,
          description: '移出后对方将无法再访问本组，本组内该成员发出的贺卡会保留署名快照。若这是对方唯一所属的分组，服务端会拒绝移除。',
          confirmLabel: '确认移出本组',
          onConfirm: (_value, showError) => runMutation({
            statusEl: membersStatus,
            pendingText: `正在将「${member.name}」移出本组…`,
            run: () => session.removeAdminMember({ userId: member.id, groupId }),
            successText: `已将「${member.name}」移出本组。`,
          }),
        }));
      });

      const deleteBtn = actionButton('删除账号', () => {
        mountConfirm(slot, buildConfirmBox({
          title: `永久删除账号「${member.name}」？`,
          description: '账号及其所有分组资格、登录会话都会被删除，操作不可撤销。请输入该账号的完整用户名以确认。',
          confirmLabel: '确认删除账号',
          inputLabel: '输入完整用户名',
          confirmValue: member.name,
          onConfirm: (value, showError) => {
            if (!value.trim()) { showError('请输入完整用户名。'); return; }
            runMutation({
              statusEl: membersStatus,
              pendingText: `正在删除账号「${member.name}」…`,
              run: () => session.deleteAdminUser({ userId: member.id, confirmName: value }),
              successText: `账号「${member.name}」已删除。`,
            });
          },
        }));
      });

      removeBtn.classList.add('admin-btn-danger');
      deleteBtn.classList.add('admin-btn-danger');
      inviteBtn.classList.add('admin-btn-quiet');
      passwordBtn.classList.add('admin-btn-quiet');
      const memberActions = [inviteBtn, passwordBtn];
      if (member.phoneMasked) {
        const unbindPhoneBtn = actionButton('解绑手机', () => {
          mountConfirm(slot, buildConfirmBox({
            title: `解除「${member.name}」的手机号绑定？`,
            description: `当前绑定：${member.phoneMasked}。解绑后该号码不能再用于短信找回，相关未完成的短信验证会作废，历史绑定记录保留在审计中。请输入完整用户名确认。`,
            confirmLabel: '确认解绑手机号',
            inputLabel: '输入完整用户名',
            confirmValue: member.name,
            onConfirm: (value, showError) => {
              if (!value.trim()) { showError('请输入完整用户名。'); return; }
              runMutation({
                statusEl: membersStatus,
                pendingText: `正在解绑「${member.name}」的手机号…`,
                run: () => session.clearAdminUserPhone({ userId: member.id, confirmName: value }),
                successText: `已解绑「${member.name}」的手机号（${member.phoneMasked}）。`,
              });
            },
          }));
        });
        unbindPhoneBtn.classList.add('admin-btn-quiet');
        memberActions.push(unbindPhoneBtn);
      }
      memberActions.push(removeBtn, deleteBtn);
      actions.append(...memberActions);
      item.append(actions, slot);
      membersList.append(item);
    });
  }

  function renderCards() {
    cardsList.replaceChildren();
    if (!detail || detail.group?.id !== selectedGroupId) {
      cardsDesc.textContent = '';
      cardsList.append(h('div', 'admin-empty', selectedGroupId && loading ? '正在加载贺卡…' : '请选择上方分组以查看贺卡。'));
      return;
    }
    const cards = Array.isArray(detail.cards) ? detail.cards : [];
    const currentCards = cards.filter((card) => !isWithdrawnCard(card));
    const withdrawnCards = cards.filter(isWithdrawnCard);
    const deleted = isSelectedGroupDeleted();
    const memberById = new Map((Array.isArray(detail.members) ? detail.members : []).map((member) => [member.id, member]));


    const buildCardItem = (card) => {
      const withdrawn = isWithdrawnCard(card);
      const item = h('article', `admin-item admin-card-item${withdrawn ? ' is-archived' : ''}`);
      const head = h('div', 'admin-item-head');
      head.append(
        h('h3', 'admin-item-title', card.subject || '（无主题）'),
        h('span', 'admin-badge', card.anonymous ? '匿名贺卡' : '署名贺卡'),
      );
      if (withdrawn) head.append(h('span', 'admin-badge admin-badge-muted', '已撤下'));

      const author = card.authorUser && typeof card.authorUser === 'object' ? card.authorUser : null;
      const authorId = author?.id || '';
      const snapshotName = author?.name || card.authorName || '';
      const member = authorId ? memberById.get(authorId) : null;
      let accountStatus;
      if (member) {
        accountStatus = snapshotName && snapshotName !== member.name
          ? `投稿时 ${snapshotName} / 当前 ${member.name}`
          : '当前本组成员';
      } else if (deleted) {
        accountStatus = '分组已删除，成员关系已移除';
      } else {
        accountStatus = authorId ? '已移出本组或账号已删除' : '作者账号信息不可用';
      }

      const meta = h('dl', 'admin-meta');
      meta.append(
        metaField('收信人', card.recipient || '—'),
        metaField('公开署名', card.anonymous ? '匿名（仅对普通成员匿名）' : (card.authorName || snapshotName || '—')),
        metaField('投稿时账号名', snapshotName || '未知账号'),
        metaField('账号 ID', authorId ? copyableId(authorId) : '—'),
      );
      if (member) meta.append(metaField('当前用户名', member.name));
      meta.append(
        metaField('账号状态', accountStatus),
        metaField('投递时间', formatTime(card.createdAt)),
        metaField('信纸', [card.paper?.colorName, card.paper?.patternName].filter(Boolean).join(' · ') || '—'),
      );
      if (withdrawn) {
        meta.append(
          metaField('撤下时间', formatTime(card.deletedAt)),
          metaField('撤下操作人', card.deletedByAccount ? accountLabel(card.deletedByAccount.name, card.deletedByAccount.id) : '未知'),
        );
      }
      if (card.createdSessionHash) meta.append(metaField('会话指纹', shortHash(card.createdSessionHash)));
      if (card.createdIp) meta.append(metaField('来源 IP', card.createdIp));

      const body = h('p', 'admin-card-body', card.body || '');
      item.append(head, meta, body);

      if (!withdrawn && !deleted) {
        const actions = h('div', 'admin-actions');
        const slot = h('div', 'admin-inline-slot');
        slot.hidden = true;
        const delBtn = actionButton('撤下贺卡', () => {
          mountConfirm(slot, buildConfirmBox({
            title: `确认撤下贺卡「${card.subject || '无主题'}」？`,
            description: '撤下后不再向分组成员展示，但会保留在「已撤下贺卡（历史保留）」中供核对。',
            confirmLabel: '确认撤卡',
            onConfirm: () => runMutation({
              statusEl: cardsStatus,
              pendingText: '正在撤下贺卡…',
              run: () => session.deleteAdminCard({ cardId: card.id, groupId: selectedGroupId }),
              successText: '贺卡已撤下并移入历史保留区。',
            }),
          }));
        });
        delBtn.classList.add('admin-btn-danger');
        actions.append(delBtn);
        item.append(actions, slot);
      }
      return item;
    };

    const buildSection = (title, list, emptyText) => {
      const section = h('section', 'admin-card-section');
      const head = h('div', 'admin-section-head');
      head.append(h('h3', 'admin-section-title', title), h('span', 'admin-badge', `${list.length} 张`));
      const listEl = h('div', 'admin-card-sublist');
      if (list.length) list.forEach((card) => listEl.append(buildCardItem(card)));
      else listEl.append(h('div', 'admin-empty', emptyText));
      section.append(head, listEl);
      return section;
    };

    cardsDesc.textContent = `「${detail.group.name}」当前库共 ${detail.cardsTotal ?? cards.length} 张记录（本页展示当前 ${currentCards.length} 张、已撤下 ${withdrawnCards.length} 张），另有历史归档 ${detail.cardsArchivedTotal ?? 0} 条。署名仅为登录用户名或匿名。`;
    const cardArchiveBar = h('div', 'admin-actions');
    cardArchiveBar.append(actionButton(`查看已归档贺卡（${detail.cardsArchivedTotal ?? 0} 条）`, () => openArchive('cards')));
    cardsList.append(
      buildSection('当前贺卡', currentCards, deleted ? '该分组没有未撤下的贺卡。' : '当前没有展示中的贺卡。'),
      buildSection('已撤下贺卡（历史保留）', withdrawnCards, '暂无已撤下的贺卡。'),
      buildPager(cardsOffset, detail.cardsTotal ?? cards.length, cards.length, (next) => { cardsOffset = next; loadData(); }),
      cardArchiveBar,
    );
  }

  function buildPager(offset, total, count, onGo) {
    const pager = h('div', 'admin-actions');
    const prev = actionButton('上一页', () => onGo(Math.max(0, offset - 100)));
    const next = actionButton('下一页', () => onGo(offset + 100));
    prev.disabled = offset <= 0 || loading;
    next.disabled = offset + count >= total || loading;
    pager.append(prev, h('span', 'admin-help', `${total ? `${offset + 1}–${offset + count}` : '0'} / 共 ${total} 条`), next);
    return pager;
  }

  function renderAudit() {
    auditList.replaceChildren();
    if (!detail || detail.group?.id !== selectedGroupId) {
      auditDesc.textContent = '';
      auditList.append(h('div', 'admin-empty', selectedGroupId && loading ? '正在加载操作记录…' : '请选择上方分组以查看操作记录。'));
      return;
    }
    const entries = (Array.isArray(detail.audit) ? detail.audit : [])
      .filter((entry) => entry && typeof entry === 'object')
      .slice()
      .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
    const auditTotal = detail.auditTotal ?? entries.length;
    auditDesc.textContent = `「${detail.group.name}」符合筛选的操作记录共 ${auditTotal} 条（服务端分页返回），按时间倒序排列。会话指纹仅显示前 12 位用于核对。`;
    const filterLabel = h('label', 'admin-label', '按类型筛选');
    const select = h('select', 'admin-input');
    for (const [value, label] of [['', '全部类型'], ['card_create', '投递贺卡'], ['card_delete', '撤下贺卡'], ['phone_bind', '绑定/换绑手机号'], ['phone_unbind', '管理员解绑手机号'], ['password_reset_sms', '短信找回重置密码'], ['password_reset', '管理员重置密码'], ['login_success', '密码登录'], ['mfa_success', '动态验证登录'], ['group_create', '创建分组'], ['user_delete', '删除账号']]) {
      const option = h('option', '', label);
      option.value = value;
      select.append(option);
    }
    select.value = auditEventFilter;
    select.disabled = loading;
    select.addEventListener('change', () => { auditEventFilter = select.value; auditOffset = 0; loadData(); });
    filterLabel.append(select);
    const auditBar = h('div', 'admin-actions');
    auditBar.append(filterLabel, actionButton(`查看审计归档（${detail.auditArchivedTotal ?? 0} 条）`, () => openArchive('audit')));
    auditList.append(auditBar);
    if (!entries.length) {
      auditList.append(h('div', 'admin-empty', '没有符合当前筛选的操作记录。'), buildPager(auditOffset, auditTotal, 0, (next) => { auditOffset = next; loadData(); }));
      return;
    }
    entries.forEach((entry) => {
      const item = h('article', 'admin-item admin-audit-item');
      const head = h('div', 'admin-item-head');
      head.append(h('h3', 'admin-item-title', AUDIT_EVENT_LABELS[entry.event] || '其他操作'));
      if (entry.event) head.append(h('span', 'admin-badge', String(entry.event)));
      const meta = h('dl', 'admin-meta');
      meta.append(metaField('操作者', accountLabel(entry.actorName, entry.actorUserId)));
      if (entry.targetUserId || entry.targetUserName) {
        meta.append(metaField('目标账号', accountLabel(entry.targetUserName, entry.targetUserId)));
      }
      if (entry.cardId) meta.append(metaField('贺卡 ID', String(entry.cardId)));
      if (entry.fromName != null || entry.toName != null) {
        meta.append(metaField('名称变更', `${entry.fromName || '—'} → ${entry.toName || '—'}`));
      }
      if (entry.oldPhoneMasked || entry.newPhoneMasked) {
        meta.append(metaField('手机号变更', `${entry.oldPhoneMasked || '未绑定'} → ${entry.newPhoneMasked || '已解绑'}`));
      }
      if (entry.challengeId) meta.append(metaField('挑战 ID', String(entry.challengeId)));
      if (entry.providerMessageId) meta.append(metaField('服务商消息 ID', String(entry.providerMessageId)));
      if (entry.authMethod) meta.append(metaField('登录方式', entry.authMethod === 'totp' ? 'TOTP 动态码' : entry.authMethod === 'recovery_code' ? '一次性恢复码' : '密码'));
      if (entry.userAgent) meta.append(metaField('User-Agent', String(entry.userAgent)));
      meta.append(metaField('时间', formatTime(entry.at)));
      if (entry.sessionHash) meta.append(metaField('会话指纹', shortHash(entry.sessionHash)));
      if (entry.ip) meta.append(metaField('来源 IP', entry.ip));
      item.append(head, meta);
      auditList.append(item);
    });
    auditList.append(buildPager(auditOffset, auditTotal, entries.length, (next) => { auditOffset = next; loadData(); }));
  }

  function renderUniversalInvites() {
    const activeGroups = groups.filter((group) => !isDeletedGroup(group));
    const options = activeGroups.map((group) => {
      const option = h('option', '', group.name);
      option.value = group.id;
      return option;
    });
    universalGroupSelect.replaceChildren(...options);
    if (!activeGroups.some((group) => group.id === universalGroupId)) {
      universalGroupId = activeGroups.some((group) => group.id === selectedGroupId) ? selectedGroupId : (activeGroups[0]?.id || '');
    }
    universalGroupSelect.value = universalGroupId;
    universalGroupSelect.disabled = actionPending || loading || !activeGroups.length;
    universalDurationSelect.disabled = actionPending || loading;
    universalList.replaceChildren();
    const records = universalInvites.filter((invite) => invite.groupId === universalGroupId)
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 50);
    if (!records.length) {
      universalList.append(h('div', 'admin-empty', universalGroupId ? '该分组暂无万能邀请码。' : '暂无可用分组。'));
      return;
    }
    for (const invite of records) {
      const revoked = Boolean(invite.revokedAt);
      const expired = Number(invite.expiresAt) <= Date.now();
      const active = !revoked && !expired;
      const status = revoked ? '已撤销' : expired ? '已过期' : '有效';
      const item = h('article', 'admin-item admin-universal-item');
      const head = h('div', 'admin-item-head');
      head.append(
        h('h3', 'admin-item-title', '分组万能邀请码'),
        h('span', `admin-badge${active ? ' admin-badge-ok' : ' admin-badge-muted'}`, status),
      );
      const meta = h('dl', 'admin-meta');
      meta.append(
        metaField('所属分组', groupNameOf(invite.groupId)),
        metaField('到期时间', formatTime(invite.expiresAt)),
        metaField('剩余有效期', active ? formatRemaining(invite.expiresAt) : '—'),
        metaField('使用次数', `${invite.usedCount || 0} 次`),
        metaField('创建时间', formatTime(invite.createdAt)),
      );
      if (invite.lastUsedAt) meta.append(metaField('最近使用', formatTime(invite.lastUsedAt)));
      if (revoked) meta.append(metaField('撤销时间', formatTime(invite.revokedAt)));
      item.append(head, copyableId(formatCode(invite.code)), meta);
      if (active) {
        const actions = h('div', 'admin-actions');
        const slot = h('div', 'admin-inline-slot');
        slot.hidden = true;
        const revokeButton = actionButton('撤销并立即停用', () => {
          mountConfirm(slot, buildConfirmBox({
            title: '确认撤销这个万能邀请码？',
            description: '撤销后立即不能再用于发送注册短信或注册，历史记录与使用次数会保留。',
            confirmLabel: '确认撤销',
            onConfirm: () => runMutation({
              statusEl: universalStatus,
              pendingText: '正在撤销万能邀请码…',
              refreshSession: false,
              run: () => session.deleteAdminUniversalInvite({ id: invite.id }),
              successText: '万能邀请码已撤销。',
            }),
          }));
        });
        revokeButton.classList.add('admin-btn-danger');
        actions.append(revokeButton);
        item.append(actions, slot);
      }
      universalList.append(item);
    }
  }

  function renderInvitations() {
    invitesList.replaceChildren();
    if (!detail || detail.group?.id !== selectedGroupId) {
      invitesDesc.textContent = '';
      invitesList.append(h('div', 'admin-empty', selectedGroupId && loading ? '正在加载邀请记录…' : '请选择上方分组以查看邀请记录。'));
      return;
    }
    const invitations = Array.isArray(detail.invitations) ? detail.invitations : [];
    const invitationsTotal = detail.invitationsTotal ?? invitations.length;
    invitesDesc.textContent = `「${detail.group.name}」共 ${invitationsTotal} 条已使用的邀请记录（按使用时间倒序分页）。`;
    if (!invitations.length) {
      invitesList.append(h('div', 'admin-empty', '没有更多邀请记录。'), buildPager(invitationsOffset, invitationsTotal, 0, (next) => { invitationsOffset = next; loadData(); }));
      return;
    }
    invitations.forEach((invitation) => {
      const item = h('article', 'admin-item');
      const meta = h('dl', 'admin-meta admin-invite-meta');
      meta.append(
        metaField('邀请人', invitation.inviterName || '—'),
        metaField('被邀请人', invitation.inviteeName || '—'),
        metaField('使用时间', formatTime(invitation.usedAt)),
      );
      item.append(meta);
      invitesList.append(item);
    });
    invitesList.append(buildPager(invitationsOffset, invitationsTotal, invitations.length, (next) => { invitationsOffset = next; loadData(); }));
  }

  async function openArchive(type, cursor = '', cursorStack = []) {
    if (!selectedGroupId || typeof session?.listAdminArchive !== 'function') return;
    const seq = ++archiveSeq;
    archiveState = { type, items: [], total: 0, nextCursor: null, cursor, cursorStack, loading: true, error: '' };
    renderArchivePanel();
    try {
      const page = await session.listAdminArchive(selectedGroupId, { type, cursor, limit: 50 });
      if (seq !== archiveSeq || !archiveState) return;
      archiveState = {
        type,
        items: Array.isArray(page.items) ? page.items : [],
        total: Number(page.total ?? 0),
        nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : null,
        cursor,
        cursorStack,
        loading: false,
        error: '',
      };
    } catch (error) {
      if (seq !== archiveSeq || !archiveState) return;
      archiveState.loading = false;
      archiveState.error = error.message || '加载历史归档失败';
    }
    renderArchivePanel();
  }

  function closeArchive() {
    archiveSeq += 1;
    archiveState = null;
    archivePanel.hidden = true;
    archiveList.replaceChildren();
  }

  function renderArchivePanel() {
    if (!archiveState) { archivePanel.hidden = true; return; }
    archivePanel.hidden = false;
    archiveList.replaceChildren();
    archiveTitle.textContent = archiveState.type === 'cards' ? '已归档贺卡（更早的历史）' : '已归档审计记录';
    archiveDesc.textContent = archiveState.loading ? '正在加载历史归档…'
      : archiveState.error || `本组共 ${archiveState.total} 条归档记录，当前显示第 ${archiveState.items.length ? archiveState.cursorStack.length * 50 + 1 : 0}–${archiveState.cursorStack.length * 50 + archiveState.items.length} 条（每页 50 条，游标分页）。`;
    for (const entry of archiveState.items) {
      const item = h('article', 'admin-item');
      const meta = h('dl', 'admin-meta');
      if (archiveState.type === 'cards') {
        item.append(h('h3', 'admin-item-title', entry.subject || '（无主题）'), meta);
        meta.append(
          metaField('收信人', entry.recipient || '—'),
          metaField('署名快照', entry.authorAccount?.name || entry.authorName || '匿名/未知'),
          metaField('贺卡 ID', String(entry.id)),
          metaField('投递时间', formatTime(entry.createdAt)),
          ...(entry.deletedAt ? [metaField('撤下时间', formatTime(entry.deletedAt))] : []),
          ...(entry.createdIp ? [metaField('来源 IP', entry.createdIp)] : []),
        );
      } else {
        item.append(h('h3', 'admin-item-title', AUDIT_EVENT_LABELS[entry.event] || entry.event || '其他操作'), meta);
        meta.append(
          metaField('操作者', accountLabel(entry.actorName, entry.actorUserId)),
          ...(entry.targetUserId || entry.targetUserName ? [metaField('目标账号', accountLabel(entry.targetUserName, entry.targetUserId))] : []),
          metaField('时间', formatTime(entry.at)),
          ...(entry.ip ? [metaField('来源 IP', entry.ip)] : []),
          ...(entry.sessionHash ? [metaField('会话指纹', shortHash(entry.sessionHash))] : []),
          ...(entry.oldPhoneMasked || entry.newPhoneMasked ? [metaField('手机号变更', `${entry.oldPhoneMasked || '未绑定'} → ${entry.newPhoneMasked || '已解绑'}`)] : []),
        );
      }
      item.append(meta);
      archiveList.append(item);
    }
    if (!archiveState.items.length && !archiveState.loading && !archiveState.error) {
      archiveList.append(h('div', 'admin-empty', archiveState.cursorStack.length ? '本页已无更多归档记录，可点上一页返回。' : '本组暂无更早的历史归档。'));
    }
    const nav = h('div', 'admin-actions');
    const archiveNavButton = (label, onClick, disabled) => {
      const button = h('button', 'admin-btn', label);
      button.type = 'button';
      button.disabled = disabled;
      button.addEventListener('click', onClick);
      return button;
    };
    const prev = archiveNavButton('上一页', () => {
      if (!archiveState || archiveState.loading || !archiveState.cursorStack.length) return;
      const stack = archiveState.cursorStack.slice(0, -1);
      const prevCursor = archiveState.cursorStack[archiveState.cursorStack.length - 1] || '';
      openArchive(archiveState.type, prevCursor, stack);
    }, archiveState.loading || !archiveState.cursorStack.length);
    const next = archiveNavButton('下一页', () => {
      if (!archiveState || archiveState.loading || !archiveState.nextCursor) return;
      openArchive(archiveState.type, archiveState.nextCursor, [...archiveState.cursorStack, archiveState.cursor]);
    }, archiveState.loading || !archiveState.nextCursor);
    nav.append(prev, next);
    archiveList.append(nav);
  }

  function renderAll() {
    renderGroupSummary();
    renderGroupsTab();
    renderMembers();
    renderCards();
    renderUniversalInvites();
    renderInvitations();
    renderAudit();
    renderArchivePanel();
  }

  q('[data-admin-archive-close]').addEventListener('click', () => closeArchive());

  function clearDynamicDom() {
    closeArchive();
    [groupList, membersList, cardsList, universalList, invitesList, auditList, inviteResult].forEach((node) => node.replaceChildren());
    inviteResult.hidden = true;
    groupSelect.replaceChildren();
    universalGroupSelect.replaceChildren();
    universalInvites = [];
    universalGroupId = '';
    [groupSummary, membersDesc, cardsDesc, invitesDesc, auditDesc].forEach((node) => { node.textContent = ''; });
    setStatus(loadStatus);
    clearPanelStatuses();
    createInput.value = '';
  }

  function isAlive(seq) {
    return !destroyed && openState && seq === loadSeq && current?.isAdmin === true;
  }

  async function loadData() {
    if (destroyed || !openState || current?.isAdmin !== true) return;
    const seq = ++loadSeq;
    loading = true;
    syncBusy();
    setStatus(loadStatus, groups.length ? '正在更新分组信息…' : '正在加载分组列表…');
    try {
      const rawGroups = typeof session?.listAdminGroups === 'function' ? await session.listAdminGroups() : null;
      if (!isAlive(seq)) return;
      const activeList = Array.isArray(rawGroups) ? rawGroups : rawGroups?.groups;
      const deletedList = Array.isArray(rawGroups) ? [] : rawGroups?.deletedGroups;
      const seenIds = new Set();
      groups = [...(Array.isArray(activeList) ? activeList : []), ...(Array.isArray(deletedList) ? deletedList : [])]
        .filter((group) => {
          if (!group || typeof group.id !== 'string' || seenIds.has(group.id)) return false;
          seenIds.add(group.id);
          return true;
        });
      const fallbackId = groups.some((group) => group.id === current?.group?.id) ? current.group.id : (groups[0]?.id || '');
      const nextId = groups.some((group) => group.id === selectedGroupId) ? selectedGroupId : fallbackId;
      if (nextId !== selectedGroupId) {
        selectedGroupId = nextId;
        cardsOffset = 0;
        auditOffset = 0;
        invitationsOffset = 0;
        rotatedInvite = null;
      }
      renderGroupOptions();

      if (!selectedGroupId) {
        detail = null;
        loading = false;
        syncBusy();
        setStatus(loadStatus);
        renderAll();
        return;
      }
      detail = null;
      renderAll();
      setStatus(loadStatus, `正在加载「${groupNameOf(selectedGroupId)}」的详情…`);
      const [rawDetail, universalData] = await Promise.all([
        typeof session?.readAdminGroup === 'function'
          ? session.readAdminGroup(selectedGroupId, { cardsOffset, auditOffset, auditEvent: auditEventFilter, invitationsOffset })
          : Promise.resolve(null),
        session.listAdminUniversalInvites(),
      ]);
      if (!isAlive(seq)) return;
      detail = rawDetail && typeof rawDetail === 'object' ? rawDetail : { group: { id: selectedGroupId, name: selectedGroupId }, members: [], cards: [], invitations: [], audit: [] };
      universalInvites = Array.isArray(universalData?.universalInvites) ? universalData.universalInvites : [];
      loading = false;
      syncBusy();
      setStatus(loadStatus);
      renderAll();
    } catch (error) {
      if (!isAlive(seq) || error?.code === 'STALE_REQUEST' || error?.name === 'AbortError') return;
      loading = false;
      syncBusy();
      setStatus(loadStatus, errorText(error, '加载分组数据失败，请稍后重试。'), 'error');
      renderAll();
    }
  }

  function switchGroup(groupId) {
    selectedGroupId = groupId;
    universalGroupId = groupId;
    cardsOffset = 0;
    auditOffset = 0;
    invitationsOffset = 0;
    closeArchive();
    loadSeq += 1;
    rotatedInvite = null;
    detail = null;
    clearPanelStatuses();
    groupSelect.value = groupId;
    bodyEl.scrollTop = 0;
    loadData();
  }

  async function runMutation({ statusEl, pendingText, run, after, onSuccess, successText, refreshSession = true }) {
    if (actionPending || !openState || current?.isAdmin !== true || destroyed) return;
    const token = actionSeq;
    actionPending = true;
    syncBusy();
    setStatus(statusEl, pendingText || '正在处理…');
    try {
      const result = await run();
      if (destroyed || token !== actionSeq || current?.isAdmin !== true) return;
      if (refreshSession) {
        const next = await session.refresh();
        if (next && !destroyed && token === actionSeq && current?.isAdmin === true) {
          current = next;
          try { onSession(next); } catch {}
        }
      } else if (result && result.user && result.group) {
        current = result;
        try { onSession(result); } catch {}
      }
      if (destroyed || token !== actionSeq || current?.isAdmin !== true) return;
      if (after) after(result);
      if (onSuccess) onSuccess(result);
      await loadData();
      if (!destroyed && token === actionSeq && current?.isAdmin === true) setStatus(statusEl, successText || '操作已完成。', 'success');
    } catch (error) {
      if (destroyed || token !== actionSeq) return;
      if (error?.code === 'STALE_REQUEST' || error?.name === 'AbortError') {
        setStatus(statusEl, '会话状态已变化，本次操作结果未确认，请刷新后查看。');
      } else {
        setStatus(statusEl, errorText(error, '操作失败，请稍后重试。'), 'error');
      }
    } finally {
      if (token === actionSeq) {
        actionPending = false;
        syncBusy();
      }
    }
  }

  function setTab(tab, moveFocus = false) {
    if (!TABS.some(([key]) => key === tab)) return;
    closeArchive();
    activeTab = tab;
    overlay.querySelectorAll('[data-admin-tab]').forEach((button) => {
      const selected = button.dataset.adminTab === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected && moveFocus) focusNode(button);
    });
    overlay.querySelectorAll('[data-admin-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.adminPanel !== tab;
    });
  }

  function blockBackground() {
    const parent = overlay.parentElement;
    if (parent) {
      inerted = [...parent.children].filter((node) => node !== overlay).map((node) => ({ node, wasInert: Boolean(node.inert) }));
      inerted.forEach(({ node }) => { node.inert = true; });
    }
    prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }

  function unblockBackground() {
    inerted.forEach(({ node, wasInert }) => { node.inert = wasInert; });
    inerted = [];
    document.body.style.overflow = prevBodyOverflow;
  }

  function openPanel() {
    if (destroyed || openState || !current || current.isAdmin !== true) return;
    openState = true;
    const active = document.activeElement;
    returnFocus = active && active !== document.body && active !== document.documentElement && !overlay.contains(active) ? active : trigger;
    overlay.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    blockBackground();
    try { onOpen(); } catch {}
    focusNode(closeButton);
    loadData();
  }

  function closePanel({ restoreFocus = true } = {}) {
    const wasOpen = openState;
    openState = false;
    overlay.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    loadSeq += 1;
    actionSeq += 1;
    actionPending = false;
    loading = false;
    groups = [];
    detail = null;
    rotatedInvite = null;
    selectedGroupId = '';
    clearDynamicDom();
    syncBusy();
    if (wasOpen) unblockBackground();

    const target = returnFocus;
    returnFocus = null;
    if (restoreFocus && wasOpen) {
      const usable = target && target !== trigger && target.isConnected !== false && !target.disabled
        && !(typeof target.closest === 'function' && target.closest('[hidden], [inert]'));
      focusNode(usable ? target : (trigger.hidden ? null : trigger));
    }
    if (wasOpen) {
      try { onClose(); } catch {}
    }
  }

  function setSession(next) {
    if (destroyed) return;
    if (!next || next.isAdmin !== true || !next.user?.id) {
      current = null;
      trigger.hidden = true;
      selectedGroupId = '';
      closePanel({ restoreFocus: false });
      return;
    }
    const changedUser = !current?.user?.id || current.user.id !== next.user.id;
    current = next;
    trigger.hidden = false;
    if (changedUser) {
      selectedGroupId = '';
      if (openState) closePanel({ restoreFocus: false });
    } else if (openState) {
      renderGroupSummary();
    }
  }

  function focusableInDialog() {
    return [...dialog.querySelectorAll(FOCUSABLE)].filter((node) => !node.closest('[hidden]'));
  }

  function onKeydown(event) {
    if (!openState || destroyed) return;
    if (event.key === 'Escape') {
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      closePanel();
      return;
    }
    if (event.key === 'Tab') {
      const items = focusableInDialog();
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
  }

  function onFocusIn(event) {
    if (!openState || destroyed) return;
    if (event.target && dialog.contains(event.target)) return;
    focusNode(focusableInDialog()[0] || dialog);
  }

  trigger.addEventListener('click', () => openPanel(), { signal });
  closeButton.addEventListener('click', () => closePanel(), { signal });

  let pressedOnOverlay = false;
  overlay.addEventListener('pointerdown', (event) => { pressedOnOverlay = event.target === overlay; }, { signal });
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay && pressedOnOverlay) closePanel();
    pressedOnOverlay = false;
  }, { signal });

  groupSelect.addEventListener('change', () => {
    if (groupSelect.value && groupSelect.value !== selectedGroupId) switchGroup(groupSelect.value);
  }, { signal });

  universalGroupSelect.addEventListener('change', () => {
    universalGroupId = universalGroupSelect.value;
    renderUniversalInvites();
  }, { signal });

  universalForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (actionPending) return;
    const durationMs = Number(universalDurationSelect.value);
    if (!universalGroupId || !UNIVERSAL_DURATIONS_MS.includes(durationMs)) {
      setStatus(universalStatus, '请选择有效分组和固定有效期档位。', 'error');
      return;
    }
    runMutation({
      statusEl: universalStatus,
      pendingText: '正在生成万能邀请码…',
      refreshSession: false,
      run: () => session.createAdminUniversalInvite({ groupId: universalGroupId, durationMs }),
      successText: '万能邀请码已生成，可在下方复制。',
    });
  }, { signal });

  overlay.querySelectorAll('[data-admin-tab]').forEach((button) => {
    button.addEventListener('click', () => setTab(button.dataset.adminTab), { signal });
    button.addEventListener('keydown', (event) => {
      const index = TABS.findIndex(([key]) => key === button.dataset.adminTab);
      let nextIndex = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
      if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
      if (event.key === 'Home') nextIndex = 0;
      if (event.key === 'End') nextIndex = TABS.length - 1;
      if (nextIndex !== null) {
        event.preventDefault();
        setTab(TABS[nextIndex][0], true);
      }
    }, { signal });
  });

  createForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (actionPending) return;
    const name = createInput.value.trim();
    if (!name || name.length > 32) {
      setStatus(createStatus, '分组名称须为 1–32 字。', 'error');
      focusNode(createInput);
      return;
    }
    runMutation({
      statusEl: createStatus,
      pendingText: `正在创建分组「${name}」…`,
      refreshSession: false,
      run: () => session.createGroup(name),
      after: (next) => {
        createInput.value = '';
        if (next?.group?.id) selectedGroupId = next.group.id;
      },
      successText: `分组「${name}」已创建并选中。`,
    });
  }, { signal });

  document.addEventListener('keydown', onKeydown, { capture: true, signal });
  document.addEventListener('focusin', onFocusIn, { signal });

  return {
    setSession,
    close: () => closePanel(),
    destroy() {
      if (destroyed) return;
      closePanel({ restoreFocus: false });
      destroyed = true;
      abort.abort();
      trigger.remove();
      overlay.remove();
    },
    get isOpen() {
      return openState && !destroyed;
    },
  };
}

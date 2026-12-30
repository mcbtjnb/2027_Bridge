import './profile.css';
import { PASSWORD_RULES, PASSWORD_SUGGESTION, passwordIsStrong, formatInviteInput } from './password.js';
import { createSmsCooldown } from './smsVerify.js';

function focus(node) {
  try { node?.focus({ preventScroll: true }); } catch { node?.focus(); }
}

export function createProfileCenter({
  root,
  onLogout,
  onRefreshSession,
  onUpdateProfile,
  onUpdatePassword,
  onSwitchGroup = async () => { throw new Error('分组切换暂不可用'); },
  onJoinGroup = async () => { throw new Error('加入分组暂不可用'); },
  onSetupTotp = async () => { throw new Error('动态验证暂不可用'); },
  onEnableTotp = async () => { throw new Error('动态验证暂不可用'); },
  onDisableTotp = async () => { throw new Error('动态验证暂不可用'); },
  onRotateInvite = async () => { throw new Error('邀请码轮换暂不可用'); },
  onBindPhone = async () => { throw new Error('绑定手机号暂不可用'); },
  onSendSmsWithCaptcha = null,
} = {}) {
  const abort = new AbortController();
  const { signal } = abort;
  const aside = document.createElement('aside');
  aside.className = 'auth-session';
  aside.hidden = true;
  aside.innerHTML = `
    <button class="auth-session-toggle" type="button" aria-expanded="false" aria-controls="auth-profile-menu" aria-label="打开个人中心">
      <span class="auth-session-led" aria-hidden="true"></span>
      <span class="auth-session-copy"><small data-session-group></small><strong data-session-name></strong></span>
      <span class="auth-profile-entry">个人中心</span>
      <span class="auth-session-state" data-session-state>连接中</span>
    </button>
    <section class="auth-session-menu" id="auth-profile-menu" role="dialog" aria-label="个人中心" hidden>
      <header class="auth-profile-heading"><span>个人中心</span><h2 data-session-menu-name></h2><p data-session-menu-group></p></header>
      <div class="auth-profile-tabs" role="tablist" aria-label="账号设置">
        <button type="button" role="tab" id="auth-tab-groups" aria-controls="auth-panel-groups" data-profile-tab="groups">我的分组</button>
        <button type="button" role="tab" id="auth-tab-invite" aria-controls="auth-panel-invite" data-profile-tab="invite">邀请码</button>
        <button type="button" role="tab" id="auth-tab-name" aria-controls="auth-panel-name" data-profile-tab="name">修改用户名</button>
        <button type="button" role="tab" id="auth-tab-password" aria-controls="auth-panel-password" data-profile-tab="password">修改密码</button>
        <button type="button" role="tab" id="auth-tab-totp" aria-controls="auth-panel-totp" data-profile-tab="totp">动态验证</button>
        <button type="button" role="tab" id="auth-tab-phone" aria-controls="auth-panel-phone" data-profile-tab="phone">绑定手机</button>
      </div>
      <div class="auth-profile-panel" role="tabpanel" id="auth-panel-groups" aria-labelledby="auth-tab-groups" data-profile-panel="groups" hidden>
        <form class="auth-profile-form" data-group-switch-form novalidate>
          <label>当前分组<select name="groupId" aria-label="选择要切换的分组"></select></label>
          <button class="auth-profile-action" type="submit">切换分组</button>
          <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
        </form>
        <form class="auth-profile-form" data-group-join-form novalidate>
          <label>新分组邀请码<input name="inviteCode" type="text" required maxlength="14" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX"></label>
          <button class="auth-profile-action" type="submit">加入并进入新分组</button>
          <p class="auth-profile-help">加入时会使用邀请人提供的一次性邀请码，旧分组仍然保留。</p>
          <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
        </form>
      </div>
      <form class="auth-profile-panel auth-profile-form" role="tabpanel" id="auth-panel-invite" aria-labelledby="auth-tab-invite" data-profile-panel="invite" data-invite-form novalidate>
        <span class="auth-profile-label">你的邀请码</span>
        <code class="auth-invite-code" data-invite-code tabindex="0"></code>
        <p class="auth-invitation-note" data-invite-expiry></p>
        <p class="auth-invitation-note">可邀请一位新成员加入你所在的分组，使用后自动更换。</p>
        <button class="auth-profile-action" type="button" data-copy-invite>复制邀请码</button>
        <label>当前密码<input name="currentPassword" type="password" required minlength="6" maxlength="64" autocomplete="current-password"></label>
        <button class="auth-profile-action" type="submit">主动轮换邀请码</button>
        <p class="auth-profile-help">轮换后，旧邀请码立即失效。</p>
        <p class="auth-profile-status" data-invite-status aria-live="polite"></p>
      </form>
      <form class="auth-profile-panel auth-profile-form" role="tabpanel" id="auth-panel-name" aria-labelledby="auth-tab-name" data-profile-panel="name" novalidate hidden>
        <div data-name-edit>
          <label>新用户名<input name="displayName" type="text" required maxlength="20" autocomplete="username"></label>
          <p class="auth-profile-help">1–20 字；用户名在全站唯一。</p>
          <button class="auth-profile-action" type="submit">修改用户名</button>
        </div>
        <div class="auth-name-confirm" data-name-confirm hidden>
          <p class="auth-profile-label">确认修改用户名吗？</p>
          <strong data-name-confirm-value></strong>
          <p class="auth-profile-help">修改后，请使用新用户名登录。</p>
          <div class="auth-name-confirm-actions"><button type="button" data-name-cancel>取消</button><button class="auth-profile-action" type="button" data-name-confirm-submit>确认修改</button></div>
        </div>
        <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
      </form>
      <form class="auth-profile-panel auth-profile-form" role="tabpanel" id="auth-panel-password" aria-labelledby="auth-tab-password" data-profile-panel="password" novalidate hidden>
        <label>原密码<input name="currentPassword" type="password" required minlength="6" maxlength="64" autocomplete="current-password"></label>
        <label>新密码<input name="newPassword" type="password" required minlength="8" maxlength="64" autocomplete="new-password"></label>
        <div class="auth-profile-rules" aria-label="新密码要求">${PASSWORD_RULES.map((rule) => `<span data-profile-rule="${rule.id}">${rule.label}</span>`).join('')}<span class="auth-profile-suggestion">${PASSWORD_SUGGESTION}</span></div>
        <label>确认新密码<input name="confirmPassword" type="password" required minlength="8" maxlength="64" autocomplete="new-password"></label>
        <button class="auth-profile-action" type="submit">保存新密码</button>
        <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
      </form>
      <div class="auth-profile-panel" role="tabpanel" id="auth-panel-totp" aria-labelledby="auth-tab-totp" data-profile-panel="totp" hidden>
        <form class="auth-profile-form" data-totp-start-form novalidate>
          <p>使用 Microsoft Authenticator 等支持 TOTP 的应用，在密码之外增加一层登录验证。</p>
          <label>当前密码<input name="currentPassword" type="password" required minlength="6" maxlength="64" autocomplete="current-password"></label>
          <button class="auth-profile-action" type="submit">设置 Authenticator</button>
          <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
        </form>
        <form class="auth-profile-form" data-totp-enable-form novalidate hidden>
          <p>用 Authenticator 扫码，或选择手动输入账号密钥。</p>
          <img class="auth-totp-qr" data-totp-qr width="220" height="220" alt="Authenticator 设置二维码">
          <code class="auth-totp-secret" data-totp-secret></code>
          <label>输入 6 位动态码<input name="code" type="text" required maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="000000"></label>
          <button class="auth-profile-action" type="submit">启用动态验证</button>
          <button type="button" data-totp-setup-cancel>取消设置</button>
          <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
        </form>
        <form class="auth-profile-form" data-totp-disable-form novalidate hidden>
          <p>动态验证已启用。停用需要同时验证密码和动态码，也可以使用一次性恢复码。</p>
          <label>当前密码<input name="currentPassword" type="password" required minlength="6" maxlength="64" autocomplete="current-password"></label>
          <label>动态码或恢复码<input name="code" type="text" required maxlength="25" autocomplete="one-time-code" placeholder="6 位动态码或恢复码"></label>
          <button class="auth-profile-action" type="submit">停用动态验证</button>
          <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
        </form>
        <div data-totp-recovery hidden>
          <p><strong>请立即保存这些一次性恢复码。</strong>每个恢复码只能使用一次，离开此页后不再显示。</p>
          <pre class="auth-recovery-codes" data-totp-recovery-codes></pre>
          <button class="auth-profile-action" type="button" data-totp-recovery-done>我已保存恢复码</button>
        </div>
      </div>
      <form class="auth-profile-panel auth-profile-form" role="tabpanel" id="auth-panel-phone" aria-labelledby="auth-tab-phone" data-profile-panel="phone" data-phone-form novalidate hidden>
        <p class="auth-profile-help" data-phone-current>尚未绑定手机号。</p>
        <div data-old-phone-fields hidden>
          <p class="auth-profile-help">换绑前请先验证原绑定手机号：</p>
          <button type="button" class="auth-profile-action" data-old-phone-send>获取原手机号验证码</button>
          <label>原手机号验证码<input name="oldSmsCode" type="text" maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位数字验证码"></label>
        </div>
        <label>新手机号<input name="phone" type="tel" required maxlength="11" inputmode="numeric" autocomplete="tel" placeholder="11 位大陆手机号"></label>
        <button type="button" class="auth-profile-action" data-phone-send>获取新手机号验证码</button>
        <label>新手机号验证码<input name="smsCode" type="text" required maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位数字验证码"></label>
        <label>当前密码<input name="currentPassword" type="password" required minlength="6" maxlength="64" autocomplete="current-password"></label>
        <label data-phone-totp-field hidden>动态码或恢复码<input name="totpCode" type="text" maxlength="25" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="6 位动态码或恢复码"></label>
        <button class="auth-profile-action" type="submit">验证并绑定 / 更换手机号</button>
        <p class="auth-profile-help">绑定或换绑需验证当前密码；换绑还需验证原手机号，启用动态验证后还需动态码。成功后其他登录会话会被退出。原手机号已丢失无法收码时，请联系管理员解绑。</p>
        <p class="auth-profile-status" data-form-status role="alert" aria-live="polite"></p>
      </form>
      <div class="auth-session-menu-actions"><button type="button" data-session-cancel>返回</button><button type="button" data-session-logout>退出登录</button></div>
    </section>`;
  root.append(aside);

  const toggle = aside.querySelector('.auth-session-toggle');
  const menu = aside.querySelector('.auth-session-menu');
  const code = aside.querySelector('[data-invite-code]');
  const inviteForm = aside.querySelector('[data-invite-form]');
  const inviteExpiry = aside.querySelector('[data-invite-expiry]');
  const copyButton = aside.querySelector('[data-copy-invite]');
  const inviteStatus = aside.querySelector('[data-invite-status]');
  const logoutButton = aside.querySelector('[data-session-logout]');
  const nameForm = aside.querySelector('[data-profile-panel="name"]');
  const nameEdit = aside.querySelector('[data-name-edit]');
  const nameConfirmation = aside.querySelector('[data-name-confirm]');
  const nameConfirmButton = aside.querySelector('[data-name-confirm-submit]');
  const passwordForm = aside.querySelector('[data-profile-panel="password"]');
  const phoneForm = aside.querySelector('[data-phone-form]');
  const phoneSendButton = phoneForm.querySelector('[data-phone-send]');
  const oldPhoneSendButton = phoneForm.querySelector('[data-old-phone-send]');
  const oldPhoneFields = phoneForm.querySelector('[data-old-phone-fields]');
  const phoneTotpField = phoneForm.querySelector('[data-phone-totp-field]');
  const phoneCooldown = createSmsCooldown(phoneSendButton, '获取新手机号验证码');
  const oldPhoneCooldown = createSmsCooldown(oldPhoneSendButton, '获取原手机号验证码');
  let bindChallengeId = null;
  let oldChallengeId = null;
  signal.addEventListener('abort', () => { phoneCooldown.stop(); oldPhoneCooldown.stop(); }, { once: true });
  const groupSwitchForm = aside.querySelector('[data-group-switch-form]');
  const groupJoinForm = aside.querySelector('[data-group-join-form]');
  let groupSignature = '';
  const totpStartForm = aside.querySelector('[data-totp-start-form]');
  const totpEnableForm = aside.querySelector('[data-totp-enable-form]');
  const totpDisableForm = aside.querySelector('[data-totp-disable-form]');
  const totpRecoveryBox = aside.querySelector('[data-totp-recovery]');
  let totpPending = null;
  let totpRecovery = [];
  let current = null;
  let activeTab = 'invite';
  let refreshSequence = 0;
  let uiSequence = 0;
  let copyTimer = null;

  function setStatus(form, text = '', type = 'error') {
    const status = form.querySelector('[data-form-status], [data-invite-status]');
    if (!status) return;
    status.textContent = text;
    status.dataset.kind = type;
  }

  function inviteExpiryText(value) {
    if (!value) return '有效期：直至使用或主动轮换。';
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? `有效期至：${new Date(time).toLocaleString('zh-CN')}。` : '有效期：暂未提供。';
  }

  function renderGroups() {
    const groups = current?.groups || (current ? [current.group] : []);
    const signature = JSON.stringify(groups);
    if (signature !== groupSignature) {
      groupSignature = signature;
      groupSwitchForm.elements.groupId.replaceChildren(...groups.map((group) => {
        const option = document.createElement('option');
        option.value = group.id;
        option.textContent = group.name;
        return option;
      }));
    }
    groupSwitchForm.elements.groupId.value = current?.group.id || '';
  }

  function renderTotp() {
    const enabled = Boolean(current?.totpEnabled);
    const recovering = totpRecovery.length > 0;
    if (enabled && !recovering) totpPending = null;
    totpStartForm.hidden = enabled || Boolean(totpPending) || recovering;
    totpEnableForm.hidden = enabled || !totpPending || recovering;
    totpDisableForm.hidden = !enabled || recovering;
    totpRecoveryBox.hidden = !recovering;
  }

  function setSession(next, { preserveRefresh = false } = {}) {
    if (!preserveRefresh) refreshSequence += 1;
    if (!next) {
      clear();
      return;
    }
    const previousCode = current?.inviteCode;
    current = next;
    if (previousCode !== current.inviteCode) {
      clearTimeout(copyTimer);
      copyTimer = null;
      copyButton.textContent = '复制邀请码';
    }
    aside.hidden = false;
    aside.querySelector('[data-session-group]').textContent = current.group.name;
    aside.querySelector('[data-session-name]').textContent = current.user.name;
    aside.querySelector('[data-session-menu-name]').textContent = current.user.name;
    aside.querySelector('[data-session-menu-group]').textContent = `分组 / ${current.group.name}`;
    code.textContent = current.inviteCode || '';
    inviteExpiry.textContent = inviteExpiryText(current.inviteExpiresAt);
    copyButton.disabled = !current.inviteCode;
    if (document.activeElement !== nameForm.elements.displayName) nameForm.elements.displayName.value = current.user.name;
    renderGroups();
    renderTotp();
    phoneForm.querySelector('[data-phone-current]').textContent = current.phoneMasked
      ? `当前已绑定手机号：${current.phoneMasked}`
      : '尚未绑定手机号，绑定后可在忘记密码时通过短信自助找回。';
    oldPhoneFields.hidden = !current.phoneMasked;
    phoneTotpField.hidden = !current.totpEnabled;
  }

  function setConnection(state) {
    aside.dataset.state = state;
    const labels = { online: '已同步', connecting: '连接中', offline: '重连中' };
    aside.querySelector('[data-session-state]').textContent = labels[state] || '连接中';
  }

  function showNameEdit(returnFocus = false) {
    nameConfirmation.hidden = true;
    nameEdit.hidden = false;
    if (returnFocus) focus(nameForm.elements.displayName);
  }

  function setTab(tab, moveFocus = false) {
    refreshSequence += 1;
    activeTab = tab;
    if (tab !== 'name') showNameEdit();
    aside.querySelectorAll('[data-profile-tab]').forEach((button) => {
      const selected = button.dataset.profileTab === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      if (selected && moveFocus) focus(button);
    });
    aside.querySelectorAll('[data-profile-panel]').forEach((panel) => { panel.hidden = panel.dataset.profilePanel !== tab; });
    if (tab === 'invite') refreshInvite();
  }

  function closeMenu(returnFocus = false) {
    const wasOpen = !menu.hidden;
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    refreshSequence += 1;
    showNameEdit();
    if (returnFocus && wasOpen) focus(toggle);
  }

  async function refreshInvite() {
    if (menu.hidden || activeTab !== 'invite') return;
    const sequence = ++refreshSequence;
    const previousCode = current?.inviteCode;
    copyButton.disabled = true;
    inviteStatus.dataset.kind = '';
    inviteStatus.textContent = '正在更新邀请码';
    try {
      const next = await onRefreshSession();
      if (sequence !== refreshSequence) return;
      if (next) setSession(next, { preserveRefresh: true });
      inviteStatus.textContent = previousCode && next?.inviteCode !== previousCode ? '邀请码已更换' : '';
    } catch (error) {
      if (sequence === refreshSequence) {
        inviteStatus.dataset.kind = 'error';
        inviteStatus.textContent = error.message || '邀请码更新失败，请稍后重试';
      }
    } finally {
      if (sequence === refreshSequence) copyButton.disabled = !current?.inviteCode;
    }
  }

  async function runForm(form, action) {
    const sequence = ++uiSequence;
    const controls = [...form.querySelectorAll('input, button')];
    controls.forEach((control) => { control.disabled = true; });
    form.setAttribute('aria-busy', 'true');
    setStatus(form);
    try {
      await action(sequence);
    } catch (error) {
      if (sequence === uiSequence && error.code !== 'STALE_REQUEST') setStatus(form, error.message || '保存失败，请稍后重试。');
    } finally {
      if (sequence === uiSequence) {
        controls.forEach((control) => { control.disabled = false; });
        form.setAttribute('aria-busy', 'false');
      }
    }
  }

  toggle.addEventListener('click', () => {
    if (!menu.hidden) {
      closeMenu();
      return;
    }
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    setTab(activeTab);
    focus(aside.querySelector(`[data-profile-tab="${activeTab}"]`));
  }, { signal });

  aside.querySelector('.auth-profile-tabs').addEventListener('click', (event) => {
    const button = event.target.closest('[data-profile-tab]');
    if (button) setTab(button.dataset.profileTab);
  }, { signal });
  aside.querySelector('.auth-profile-tabs').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const tabs = ['groups', 'invite', 'name', 'password', 'totp', 'phone'];
    const offset = event.key === 'ArrowRight' ? 1 : -1;
    setTab(tabs[(tabs.indexOf(activeTab) + offset + tabs.length) % tabs.length], true);
  }, { signal });

  copyButton.addEventListener('click', async () => {
    if (!current?.inviteCode) return;
    const sequence = ++uiSequence;
    const inviteCode = current.inviteCode;
    try {
      await navigator.clipboard.writeText(inviteCode);
      if (sequence !== uiSequence) return;
      inviteStatus.dataset.kind = 'success';
      inviteStatus.textContent = '邀请码已复制';
      copyButton.textContent = '已复制';
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        if (sequence === uiSequence) copyButton.textContent = '复制邀请码';
      }, 1600);
    } catch {
      if (sequence !== uiSequence) return;
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(code);
      selection.removeAllRanges();
      selection.addRange(range);
      inviteStatus.dataset.kind = 'error';
      inviteStatus.textContent = '请手动复制已选中的邀请码';
      focus(code);
    }
  }, { signal });

  nameForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const displayName = nameForm.elements.displayName.value.trim();
    if (!displayName) {
      setStatus(nameForm, '请填写新用户名。');
      focus(nameForm.elements.displayName);
      return;
    }
    if (displayName === current?.user.name) {
      setStatus(nameForm, '用户名没有变化。');
      return;
    }
    nameConfirmation.querySelector('[data-name-confirm-value]').textContent = displayName;
    nameEdit.hidden = true;
    nameConfirmation.hidden = false;
    setStatus(nameForm);
    focus(nameConfirmButton);
  }, { signal });
  aside.querySelector('[data-name-cancel]').addEventListener('click', () => {
    showNameEdit(true);
    setStatus(nameForm);
  }, { signal });
  nameConfirmButton.addEventListener('click', () => {
    const displayName = nameForm.elements.displayName.value.trim();
    runForm(nameForm, async (sequence) => {
      const next = await onUpdateProfile(displayName);
      if (sequence !== uiSequence) return;
      showNameEdit();
      setSession(next);
      setStatus(nameForm, '用户名已修改。', 'success');
    });
  }, { signal });
  nameForm.addEventListener('input', () => setStatus(nameForm), { signal });

  passwordForm.elements.newPassword.addEventListener('input', () => {
    const value = passwordForm.elements.newPassword.value;
    aside.querySelectorAll('[data-profile-rule]').forEach((node) => {
      const rule = PASSWORD_RULES.find((item) => item.id === node.dataset.profileRule);
      node.dataset.met = String(rule.test(value));
    });
    setStatus(passwordForm);
  }, { signal });
  passwordForm.addEventListener('input', () => setStatus(passwordForm), { signal });
  passwordForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const currentPassword = passwordForm.elements.currentPassword.value;
    const password = passwordForm.elements.newPassword.value;
    const confirmPassword = passwordForm.elements.confirmPassword.value;
    if (!currentPassword || !password || !confirmPassword) {
      setStatus(passwordForm, '请填写原密码、新密码和确认新密码。');
      return;
    }
    if (!passwordIsStrong(password)) {
      setStatus(passwordForm, '新密码须为 8–64 位，并包含大写字母、小写字母和数字。');
      focus(passwordForm.elements.newPassword);
      return;
    }
    if (password !== confirmPassword) {
      setStatus(passwordForm, '两次输入的新密码不一致。');
      focus(passwordForm.elements.confirmPassword);
      return;
    }
    runForm(passwordForm, async (sequence) => {
      const next = await onUpdatePassword({ currentPassword, password, confirmPassword });
      if (sequence !== uiSequence) return;
      setSession(next);
      passwordForm.reset();
      aside.querySelectorAll('[data-profile-rule]').forEach((node) => { node.dataset.met = 'false'; });
      setStatus(passwordForm, '密码已修改，其他设备已退出登录。', 'success');
    });
  }, { signal });

  groupSwitchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const groupId = groupSwitchForm.elements.groupId.value;
    if (!groupId || groupId === current?.group.id) {
      setStatus(groupSwitchForm, groupId ? '当前已经在该分组。' : '请选择分组。');
      return;
    }
    runForm(groupSwitchForm, async (sequence) => {
      const next = await onSwitchGroup(groupId);
      if (sequence !== uiSequence) return;
      setSession(next);
      setStatus(groupSwitchForm, `已进入「${next.group.name}」。`, 'success');
    });
  }, { signal });

  groupJoinForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const inviteCode = groupJoinForm.elements.inviteCode.value;
    if (!inviteCode) {
      setStatus(groupJoinForm, '请输入新分组的邀请码。');
      focus(groupJoinForm.elements.inviteCode);
      return;
    }
    runForm(groupJoinForm, async (sequence) => {
      const next = await onJoinGroup(inviteCode);
      if (sequence !== uiSequence) return;
      groupJoinForm.reset();
      setSession(next);
      setStatus(groupJoinForm, `已加入并进入「${next.group.name}」。`, 'success');
    });
  }, { signal });
  groupJoinForm.elements.inviteCode.addEventListener('input', (event) => {
    event.target.value = formatInviteInput(event.target.value);
    setStatus(groupJoinForm);
  }, { signal });
  groupSwitchForm.addEventListener('change', () => setStatus(groupSwitchForm), { signal });

  phoneSendButton.addEventListener('click', async () => {
    if (!onSendSmsWithCaptcha) {
      setStatus(phoneForm, '短信服务暂未开放。');
      return;
    }
    const phone = phoneForm.elements.phone.value.trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      setStatus(phoneForm, '请输入正确的 11 位大陆手机号。');
      focus(phoneForm.elements.phone);
      return;
    }
    phoneSendButton.disabled = true;
    setStatus(phoneForm);
    try {
      const result = await onSendSmsWithCaptcha({ purpose: 'bind', phone });
      if (!result?.challengeId) throw new Error('发码响应缺少验证凭证，请重新获取。');
      bindChallengeId = result.challengeId;
      phoneCooldown.start(result?.interval || 60);
      setStatus(phoneForm, `验证码已发送至 ${result.maskedPhone || '新手机号'}，5 分钟内有效。`, 'success');
    } catch (error) {
      phoneSendButton.disabled = false;
      phoneCooldown.sync();
      setStatus(phoneForm, error.message || '发送失败，请稍后重试。');
    }
  }, { signal });

  oldPhoneSendButton.addEventListener('click', async () => {
    if (!onSendSmsWithCaptcha) {
      setStatus(phoneForm, '短信服务暂未开放。');
      return;
    }
    oldPhoneSendButton.disabled = true;
    setStatus(phoneForm);
    try {
      const result = await onSendSmsWithCaptcha({ purpose: 'bind_old' });
      if (!result?.challengeId) throw new Error('发码响应缺少验证凭证，请重新获取。');
      oldChallengeId = result.challengeId;
      oldPhoneCooldown.start(result?.interval || 60);
      setStatus(phoneForm, `原手机号验证码已发送至 ${result.maskedPhone || '原绑定手机'}，5 分钟内有效。`, 'success');
    } catch (error) {
      oldPhoneSendButton.disabled = false;
      oldPhoneCooldown.sync();
      setStatus(phoneForm, error.message || '发送失败，请稍后重试。');
    }
  }, { signal });

  phoneForm.elements.phone.addEventListener('input', () => { bindChallengeId = null; }, { signal });

  phoneForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const phone = phoneForm.elements.phone.value.trim();
    const smsCode = phoneForm.elements.smsCode.value.trim();
    const currentPassword = phoneForm.elements.currentPassword.value;
    const oldSmsCode = phoneForm.elements.oldSmsCode.value.trim();
    const totpCode = phoneForm.elements.totpCode.value.trim();
    if (!/^1[3-9]\d{9}$/.test(phone) || !/^\d{6}$/.test(smsCode) || !bindChallengeId) {
      setStatus(phoneForm, '请填写正确的新手机号，并先获取新手机号短信验证码。');
      return;
    }
    if (current?.phoneMasked && (!/^\d{6}$/.test(oldSmsCode) || !oldChallengeId)) {
      setStatus(phoneForm, '换绑前请获取并填写原手机号收到的 6 位验证码。');
      return;
    }
    if (!currentPassword) {
      setStatus(phoneForm, '请输入当前密码以确认本人操作。');
      focus(phoneForm.elements.currentPassword);
      return;
    }
    if (current?.totpEnabled && !totpCode) {
      setStatus(phoneForm, '已启用动态验证，请输入动态码或恢复码。');
      focus(phoneForm.elements.totpCode);
      return;
    }
    runForm(phoneForm, async () => {
      const next = await onBindPhone({
        phone, smsCode, challengeId: bindChallengeId, currentPassword,
        ...(current?.phoneMasked ? { oldSmsCode, oldChallengeId } : {}),
        ...(current?.totpEnabled ? { totpCode } : {}),
      });
      phoneForm.reset();
      bindChallengeId = null;
      oldChallengeId = null;
      phoneCooldown.stop();
      oldPhoneCooldown.stop();
      setSession(next);
      setStatus(phoneForm, '手机号已更新，其他登录会话已退出，短信找回绑定已生效。', 'success');
    }).then(() => { phoneCooldown.sync(); oldPhoneCooldown.sync(); });
  }, { signal });

  totpStartForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const currentPassword = totpStartForm.elements.currentPassword.value;
    if (!currentPassword) {
      setStatus(totpStartForm, '请输入当前密码。');
      focus(totpStartForm.elements.currentPassword);
      return;
    }
    runForm(totpStartForm, async (sequence) => {
      const enrollment = await onSetupTotp(currentPassword);
      const { toDataURL } = await import('qrcode');
      const qr = await toDataURL(enrollment.otpauthUrl, { width: 220, margin: 1 });
      if (sequence !== uiSequence) return;
      totpPending = enrollment;
      totpEnableForm.querySelector('[data-totp-qr]').src = qr;
      totpEnableForm.querySelector('[data-totp-secret]').textContent = enrollment.secret;
      totpStartForm.reset();
      renderTotp();
      focus(totpEnableForm.elements.code);
    });
  }, { signal });

  totpEnableForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const code = totpEnableForm.elements.code.value.trim();
    if (!code) {
      setStatus(totpEnableForm, '请输入 6 位动态码。');
      focus(totpEnableForm.elements.code);
      return;
    }
    runForm(totpEnableForm, async (sequence) => {
      const result = await onEnableTotp(code);
      if (sequence !== uiSequence) return;
      totpPending = null;
      totpRecovery = result.recoveryCodes;
      totpEnableForm.reset();
      totpEnableForm.querySelector('[data-totp-qr]').removeAttribute('src');
      totpEnableForm.querySelector('[data-totp-secret]').textContent = '';
      setSession(result.session);
      totpRecoveryBox.querySelector('[data-totp-recovery-codes]').textContent = result.recoveryCodes.join('\n');
      renderTotp();
      focus(aside.querySelector('[data-totp-recovery-done]'));
    });
  }, { signal });

  totpDisableForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const currentPassword = totpDisableForm.elements.currentPassword.value;
    const code = totpDisableForm.elements.code.value.trim();
    if (!currentPassword || !code) {
      setStatus(totpDisableForm, '请输入当前密码和动态码或恢复码。');
      focus(!currentPassword ? totpDisableForm.elements.currentPassword : totpDisableForm.elements.code);
      return;
    }
    runForm(totpDisableForm, async (sequence) => {
      const next = await onDisableTotp({ currentPassword, code });
      if (sequence !== uiSequence) return;
      totpDisableForm.reset();
      setSession(next);
      setStatus(totpStartForm, '动态验证已停用。', 'success');
      focus(totpStartForm.elements.currentPassword);
    });
  }, { signal });

  aside.querySelector('[data-totp-setup-cancel]').addEventListener('click', () => {
    uiSequence += 1;
    totpPending = null;
    totpEnableForm.reset();
    totpEnableForm.querySelector('[data-totp-qr]').removeAttribute('src');
    totpEnableForm.querySelector('[data-totp-secret]').textContent = '';
    renderTotp();
  }, { signal });

  aside.querySelector('[data-totp-recovery-done]').addEventListener('click', () => {
    totpRecovery = [];
    totpRecoveryBox.querySelector('[data-totp-recovery-codes]').textContent = '';
    renderTotp();
    setStatus(totpDisableForm, '恢复码已保存，请妥善保管。', 'success');
  }, { signal });

  inviteForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const currentPassword = inviteForm.elements.currentPassword.value;
    if (!currentPassword) {
      inviteStatus.dataset.kind = 'error';
      inviteStatus.textContent = '请输入当前密码以轮换邀请码。';
      focus(inviteForm.elements.currentPassword);
      return;
    }
    runForm(inviteForm, async (sequence) => {
      const next = await onRotateInvite(currentPassword);
      if (sequence !== uiSequence) return;
      setSession(next);
      inviteForm.reset();
      inviteStatus.dataset.kind = 'success';
      inviteStatus.textContent = '邀请码已轮换，旧邀请码已失效。';
    });
  }, { signal });
  inviteForm.addEventListener('input', () => {
    inviteStatus.dataset.kind = '';
    inviteStatus.textContent = '';
  }, { signal });

  aside.querySelector('[data-session-cancel]').addEventListener('click', () => closeMenu(true), { signal });
  logoutButton.addEventListener('click', async () => {
    const sequence = ++uiSequence;
    logoutButton.disabled = true;
    logoutButton.textContent = '正在退出…';
    try {
      const loggedOut = await onLogout();
      if (sequence === uiSequence && loggedOut !== false) closeMenu();
    } finally {
      if (sequence === uiSequence) {
        logoutButton.disabled = false;
        logoutButton.textContent = '退出登录';
      }
    }
  }, { signal });

  document.addEventListener('pointerdown', (event) => {
    if (!aside.hidden && !aside.contains(event.target)) closeMenu();
  }, { signal });
  document.addEventListener('keydown', (event) => {
    if (!menu.hidden && event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
    }
  }, { signal });

  function clear() {
    refreshSequence += 1;
    uiSequence += 1;
    clearTimeout(copyTimer);
    copyTimer = null;
    current = null;
    closeMenu();
    aside.hidden = true;
    aside.querySelectorAll('[data-session-group], [data-session-name], [data-session-menu-name], [data-session-menu-group]').forEach((node) => { node.textContent = ''; });
    phoneCooldown.stop();
    [nameForm, passwordForm, phoneForm, inviteForm, groupSwitchForm, groupJoinForm, totpStartForm, totpEnableForm, totpDisableForm].forEach((form) => {
      form.reset();
      form.setAttribute('aria-busy', 'false');
      form.querySelectorAll('input, button').forEach((control) => { control.disabled = false; });
      setStatus(form);
    });
    nameConfirmation.querySelector('[data-name-confirm-value]').textContent = '';
    aside.querySelectorAll('[data-profile-rule]').forEach((node) => { node.dataset.met = 'false'; });
    groupSignature = '';
    renderGroups();
    totpPending = null;
    totpRecovery = [];
    totpEnableForm.querySelector('[data-totp-qr]').removeAttribute('src');
    totpEnableForm.querySelector('[data-totp-secret]').textContent = '';
    totpRecoveryBox.querySelector('[data-totp-recovery-codes]').textContent = '';
    renderTotp();
    code.textContent = '';
    inviteExpiry.textContent = '';
    inviteStatus.textContent = '';
    inviteStatus.dataset.kind = '';
    copyButton.textContent = '复制邀请码';
    copyButton.disabled = true;
    logoutButton.textContent = '退出登录';
    logoutButton.disabled = false;
  }

  return {
    setSession,
    setConnection,
    clear,
    hide: clear,
    destroy() {
      clear();
      abort.abort();
      aside.remove();
    },
  };
}

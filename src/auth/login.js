import './login.css';
import { createProfileCenter } from './profile.js';
import { PASSWORD_RULES, PASSWORD_SUGGESTION, passwordIsStrong, formatInviteInput } from './password.js';
import { createSmsFlow, createSmsCooldown } from './smsVerify.js';
import { assetUrl } from '../config.js';

const EYE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/></svg>';
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const DESCRIPTIONS = {
  displayName: '用于登录',
  password: '使用已登记的密码',
  inviteCode: '邀请码只能使用一次，注册后加入邀请人所在分组',
  phone: '手机号加密保存，用于找回密码，一个手机号限绑一个账号',
  smsCode: '6 位数字验证码，5 分钟内有效，重发后旧码失效',
  phoneSuffix: '核对绑定手机号后四位，页面不会显示手机号任何一位',
  newPassword: '8–64 位，同时包含大写字母、小写字母和数字',
  confirmPassword: '再次输入设置的密码',
  totpCode: '输入 Authenticator 中的 6 位动态码，或一次性恢复码',
  loginGroupId: '选择本次登录要进入的分组',
};
const DEFAULT_DESCRIPTIONS = {
  login: DESCRIPTIONS.displayName,
  register: DESCRIPTIONS.inviteCode,
  recovery: '自助找回仅限已绑定手机号的账号，优先推荐联系上方 QQ 管理员免费处理',
};

function focus(node) {
  try { node?.focus({ preventScroll: true }); } catch { node?.focus(); }
}

function passwordField(name, label, autocomplete, reveal = false) {
  const placeholder = { password: '输入密码', newPassword: '设置密码', confirmPassword: '再次输入密码' }[name];
  return `<label class="auth-field">
    <span class="auth-row-frame" aria-hidden="true"></span>
    <span class="auth-field-label">${label}</span>
    <span class="auth-control">
      <input name="${name}" type="password" required minlength="6" maxlength="64" autocomplete="${autocomplete}" placeholder="${placeholder}" aria-describedby="auth-${name}-description">
      ${reveal ? `<button class="auth-reveal" type="button" aria-label="显示密码" aria-pressed="false">${EYE_ICON}</button>` : ''}
    </span>
  </label>`;
}

export function createAuthUI({
  root,
  onLogin,
  onRegister,
  onGetAuthConfig,
  onSendSms,
  onResetPassword,
  onBindPhone,
  onLogout,
  onRefreshSession,
  onUpdateProfile,
  onUpdatePassword,
  onSwitchGroup,
  onJoinGroup,
  onSetupTotp,
  onEnableTotp,
  onDisableTotp,
  onRotateInvite,
  onEntered = () => {},
} = {}) {
  const abort = new AbortController();
  const { signal } = abort;
  const gate = document.createElement('div');
  gate.className = 'auth-gate is-restoring';
  gate.innerHTML = `
    <section class="auth-panel" role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <div class="auth-facets" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="auth-geometry" aria-hidden="true">
        <svg viewBox="0 0 640 700" fill="none">
          <g class="auth-shape-a"><path d="M320 62 592 574 48 574Z"/><path d="M320 150 526 526 114 526Z"/></g>
          <g class="auth-shape-b"><path d="M132 222h376L320 548Z"/><path d="m48 574 272-246 272 246"/></g>
          <g class="auth-shape-c"><path d="M320 266 438 472 202 472Z"/><path d="m206 86 114 198 114-198"/><path d="M92 610h456"/></g>
        </svg>
      </div>
      <header class="auth-topline"><span>2027</span><h1 id="auth-title">新年邮局</h1></header>
      <div class="auth-layout">
        <section class="auth-access">
          <form class="auth-form auth-login-form" novalidate>
            <h2 class="auth-mode-title">登录</h2>
            <label class="auth-field">
              <span class="auth-row-frame" aria-hidden="true"></span>
              <span class="auth-field-label">用户名</span>
              <span class="auth-control"><input name="displayName" type="text" required maxlength="20" autocomplete="username" placeholder="输入用户名" aria-describedby="auth-displayName-description"></span>
            </label>
            ${passwordField('password', '密码', 'current-password', true)}
            <label class="auth-field" data-login-group-field hidden>
              <span class="auth-row-frame" aria-hidden="true"></span>
              <span class="auth-field-label">进入分组</span>
              <span class="auth-control"><select name="loginGroupId" aria-label="选择要进入的分组"></select></span>
            </label>
            <label class="auth-field" data-mfa-field hidden>
              <span class="auth-row-frame" aria-hidden="true"></span>
              <span class="auth-field-label">动态码</span>
              <span class="auth-control"><input name="totpCode" type="text" maxlength="25" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="6 位动态码或恢复码" aria-describedby="auth-totpCode-description"></span>
            </label>
            <button class="auth-mode-switch" type="button" data-mfa-cancel hidden>返回密码登录</button>
            <div class="auth-description-wrap"><p class="auth-description" id="auth-displayName-description" data-description>${DESCRIPTIONS.displayName}</p><p class="auth-message" role="alert" aria-live="polite" hidden></p></div>
            <div class="auth-actions"><button class="auth-submit" type="submit" disabled><span class="auth-submit-copy"><strong data-submit-label>进入</strong></span><span class="auth-loading-ring" aria-hidden="true"></span></button></div>
            <div class="auth-secondary-links"><button class="auth-mode-switch" type="button" data-show-register>新用户？（使用邀请码注册）</button><button class="auth-mode-switch" type="button" data-show-recovery>忘记密码或用户名</button></div>
          </form>
          <form class="auth-form auth-register-form" novalidate hidden>
            <h2 class="auth-mode-title">注册</h2>
            <label class="auth-field">
              <span class="auth-row-frame" aria-hidden="true"></span>
              <span class="auth-field-label">邀请码</span>
              <span class="auth-control"><input name="inviteCode" type="text" required maxlength="14" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX-XXXX" aria-describedby="auth-inviteCode-description"></span>
            </label>
            <label class="auth-field">
              <span class="auth-row-frame" aria-hidden="true"></span>
              <span class="auth-field-label">用户名</span>
              <span class="auth-control"><input name="displayName" type="text" required maxlength="20" autocomplete="username" placeholder="设置用户名" aria-describedby="auth-displayName-description"></span>
            </label>
            <label class="auth-field">
              <span class="auth-row-frame" aria-hidden="true"></span>
              <span class="auth-field-label">手机号</span>
              <span class="auth-control"><input name="phone" type="tel" required maxlength="11" inputmode="numeric" autocomplete="tel" placeholder="11 位大陆手机号"></span>
            </label>
            <div class="auth-field auth-field-sms">
              <span class="auth-row-frame" aria-hidden="true"></span>
              <span class="auth-field-label">短信验证码</span>
              <span class="auth-control auth-sms-control">
                <input name="smsCode" type="text" required maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位数字">
                <button class="auth-sms-button" type="button" data-reg-sms-send>获取验证码</button>
              </span>
            </div>
            ${passwordField('newPassword', '设置密码', 'new-password', true)}
            ${passwordField('confirmPassword', '确认密码', 'new-password')}
            <div class="auth-password-rules" aria-label="密码要求">${PASSWORD_RULES.map((rule) => `<span data-password-rule="${rule.id}">${rule.label}</span>`).join('')}<span class="auth-password-suggestion">${PASSWORD_SUGGESTION}</span></div>
            <div class="auth-description-wrap"><p class="auth-description" id="auth-inviteCode-description" data-description>${DESCRIPTIONS.inviteCode}</p><p class="auth-message" role="alert" aria-live="polite" hidden></p></div>
            <div class="auth-actions"><button class="auth-submit" type="submit" disabled><span class="auth-submit-copy"><strong data-submit-label>注册</strong></span><span class="auth-loading-ring" aria-hidden="true"></span></button></div>
            <button class="auth-mode-switch" type="button" data-show-login>已有用户名？返回登录</button>
          </form>
          <form class="auth-form auth-recovery-form" novalidate hidden>
            <h2 class="auth-mode-title">找回登录信息</h2>
            <p class="auth-recovery-priority">优先推荐 · 联系管理员找回（免费）</p>
            <p class="auth-recovery-contact">请和网站管理员联系，QQ号：3550558896</p>
            <img class="auth-recovery-image" src="${assetUrl('qq-contact.jpg')}" width="720" height="1306" loading="lazy" alt="网站管理员 QQ 3550558896 的二维码">
            <button class="auth-mode-switch" type="button" data-toggle-sms-recovery>不用 QQ？试试手机号短信自助找回（消耗短信）</button>
            <div class="auth-sms-recovery" data-sms-recovery-panel hidden>
              <p class="auth-suffix-prompt">请填写手机号后四位：</p>
              <label class="auth-field">
                <span class="auth-row-frame" aria-hidden="true"></span>
                <span class="auth-field-label">手机后四位</span>
                <span class="auth-control"><input name="phoneSuffix" type="tel" required maxlength="4" inputmode="numeric" autocomplete="off" placeholder="4 位数字"></span>
              </label>
              <label class="auth-field">
                <span class="auth-row-frame" aria-hidden="true"></span>
                <span class="auth-field-label">用户名</span>
                <span class="auth-control"><input name="displayName" type="text" required maxlength="20" autocomplete="username" placeholder="需要找回的用户名"></span>
              </label>
              <div class="auth-field auth-field-sms">
                <span class="auth-row-frame" aria-hidden="true"></span>
                <span class="auth-field-label">短信验证码</span>
                <span class="auth-control auth-sms-control">
                  <input name="smsCode" type="text" required maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="6 位数字">
                  <button class="auth-sms-button" type="button" data-reset-sms-send>获取验证码</button>
                </span>
              </div>
              ${passwordField('newPassword', '新密码', 'new-password', true)}
              ${passwordField('confirmPassword', '确认新密码', 'new-password')}
              <div class="auth-password-rules" aria-label="密码要求">${PASSWORD_RULES.map((rule) => `<span data-recovery-rule="${rule.id}">${rule.label}</span>`).join('')}<span class="auth-password-suggestion">${PASSWORD_SUGGESTION}</span></div>
              <div class="auth-description-wrap"><p class="auth-description" data-description>自助找回仅限已绑定手机号的账号，优先推荐联系上方 QQ 管理员免费处理</p><p class="auth-message" role="alert" aria-live="polite" hidden></p></div>
              <div class="auth-actions"><button class="auth-submit" type="submit" data-reset-submit><span class="auth-submit-copy"><strong data-reset-submit-label>验证并重置密码</strong></span></button></div>
            </div>
            <button class="auth-mode-switch" type="button" data-show-login>返回登录</button>
          </form>
          <div class="auth-access-status" aria-live="polite"><p data-auth-status>正在检查登录状态</p></div>
        </section>
      </div>
    </section>`;
  root.append(gate);

  const smsFlow = createSmsFlow({
    getConfig: onGetAuthConfig || (async () => ({ smsEnabled: false })),
    sendSms: onSendSms || (async () => { throw new Error('短信服务暂未开放'); }),
  });
  const profile = createProfileCenter({
    root, onLogout, onRefreshSession, onUpdateProfile, onUpdatePassword, onSwitchGroup, onJoinGroup,
    onSetupTotp, onEnableTotp, onDisableTotp, onRotateInvite, onBindPhone,
    onSendSmsWithCaptcha: (details) => smsFlow.send(details),
  });
  const forms = {
    login: gate.querySelector('.auth-login-form'),
    register: gate.querySelector('.auth-register-form'),
    recovery: gate.querySelector('.auth-recovery-form'),
  };
  const fields = {
    login: Object.fromEntries(['displayName', 'password'].map((name) => [name, forms.login.elements[name]])),
    register: Object.fromEntries(['inviteCode', 'displayName', 'phone', 'smsCode', 'newPassword', 'confirmPassword'].map((name) => [name, forms.register.elements[name]])),
  };
  const regSendButton = forms.register.querySelector('[data-reg-sms-send]');
  const regCooldown = createSmsCooldown(regSendButton, '获取验证码');
  const resetSendButton = forms.recovery.querySelector('[data-reset-sms-send]');
  const resetCooldown = createSmsCooldown(resetSendButton, '获取验证码');
  const smsRecoveryToggle = forms.recovery.querySelector('[data-toggle-sms-recovery]');
  const smsRecoveryPanel = forms.recovery.querySelector('[data-sms-recovery-panel]');
  signal.addEventListener('abort', () => { regCooldown.stop(); resetCooldown.stop(); }, { once: true });
  fields.login.totpCode = forms.login.elements.totpCode;
  fields.login.loginGroupId = forms.login.elements.loginGroupId;
  const loginGroupField = forms.login.querySelector('[data-login-group-field]');
  const mfaField = forms.login.querySelector('[data-mfa-field]');
  const mfaCancelButton = forms.login.querySelector('[data-mfa-cancel]');
  for (const [name, form] of Object.entries(forms)) {
    const descriptionId = `auth-${name}-description`;
    form.querySelector('[data-description]').id = descriptionId;
    form.querySelectorAll('input').forEach((input) => input.setAttribute('aria-describedby', descriptionId));
  }
  const status = gate.querySelector('[data-auth-status]');
  let mode = 'login';
  let open = true;
  let pending = true;
  let pendingMfaToken = null;
  let hideTimer = null;
  let submitSequence = 0;
  let descriptionAnimation = null;
  let regChallengeId = null;
  let resetChallengeId = null;

  function activeForm() { return forms[mode]; }
  function activeSubmit() { return activeForm().querySelector('.auth-submit'); }

  function resetMfaStep() {
    pendingMfaToken = null;
    fields.login.displayName.closest('label').hidden = false;
    fields.login.password.closest('label').hidden = false;
    mfaField.hidden = true;
    loginGroupField.hidden = true;
    mfaCancelButton.hidden = true;
    fields.login.totpCode.value = '';
    fields.login.loginGroupId.replaceChildren();
  }

  function showMfaStep(response) {
    pendingMfaToken = response.preAuthToken;
    fields.login.displayName.closest('label').hidden = true;
    fields.login.password.closest('label').hidden = true;
    mfaField.hidden = !response.mfaRequired;
    mfaCancelButton.hidden = false;
    fields.login.totpCode.value = '';
    const groups = response.groups || [];
    loginGroupField.hidden = groups.length < 2;
    fields.login.loginGroupId.replaceChildren(...groups.map((group) => {
      const option = document.createElement('option');
      option.value = group.id;
      option.textContent = group.name;
      return option;
    }));
    forms.login.querySelector('[data-submit-label]').textContent = '验证并进入';
    setMessage(response.mfaRequired
      ? '密码已验证，请输入 Authenticator 中的动态码或一次性恢复码。'
      : '密码已验证，请选择要进入的分组。', 'success');
    focus(response.mfaRequired ? fields.login.totpCode : fields.login.loginGroupId);
  }

  function setDescription(text) {
    const description = activeForm().querySelector('[data-description]');
    if (description.textContent === text) return;
    description.textContent = text;
    descriptionAnimation?.cancel();
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      descriptionAnimation = description.animate([
        { opacity: 0, transform: 'translateY(4px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }
  }

  function setMessage(text = '', type = 'error') {
    const form = activeForm();
    const message = form.querySelector('.auth-message');
    message.hidden = !text;
    message.textContent = text;
    message.dataset.kind = type;
    form.querySelector('[data-description]').hidden = Boolean(text);
  }

  function updatePasswordRules() {
    const value = fields.register.newPassword.value;
    for (const rule of PASSWORD_RULES) {
      gate.querySelector(`[data-password-rule="${rule.id}"]`).dataset.met = String(rule.test(value));
    }
    if (mode === 'register' && document.activeElement === fields.register.newPassword && value) {
      const missing = PASSWORD_RULES.filter((rule) => !rule.test(value)).map((rule) => rule.label);
      setDescription(missing.length ? `还需：${missing.join('、')}` : '密码符合要求');
    }
  }

  function setPending(value, label = '') {
    pending = value;
    gate.classList.toggle('is-restoring', value);
    activeForm().setAttribute('aria-busy', String(value));
    activeForm().querySelectorAll('input, button, select').forEach((control) => { control.disabled = value; });
    const submitLabel = activeForm().querySelector('[data-submit-label]');
    if (submitLabel) submitLabel.textContent = value
      ? label || (mode === 'login' ? (pendingMfaToken ? '正在验证动态码' : '正在进入') : '正在注册')
      : mode === 'login' ? (pendingMfaToken ? '验证并进入' : '进入') : '注册';
    status.textContent = value ? label || '正在连接邮局服务' : '';
    if (value) setDescription(label || '正在连接邮局服务');
    else setDescription(DESCRIPTIONS[document.activeElement?.name] || DEFAULT_DESCRIPTIONS[mode]);
  }

  function resetReveal(form) {
    form.querySelectorAll('.auth-reveal').forEach((button) => {
      button.closest('.auth-field').querySelector('input').type = 'password';
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', '显示密码');
    });
  }

  function collapseSmsRecovery() {
    smsRecoveryPanel.hidden = true;
    smsRecoveryToggle.textContent = '不用 QQ？试试手机号短信自助找回（消耗短信）';
    forms.recovery.reset();
    resetChallengeId = null;
  }

  function setMode(next, message = '', messageType = 'error') {
    if (next !== 'login') resetMfaStep();
    if (next !== 'recovery') collapseSmsRecovery();
    mode = next;
    gate.dataset.mode = mode;
    Object.entries(forms).forEach(([name, form]) => { form.hidden = name !== mode; });
    setPending(false);
    setMessage(message, messageType);
    updatePasswordRules();
    const firstField = mode === 'login'
      ? (fields.login.displayName.value ? fields.login.password : fields.login.displayName)
      : mode === 'register' ? fields.register.inviteCode : forms.recovery.querySelector('[data-show-login]');
    requestAnimationFrame(() => focus(firstField));
  }

  function showLogin(profileData, message = '', messageType = 'error') {
    submitSequence += 1;
    clearTimeout(hideTimer);
    open = true;
    gate.hidden = false;
    gate.removeAttribute('aria-hidden');
    gate.classList.remove('is-leaving');
    profile.hide();
    resetMfaStep();
    fields.login.displayName.value = profileData?.displayName || '';
    forms.login.reset();
    if (profileData?.displayName) fields.login.displayName.value = profileData.displayName;
    forms.register.reset();
    regCooldown.stop();
    resetCooldown.stop();
    regChallengeId = null;
    resetReveal(forms.login);
    resetReveal(forms.register);
    setMode('login', message, messageType);
  }

  function completeLogin(current) {
    profile.setSession(current);
    setPending(false);
    setMessage();
    if (!open) return;
    open = false;
    gate.classList.add('is-leaving');
    gate.setAttribute('aria-hidden', 'true');
    hideTimer = setTimeout(() => {
      gate.hidden = true;
      gate.setAttribute('aria-hidden', 'false');
      onEntered();
    }, 520);
  }

  mfaCancelButton.addEventListener('click', () => {
    if (pending) return;
    resetMfaStep();
    fields.login.password.value = '';
    setMode('login');
  }, { signal });

  gate.querySelector('[data-show-register]').addEventListener('click', () => {
    if (!pending) setMode('register');
  }, { signal });
  gate.querySelector('[data-show-recovery]').addEventListener('click', () => {
    if (!pending) setMode('recovery');
  }, { signal });
  gate.querySelectorAll('[data-show-login]').forEach((button) => button.addEventListener('click', () => {
    if (!pending) setMode('login');
  }, { signal }));

  smsRecoveryToggle.addEventListener('click', () => {
    if (pending) return;
    smsRecoveryPanel.hidden = !smsRecoveryPanel.hidden;
    smsRecoveryToggle.textContent = smsRecoveryPanel.hidden
      ? '不用 QQ？试试手机号短信自助找回（消耗短信）'
      : '收起手机号自助找回（优先建议联系管理员）';
    if (!smsRecoveryPanel.hidden) focus(smsRecoveryPanel.querySelector('input'));
  }, { signal });

  regSendButton.addEventListener('click', async () => {
    if (pending) return;
    const phone = fields.register.phone.value.trim();
    const inviteCode = fields.register.inviteCode.value.trim();
    if (!inviteCode) {
      setMessage('请先填写有效邀请码，再获取短信验证码。');
      focus(fields.register.inviteCode);
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      setMessage('请输入正确的 11 位大陆手机号。');
      focus(fields.register.phone);
      return;
    }
    regSendButton.disabled = true;
    setMessage();
    try {
      const result = await smsFlow.send({ purpose: 'register', phone, inviteCode });
      if (!result?.challengeId) throw new Error('发码响应缺少验证凭证，请重新获取。');
      regChallengeId = result.challengeId;
      regCooldown.start(result?.interval || 60);
      setMessage(`验证码已发送至 ${result?.maskedPhone || phone}，5 分钟内有效，请注意查收。`, 'success');
    } catch (error) {
      regCooldown.stop();
      regSendButton.disabled = false;
      setMessage(error.message || '短信发送失败，请稍后重试。');
    }
  }, { signal });

  resetSendButton.addEventListener('click', async () => {
    if (pending) return;
    const displayName = forms.recovery.elements.displayName.value.trim();
    const phoneSuffix = forms.recovery.elements.phoneSuffix.value.trim();
    if (!displayName) {
      setMessage('请先输入需要找回密码的用户名。');
      focus(forms.recovery.elements.displayName);
      return;
    }
    if (!/^\d{4}$/.test(phoneSuffix)) {
      setMessage('请先填写手机号后四位（4 位数字），再继续人机验证。');
      focus(forms.recovery.elements.phoneSuffix);
      return;
    }
    resetSendButton.disabled = true;
    setMessage();
    try {
      const result = await smsFlow.send({ purpose: 'reset', displayName, phoneSuffix });
      if (!result?.challengeId) throw new Error('发码响应缺少验证凭证，请重新获取。');
      resetChallengeId = result.challengeId;
      resetCooldown.start(result?.interval || 60);
      setMessage('验证码已发送至该账号绑定的手机号，5 分钟内有效，请注意查收。', 'success');
    } catch (error) {
      resetCooldown.stop();
      resetSendButton.disabled = false;
      setMessage(error.message || '短信发送失败，请稍后重试。');
    }
  }, { signal });

  forms.recovery.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pending || smsRecoveryPanel.hidden) return;
    const displayName = forms.recovery.elements.displayName.value.trim();
    const smsCode = forms.recovery.elements.smsCode.value.trim();
    const password = forms.recovery.elements.newPassword.value;
    const confirmPassword = forms.recovery.elements.confirmPassword.value;
    if (!displayName || !/^\d{6}$/.test(smsCode)) {
      setMessage('请填写用户名和 6 位数字短信验证码。');
      focus(!displayName ? forms.recovery.elements.displayName : forms.recovery.elements.smsCode);
      return;
    }
    if (!resetChallengeId) {
      setMessage('请先点击「获取验证码」完成人机验证并获取短信验证码。');
      focus(resetSendButton);
      return;
    }
    if (!passwordIsStrong(password)) {
      setMessage('新密码须为 8–64 位，并包含大写字母、小写字母和数字。');
      focus(forms.recovery.elements.newPassword);
      return;
    }
    if (password !== confirmPassword) {
      setMessage('两次输入的新密码不一致。');
      focus(forms.recovery.elements.confirmPassword);
      return;
    }
    if (!onResetPassword) {
      setMessage('短信找回服务暂未开放，请联系管理员。');
      return;
    }
    const controls = [...forms.recovery.querySelectorAll('input, button')];
    controls.forEach((node) => { node.disabled = true; });
    forms.recovery.setAttribute('aria-busy', 'true');
    forms.recovery.querySelector('[data-reset-submit-label]').textContent = '正在重置';
    setMessage();
    try {
      await onResetPassword({ displayName, smsCode, password, confirmPassword, challengeId: resetChallengeId });
      resetCooldown.stop();
      showLogin({ displayName }, '密码已重置，请使用新密码登录。若开启过动态口令，登录仍需验证动态码。', 'success');
    } catch (error) {
      controls.forEach((node) => { node.disabled = false; });
      forms.recovery.setAttribute('aria-busy', 'false');
      forms.recovery.querySelector('[data-reset-submit-label]').textContent = '验证并重置密码';
      resetCooldown.sync();
      setMessage(error.message || '重置失败，请稍后重试。');
    }
  }, { signal });

  forms.login.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pending) return;
    const displayName = fields.login.displayName.value.trim();
    const password = fields.login.password.value;
    const code = fields.login.totpCode.value.trim();
    if (pendingMfaToken && !mfaField.hidden && !code) {
      setMessage('请输入动态码或一次性恢复码。');
      focus(fields.login.totpCode);
      return;
    }
    if (!pendingMfaToken && (!displayName || !password)) {
      setMessage('请填写用户名和密码。');
      focus(!displayName ? fields.login.displayName : fields.login.password);
      return;
    }
    const sequence = ++submitSequence;
    setMessage();
    setPending(true, pendingMfaToken ? '正在验证' : '正在进入');
    try {
      const details = pendingMfaToken ? {
        preAuthToken: pendingMfaToken,
        ...(!mfaField.hidden ? { code } : {}),
        ...(!loginGroupField.hidden ? { groupId: fields.login.loginGroupId.value } : {}),
      } : { displayName, password };
      const current = await onLogin(details);
      if (sequence !== submitSequence) return;
      if (current.mfaRequired || current.groupSelectionRequired) {
        setPending(false);
        showMfaStep(current);
      } else {
        pendingMfaToken = null;
        completeLogin(current);
      }
    } catch (error) {
      if (sequence !== submitSequence) return;
      if (error.code === 'MFA_CHALLENGE_INVALID') {
        resetMfaStep();
        fields.login.password.value = '';
        setMode('login', error.message);
        return;
      }
      setPending(false);
      setMessage(error.message || '连接失败，请稍后重试。');
      focus(pendingMfaToken ? (mfaField.hidden ? fields.login.loginGroupId : fields.login.totpCode) : error.status === 403 ? fields.login.password : activeSubmit());
    }
  }, { signal });

  forms.register.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pending) return;
    const inviteCode = fields.register.inviteCode.value;
    const displayName = fields.register.displayName.value.trim();
    const password = fields.register.newPassword.value;
    const confirmPassword = fields.register.confirmPassword.value;
    const phone = fields.register.phone.value.trim();
    const smsCode = fields.register.smsCode.value.trim();
    const invalid = !inviteCode ? fields.register.inviteCode : !displayName ? fields.register.displayName : !phone ? fields.register.phone : !smsCode ? fields.register.smsCode : null;
    if (invalid) {
      setMessage('邀请码、用户名、手机号和短信验证码均须填写。');
      focus(invalid);
      return;
    }
    if (!passwordIsStrong(password)) {
      setMessage('密码须为 8–64 位，并包含大写字母、小写字母和数字。');
      focus(fields.register.newPassword);
      return;
    }
    if (password !== confirmPassword) {
      setMessage('两次输入的密码不一致。');
      focus(fields.register.confirmPassword);
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      setMessage('请输入正确的 11 位大陆手机号。');
      focus(fields.register.phone);
      return;
    }
    if (!/^\d{6}$/.test(smsCode)) {
      setMessage('请输入 6 位数字短信验证码。');
      focus(fields.register.smsCode);
      return;
    }
    if (!regChallengeId) {
      setMessage('请先点击「获取验证码」获取短信验证码。');
      focus(regSendButton);
      return;
    }
    const sequence = ++submitSequence;
    setMessage();
    setPending(true, '正在注册');
    try {
      await onRegister({ inviteCode, displayName, password, confirmPassword, phone, smsCode, challengeId: regChallengeId });
      if (sequence !== submitSequence) return;
      showLogin({ displayName }, '注册成功，请使用用户名和密码登录。', 'success');
    } catch (error) {
      if (sequence !== submitSequence) return;
      setPending(false);
      setMessage(error.message || '注册失败，请稍后重试。');
      const targets = { INVALID_INVITE: 'inviteCode', NAME_TAKEN: 'displayName', PHONE_ALREADY_BOUND: 'phone', SMS_CODE_INVALID: 'smsCode', WEAK_PASSWORD: 'newPassword', PASSWORD_MISMATCH: 'confirmPassword' };
      focus(fields.register[targets[error.code]] || activeSubmit());
    }
  }, { signal });

  gate.addEventListener('focusin', (event) => {
    const text = DESCRIPTIONS[event.target.name];
    if (text) setDescription(text);
    if (event.target === fields.register.newPassword) updatePasswordRules();
  }, { signal });
  gate.addEventListener('input', (event) => {
    setMessage();
    if (event.target === fields.register.inviteCode) event.target.value = formatInviteInput(event.target.value);
    if (event.target === fields.register.phone) regChallengeId = null;
    if (event.target === forms.recovery.elements.phoneSuffix || event.target === forms.recovery.elements.displayName) resetChallengeId = null;
    if (event.target === fields.register.newPassword) updatePasswordRules();
    if (event.target === forms.recovery.elements.newPassword) {
      for (const rule of PASSWORD_RULES) {
        forms.recovery.querySelector(`[data-recovery-rule="${rule.id}"]`).dataset.met = String(rule.test(event.target.value));
      }
    }
  }, { signal });
  gate.addEventListener('click', (event) => {
    const button = event.target.closest('.auth-reveal');
    if (!button) return;
    const input = button.closest('.auth-field').querySelector('input');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(show));
    button.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    focus(input);
  }, { signal });

  document.addEventListener('keydown', (event) => {
    if (!open || event.key !== 'Tab') return;
    const items = [...activeForm().querySelectorAll(FOCUSABLE)].filter((node) => !node.closest('[hidden]'));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || !gate.contains(document.activeElement))) {
      event.preventDefault();
      focus(last);
    } else if (!event.shiftKey && (document.activeElement === last || !gate.contains(document.activeElement))) {
      event.preventDefault();
      focus(first);
    }
  }, { capture: true, signal });

  setPending(true, '正在恢复登录');

  return {
    showLogin,
    completeLogin,
    setSession: (current) => profile.setSession(current),
    setConnection: (state) => profile.setConnection(state),
    setError: (text) => setMessage(text),
    destroy() {
      submitSequence += 1;
      clearTimeout(hideTimer);
      descriptionAnimation?.cancel();
      abort.abort();
      smsFlow.destroy();
      profile.destroy();
      gate.remove();
    },
  };
}

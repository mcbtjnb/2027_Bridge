const CAPTCHA_SCRIPT_URL = 'https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js';
let scriptPromise = null;

function loadCaptchaScript(prefix) {
  if (typeof window !== 'undefined' && window.initAliyunCaptcha) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    window.AliyunCaptchaConfig = { region: 'cn', prefix };
    const script = document.createElement('script');
    script.type = 'text/javascript';
    script.src = CAPTCHA_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('人机验证组件加载失败，请检查网络后刷新重试。'));
    };
    document.head.append(script);
  });
  return scriptPromise;
}

export function createSmsFlow({ getConfig, sendSms } = {}) {
  let config = null;
  let configPromise = null;
  let instance = null;
  let instancePromise = null;
  let instanceCreatedAt = 0;
  let activeCycle = null;
  let starting = false;
  let destroyed = false;

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:999999;';
  host.innerHTML = '<div id="aliyun-captcha-element"></div><button id="aliyun-captcha-trigger" type="button" style="width:0;height:0;padding:0;border:0;opacity:0;" tabindex="-1" aria-hidden="true"></button>';
  document.body.append(host);

  function remountLater() {
    setTimeout(() => { if (!destroyed && !instancePromise) mountInstance(); }, 0);
  }

  function mountInstance() {
    if (destroyed || !config?.captcha?.sceneId) return Promise.reject(new Error('人机验证未就绪'));
    if (instance) {
      try { instance.destroyCaptcha?.(); } catch {}
      instance = null;
    }
    instanceCreatedAt = 0;
    instancePromise = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { settled = true; reject(new Error('人机验证组件初始化超时，请重试。')); }, 15_000);
      const failInit = (error) => { if (settled) return; settled = true; clearTimeout(timer); reject(error); };
      try {
        window.initAliyunCaptcha({
          SceneId: config.captcha.sceneId,
          mode: 'popup',
          element: '#aliyun-captcha-element',
          button: '#aliyun-captcha-trigger',
          language: 'cn',
          slideStyle: { width: 360, height: 40 },
          getInstance: (ins) => {
            if (destroyed || !ins) { failInit(new Error('人机验证组件未正确初始化。')); return; }
            settled = true;
            instance = ins;
            instanceCreatedAt = Date.now();
            clearTimeout(timer);
            resolve(ins);
          },
          success: (captchaVerifyParam) => {
            const cycle = activeCycle;
            if (!cycle) return;
            activeCycle = null;
            instancePromise = null;
            cycle.resolve(captchaVerifyParam);
            remountLater();
          },
          fail: () => {},
          onClose: (reason) => {
            if (reason === 'userDismiss' && activeCycle) {
              const cycle = activeCycle;
              activeCycle = null;
              instancePromise = null;
              cycle.reject(new Error('你已取消人机验证。'));
              remountLater();
            }
          },
          onError: () => {
            failInit(new Error('人机验证服务连接异常，请稍后重试。'));
            if (activeCycle) {
              const cycle = activeCycle;
              activeCycle = null;
              instancePromise = null;
              cycle.reject(new Error('人机验证服务连接异常，请稍后重试。'));
              remountLater();
            }
          },
        });
      } catch {
        failInit(new Error('无法初始化人机验证组件，请刷新页面后重试。'));
      }
    });
    instancePromise.catch(() => {});
    return instancePromise;
  }

  function ensureReady() {
    if (!configPromise) {
      configPromise = getConfig().then((value) => {
        config = value;
        if (!value?.smsEnabled || !value?.captcha?.sceneId || !value?.captcha?.prefix) {
          throw new Error('短信验证暂未开放，请联系管理员 QQ 3550558896。');
        }
        return loadCaptchaScript(value.captcha.prefix).then(() => {
          if (!window.initAliyunCaptcha) throw new Error('人机验证组件未正确加载，请刷新页面重试。');
        });
      }).catch((error) => {
        configPromise = null;
        throw error;
      });
    }
    return configPromise;
  }

  return {
    async send(payload) {
      if (activeCycle || starting) throw new Error('人机验证正在进行中，请稍候。');
      starting = true;
      try {
        await ensureReady();
        if (!instancePromise) mountInstance();
        try {
          await instancePromise;
        } catch (error) {
          instancePromise = null;
          throw error;
        }
        const wait = 2100 - (Date.now() - instanceCreatedAt);
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      } finally {
        starting = false;
      }
      if (destroyed || activeCycle) throw new Error('页面状态已变化或验证已取消，请重试。');
      const captchaVerifyParam = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!activeCycle) return;
          activeCycle = null;
          instancePromise = null;
          remountLater();
          reject(new Error('人机验证超时，请重新点击获取验证码。'));
        }, 90_000);
        activeCycle = {
          resolve: (value) => { clearTimeout(timer); resolve(value); },
          reject: (error) => { clearTimeout(timer); reject(error); },
        };
        try {
          if (typeof instance.startTracelessVerification === 'function') instance.startTracelessVerification();
          else instance.show();
        } catch {
          clearTimeout(timer);
          activeCycle = null;
          reject(new Error('无法唤起人机验证，请刷新页面后重试。'));
        }
      });
      if (destroyed) throw new Error('页面状态已变化，请重试。');
      return sendSms({ ...payload, captchaVerifyParam });
    },
    destroy() {
      destroyed = true;
      if (activeCycle) {
        activeCycle.reject(new Error('操作已取消'));
        activeCycle = null;
      }
      try { instance?.destroyCaptcha?.(); } catch {}
      instance = null;
      instancePromise = null;
      host.remove();
    },
  };
}

export function createSmsCooldown(button, defaultLabel = '获取验证码') {
  let timer = null;
  let until = 0;
  function render() {
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    if (left > 0) {
      button.textContent = `${left}s 后重发`;
      button.disabled = true;
    } else {
      clearInterval(timer);
      timer = null;
      until = 0;
      button.textContent = defaultLabel;
      button.disabled = false;
    }
  }
  return {
    start(seconds = 60) {
      clearInterval(timer);
      until = Date.now() + Math.max(1, Number(seconds) || 60) * 1000;
      render();
      timer = setInterval(render, 500);
    },
    sync() { if (until > Date.now()) render(); },
    stop() {
      clearInterval(timer);
      timer = null;
      until = 0;
      button.textContent = defaultLabel;
    },
  };
}

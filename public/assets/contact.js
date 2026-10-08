'use strict';
(() => {
  const container = document.querySelector('#contact-email');
  if (!container) return;
  const button = document.querySelector('#contact-email-start');
  const captcha = document.querySelector('#contact-email-captcha');
  const status = document.querySelector('#contact-email-status');
  const result = document.querySelector('#contact-email-result');
  let widgetId = null, loading = false, revealing = false, revealed = false, loader = null;
  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve();
    if (loader) return loader;
    loader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      const timer = setTimeout(() => { script.remove(); loader = null; reject(new Error('人間確認の読み込みに時間がかかっています。再試行するか、ほかの窓口をご利用ください。')); }, 15000);
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = () => { clearTimeout(timer); script.remove(); loader = null; reject(new Error('人間確認を読み込めませんでした。再試行するか、ほかの窓口をご利用ください。')); };
      document.head.append(script);
    });
    return loader;
  }
  const retry = message => {
    if (revealed || revealing) return;
    status.textContent = message;
    button.textContent = '人間確認をやり直す';
    button.disabled = false;
  };
  async function reveal(captchaToken) {
    if (revealing || revealed) return;
    revealing = true; button.disabled = true; status.textContent = '確認しています…';
    try {
      const response = await fetch('/contact/email', { method: 'POST', credentials: 'omit', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ captchaToken }), signal: AbortSignal.timeout(15000) });
      const data = await response.json().catch(() => ({ error: 'メールアドレスを表示できません。時間をおいて再試行するか、ほかの窓口をご利用ください。' }));
      if (!response.ok) {
        const wait = response.headers.get('retry-after');
        throw new Error((data.error || 'メールアドレスを表示できませんでした。') + (wait && /^\d+$/.test(wait) ? ` ${wait} 秒後に再試行してください。` : ''));
      }
      if (typeof data.email !== 'string' || /[\r\n]/.test(data.email)) throw new Error('メールアドレスを表示できませんでした。');
      const link = document.createElement('a');
      link.href = `mailto:${encodeURIComponent(data.email).replace(/%40/g, '@')}`;
      link.textContent = data.email;
      result.replaceChildren(link); result.hidden = false;
      revealed = true; button.hidden = true;
      if (widgetId !== null) window.turnstile.remove(widgetId);
      captcha.hidden = true;
      status.textContent = '人間確認が完了しました。メールアドレスを選ぶとメールアプリを開けます。';
    } catch (error) {
      revealing = false;
      retry(['TimeoutError', 'TypeError'].includes(error.name) ? '確認に時間がかかっています。再試行するか、ほかの窓口をご利用ください。' : error.message || '確認できませんでした。もう一度お試しください。');
    } finally { revealing = false; }
  }
  button.addEventListener('click', async () => {
    if (loading || revealing || revealed) return;
    loading = true; button.disabled = true; status.textContent = '人間確認を読み込んでいます…';
    try {
      await loadTurnstile(); captcha.hidden = false;
      if (widgetId === null) widgetId = window.turnstile.render(captcha, {
        sitekey: container.dataset.sitekey, action: 'contact_email', size: 'compact', theme: 'light',
        callback: reveal,
        'error-callback': () => { retry('人間確認を完了できませんでした。やり直すか、ほかの窓口をご利用ください。'); return true; },
        'expired-callback': () => retry('人間確認の期限が切れました。もう一度お試しください。'),
        'timeout-callback': () => retry('人間確認がタイムアウトしました。もう一度お試しください。')
      });
      else window.turnstile.reset(widgetId);
      if (!revealing && !revealed && button.disabled) status.textContent = '人間確認を完了するとメールアドレスを表示します。';
    } catch (error) { retry(error.message || '人間確認を読み込めませんでした。'); }
    finally { loading = false; }
  });
})();

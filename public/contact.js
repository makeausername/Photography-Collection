export function acceptsEnquiries(settings) {
  return !!(settings.email?.trim() || settings.wechat?.trim());
}

export function profileAppLink(href, ua) {
  const url = new URL(href);
  if (!['https://www.xiaohongshu.com', 'https://xiaohongshu.com'].includes(url.origin)) return;
  const id = url.pathname.match(/^\/user\/profile\/([a-f\d]{24})\/?$/i)?.[1];
  if (!id || /MicroMessenger|QQ\/|Weibo|; wv\)|XiaoHongShu/i.test(ua)) return;
  if (/Android/i.test(ua) && /Chrome\//.test(ua) && !/UCBrowser|HeyTapBrowser|MiuiBrowser|HuaweiBrowser/i.test(ua)) {
    return `intent://user/${id}#Intent;scheme=xhsdiscover;package=com.xingin.xhs;S.browser_fallback_url=${encodeURIComponent(href)};end`;
  }
  if (/iPhone|iPad|iPod|Android/i.test(ua)) return 'xhsdiscover://user/' + id;
}

export function bindContacts(toast) {
  const copy = document.querySelector('#copy-email');
  const address = document.querySelector('#licensing-email > span');
  if (copy && address) {
    copy.disabled = false;
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(address.textContent);
        toast('邮箱地址已复制');
      } catch {
        window.getSelection()?.selectAllChildren(address);
        toast('请手动复制邮箱地址');
      }
    });
  }

  const link = document.querySelector('[data-xhs-profile]');
  if (!link) return;
  const app = profileAppLink(link.href, navigator.userAgent);
  if (!app) return;
  let cancel;
  link.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    cancel?.();
    // Chrome handles the fallback inside the intent. Other browsers may stay on this page.
    if (!app.startsWith('intent:')) {
      const timer = setTimeout(() => {
        cancel();
        if (!document.hidden) location.assign(link.href);
      }, 2000);
      cancel = () => {
        clearTimeout(timer);
        document.removeEventListener('visibilitychange', cancel);
        window.removeEventListener('pagehide', cancel);
        cancel = undefined;
      };
      document.addEventListener('visibilitychange', cancel);
      window.addEventListener('pagehide', cancel);
    }
    try {
      location.assign(app);
    } catch {
      cancel?.();
      location.assign(link.href);
    }
  });
}

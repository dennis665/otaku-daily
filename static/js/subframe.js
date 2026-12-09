// 這一頁被首頁用視窗（iframe）打開時（音樂不斷線，見 subpage.js）：
// - 點回首頁的連結 → 請首頁關掉視窗（網址有參數就交給首頁處理），不在視窗裡再開一個首頁
// - 點其他站內連結 → 在視窗裡用 replace 換頁，不多疊瀏覽紀錄（關視窗時才能剛好退回首頁那一筆）
// 不是在視窗裡就什麼都不做。
(() => {
  let parentSub = null;
  try { if (window.parent !== window && window.parent.UkiyoSub) parentSub = window.parent.UkiyoSub; } catch { /* 不同網域 */ }
  if (!parentSub) return;
  document.documentElement.classList.add('in-sub');

  const toParent = (url) => parentSub.home(String(url));
  function home(url) {
    // 行事曆：先退掉月份／當天清單放的瀏覽紀錄（events.js 的 leaveTo 最後會呼叫 toParent）
    const cal = window.AohakoCalendar;
    if (cal && cal.leaveTo) { cal.leaveTo(url); return; }
    // 其他頁面：先退掉開著的視窗放的瀏覽紀錄（backclose.js）
    const back = window.UkiyoBack;
    if (back && back.unwind) back.unwind(() => toParent(url));
    else toParent(url);
  }
  function go(url) {
    const u = new URL(url, location.href);
    if (u.origin !== location.origin) { window.open(u.href, '_blank', 'noopener'); return; }
    if (u.pathname === '/') home(u.href);
    else location.replace(u.href);
  }
  window.UkiyoFrame = { home, go, toParent };

  // 不小心在視窗裡開到首頁（例如表單送出後導向首頁）：交給外面的首頁
  if (location.pathname === '/') { toParent(location.href); return; }

  // 捕捉階段最先處理，loader.js、backclose.js 和頁面自己的連結處理就不會再接手
  window.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    if ((a.getAttribute('href') || '').startsWith('#')) return;   // 頁內錨點
    const u = new URL(a.href, location.href);
    if (u.origin !== location.origin) return;
    if (u.pathname === location.pathname && u.search === location.search && u.hash) return;
    e.preventDefault();
    e.stopPropagation();
    go(u.href);
  }, true);
})();

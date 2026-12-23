// 載入每一頁的主程式；有檔案沒載到時，在頁首說一聲並給重新載入，不留一片空白。
(() => {
  const me = document.currentScript;
  let shown = false;
  function fail(err) {
    console.error(err);
    if (shown) return;
    shown = true;
    const p = document.createElement('p'), b = document.createElement('button');
    p.className = 'load-fail'; p.setAttribute('role', 'alert');
    p.textContent = '有些內容沒有載入，可能是網路中斷。';
    b.type = 'button'; b.className = 'text-action'; b.textContent = '重新載入';
    b.addEventListener('click', () => location.reload());
    p.append(b);
    document.querySelector('.site-nav').after(p);
  }
  // 一次錄音的各站畫面是捲到才載入的，失敗時會走到這裡
  addEventListener('unhandledrejection', (e) => { if (/import|module|fetch|讀不到/i.test(String(e.reason?.message))) fail(e.reason); });
  import(new URL(me.dataset.page, me.src)).catch(fail);
})();

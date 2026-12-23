// 從總圖過來時，頂端導覽列留一條「← 回總圖：哪一題」，按了回到原本那題。
// 來處寫在網址的 ?from=，往一次錄音和機制圖譜的連結會一路帶著它。
const FROM = {
  room: ['誰能唱、誰能換歌', '誰能唱'], time: ['晚多少是怎麼量的', '晚多少'], state: ['出問題時誰會知道', '出問題'], duo: ['兩個人一起唱', '一起唱'],
  phone: ['手機'], s1: ['① 收音'], s2: ['② 傳輸'], robot: ['Robot'], hostb: ['主機接收伴奏', '伴奏'], s3: ['③ 測量'], s4: ['④ 採用'],
  s5: ['⑤ 對齊'], s6: ['⑥ 混音'], aud: ['聽眾'], s7: ['⑦ 錄音'],
};
const asked = new URLSearchParams(location.search).get('from');
export const from = Object.hasOwn(FROM, asked) ? asked : null;
export const withFrom = (href, id = from) => (id ? href.replace(/(\.html)(?=#|$)/, `$1?from=${id}`) : href);

if (from) for (const a of document.querySelectorAll('main a[href]')) if (/^(story|atlas)\.html(#|$)/.test(a.getAttribute('href'))) a.href = withFrom(a.getAttribute('href'));

const nav = document.querySelector('.site-nav');
if (from && nav) {
  const [full, short = full] = FROM[from], a = document.createElement('a');
  a.className = 'back'; a.href = `index.html#${from}`; a.setAttribute('aria-label', `回總圖：${full}`);
  for (const [c, t] of [['is-full', full], ['is-brief', short]]) { const s = document.createElement('span'); s.className = c; s.textContent = '← 回總圖'; const r = document.createElement('i'); r.textContent = `：${t}`; s.append(r); a.append(s); }
  nav.classList.add('has-back');
  nav.querySelector('.brand').after(a);
  for (const x of nav.querySelectorAll('a.page')) if (/^(story|atlas)\.html$/.test(x.getAttribute('href'))) x.href = withFrom(x.getAttribute('href'));
}

// 用同一份資料換時間窗。不能配對的圖形只在自己的座標內切片。
// 到達另一幕、倒捲和直接跳入，都使用同一個末格和當前進度。
import {step, lerp} from './motion.js';

function marks(root) {
  const out = [];
  function walk(g) {
    for (const n of g.children) {
      if (n.localName === 'defs' || n.style.display === 'none' || n.style.opacity === '0') continue;
      if (n.localName === 'g') walk(n);
      else if (n.localName !== 'path' || n.getAttribute('d')) out.push(n);
    }
  }
  walk(root);
  return out;
}
function signature(n) {
  return [n.localName,n.textContent, ...['x','y','x1','y1','x2','y2','cx','cy','r','width','height','d','class','transform'].map(k=>n.getAttribute(k)),n.parentNode.getAttribute('transform')].join('|');
}
const edited = new Set();
export function resetSlices(){
  for(const n of edited){
    n.style.removeProperty('clip-path');
    n.style.removeProperty('visibility');
  }
  edited.clear();
}
function slice(n, amount){
  if(amount>=1)return;
  edited.add(n);
  if(amount<=0){n.style.visibility='hidden';return;}
  // 線沿各自的時間軸收放。文字以完整標籤為單位交接。
  if(n.localName==='text'){
    if(amount<.5)n.style.visibility='hidden';
    return;
  }
  const d=(1-amount)*50;
  const vertical=n.localName==='line' && n.getAttribute('x1')===n.getAttribute('x2');
  n.style.clipPath=vertical ? 'inset('+d+'% -8px) stroke-box' : 'inset(-8px '+d+'%) stroke-box';
}
export function project(previous, current, p) {
  const u=step(p,.27,.73);
  const prior=marks(previous);
  const next=marks(current);
  const same=new Map(prior.map(n=>[signature(n),n]));
  const remaining=new Set(prior);
  const incoming=[];
  let shared=false;
  for(const n of next){
    const old=same.get(signature(n));
    if(old && remaining.has(old)){
      remaining.delete(old);
      slice(old,0);
      continue;
    }
    const dest=n.signal;
    const source=dest?.project && prior.find(a=>remaining.has(a) && a.signal?.source===dest.source &&
      a.getAttribute('class')===n.getAttribute('class') && !a.closest('[transform]') && !n.closest('[transform]'));
    if(source){
      shared=true;
      // Keep the exact endpoint. A fractional sample just below an integer
      // would otherwise select the preceding envelope bin on the first frame.
      if (u===0) {remaining.delete(source); slice(n,0);continue;}
      const from=source.signal;
      remaining.delete(source);
      slice(source,0);
      const values=dest.view.map((v,i)=>lerp(from.view[i],v,u));
      if (u<1) dest.project(values,from,u);
      continue;
    }
    incoming.push(n);
  }
  // 先收起不再比較的資料，再移動共用波形，最後展開新參照。
  // 無共用波形時保留兩段切片接續的時間，避免空景。
  for(const n of incoming) slice(n,step(p, shared ? .65 : .32, .94));
  for(const old of remaining) slice(old,1-step(p, .06, shared ? .35 : .68));
}

// 動作：每個畫面都是進度 p（0–1）的純函數。這裡只有數學，不碰時間、不記狀態。
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
// p 落在 [a, b] 時，對應到 0–1；之前是 0，之後是 1
export const seg = (p, a, b) => clamp((p - a) / (b - a));
// 連續、不突然起停的曲線
export const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOut = (t) => 1 - Math.pow(1 - t, 3);
export const easeIn = (t) => t * t * t;
// 一段 p 範圍的平滑進度
export const step = (p, a, b) => ease(seg(p, a, b));
// 在多個關鍵狀態之間插值：keys = [[p, value], ...]，value 是數字或數字陣列
export function keys(p, frames) {
  if (p <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [p1, v1] = frames[i]; const [p0, v0] = frames[i - 1];
    if (p <= p1) {
      const t = ease((p - p0) / (p1 - p0));
      return Array.isArray(v0) ? v0.map((x, k) => lerp(x, v1[k], t)) : lerp(v0, v1, t);
    }
  }
  return frames[frames.length - 1][1];
}
export const fmt = (n, d = 0) => Number(n).toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d });

// 경기 기록: 이 화면 기기의 브라우저에 저장 (localStorage)
const KEY = 'fingpong-records-v1';
function load() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
}
function save(r) { try { localStorage.setItem(KEY, JSON.stringify(r)); } catch (e) { /* 저장 불가 */ } }
const today = () => new Date().toLocaleDateString('ko-KR');

export const Records = {
  get() {
    const r = load();
    r.wins ||= {};
    return r;
  },
  // key: 'cpu-easy' | 'cpu-normal' | 'cpu-hard' | 'local' | 'online', a/b: 앞/뒤 숫자에 더할 값
  result(key, a, b) {
    const r = this.get();
    const w = (r.wins[key] ||= [0, 0]);
    w[0] += a; w[1] += b;
    save(r);
  },
  // 사람이 친 공: 속도(m/s), 회전(rps)
  hit(speed, rps, mode) {
    const r = this.get();
    const kmh = Math.round(speed * 3.6), rpm = Math.round(rps * 60);
    let best = null;
    if (!r.speed || kmh > r.speed.v) { r.speed = { v: kmh, mode, date: today() }; best = 'speed'; }
    if (!r.spin || rpm > r.spin.v) { r.spin = { v: rpm, mode, date: today() }; best = best || 'spin'; }
    save(r);
    return best;
  },
  rally(hits, mode) {
    const r = this.get();
    if (!r.rally || hits > r.rally.v) { r.rally = { v: hits, mode, date: today() }; save(r); return true; }
    return false;
  },
};

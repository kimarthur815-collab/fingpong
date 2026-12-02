// 화면 기기가 폰인지 (폰 두 대로 할 때: 한 대는 화면, 한 대는 라켓)
export const PHONE_DISPLAY = (() => {
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const small = Math.min(screen.width, screen.height) < 600;
  return !!(coarse && small) || /[?&]phonedisplay\b/.test(location.search);
})();

// 전체화면: 들어오자마자 시도하고, 브라우저가 막으면(터치가 있어야 허용) 아무 데나 터치하는 순간 바로
export function autoFullscreen(orientation) {
  const go = () => {
    const el = document.documentElement;
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    const req = el.requestFullscreen || el.webkitRequestFullscreen;
    if (!req) return; // 아이폰 사파리는 페이지 전체화면을 지원하지 않음
    try {
      const p = req.call(el, { navigationUI: 'hide' });
      if (p && p.then) {
        p.then(() => {
          if (orientation && screen.orientation && screen.orientation.lock) screen.orientation.lock(orientation).catch(() => {});
        }).catch(() => {});
      }
    } catch (e) { /* 터치 전이라 거절됨 */ }
  };
  go();
  window.addEventListener('pointerdown', go, true);
  window.addEventListener('keydown', go, true);
}

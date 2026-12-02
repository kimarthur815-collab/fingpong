// CPU 계산(궤적 역계산)을 화면이 끊기지 않게 별도 스레드에서
// 버전값을 붙여 불러와서 화면 쪽과 같은 버전을 씀
const ready = import('./ai.js' + self.location.search);

self.onmessage = async (e) => {
  const { computeServe, computeReturn } = await ready;
  const { id, kind, args } = e.data;
  let result = null;
  try {
    result = kind === 'serve' ? computeServe(args) : computeReturn(args);
  } catch (err) {
    result = null;
  }
  self.postMessage({ id, result });
};

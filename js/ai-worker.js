// CPU 계산(궤적 역계산)을 화면이 끊기지 않게 별도 스레드에서
import { computeServe, computeReturn } from './ai.js';

self.onmessage = (e) => {
  const { id, kind, args } = e.data;
  let result = null;
  try {
    result = kind === 'serve' ? computeServe(args) : computeReturn(args);
  } catch (err) {
    result = null;
  }
  self.postMessage({ id, result });
};

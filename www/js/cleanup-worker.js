// Limpeza Inteligente: faz as contas fora da thread da interface. Só recebe pixels e números, nunca nomes ou arquivos.
importScripts('cleanup-math.js');

self.onmessage = (e) => {
  const { job, op, data, w, h, list } = e.data;
  try {
    const result = op === 'measure' ? CleanupMath.measure(new Uint8ClampedArray(data), w, h) : CleanupMath.group(list);
    self.postMessage({ job, result });
  } catch (err) {
    self.postMessage({ job, error: String(err && err.message || err) });
  }
};

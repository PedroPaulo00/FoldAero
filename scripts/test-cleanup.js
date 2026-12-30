// Testes das contas da Limpeza Inteligente, com imagens geradas aqui mesmo. Rodar: node scripts/test-cleanup.js
const assert = require('assert');
const M = require('../www/js/cleanup-math.js');

const W = 320, H = 240, DAY = 86400000, NOW = Date.UTC(2026, 0, 1);
const paint = (fn, w = W, h = H) => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = fn(x / w, y / h, x, y);
    d.set(Array.isArray(v) ? [...v, 255] : [v, v, v, 255], (y * w + x) * 4);
  }
  return d;
};
const blur = (src, r, w = W, h = H) => {
  let a = src;
  for (let pass = 0; pass < 3; pass++) for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const b = new Uint8ClampedArray(a.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[(Math.min(h - 1, Math.max(0, y + k * dy)) * w + Math.min(w - 1, Math.max(0, x + k * dx))) * 4 + c];
      b[(y * w + x) * 4 + c] = s / (2 * r + 1);
    }
    a = b;
  }
  return a;
};
const measure = (px, w = W, h = H) => M.measure(px, w, h);
// Cena com blocos de tons variados: bordas nítidas em toda parte
const scene = (seed, gain = 1, dx = 0) => paint((u, v, x, y) => {
  const s = Math.sin((Math.floor((x + dx) / 23) * 12.9898 + Math.floor(y / 19) * 78.233 + seed) * 1.7) * 43758.5453;
  return (s - Math.floor(s)) * 220 * gain + 15;
});

const tests = {
  'hash: mesma cena reduzida, mais clara ou pouco deslocada é parecida'() {
    const a = measure(scene(1));
    for (const b of [measure(scene(1, 1.06)), measure(scene(1, 1, 2)), measure(blur(scene(1), 1))]) assert(M.alike({ ...a, date: 0 }, { ...b, date: 0 }));
  },
  'hash: cenas diferentes não são parecidas'() {
    const list = Array.from({ length: 12 }, (_, i) => ({ ...measure(scene(i * 7 + 2)), id: 's' + i, date: 0 }));
    assert.deepStrictEqual(M.group(list), []);
  },
  'hash: mesmo desenho com outra cor não é parecido'() {
    const a = measure(paint((u) => [u * 200, 40, 40])), b = measure(paint((u) => [40, 40, u * 200]));
    assert(!M.alike({ ...a, date: 0 }, { ...b, date: 0 }));
  },
  'hash: imagens lisas de tons diferentes não se juntam'() {
    assert(!M.alike({ ...measure(paint(() => 60)), date: 0 }, { ...measure(paint(() => 75)), date: 0 }));
  },
  'Hamming conta bits, inclusive o de sinal'() {
    assert.strictEqual(M.hamming([-1, -1, 0, 0], [0, 0, 0, 0]), 64);
    assert.strictEqual(M.hamming([1 << 31, 0, 0, 0], [0, 0, 0, 0]), 1);
  },
  'grupo não encadeia: cada foto é parecida com a que fica'() {
    const bits = (n) => { let v = 0; for (let i = 0; i < n; i++) v |= 1 << i; return v; };
    const mk = (id, n) => ({ id, hash: [bits(n), 0, 0, 0], color: Array(27).fill(100), pw: 4, ph: 3, std: 50, date: 0 });
    assert.deepStrictEqual(M.group([mk('a', 0), mk('b', 7), mk('c', 14)]), [['a', 'b']]);
  },
  'foco: nítida, desfocada e céu liso'() {
    assert.deepStrictEqual(M.quality({}, measure(scene(3))), []);
    assert.deepStrictEqual(M.quality({}, measure(blur(scene(3), 5))), ['blurry']);
    assert.deepStrictEqual(M.quality({}, measure(paint((u, v) => 90 + v * 100))), []);
  },
  'foco: assunto nítido com fundo desfocado não é borrada'() {
    const back = blur(scene(4), 5), front = scene(4);
    for (let y = 70; y < 170; y++) for (let x = 110; x < 210; x++) for (let c = 0; c < 3; c++) back[(y * W + x) * 4 + c] = front[(y * W + x) * 4 + c];
    assert.deepStrictEqual(M.quality({}, measure(back)), []);
  },
  'exposição: escura, lua no céu, estourada e página de texto'() {
    assert.deepStrictEqual(M.quality({}, measure(scene(5, 0.05))), ['dark']);
    assert.deepStrictEqual(M.quality({}, measure(paint((u, v) => (Math.hypot(u - .5, (v - .5) * .75) < .03 ? 250 : 6)))), []);
    assert.deepStrictEqual(M.quality({}, measure(paint((u) => (u < .04 ? 235 : 255)))), ['bright']);
    assert.deepStrictEqual(M.quality({}, measure(paint((u, v, x, y) => (y % 24 < 2 && x % 7 < 3 && x > 30 ? 0 : 255)))), []);
  },
  'captura de tela não é julgada por foco nem exposição'() {
    assert.deepStrictEqual(M.quality({ album: 'Screenshots' }, measure(scene(5, 0.05))), []);
  },
  'vídeos: só entre si, com a mesma duração, e tela preta não conta'() {
    const v = (px, duration) => ({ ...measure(px), date: 0, video: true, duration });
    assert(M.alike(v(scene(1), 30), v(blur(scene(1), 1), 30.4)));
    assert(!M.alike(v(scene(1), 30), v(scene(1), 45)));
    assert(!M.alike(v(scene(1), 0), v(scene(1), 0)));
    assert(!M.alike(v(scene(1), 30), { ...measure(scene(1)), date: 0 }));
    assert(!M.alike(v(paint(() => 0), 30), v(paint(() => 0), 30)));
  },
  'vídeos: tamanho, gravação de tela antiga, e sem julgar foco nem resolução'() {
    const old = NOW - 90 * DAY, r = (it) => M.reasonsFor({ type: 'video', w: 320, h: 240, ...it }, measure(blur(scene(3), 5)), { days: 60, now: NOW });
    assert.deepStrictEqual(r({ date: old, size: 5e6 }), []);
    assert.deepStrictEqual(r({ date: NOW - DAY, size: 300e6 }), ['bigVideo']);
    assert.deepStrictEqual(r({ date: old, album: 'ScreenRecorder' }), ['oldShot']);
    assert.deepStrictEqual(r({ date: old, name: 'Screen_Recording_2025.mp4' }), ['oldShot']);
    assert.deepStrictEqual(r({ date: old, path: 'Download/', size: 300e6 }), ['oldDownload', 'bigVideo']);
  },
  'downloads: pasta, prazo, data do arquivo e palpite do navegador'() {
    const now = NOW, old = NOW - 90 * DAY;
    const r = (it, days = 60) => M.reasonsFor(it, null, { days, now });
    assert.deepStrictEqual(r({ album: 'Downloads', date: old }), ['oldDownload']);
    assert.deepStrictEqual(r({ album: 'Outra', path: 'Download/', date: old }), ['oldDownload']);
    assert.deepStrictEqual(r({ album: 'WhatsApp', date: old }), ['oldDownload']);
    assert.deepStrictEqual(r({ album: 'Downloads', date: old }, 120), []);
    assert.deepStrictEqual(r({ album: 'Downloads', date: old, mod: (NOW - DAY) / 1000 }), []);
    assert.deepStrictEqual(r({ album: 'Downloads', date: 0 }), []);
    assert.deepStrictEqual(r({ album: 'Câmera', date: old }), []);
    assert.deepStrictEqual(r({ album: 'Downloads', src: 'local', date: old }), []);
    assert.deepStrictEqual(r({ album: 'Downloads', src: 'local', guessedAlbum: false, date: old }), ['oldDownload']);
  },
  'nomes: capturas e comprovantes, sem confundir Pixel com Pix'() {
    const r = (name) => M.reasonsFor({ album: 'Câmera', name, date: NOW - 90 * DAY }, null, { now: NOW });
    assert.deepStrictEqual(r('Screenshot_20250101-101010.png'), ['oldShot']);
    assert.deepStrictEqual(r('Comprovante_pix.jpg'), ['receipt']);
    assert.deepStrictEqual(r('PXL_20250101_101010.jpg'), []);
    assert.deepStrictEqual(r('pixel.jpg'), []);
    assert.deepStrictEqual(r('template.jpg'), []);
  },
  'baixa resolução só quando o tamanho original é conhecido'() {
    assert.deepStrictEqual(M.reasonsFor({ w: 320, h: 240 }, null, { now: NOW }), ['lowRes']);
    assert.deepStrictEqual(M.reasonsFor({ w: 4000, h: 3000 }, null, { now: NOW }), []);
    assert.deepStrictEqual(M.reasonsFor({}, { ...measure(scene(3)), ow: 0, oh: 0 }, { now: NOW }), []);
  },
  'grupos: fica a melhor; favorita e ignorada nunca são sugeridas'() {
    const m = measure(scene(1));
    const items = [
      { id: 'zap', w: 1200, h: 900, size: 100, album: 'WhatsApp', date: NOW },
      { id: 'orig', w: 4000, h: 3000, size: 900, album: 'Câmera', date: NOW },
      { id: 'copia', w: 4000, h: 3000, size: 900, album: 'Downloads', date: NOW },
      { id: 'fav', w: 800, h: 600, size: 50, album: 'Câmera', date: NOW, favorite: true },
      { id: 'ign', w: 800, h: 600, size: 40, album: 'Câmera', date: NOW }
    ];
    const run = (list, ignored = new Set()) => {
      const metrics = new Map(list.map((i) => [i.id, { ...m, sha: i.size === 900 ? 'x' : i.id }]));
      const plan = M.planGroups(list, metrics, ignored);
      const groups = M.finishGroups(plan, M.group(plan.compare));
      return { groups, reasons: M.suggest({ items: list, metrics, groups, ignored, now: NOW }) };
    };
    const a = run(items.slice(0, 3));
    assert.strictEqual(a.groups.length, 1);
    assert.strictEqual(a.groups[0].keep, 'orig');
    assert.deepStrictEqual([...a.reasons].sort(), [['copia', ['exact']], ['zap', ['similar']]]);
    const b = run(items, new Set(['ign']));
    assert.strictEqual(b.groups[0].keep, 'fav');
    assert(!b.reasons.has('fav') && !b.reasons.has('ign') && b.reasons.size === 3);
    assert.deepStrictEqual(M.dropFromGroups(a.groups, new Set(['orig'])), []);
    assert.strictEqual(M.dropFromGroups(a.groups, new Set(['zap']))[0].items.length, 1);
  },
  'capturas parecidas só são agrupadas quando idênticas'() {
    const m = measure(scene(1));
    const items = ['a', 'b', 'c'].map((id) => ({ id, album: 'Screenshots', size: 5, date: NOW }));
    const metrics = new Map([['a', { ...m, sha: '1' }], ['b', { ...m, sha: '1' }], ['c', { ...m, sha: '2' }]]);
    const plan = M.planGroups(items, metrics);
    assert.strictEqual(plan.compare.length, 0);
    assert.strictEqual(M.finishGroups(plan, []).length, 1);
  }
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('ERRO ' + name + '\n     ' + e.message); }
}
console.log(failed ? `${failed} de ${Object.keys(tests).length} falharam` : `${Object.keys(tests).length} testes passaram`);
process.exit(failed ? 1 : 0);

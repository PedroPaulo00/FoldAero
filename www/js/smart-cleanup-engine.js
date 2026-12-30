// Limpeza Inteligente: varredura local da galeria. Só identifica e sugere, nunca exclui.
// Não conhece a tela nem o bloqueio: quem chama entrega a lista já filtrada e a função allow(), conferida
// de novo antes de ler cada foto e antes de guardar ou devolver qualquer resultado.
const SmartCleanup = (() => {
  const M = window.CleanupMath;
  const BATCH = 40;
  const PARALLEL = 3;
  const LOAD_TIMEOUT = 15000;
  const MAX_VERIFY = 64 * 1024 * 1024; // cópias maiores que isso não são conferidas byte a byte

  const REASONS = {
    exact: 'Cópia idêntica', similar: 'Parecida', oldDownload: 'Download antigo', oldShot: 'Captura antiga',
    blurry: 'Borrada', dark: 'Muito escura', bright: 'Estourada', receipt: 'Comprovante antigo', lowRes: 'Baixa resolução',
    bigVideo: 'Vídeo grande'
  };

  let metrics = null; // Map id -> registro do cache
  let ignored = new Set();
  let groups = [];
  let running = null;

  const pause = () => new Promise((r) => setTimeout(r));
  const sizeOf = (it) => it.size || (it.blob && it.blob.size) || 0;
  const keyOf = (it) => [M.ALGO, sizeOf(it), it.mod || 0, it.w || 0, it.h || 0].join('|');
  const usable = (it) => it && (it.type === 'image' || it.type === 'video') && !it.deletedAt && !it.trashed && (it.src === 'local' || it.src === 'device');
  const fresh = (it) => { const m = metrics.get(it.id); return m && m.key === keyOf(it) ? m : null; };

  async function open() {
    if (metrics) return;
    const [a, b] = await Promise.all([DB.all('analysis'), DB.all('ignored')]).catch(() => [[], []]);
    if (metrics) return;
    metrics = new Map(a.map((r) => [r.id, r]));
    ignored = new Set(b.map((r) => r.id));
  }

  // O cache é só um atalho: sem espaço no aparelho, a análise continua na memória
  const save = (list) => (list.length ? DB.putMany('analysis', list).catch(() => {}) : null);

  async function forget(ids) {
    await open();
    const gone = new Set(ids);
    groups = M.dropFromGroups(groups, gone);
    const known = [...gone].filter((id) => metrics.delete(id));
    if (known.length) await DB.remove('analysis', known).catch(() => {});
  }

  /* ---------- Cálculo: worker, ou a própria página em fatias ---------- */

  function calculator() {
    const waiting = new Map();
    let worker = null, seq = 0;
    const failAll = () => { waiting.forEach((w) => w.reject(new Error('worker'))); waiting.clear(); };
    try {
      worker = new Worker('js/cleanup-worker.js');
      worker.onmessage = (e) => {
        const w = waiting.get(e.data.job);
        if (!w) return;
        waiting.delete(e.data.job);
        if (e.data.error) w.reject(new Error(e.data.error)); else w.resolve(e.data.result);
      };
      worker.onerror = (e) => { e.preventDefault(); worker = null; failAll(); };
    } catch (e) { worker = null; }

    const ask = (msg, transfer) => new Promise((resolve, reject) => {
      const job = ++seq;
      waiting.set(job, { resolve, reject });
      worker.postMessage({ job, ...msg }, transfer || []);
    });
    return {
      measure(img) {
        if (!worker) return M.measure(img.data, img.width, img.height);
        return ask({ op: 'measure', data: img.data.buffer, w: img.width, h: img.height }, [img.data.buffer]);
      },
      async group(list, check) {
        if (worker) {
          try { return await ask({ op: 'group', list }); } catch (e) { check(); }
        }
        const steps = M.groupSteps(list);
        for (let s = steps.next(); ; s = steps.next()) {
          if (s.done) return s.value;
          await pause();
          check();
        }
      },
      close() { if (worker) worker.terminate(); worker = null; failAll(); }
    };
  }

  /* ---------- Leitura dos pixels ---------- */

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const done = (fn, v) => { clearTimeout(timer); img.onload = img.onerror = null; fn(v); };
      const timer = setTimeout(() => { done(reject, new Error('tempo')); img.src = ''; }, LOAD_TIMEOUT);
      img.onload = () => done(resolve, img);
      img.onerror = () => done(reject, new Error('imagem'));
      img.src = src;
    });
  }

  // Desenha reduzida e libera a imagem na hora: numa galeria grande, é o que mantém a memória estável
  async function readPixels(source, canvas) {
    let img, w, h, free;
    if (source instanceof Blob && window.createImageBitmap) {
      img = await createImageBitmap(source);
      [w, h] = [img.width, img.height];
      free = () => img.close && img.close();
    } else {
      const url = source instanceof Blob ? URL.createObjectURL(source) : source;
      free = () => { if (img) img.src = ''; if (url !== source) URL.revokeObjectURL(url); };
      try { img = await loadImage(url); } catch (e) { free(); throw e; }
      [w, h] = [img.naturalWidth, img.naturalHeight];
    }
    try {
      if (!w || !h) throw new Error('imagem vazia');
      const k = Math.min(1, M.SIDE / Math.max(w, h));
      canvas.width = Math.max(1, Math.round(w * k));
      canvas.height = Math.max(1, Math.round(h * k));
      const g = canvas.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingQuality = 'high';
      g.fillStyle = '#fff'; // transparência vira branco, não preto
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      return { img: g.getImageData(0, 0, canvas.width, canvas.height), w, h };
    } finally { free(); }
  }

  async function digest(bytes) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ---------- Varredura ---------- */

  // items: galeria visível inteira (o cache de quem não estiver nela é apagado)
  // source(item): Blob ou URL da miniatura; full: true quando ela é o próprio original
  //   -> { data, full }
  // bytes(item): ArrayBuffer do arquivo original, para conferir cópias idênticas (opcional)
  // sha(item): SHA-256 de um vídeo sem trazer o arquivo para a memória (opcional)
  // prepare(itens): chamado antes de cada lote (o iPhone gera as miniaturas aqui)
  async function scan({ items, allow = () => true, source, bytes = null, sha = null, prepare = null, onProgress = () => {} }) {
    cancel();
    const token = { cancelled: false, calc: null };
    running = token;
    const check = () => { if (token.cancelled) throw new Error('cancelado'); };
    const ok = (it) => usable(it) && allow(it);
    let failed = 0;
    try {
      await open();
      check();
      const list = items.filter(ok);
      const present = new Set(list.map((i) => i.id));
      await forget([...metrics.keys()].filter((id) => !present.has(id)));
      check();

      const calc = token.calc = calculator();
      const todo = list.filter((it) => !fresh(it));
      let done = list.length - todo.length;
      const report = (phase, d, total) => { if (!token.cancelled) onProgress({ phase, done: d, total }); };
      report('measure', done, list.length);

      const canvases = Array.from({ length: PARALLEL }, () => document.createElement('canvas'));
      for (let k = 0; k < todo.length; k += BATCH) {
        const batch = todo.slice(k, k + BATCH).filter(ok);
        if (prepare) await Promise.resolve(prepare(batch)).catch(() => {});
        check();
        const ready = [];
        let next = 0;
        await Promise.all(canvases.map(async (canvas) => {
          while (next < batch.length && !token.cancelled) {
            const it = batch[next++];
            try {
              if (!ok(it)) continue;
              const src = await source(it);
              if (!src || !src.data) throw new Error('sem miniatura');
              const px = await readPixels(src.data, canvas);
              if (token.cancelled || !ok(it)) continue;
              const m = await calc.measure(px.img);
              ready.push([it, { id: it.id, key: keyOf(it), ...m, ow: src.full ? px.w : 0, oh: src.full ? px.h : 0 }]);
            } catch (e) {
              if (token.cancelled) continue;
              // Vídeo sem miniatura ainda pode ser conferido pelo tamanho e pela data
              if (it.type === 'video') ready.push([it, { id: it.id, key: keyOf(it), hash: null }]);
              else failed++;
            }
          }
        }));
        // Também guarda o que ficou pronto antes de um cancelamento, para a próxima varredura continuar daí
        const keep = ready.filter(([it]) => ok(it)).map(([, m]) => m);
        keep.forEach((m) => metrics.set(m.id, m));
        await save(keep.filter((m) => m.hash));
        check();
        done += todo.slice(k, k + BATCH).length;
        report('measure', done, list.length);
        await pause();
      }
      canvases.forEach((c) => { c.width = c.height = 0; });

      if (bytes && window.crypto && crypto.subtle) await verifyCopies(list.filter(ok), { ok, bytes, sha, check, report });
      report('group', 0, 1);
      const pool = list.filter((it) => ok(it) && fresh(it)).map(lite);
      const plan = M.planGroups(pool, metrics, ignored);
      const found = await calc.group(plan.compare, check);
      check();
      const blocked = new Set(list.filter((it) => !ok(it)).map((it) => it.id));
      groups = M.dropFromGroups(M.finishGroups(plan, found), blocked);
      report('group', 1, 1);
      return { cancelled: false, total: list.length, failed };
    } catch (e) {
      if (!token.cancelled) throw e;
      return { cancelled: true, total: 0, failed };
    } finally {
      if (token.calc) token.calc.close();
      if (running === token) running = null;
    }
  }

  // Só os campos que as regras usam
  const lite = (it) => ({
    id: it.id, type: it.type, duration: it.duration, src: it.src, name: it.name, album: it.album, path: it.path, date: it.date, mod: it.mod, w: it.w, h: it.h,
    size: sizeOf(it), favorite: it.favorite, guessedAlbum: it.guessedAlbum
  });

  // Mesmo tamanho em bytes é raro por acaso: só esses arquivos são lidos inteiros
  async function verifyCopies(list, { ok, bytes, sha, check, report }) {
    const outside = (it) => sha && it.type === 'video';
    const bySize = new Map();
    list.forEach((it) => {
      const s = sizeOf(it);
      if (!s || (s > MAX_VERIFY && !outside(it)) || !fresh(it)) return;
      if (!bySize.has(s)) bySize.set(s, []);
      bySize.get(s).push(it);
    });
    const twins = [...bySize.values()].filter((g) => g.length > 1).flat().filter((it) => !fresh(it).sha);
    for (let i = 0; i < twins.length; i++) {
      check();
      report('verify', i, twins.length);
      const it = twins[i];
      if (!ok(it)) continue;
      try {
        const sum = outside(it) ? await sha(it) : await digest(await bytes(it));
        const m = ok(it) && fresh(it);
        if (m) { m.sha = sum; if (m.hash) await save([m]); }
      } catch (e) { /* arquivo ilegível: fica só com a comparação visual */ }
    }
  }

  function cancel() {
    if (!running) return;
    running.cancelled = true;
    if (running.calc) running.calc.close();
    running = null;
  }

  /* ---------- Resultado ---------- */

  // Rápido e sem ler fotos: pode ser chamado a cada exclusão ou troca do prazo
  // -> { reasons: Map id -> motivos, groups, byCategory: { similar, old, quality, big, other } (ids), bytes }
  function results({ items, allow = () => true, days = 60, now = Date.now() }) {
    const out = { reasons: new Map(), groups: [], byCategory: { similar: [], old: [], quality: [], big: [], other: [] }, bytes: 0 };
    if (!metrics) return out;
    const list = items.filter((it) => usable(it) && allow(it));
    const index = new Map(list.map((it) => [it.id, it]));
    const gone = new Set();
    groups.forEach((g) => [g.keep, ...g.items.map((i) => i.id)].forEach((id) => { if (!index.has(id)) gone.add(id); }));
    out.groups = M.dropFromGroups(groups, gone);
    const pool = list.filter(fresh).map(lite);
    out.reasons = M.suggest({ items: pool, metrics, groups: out.groups, ignored, days, now });
    // Um grupo só aparece se ainda houver o que sugerir nele
    out.groups = out.groups.filter((g) => g.items.some((i) => out.reasons.has(i.id)));
    out.reasons.forEach((reasons, id) => {
      new Set(reasons.map((r) => M.CATEGORY[r])).forEach((c) => out.byCategory[c].push(id));
      out.bytes += sizeOf(index.get(id));
    });
    return out;
  }

  async function ignore(ids) {
    await open();
    ids.forEach((id) => ignored.add(id));
    await DB.putMany('ignored', ids.map((id) => ({ id, at: Date.now() })));
  }

  async function unignore(ids = [...ignored]) {
    await open();
    ids.forEach((id) => ignored.delete(id));
    await DB.remove('ignored', ids);
  }

  return {
    REASONS, open, scan, cancel, results, forget, ignore, unignore,
    get scanning() { return !!running; },
    get ignoredCount() { return ignored.size; }
  };
})();

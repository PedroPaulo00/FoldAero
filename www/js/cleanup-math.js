// Limpeza Inteligente: contas puras, sem DOM, rede ou banco. Roda no worker, na página e no Node (scripts/test-cleanup.js).
(function (root) {
  const DAY = 86400000;
  const ALGO = 1; // mudar quando uma medida mudar: invalida o cache
  const SIDE = 320; // maior lado da imagem analisada
  const BLOCK = 16;
  const DETAIL = 24; // contraste mínimo para julgar o foco de um bloco
  const NOISE = 6; // variância que a compressão da miniatura cria sozinha

  const LIMITS = {
    hash: 8, // bits diferentes, de 64, em cada direção
    color: 14, // diferença média de cor, 0 a 255
    burstMs: 10000, // fotos tiradas em sequência aceitam uma diferença maior
    burstHash: 12,
    burstColor: 20,
    flatStd: 10, // imagem quase lisa: o hash diz pouco, então só vale se for praticamente igual
    flatHash: 4,
    flatColor: 3,
    ratio: 0.06,
    minSide: 200, // abaixo disso não dá para julgar o foco
    content: 0.05, // parte mínima da imagem com algum detalhe
    blur: 0.1, // nítidas ficam acima de 0,18; desfocadas, abaixo de 0,09 (scripts/test-cleanup.js)
    darkP95: 40, darkP999: 120,
    brightP10: 215, brightP50: 248, brightSharp: 0.5,
    tinySide: 480,
    videoMs: 1000, // cópias recomprimidas do mesmo vídeo mantêm a duração
    bigVideo: 100 * 1024 * 1024
  };

  /* ---------- Medidas de uma imagem ---------- */

  function toLuma(rgba, n) {
    const y = new Uint8Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) y[i] = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
    return y;
  }

  // Média de cada célula de uma grade cols x rows; read(i) devolve o valor do pixel i
  function gridMean(read, w, h, cols, rows) {
    const out = new Float64Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      const y0 = Math.floor(r * h / rows), y1 = Math.max(y0 + 1, Math.floor((r + 1) * h / rows));
      for (let c = 0; c < cols; c++) {
        const x0 = Math.floor(c * w / cols), x1 = Math.max(x0 + 1, Math.floor((c + 1) * w / cols));
        let sum = 0, n = 0;
        for (let y = y0; y < y1 && y < h; y++) {
          for (let x = x0; x < x1 && x < w; x++) { sum += read(y * w + x); n++; }
        }
        out[r * cols + c] = n ? sum / n : 0;
      }
    }
    return out;
  }

  // dHash nas duas direções: [horizontal alto, horizontal baixo, vertical alto, vertical baixo]
  function dHash(luma, w, h) {
    const read = (i) => luma[i];
    const across = gridMean(read, w, h, 9, 8);
    const down = gridMean(read, w, h, 8, 9);
    const out = [0, 0, 0, 0];
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const bit = r * 8 + c;
        const word = bit >> 5, mask = 1 << (bit & 31);
        if (across[r * 9 + c] < across[r * 9 + c + 1]) out[word] |= mask;
        if (down[r * 8 + c] < down[(r + 1) * 8 + c]) out[2 + word] |= mask;
      }
    }
    return out;
  }

  // Cor média em 3 x 3: separa imagens de mesmo desenho e cores diferentes
  function colorSignature(rgba, w, h) {
    const out = [];
    for (let ch = 0; ch < 3; ch++) gridMean((i) => rgba[i * 4 + ch], w, h, 3, 3).forEach((v) => out.push(Math.round(v)));
    return out;
  }

  // Foco: variância da Laplaciana por bloco, dividida pelo contraste do próprio bloco. Assim um céu liso não
  // parece borrado (não tem detalhe para julgar) e um assunto nítido com fundo desfocado conta como nítido.
  function sharpness(luma, w, h) {
    let total = 0, totalSq = 0, count = 0, blocks = 0;
    const scores = [];
    for (let by = 1; by + BLOCK < h; by += BLOCK) {
      for (let bx = 1; bx + BLOCK < w; bx += BLOCK) {
        let sum = 0, sq = 0, lo = 255, hi = 0;
        for (let y = by; y < by + BLOCK; y++) {
          for (let x = bx; x < bx + BLOCK; x++) {
            const i = y * w + x, v = luma[i];
            const lap = 4 * v - luma[i - 1] - luma[i + 1] - luma[i - w] - luma[i + w];
            sum += lap; sq += lap * lap;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        const n = BLOCK * BLOCK;
        total += sum; totalSq += sq; count += n; blocks++;
        if (hi - lo >= DETAIL) scores.push(Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2 - NOISE)) / (hi - lo));
      }
    }
    scores.sort((a, b) => a - b);
    return {
      lap: count ? totalSq / count - (total / count) ** 2 : 0, // compara fotos da mesma cena
      content: blocks ? scores.length / blocks : 0,
      sharp: scores.length ? scores[Math.min(scores.length - 1, Math.floor(scores.length * 0.95))] : 0
    };
  }

  function exposure(luma) {
    const hist = new Uint32Array(256);
    let sum = 0, sq = 0;
    for (let i = 0; i < luma.length; i++) { const v = luma[i]; hist[v]++; sum += v; sq += v * v; }
    const n = luma.length || 1;
    const at = (q) => {
      const want = q * n;
      let acc = 0;
      for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= want) return v; }
      return 255;
    };
    const mean = sum / n;
    return { std: Math.sqrt(Math.max(0, sq / n - mean * mean)), p10: at(0.1), p50: at(0.5), p95: at(0.95), p999: at(0.999) };
  }

  function measure(rgba, w, h) {
    const luma = toLuma(rgba, w * h);
    return { hash: dHash(luma, w, h), color: colorSignature(rgba, w, h), pw: w, ph: h, ...sharpness(luma, w, h), ...exposure(luma) };
  }

  /* ---------- Comparação ---------- */

  function popcount(v) {
    v -= (v >>> 1) & 0x55555555;
    v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
    return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
  }

  // Distância de Hamming da pior direção (0 a 64)
  const hamming = (a, b) => Math.max(popcount(a[0] ^ b[0]) + popcount(a[1] ^ b[1]), popcount(a[2] ^ b[2]) + popcount(a[3] ^ b[3]));

  function colorDistance(a, b) {
    let d = 0;
    for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
    return d / a.length;
  }

  function alike(a, b) {
    // Vídeo só se compara com vídeo, e um quadro liso (tela preta no início) não diz nada sobre ele
    if (!!a.video !== !!b.video) return false;
    if (a.video && (!a.duration || !b.duration || Math.abs(a.duration - b.duration) * 1000 > LIMITS.videoMs || Math.min(a.std, b.std) < LIMITS.flatStd)) return false;
    const d = hamming(a.hash, b.hash);
    if (d > LIMITS.burstHash) return false;
    if (Math.abs(Math.log((a.pw / a.ph) / (b.pw / b.ph))) > LIMITS.ratio) return false;
    const c = colorDistance(a.color, b.color);
    if (a.std < LIMITS.flatStd || b.std < LIMITS.flatStd) return d <= LIMITS.flatHash && c <= LIMITS.flatColor;
    if (d <= LIMITS.hash && c <= LIMITS.color) return true;
    return a.date > 0 && b.date > 0 && Math.abs(a.date - b.date) <= LIMITS.burstMs && c <= LIMITS.burstColor;
  }

  // Recebe as fotos da melhor para a pior. Cada uma é comparada só com a melhor de cada grupo, nunca em cadeia:
  // toda sugestão é parecida com a foto que fica. É um gerador para poder ceder a vez quando não há worker.
  function* groupSteps(list, every = 2000000) {
    const leaders = [];
    // Primeira metade do hash de cada líder, em sequência na memória: descarta quase todos os pares sem abrir objetos
    const first = new Int32Array(list.length * 2);
    let work = 0;
    for (let i = 0; i < list.length; i++) {
      const it = list[i], h0 = it.hash[0], h1 = it.hash[1];
      let home = null;
      for (let g = 0; g < leaders.length; g++) {
        if (popcount(first[g * 2] ^ h0) + popcount(first[g * 2 + 1] ^ h1) > LIMITS.burstHash) continue;
        if (alike(list[leaders[g][0]], it)) { home = leaders[g]; break; }
      }
      if (home) home.push(i);
      else {
        first[leaders.length * 2] = h0;
        first[leaders.length * 2 + 1] = h1;
        leaders.push([i]);
      }
      work += leaders.length;
      if (work >= every) { work = 0; yield i; }
    }
    return leaders.filter((g) => g.length > 1).map((g) => g.map((i) => list[i].id));
  }

  function group(list) {
    const it = groupSteps(list);
    let s = it.next();
    while (!s.done) s = it.next();
    return s.value;
  }

  /* ---------- Heurísticas ---------- */

  const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const SHOT = /screen[ _-]?shot|captura(s)? de tela|^captura|^scr[_-]|screen[ _-]?record|gravac(ao|oes) de tela/;
  const RECEIPT = /comprovante|recibo|boleto|extrato|voucher|qr[ _-]?code|(^|[^a-z])(pix|temp|tmp)([^a-z]|$)/;

  const isVideo = (it) => it.type === 'video';
  const isShot = (it) => SHOT.test(plain(it.album)) || SHOT.test(plain(it.name)) || /(^|\/)screenshots?\//.test(plain(it.path));

  function isDownload(it) {
    const album = plain(it.album), path = plain(it.path);
    if (/^whatsapp( images| video)?$/.test(album) || /whatsapp (images|video)\//.test(path)) return true;
    if (/^downloads?\//.test(path)) return true;
    // No navegador, "Downloads" também é o palpite para nomes desconhecidos: só vale quando veio da pasta mesmo
    return /^downloads?$/.test(album) && (it.src !== 'local' || it.guessedAlbum === false);
  }

  // Data mais recente entre a da foto e a do arquivo (mod vem em segundos). 0 = desconhecida
  function ageDays(it, now) {
    const t = Math.max(it.date || 0, (it.mod || 0) * 1000);
    return t > 0 && t <= now ? (now - t) / DAY : 0;
  }

  // Tamanho original. No navegador a galeria não o guarda, e a miniatura só o revela quando não foi reduzida
  function dimensions(it, m) {
    if (it.w > 0 && it.h > 0) return [it.w, it.h];
    return m && m.ow > 0 ? [m.ow, m.oh] : null;
  }

  function quality(it, m) {
    if (!m || isShot(it) || isVideo(it)) return []; // a miniatura não representa o vídeo inteiro
    if (m.p95 <= LIMITS.darkP95 && m.p999 <= LIMITS.darkP999) return ['dark'];
    const judged = Math.max(m.pw, m.ph) >= LIMITS.minSide && m.content >= LIMITS.content;
    // Página de texto também é quase toda branca, mas tem traços bem mais nítidos
    if (m.p10 >= LIMITS.brightP10 && m.p50 >= LIMITS.brightP50 && m.sharp < LIMITS.brightSharp) return ['bright'];
    return judged && m.sharp < LIMITS.blur ? ['blurry'] : [];
  }

  function reasonsFor(it, m, { days = 60, now = Date.now() } = {}) {
    const out = quality(it, m);
    const old = ageDays(it, now) > days;
    if (old && isShot(it)) out.push('oldShot');
    else if (old && isDownload(it)) out.push('oldDownload');
    if (isVideo(it)) return (it.size || 0) >= LIMITS.bigVideo ? [...out, 'bigVideo'] : out;
    if (old && (RECEIPT.test(plain(it.name)) || RECEIPT.test(plain(it.album)))) out.push('receipt');
    const dim = dimensions(it, m);
    if (dim && Math.max(dim[0], dim[1]) <= LIMITS.tinySide) out.push('lowRes');
    return out;
  }

  const CATEGORY = {
    exact: 'similar', similar: 'similar', oldDownload: 'old', oldShot: 'old',
    blurry: 'quality', dark: 'quality', bright: 'quality', receipt: 'other', lowRes: 'other',
    bigVideo: 'big'
  };

  /* ---------- Grupos e sugestões ---------- */

  const isKept = (it, ignored) => !!it.favorite || ignored.has(it.id);

  // Da melhor para a pior: protegida, sem defeito, maior resolução, mais nítida, maior arquivo, da câmera, mais antiga
  function rank(items, metrics, ignored) {
    const info = new Map(items.map((it) => {
      const m = metrics.get(it.id);
      const dim = dimensions(it, m);
      return [it.id, [
        isKept(it, ignored) ? 1 : 0,
        quality(it, m).length ? 0 : 1,
        dim ? Math.round(Math.log2(dim[0] * dim[1]) * 2) : 0,
        m && m.lap ? Math.round(Math.log2(1 + m.lap) * 4) : 0,
        it.size || 0,
        isDownload(it) ? 0 : 1,
        -(it.date || 0)
      ]];
    }));
    return [...items].sort((a, b) => {
      const x = info.get(a.id), y = info.get(b.id);
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
      return a.id < b.id ? -1 : 1;
    });
  }

  // Prepara a comparação: junta cópias idênticas e devolve o que ainda precisa ser comparado pelo hash
  function planGroups(items, metrics, ignored = new Set()) {
    const ranked = rank(items, metrics, ignored);
    const bySha = new Map(), copies = new Map(), compare = [];
    ranked.forEach((it) => {
      const m = metrics.get(it.id);
      if (!m) return;
      if (m.sha) {
        const first = bySha.get(m.sha);
        if (first) { copies.get(first).push(it.id); return; }
        bySha.set(m.sha, it.id);
        copies.set(it.id, []);
      }
      // Capturas de telas parecidas costumam ter conteúdos diferentes: só cópias idênticas são agrupadas
      if (m.hash && !isShot(it)) compare.push({ id: it.id, hash: m.hash, color: m.color, pw: m.pw, ph: m.ph, std: m.std, date: it.date || 0, video: isVideo(it), duration: it.duration || 0 });
    });
    return { copies, compare };
  }

  // Resultado: [{ keep, items: [{ id, reason }] }]. "items" não inclui a foto que fica
  function finishGroups({ copies }, found) {
    const used = new Set(), out = [];
    const exact = (id) => (copies.get(id) || []).map((c) => ({ id: c, reason: 'exact' }));
    found.forEach(([keep, ...rest]) => {
      used.add(keep);
      const items = exact(keep);
      rest.forEach((id) => { used.add(id); items.push({ id, reason: 'similar' }, ...exact(id).map((c) => ({ ...c, reason: 'similar' }))); });
      out.push({ keep, items });
    });
    copies.forEach((list, id) => { if (list.length && !used.has(id)) out.push({ keep: id, items: exact(id) }); });
    return out;
  }

  // Tira itens dos grupos. Sem a foto que ficaria, o grupo se desfaz: as outras podem não se parecer entre si
  function dropFromGroups(groups, gone) {
    return groups.filter((g) => !gone.has(g.keep))
      .map((g) => ({ keep: g.keep, items: g.items.filter((i) => !gone.has(i.id)) }))
      .filter((g) => g.items.length);
  }

  // Map id -> motivos. Favoritas, ignoradas e a melhor de cada grupo nunca entram por parecença
  function suggest({ items, metrics, groups, ignored = new Set(), days, now }) {
    const out = new Map();
    const alikeReason = new Map();
    groups.forEach((g) => g.items.forEach((i) => alikeReason.set(i.id, i.reason)));
    items.forEach((it) => {
      if (isKept(it, ignored)) return;
      const reasons = reasonsFor(it, metrics.get(it.id), { days, now });
      if (alikeReason.has(it.id)) reasons.unshift(alikeReason.get(it.id));
      if (reasons.length) out.set(it.id, reasons);
    });
    return out;
  }

  const api = {
    ALGO, SIDE, LIMITS, CATEGORY, measure, hamming, colorDistance, alike, group, groupSteps,
    isShot, isDownload, ageDays, quality, reasonsFor, planGroups, finishGroups, dropFromGroups, suggest
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CleanupMath = api;
})(typeof self !== 'undefined' ? self : this);

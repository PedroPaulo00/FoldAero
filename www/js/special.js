// Fotos especiais: em movimento, Ultra HDR, panorama 360° e rajadas. Contas puras, sem DOM: roda na página e no
// Node (scripts/test-special.js). Lê só os trechos necessários do arquivo, por uma fonte { size, read(posição, tamanho) }.
(function (root) {
  const CHUNK = 64 * 1024;
  const MAX_META = 4 * 1024 * 1024; // além disso não há mais metadados, só imagem
  const MAX_PARTS = 300;
  const XMP_ID = 'http://ns.adobe.com/xap/1.0/\0';
  const GAINMAP_ID = 'urn:iso:std:iso:ts:21496';
  const SAMSUNG_MOTION = 0x0a30;
  const SAMSUNG_BURST_MIN = 3; // nome sem a palavra "burst": exige mais fotos para valer como rajada

  const latin = (b, from, to) => String.fromCharCode(...b.subarray(from, to));
  const be16 = (b, i) => (b[i] << 8) | b[i + 1];
  const be32 = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const le16 = (b, i) => b[i] | (b[i + 1] << 8);
  const le32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + ((b[i + 3] << 24) >>> 0);

  // Valor de uma propriedade do XMP, escrita como atributo (a:Nome="x") ou como elemento (<a:Nome>x</a:Nome>)
  function field(xmp, name) {
    const m = new RegExp(`[\\w-]+:${name}(?:\\s*=\\s*["']|\\s*>)\\s*([^"'<]*)`).exec(xmp);
    return m ? m[1].trim() : null;
  }
  const number = (xmp, name) => { const v = parseFloat(field(xmp, name)); return isFinite(v) ? v : null; };

  // Trechos pequenos e seguidos vêm da mesma leitura
  function buffered(src) {
    let base = 0, held = new Uint8Array(0);
    return async (at, length) => {
      if (at < base || at + length > base + held.length) {
        held = await src.read(at, Math.max(length, CHUNK));
        base = at;
      }
      return held.subarray(at - base, at - base + length);
    };
  }

  /* ---------- JPEG: metadados antes da imagem ---------- */

  async function jpegMeta(get) {
    const out = { xmp: '', gainmap: false };
    let at = 2;
    for (let n = 0; n < MAX_PARTS && at < MAX_META; n++) {
      const h = await get(at, 4);
      if (h.length < 4 || h[0] !== 0xFF) break;
      if (h[1] === 0xFF) { at++; continue; }
      if (h[1] === 0xDA || h[1] === 0xD9) break; // começa a imagem
      const size = be16(h, 2);
      if (size < 2) break;
      if (h[1] === 0xE1 && size > XMP_ID.length + 2 && !out.xmp) {
        const b = await get(at + 4, size - 2);
        if (latin(b, 0, XMP_ID.length) === XMP_ID) out.xmp = new TextDecoder().decode(b.subarray(XMP_ID.length));
      } else if (h[1] === 0xE2 && size > GAINMAP_ID.length + 2) {
        if (latin(await get(at + 4, GAINMAP_ID.length), 0, GAINMAP_ID.length) === GAINMAP_ID) out.gainmap = true;
      }
      at += 2 + size;
    }
    return out;
  }

  /* ---------- Foto em movimento: um MP4 guardado dentro da foto ---------- */

  async function isVideo(src, start) {
    if (!(start > 0) || start + 12 > src.size) return false;
    return latin(await src.read(start, 12), 4, 8) === 'ftyp';
  }

  // Lista do padrão do Google. Os itens ficam colados no fim do arquivo, na ordem da lista
  function containerItems(xmp) {
    return xmp.split(/<rdf:li\b/).slice(1).map((s) => ({
      kind: field(s, 'Semantic'), length: number(s, 'Length') || 0, padding: number(s, 'Padding') || 0
    }));
  }

  async function motionFromXmp(src, xmp) {
    if (field(xmp, 'MotionPhoto') !== '1' && field(xmp, 'MicroVideo') !== '1') return null;
    const items = containerItems(xmp);
    const k = items.findIndex((i) => i.kind === 'MotionPhoto');
    if (k >= 0 && items[k].length) {
      const start = src.size - items.slice(k).reduce((a, i) => a + i.length + i.padding, 0);
      if (await isVideo(src, start)) return { start, length: items[k].length };
    }
    const offset = number(xmp, 'MicroVideoOffset');
    if (offset && await isVideo(src, src.size - offset)) return { start: src.size - offset, length: offset };
    return null;
  }

  // Samsung: um índice no fim do arquivo aponta para blocos nomeados, contados para trás a partir dele
  async function motionFromSamsung(src) {
    if (src.size < 64) return null;
    const end = await src.read(src.size - 8, 8);
    if (latin(end, 4, 8) !== 'SEFT') return null;
    const length = le32(end, 0);
    const dirAt = src.size - 8 - length;
    if (length < 12 || length > CHUNK || dirAt <= 0) return null;
    const dir = await src.read(dirAt, length);
    if (latin(dir, 0, 4) !== 'SEFH') return null;
    const count = Math.min(le32(dir, 8), Math.floor((length - 12) / 12));
    for (let i = 0; i < count; i++) {
      const e = 12 + i * 12;
      if (le16(dir, e + 2) !== SAMSUNG_MOTION) continue;
      const block = dirAt - le32(dir, e + 4);
      if (block <= 0) return null;
      const name = le32(await src.read(block, 8), 4);
      const start = block + 8 + name;
      if (name < 256 && await isVideo(src, start)) return { start, length: le32(dir, e + 8) - 8 - name };
    }
    return null;
  }

  // HEIC e AVIF: o vídeo fica numa caixa própria no nível de cima do arquivo
  async function motionFromBoxes(src) {
    let at = 0;
    for (let n = 0; n < MAX_PARTS && at + 8 <= src.size; n++) {
      const h = await src.read(at, 16);
      let size = be32(h, 0), head = 8;
      if (size === 1) { size = be32(h, 8) * 2 ** 32 + be32(h, 12); head = 16; }
      if (size === 0) size = src.size - at;
      if (size < head) return null;
      if (latin(h, 4, 8) === 'mpvd') return await isVideo(src, at + head) ? { start: at + head, length: Math.min(size, src.size - at) - head } : null;
      at += size;
    }
    return null;
  }

  /* ---------- Panorama ---------- */

  // Parte da esfera que a foto cobre, em frações da largura (360°) e da altura (180°)
  function panorama(xmp) {
    if ((field(xmp, 'ProjectionType') || '').toLowerCase() !== 'equirectangular') return null;
    if ((field(xmp, 'UsePanoramaViewer') || '').toLowerCase() === 'false') return null;
    const W = number(xmp, 'FullPanoWidthPixels'), H = number(xmp, 'FullPanoHeightPixels');
    const w = number(xmp, 'CroppedAreaImageWidthPixels'), h = number(xmp, 'CroppedAreaImageHeightPixels');
    let area = { x: 0, y: 0, w: 1, h: 1 };
    if (W > 0 && H > 0 && w > 0 && h > 0) {
      area = { x: (number(xmp, 'CroppedAreaLeftPixels') || 0) / W, y: (number(xmp, 'CroppedAreaTopPixels') || 0) / H, w: w / W, h: h / H };
      const inside = area.x >= 0 && area.y >= 0 && area.x + area.w <= 1.001 && area.y + area.h <= 1.001;
      if (!inside) area = { x: 0, y: 0, w: 1, h: 1 };
    }
    const pose = number(xmp, 'PoseHeadingDegrees'), start = number(xmp, 'InitialViewHeadingDegrees');
    return { area, around: area.w >= 0.99, heading: pose != null && start != null ? start - pose : null };
  }

  // -> { motion: { start, length }, hdr: true, pano: { area, around, heading } }, só com o que houver
  async function inspect(src) {
    const out = {};
    const get = buffered(src);
    const head = await get(0, 16);
    if (head.length < 12) return out;
    if (head[0] === 0xFF && head[1] === 0xD8) {
      const { xmp, gainmap } = await jpegMeta(get);
      const motion = (xmp && await motionFromXmp(src, xmp)) || await motionFromSamsung(src);
      if (motion && motion.length > 0) out.motion = motion;
      if (gainmap || (xmp && /hdr-gain-map/.test(xmp) && field(xmp, 'Version') && /hdrgm:Version/.test(xmp))) out.hdr = true;
      const pano = xmp && panorama(xmp);
      if (pano) out.pano = pano;
    } else if (latin(head, 4, 8) === 'ftyp') {
      const motion = await motionFromBoxes(src);
      if (motion && motion.length > 0) out.motion = motion;
    }
    return out;
  }

  /* ---------- Rajadas: cada fabricante marca no nome do arquivo ---------- */

  // -> { key, order, cover, min } ou null
  function burstName(name) {
    const n = String(name || '');
    const cover = /cover/i.test(n);
    // O horário da rajada vem no nome: 00001IMG_00001_BURST20171111030039475_COVER.jpg, DSC_0002_BURST2023….JPG
    let m = /^(.*?)burst[-_]?(\d{10,})(?:_(\d{1,4}))?/i.exec(n);
    if (m) return { key: 'b' + m[2], order: +(m[3] || (/(\d+)\D*$/.exec(m[1]) || [0, 0])[1]), cover, min: 2 };
    // Horário e número: IMG_20231014_183246_BURST001_COVER.jpg, PXL_20231014_183246123.BURST-01.COVER.jpg
    m = /^(.+?)[._-]burst[-_]?(\d{1,4})(?!\d)/i.exec(n);
    if (m) return { key: 'n' + m[1].toLowerCase(), order: +m[2], cover, min: 2 };
    // Samsung: 20231207_101605_001.jpg
    m = /^(20\d{6}_\d{6})_(\d{3})\.(?:jpe?g|heic)$/i.exec(n);
    return m ? { key: 's' + m[1], order: +m[2], cover, min: SAMSUNG_BURST_MIN } : null;
  }

  // Map id -> { cover, items }, igual para todas as fotos da mesma rajada. A capa é a que a câmera escolheu
  function bursts(items) {
    const groups = new Map(), out = new Map();
    items.forEach((it) => {
      const b = it.type === 'image' && burstName(it.name);
      if (!b) return;
      const key = `${it.album}|${b.key}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ it, b });
    });
    groups.forEach((g) => {
      if (g.length < g[0].b.min) return;
      g.sort((x, y) => x.b.order - y.b.order);
      const cover = (g.find((x) => x.it.favorite) || g.find((x) => x.b.cover) || g[0]).it;
      const burst = { cover, items: g.map((x) => x.it) };
      g.forEach((x) => out.set(x.it.id, burst));
    });
    return out;
  }

  // Uma foto por rajada, no lugar da primeira que aparecer na lista
  function stack(list, map) {
    const seen = new Set();
    return list.reduce((out, it) => {
      const b = map.get(it.id);
      if (!b) out.push(it);
      else if (!seen.has(b)) { seen.add(b); out.push(b.cover); }
      return out;
    }, []);
  }

  const api = { inspect, burstName, bursts, stack };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Special = api;
})(typeof self !== 'undefined' ? self : this);

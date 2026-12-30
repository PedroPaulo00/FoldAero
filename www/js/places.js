// Busca por local, sem internet: lê o GPS de um JPEG e acha a cidade mais próxima em data/cities.txt
(function (root) {
  'use strict';

  const MAX_KM = 80; // mais longe que isso de qualquer cidade, a foto fica sem local

  // Coordenadas plausíveis, ou null. (0, 0) é o que aparelhos sem sinal costumam gravar
  function point(lat, lon) {
    const ok = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    return ok && (lat || lon) ? { lat, lon } : null;
  }

  // EXIF de um JPEG (basta o começo do arquivo) -> { lat, lon } ou null
  function gps(bytes) {
    const b = bytes;
    if (b.length < 12 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    for (let at = 2; at + 10 <= b.length && b[at] === 0xff;) {
      const marker = b[at + 1], size = (b[at + 2] << 8) | b[at + 3];
      if (marker === 0xda) break;
      if (marker === 0xe1 && String.fromCharCode(...b.subarray(at + 4, at + 8)) === 'Exif') {
        return fromTiff(b.subarray(at + 10, Math.min(b.length, at + 2 + size)));
      }
      at += 2 + size;
    }
    return null;
  }

  function fromTiff(t) {
    const view = new DataView(t.buffer, t.byteOffset, t.byteLength);
    const little = t[0] === 0x49;
    const u16 = (o) => view.getUint16(o, little);
    const u32 = (o) => view.getUint32(o, little);
    const tags = (dir) => {
      const map = new Map();
      for (let i = 0, n = u16(dir); i < n; i++) map.set(u16(dir + 2 + i * 12), dir + 2 + i * 12);
      return map;
    };
    try {
      const pointer = tags(u32(4)).get(0x8825);
      if (pointer === undefined) return null;
      const g = tags(u32(pointer + 8));
      const letter = (tag) => (g.has(tag) ? String.fromCharCode(t[g.get(tag) + 8]) : '');
      // Graus, minutos e segundos, cada um como fração
      const degrees = (tag) => {
        if (!g.has(tag)) return NaN;
        const at = u32(g.get(tag) + 8);
        return [1, 60, 3600].reduce((sum, div, i) => sum + u32(at + i * 8) / u32(at + i * 8 + 4) / div, 0);
      };
      return point(degrees(2) * (letter(1) === 'S' ? -1 : 1), degrees(4) * (letter(3) === 'W' ? -1 : 1));
    } catch (e) {
      return null; // EXIF cortado ou corrompido
    }
  }

  const create = () => ({ regions: [], cells: new Map(), countries: new Map() });

  // Linhas de cities.txt entram em qualquer quantidade por vez. countryName(código de 2 letras) -> nome no idioma do app
  function add(index, lines, countryName) {
    const { regions, cells, countries } = index;
    lines.forEach((line) => {
      const f = line.split('\t');
      if (f[0] === 'R') return regions.push(f[1].split('|'));
      if (f.length < 5) return;
      const lat = +f[2], lon = +f[3];
      if (!countries.has(f[0])) countries.set(f[0], countryName(f[0]) || f[0]);
      const key = `${Math.floor(lat)}:${Math.floor(lon)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push({ lat, lon, names: f[4], region: f[1] === '' ? null : +f[1], country: countries.get(f[0]) });
    });
    return index;
  }

  // -> { city, region, country, words } ou null
  function nearest(index, lat, lon) {
    const rad = Math.PI / 180, shrink = Math.max(0.05, Math.cos(lat * rad));
    const reach = Math.ceil(MAX_KM / (111.2 * shrink));
    let best = null, dist = MAX_KM;
    for (let y = Math.floor(lat) - 1; y <= Math.floor(lat) + 1; y++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const x = ((Math.floor(lon) + dx + 540) % 360) - 180;
        (index.cells.get(`${y}:${x}`) || []).forEach((p) => {
          const east = ((p.lon - lon + 540) % 360) - 180;
          const km = 111.2 * Math.hypot(p.lat - lat, east * shrink);
          if (km < dist) { dist = km; best = p; }
        });
      }
    }
    if (!best) return null;
    const region = best.region === null ? [] : index.regions[best.region] || [];
    const names = best.names.split('|');
    return { city: names[0], region: region[0] || '', country: best.country, words: [...names, ...region, best.country].join(' ') };
  }

  // "Curitiba, Paraná, Brasil"; sem repetir quando a região tem o nome da cidade
  const label = (p) => [p.city, p.region !== p.city && p.region, p.country].filter(Boolean).join(', ');

  const api = { gps, create, add, nearest, label, point };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Places = api;
})(typeof self !== 'undefined' ? self : this);

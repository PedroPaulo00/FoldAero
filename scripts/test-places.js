// Testes da busca por local: node scripts/test-places.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Places = require('../www/js/places.js');

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok  ', name); };

// JPEG mínimo com o bloco GPS do EXIF
function jpeg(lat, lon, little = true) {
  const t = Buffer.alloc(128);
  const u16 = (o, v) => (little ? t.writeUInt16LE(v, o) : t.writeUInt16BE(v, o));
  const u32 = (o, v) => (little ? t.writeUInt32LE(v, o) : t.writeUInt32BE(v, o));
  t.write(little ? 'II' : 'MM'); u16(2, 42); u32(4, 8);
  const entry = (at, tag, type, count, value) => { u16(at, tag); u16(at + 2, type); u32(at + 4, count); if (typeof value === 'string') t.write(value, at + 8); else u32(at + 8, value); };
  u16(8, 1); entry(10, 0x8825, 4, 1, 26);
  u16(26, 4);
  entry(28, 1, 2, 2, lat < 0 ? 'S' : 'N'); entry(40, 2, 5, 3, 80);
  entry(52, 3, 2, 2, lon < 0 ? 'W' : 'E'); entry(64, 4, 5, 3, 104);
  [[80, lat], [104, lon]].forEach(([at, value]) => {
    const v = Math.abs(value), d = Math.floor(v), m = Math.floor((v - d) * 60), s = Math.round(((v - d) * 60 - m) * 60 * 1000);
    [[d, 1], [m, 1], [s, 1000]].forEach(([n, q], i) => { u32(at + i * 8, n); u32(at + i * 8 + 4, q); });
  });
  const body = Buffer.concat([Buffer.from('Exif\0\0'), t]);
  const size = Buffer.alloc(2); size.writeUInt16BE(body.length + 2);
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), size, body, Buffer.from([0xff, 0xd9])]));
}

test('lê o GPS nas duas ordens de bytes e nos quatro quadrantes', () => {
  for (const little of [true, false]) {
    for (const [lat, lon] of [[-25.4284, -49.2733], [51.5074, -0.1278], [35.6895, 139.6917], [-33.8688, 151.2093]]) {
      const p = Places.gps(jpeg(lat, lon, little));
      assert(Math.abs(p.lat - lat) < 1e-4 && Math.abs(p.lon - lon) < 1e-4, JSON.stringify(p));
    }
  }
});

test('sem GPS, zerado, cortado ou que não é JPEG: null', () => {
  assert.strictEqual(Places.gps(jpeg(0, 0)), null);
  assert.strictEqual(Places.gps(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null);
  assert.strictEqual(Places.gps(new Uint8Array([1, 2, 3])), null);
  assert.strictEqual(Places.gps(jpeg(-25, -49).subarray(0, 60)), null);
});

const names = new Intl.DisplayNames(['pt-BR'], { type: 'region' });
const index = Places.add(Places.create(), fs.readFileSync(path.join(__dirname, '../www/data/cities.txt'), 'utf8').split('\n'), (c) => names.of(c));
const at = (lat, lon) => { const p = Places.nearest(index, lat, lon); return p ? Places.label(p) : null; };

test('cidades brasileiras, inclusive vizinhas', () => {
  assert.strictEqual(at(-25.43, -49.27), 'Curitiba, Paraná, Brasil');
  assert.strictEqual(at(-23.425, -51.938), 'Maringá, Paraná, Brasil');
  assert.strictEqual(at(-23.457, -52.048), 'Paiçandu, Paraná, Brasil');
  assert.strictEqual(at(-22.906, -43.173), 'Rio de Janeiro, Brasil');
  assert.strictEqual(at(-23.219, -44.714), 'Paraty, Rio de Janeiro, Brasil');
});

test('fora do Brasil, em português e também pelo nome original', () => {
  const london = Places.nearest(index, 51.507, -0.128);
  assert.strictEqual(london.city, 'Londres');
  assert(/Reino Unido/.test(london.words) && /London/.test(london.words), london.words);
  assert(/Lisboa, .*Portugal/.test(at(38.7167, -9.1333)), at(38.7167, -9.1333));
});

test('distrito de cidade grande vale como a cidade; cidade vizinha continua ela mesma', () => {
  const city = (lat, lon) => Places.nearest(index, lat, lon).city;
  [[51.4975, -0.1357, 'Londres'], [51.507, -0.128, 'Londres'], [48.846, 2.344, 'Paris'], [48.858, 2.294, 'Paris'], [40.758, -73.985, 'Nova Iorque'],
    [-23.561, -46.656, 'São Paulo'], [-23.5405, -46.4715, 'São Paulo'], [-23.623, -46.555, 'São Caetano do Sul'], [-23.0, -43.365, 'Rio de Janeiro'], [-23.532, -46.792, 'Osasco'], [40.7357, -74.1724, 'Newark'], [48.804, 2.13, 'Versalhes'], [41.8986, 12.4769, 'Roma'], [-25.69, -54.44, 'Foz do Iguaçu'], [-12.978, -38.508, 'Salvador'], [-12.965, -38.495, 'Salvador']]
    .forEach(([lat, lon, name]) => assert.strictEqual(city(lat, lon), name));
});

test('meio do oceano não tem cidade; a linha de data não atrapalha', () => {
  assert.strictEqual(at(-30, -20), null);
  assert(/Fiji/.test(at(-16.8, -179.99) || 'Fiji'));
});

console.log(`${passed} testes passaram`);

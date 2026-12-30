// Testes do leitor de fotos especiais, com arquivos montados aqui mesmo. Rodar: node scripts/test-special.js
const assert = require('assert');
const S = require('../www/js/special.js');

const text = (s) => Buffer.from(s, 'latin1');
const be = (n, size) => { const b = Buffer.alloc(size); b.writeUIntBE(n, 0, size); return b; };
const le = (n, size) => { const b = Buffer.alloc(size); b.writeUIntLE(n, 0, size); return b; };
const part = (marker, data) => Buffer.concat([Buffer.from([0xFF, marker]), be(data.length + 2, 2), data]);
const jpeg = (...parts) => Buffer.concat([Buffer.from([0xFF, 0xD8]), ...parts, part(0xDA, Buffer.alloc(6)), Buffer.alloc(3000, 7), Buffer.from([0xFF, 0xD9])]);
const xmp = (s) => part(0xE1, text('http://ns.adobe.com/xap/1.0/\0<rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" ' + s));
const box = (type, data) => Buffer.concat([be(data.length + 8, 4), text(type), data]);
const video = Buffer.concat([box('ftyp', text('isom')), Buffer.alloc(500, 9)]);
const item = (kind, length, padding = 0) => `<rdf:li><Container:Item Item:Semantic="${kind}" Item:Length="${length}" Item:Padding="${padding}"/></rdf:li>`;
const samsung = (blocks) => {
  let data = Buffer.alloc(0);
  const at = blocks.map(([type, name, value]) => {
    const b = Buffer.concat([le(0, 2), le(type, 2), le(name.length, 4), text(name), value]);
    const e = { type, start: data.length, size: b.length };
    data = Buffer.concat([data, b]);
    return e;
  });
  const dir = Buffer.concat([text('SEFH'), le(106, 4), le(at.length, 4), ...at.map((e) => Buffer.concat([le(0, 2), le(e.type, 2), le(data.length - e.start, 4), le(e.size, 4)]))]);
  return Buffer.concat([data, dir, le(dir.length, 4), text('SEFT')]);
};
let reads = 0;
const run = (b) => S.inspect({ size: b.length, read: async (o, n) => { reads += n; return new Uint8Array(b.subarray(o, o + n)); } });
const clip = (b, m) => b.subarray(m.start, m.start + m.length);

const tests = {
  async 'foto comum não tem nada'() {
    assert.deepStrictEqual(await run(jpeg()), {});
    assert.deepStrictEqual(await run(jpeg(xmp('xmp:Rating="5">'))), {});
    assert.deepStrictEqual(await run(Buffer.from('não é uma imagem de verdade')), {});
    assert.deepStrictEqual(await run(Buffer.alloc(3)), {});
  },
  async 'movimento: padrão do Google, com e sem outro item depois do vídeo'() {
    const f = Buffer.concat([jpeg(xmp(`GCamera:MotionPhoto="1">${item('Primary', 0)}${item('MotionPhoto', video.length)}`)), video]);
    assert(clip(f, (await run(f)).motion).equals(video));
    const g = Buffer.concat([jpeg(xmp(`GCamera:MotionPhoto="1">${item('Primary', 0)}${item('MotionPhoto', video.length, 4)}${item('Extra', 50)}`)), video, Buffer.alloc(54)]);
    assert(clip(g, (await run(g)).motion).equals(video));
  },
  async 'movimento: propriedades escritas como elementos'() {
    const li = `<rdf:li><Item:Semantic>MotionPhoto</Item:Semantic><Item:Length>${video.length}</Item:Length></rdf:li>`;
    const f = Buffer.concat([jpeg(xmp(`><GCamera:MotionPhoto>1</GCamera:MotionPhoto>${li}`)), video]);
    assert(clip(f, (await run(f)).motion).equals(video));
  },
  async 'movimento: formato antigo (MicroVideo)'() {
    const f = Buffer.concat([jpeg(xmp(`GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${video.length}">`)), video]);
    assert(clip(f, (await run(f)).motion).equals(video));
  },
  async 'movimento: Samsung sem XMP, e com tamanho errado no XMP'() {
    const end = samsung([[0x0a01, 'Image_UTC_Data', text('179')], [0x0a30, 'MotionPhoto_Data', video]]);
    for (const head of [jpeg(), jpeg(xmp(`GCamera:MotionPhoto="1">${item('MotionPhoto', 77)}`))]) {
      const f = Buffer.concat([head, end]);
      assert(clip(f, (await run(f)).motion).equals(video));
    }
    assert.deepStrictEqual(await run(Buffer.concat([jpeg(), samsung([[0x0a01, 'Image_UTC_Data', text('179')]])])), {});
  },
  async 'movimento: HEIC'() {
    const f = Buffer.concat([box('ftyp', text('heic')), box('meta', Buffer.alloc(90)), box('mdat', Buffer.alloc(200000)), box('mpvd', video)]);
    assert(clip(f, (await run(f)).motion).equals(video));
    assert.deepStrictEqual(await run(f.subarray(0, f.length - video.length - 8)), {});
  },
  async 'movimento: vídeo removido por outro app não é anunciado'() {
    assert.deepStrictEqual(await run(jpeg(xmp(`GCamera:MotionPhoto="1">${item('MotionPhoto', video.length)}`))), {});
    assert.deepStrictEqual(await run(jpeg(xmp(`GCamera:MicroVideo="1" GCamera:MicroVideoOffset="99999999">`))), {});
  },
  async 'Ultra HDR pelo XMP e pelo padrão ISO'() {
    assert.deepStrictEqual(await run(jpeg(xmp('hdrgm:Version="1.0">'))), { hdr: true });
    assert.deepStrictEqual(await run(jpeg(part(0xE2, text('urn:iso:std:iso:ts:21496:-1\0abcd')))), { hdr: true });
    assert.deepStrictEqual(await run(jpeg(part(0xE2, text('ICC_PROFILE\0abcdefghijklmnopqrstuvwxyz')))), {});
  },
  async 'panorama inteiro, parcial, com direção inicial e desligado'() {
    const g = (s) => run(jpeg(xmp(`GPano:ProjectionType="equirectangular" ${s}>`)));
    assert.deepStrictEqual((await g('')).pano, { area: { x: 0, y: 0, w: 1, h: 1 }, around: true, heading: null });
    const crop = 'GPano:FullPanoWidthPixels="4000" GPano:FullPanoHeightPixels="2000" GPano:CroppedAreaImageWidthPixels="1000" GPano:CroppedAreaImageHeightPixels="500" GPano:CroppedAreaLeftPixels="2000" GPano:CroppedAreaTopPixels="750"';
    assert.deepStrictEqual((await g(crop)).pano, { area: { x: 0.5, y: 0.375, w: 0.25, h: 0.25 }, around: false, heading: null });
    assert.strictEqual((await g('GPano:PoseHeadingDegrees="100" GPano:InitialViewHeadingDegrees="130"')).pano.heading, 30);
    assert.strictEqual((await g('GPano:UsePanoramaViewer="False"')).pano, undefined);
    assert.strictEqual((await run(jpeg(xmp('GPano:ProjectionType="cylindrical">')))).pano, undefined);
  },
  async 'metadados grandes antes do XMP, sem ler a imagem inteira'() {
    const big = Array.from({ length: 5 }, () => part(0xE1, Buffer.concat([text('Exif\0\0'), Buffer.alloc(65000)])));
    const f = Buffer.concat([jpeg(...big, xmp(`GCamera:MotionPhoto="1">${item('MotionPhoto', video.length)}`)), Buffer.alloc(9e6), video]);
    reads = 0;
    assert(clip(f, (await run(f)).motion).equals(video));
    assert(reads < 1e6, `leu ${reads} bytes`);
  },
  async 'rajada: nomes de cada fabricante'() {
    const same = (...names) => assert.strictEqual(new Set(names.map((n) => S.burstName(n).key)).size, 1, names[0]);
    same('IMG_20231014_183246_BURST001_COVER.jpg', 'IMG_20231014_183246_BURST002.jpg');
    same('00001IMG_00001_BURST20171111030039475_COVER.jpg', '00002IMG_00002_BURST20171111030039475.jpg');
    same('DSC_0001_BURST20230709220904977.JPG', 'DSC_0035_BURST20230709220904977_COVER.JPG');
    same('PXL_20231014_183246123.BURST-01.COVER.jpg', 'PXL_20231014_183246123.BURST-02.jpg');
    same('20231207_101605_001.jpg', '20231207_101605_012.jpg');
    assert.strictEqual(S.burstName('00012IMG_00012_BURST20171111030039475.jpg').order, 12);
    ['IMG_20231014_183246.jpg', '20231207_101605.jpg', 'Sunburst.jpg', 'burst.jpg', 'PXL_20231014_183246123.MP.jpg', '20231207_101605(0).jpg', null].forEach((n) => assert.strictEqual(S.burstName(n), null, n));
  },
  async 'rajada: agrupa por pasta, exige fotos suficientes e escolhe a capa'() {
    const mk = (name, more) => ({ id: name + (more && more.album || ''), name, type: 'image', album: 'Câmera', ...more });
    const b = [1, 2, 3].map((i) => mk(`IMG_1_BURST00${i}${i === 2 ? '_COVER' : ''}.jpg`));
    const list = [mk('x.jpg'), b[2], b[1], mk('y.jpg'), b[0], mk('IMG_1_BURST004.jpg', { album: 'Outra' }), mk('20231207_101605_001.jpg'), mk('20231207_101605_002.jpg')];
    const map = S.bursts(list);
    assert.strictEqual(map.size, 3);
    assert.deepStrictEqual(map.get(b[0].id).items, b);
    assert.deepStrictEqual(S.stack(list, map).map((i) => i.name), ['x.jpg', b[1].name, 'y.jpg', 'IMG_1_BURST004.jpg', '20231207_101605_001.jpg', '20231207_101605_002.jpg']);
    b[0].favorite = true;
    assert.strictEqual(S.bursts(list).get(b[1].id).cover, b[0]);
  }
};

(async () => {
  for (const [name, fn] of Object.entries(tests)) {
    await fn();
    console.log('ok  ', name);
  }
  console.log(`${Object.keys(tests).length} testes passaram`);
})().catch((e) => { console.error('FALHA', e); process.exit(1); });

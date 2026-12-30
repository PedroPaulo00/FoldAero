// Tela "Widgets": escolhe a mídia e a aparência dos widgets da tela inicial (só Android).
// As contas de encaixe, vidro e brilho são as mesmas de WidgetRenderer.java: mude as duas juntas.
window.WidgetStudio = (app) => {
  'use strict';
  const { NM, el, icon, dialog, toast, plural, byId, active, isLocked, thumbSrc, fullSrc, displayName, hexToHsl, hslToHex, colors, rerender } = app;
  const DEFAULTS = { fit: 'fill', bg: 'glass', color: '#5aa9ff', zoom: 100, x: 0, y: 0, gloss: 50, start: 0 };
  const FITS = [['fill', 'Preencher'], ['fit', 'Ajustar']];
  const BACKS = [['none', 'Transparente'], ['glass', 'Vidro'], ['white', 'Branco'], ['black', 'Preto']];
  const KINDS = [['', 'Tudo'], ['image', 'Fotos'], ['video', 'Vídeos'], ['gif', 'GIFs']];
  const KIND_NAME = { image: 'Foto', video: 'Vídeo', gif: 'GIF' };
  const PAGE = 60;
  const RADIUS = 16;

  let info = { items: [], sizes: {}, canPin: false, loop: 6 };
  let edit = { id: null, size: '2x2', look: { ...DEFAULTS } };
  let saved = JSON.stringify(edit.look); // para saber se há mudança a aplicar
  let busy = false;
  let pinned = false; // pedido de widget novo à espera da resposta da pessoa
  let media = null; // { key, node, w, h } em uso na prévia
  let ui = null;

  const itemOf = (look) => (look && look.id ? byId('d:' + look.id) : null);
  const dirty = () => JSON.stringify(edit.look) !== saved;
  const boxSize = () => {
    const w = edit.id != null && info.items.find((i) => i.id === edit.id);
    return w || info.sizes[edit.size] || { w: 130, h: 184 };
  };

  /* ---------- Contas da prévia ---------- */

  const limits = () => ({ min: edit.look.fit === 'fit' ? 25 : 100, max: 400 });

  function place(W, H, mw, mh) {
    const { fit, zoom, x, y } = edit.look;
    const fill = fit !== 'fit';
    const k = (fill ? Math.max(W / mw, H / mh) : Math.min(W / mw, H / mh)) * zoom / 100;
    const dw = mw * k, dh = mh * k;
    const reach = (size, box) => (fill ? Math.max(0, size - box) / 2 : Math.max(size, box) / 2);
    const rx = reach(dw, W), ry = reach(dh, H);
    return { left: W / 2 + x / 100 * rx - dw / 2, top: H / 2 + y / 100 * ry - dh / 2, w: dw, h: dh, rx, ry };
  }

  function rgba(hex, other, k, a) {
    const n = parseInt(hex.slice(1), 16);
    const c = [n >> 16 & 255, n >> 8 & 255, n & 255].map((v) => Math.round(v + (other - v) * k));
    return `rgba(${c.join(',')},${a})`;
  }

  function paint() {
    if (!ui) return;
    const { look } = edit;
    const { w: W, h: H } = boxSize();
    const room = Math.min(1.6, (Math.min(ui.desk.clientWidth || 320, 480) - 32) / W, 230 / H);
    ui.box.style.cssText = `width:${W}px;height:${H}px;zoom:${room}`;
    const clear = look.bg === 'none';
    const framed = !clear || look.fit !== 'fit';
    const radius = Math.min(RADIUS, Math.min(W, H) / 4);
    ui.box.style.borderRadius = framed ? radius + 'px' : '0';
    const c = look.color;
    ui.box.style.background = look.bg === 'white' ? '#fff' : look.bg === 'black' ? '#000' : clear ? 'none'
      : `linear-gradient(180deg, ${rgba(c, 255, .55, .62)}, ${rgba(c, 255, .15, .42)} 48%, ${rgba(c, 255, 0, .36)} 50%, ${rgba(c, 255, .3, .5)})`;

    const ready = media && media.w;
    const p = ready ? place(W, H, media.w, media.h) : { left: 0, top: 0, w: W, h: H, rx: 0, ry: 0 };
    if (media) Object.assign(media.node.style, { left: p.left + 'px', top: p.top + 'px', width: p.w + 'px', height: p.h + 'px', visibility: ready ? '' : 'hidden' });

    // Sem fundo, o brilho fica só sobre a própria imagem
    const g = look.gloss / 100;
    const on = clear ? { l: Math.max(0, p.left), t: Math.max(0, p.top), r: Math.min(W, p.left + p.w), b: Math.min(H, p.top + p.h) } : { l: 0, t: 0, r: W, b: H };
    ui.layer.hidden = !g || !ready || on.r <= on.l || on.b <= on.t;
    Object.assign(ui.layer.style, { left: on.l + 'px', top: on.t + 'px', width: on.r - on.l + 'px', height: on.b - on.t + 'px' });
    const mask = clear && media && media.mask;
    ui.layer.style.webkitMask = mask ? `url("${mask}") ${p.left - on.l}px ${p.top - on.t}px / ${p.w}px ${p.h}px no-repeat` : 'none';
    ui.shine.style.background = `linear-gradient(180deg, rgba(255,255,255,${.7 * g}) 54.5%, rgba(255,255,255,${.14 * g}))`;
    ui.glow.style.background = `linear-gradient(180deg, rgba(255,255,255,0), rgba(255,255,255,${.24 * g}))`;
    ui.edge.style.borderRadius = radius + 'px';
    ui.edge.style.boxShadow = look.bg === 'glass' ? `inset 0 0 0 1px ${rgba(c, 0, .5, .55)}, inset 0 0 0 2px rgba(255,255,255,.65)`
      : framed && g ? `inset 0 0 0 1px rgba(255,255,255,${.5 * g})` : 'none';

    const { min } = limits();
    ui.zoom.input.min = min;
    ui.x.input.disabled = !ready || p.rx < .5;
    ui.y.input.disabled = !ready || p.ry < .5;
    ui.still.hidden = !ready || look.fit === 'fit' || !(ui.x.input.disabled && ui.y.input.disabled);
    ['zoom', 'x', 'y', 'gloss'].forEach((k) => {
      ui[k].input.value = look[k];
      ui[k].out.textContent = look[k] + (k === 'zoom' || k === 'gloss' ? '%' : '');
    });
    ui.start.input.value = look.start;
    ui.start.out.textContent = `${look.start} s`;
  }

  /* ---------- Mídia da prévia ---------- */

  function dropMedia() {
    if (!media) return;
    media.node.removeAttribute('src'); // solta o vídeo
    media.node.remove();
    if (media.url) URL.revokeObjectURL(media.url);
    media = null;
  }

  // Fora da aba, a prévia não fica com o vídeo aberto nem com o GIF na memória
  function leave() {
    dropMedia();
    ui = null;
  }

  function loadMedia() {
    const it = itemOf(edit.look);
    const key = it ? it.id + ':' + it.mod : '';
    if (media && media.key === key) return;
    dropMedia();
    ui.box.classList.toggle('empty', !it);
    if (!it) return;
    const now = media = { key, node: null, w: 0, h: 0, mask: null };
    const image = (src, w, h) => {
      const img = now.node = el('img', { class: 'wg-media', alt: '', draggable: 'false' });
      img.addEventListener('load', () => {
        if (media !== now) return;
        now.w = w || img.naturalWidth; now.h = h || img.naturalHeight;
        now.mask = it.type === 'video' ? null : img.src;
        paint();
      });
      img.onerror = () => { img.onerror = null; img.src = NM.thumbUrl(it, 1080); };
      img.src = src;
      ui.box.prepend(img);
    };
    if (it.type === 'gif') {
      // Pelo mesmo endereço em memória, a imagem e o recorte do brilho animam juntos
      now.node = el('img', { class: 'wg-media' });
      fetch(fullSrc(it)).then((r) => r.blob()).then((blob) => {
        if (media !== now) return;
        now.url = URL.createObjectURL(blob);
        image(now.url);
      }).catch(() => { if (media === now) image(NM.thumbUrl(it, 1080)); });
      return;
    }
    if (it.type !== 'video') { image(fullSrc(it)); return; }
    const v = now.node = el('video', { class: 'wg-media', muted: true, playsinline: true, poster: NM.thumbUrl(it, 1080) });
    v.muted = true;
    v.addEventListener('loadedmetadata', () => {
      if (media !== now) return;
      now.w = v.videoWidth; now.h = v.videoHeight;
      if (!now.w) return v.onerror();
      v.currentTime = edit.look.start;
      v.play().catch(() => {});
      paint();
    });
    // Repete só o trecho que vai para o widget
    v.addEventListener('timeupdate', () => {
      if (v.currentTime >= edit.look.start + info.loop || v.currentTime < edit.look.start - .5) v.currentTime = edit.look.start;
    });
    v.addEventListener('ended', () => { v.currentTime = edit.look.start; v.play().catch(() => {}); });
    // Formato que esta tela não toca: mostra o quadro parado
    v.onerror = () => { if (media === now) { v.onerror = null; v.remove(); image(NM.thumbUrl(it, 1080)); } };
    v.src = fullSrc(it);
    ui.box.prepend(v);
  }

  /* ---------- Escolher a mídia ---------- */

  function choose() {
    const all = active().filter((i) => i.src === 'device' && !isLocked(i.album));
    const box = el('div', { class: 'cover-grid' });
    const tabs = el('div', { class: 'view-row wg-kinds' });
    const body = el('div');
    body.append(tabs, box);
    const d = dialog({ title: 'Foto, vídeo ou GIF', icon: 'i-photos', message: all.length ? '' : 'Nenhum item na galeria.', body, buttons: [{ label: 'Cancelar', value: null }] });
    let list = all, shown = 0;
    const more = () => {
      list.slice(shown, shown + PAGE).forEach((i) => {
        box.append(el('button', { type: 'button', 'aria-label': `${KIND_NAME[i.type]}: ${displayName(i)}`, onclick: () => { d.close(true); pick(i); } },
          `<img src="${thumbSrc(i)}" alt="" loading="lazy">${i.type === 'image' ? '' : `<small>${KIND_NAME[i.type]}</small>`}`));
      });
      shown += PAGE;
    };
    const filter = (kind) => {
      list = kind ? all.filter((i) => i.type === kind) : all;
      shown = 0;
      box.innerHTML = '';
      box.scrollTop = 0;
      tabs.querySelectorAll('.chip').forEach((b) => b.classList.toggle('on', b.dataset.kind === kind));
      more();
    };
    KINDS.forEach(([kind, label]) => {
      if (!kind || all.some((i) => i.type === kind)) tabs.append(el('button', { class: 'chip', type: 'button', 'data-kind': kind, onclick: () => filter(kind) }, label));
    });
    box.addEventListener('scroll', () => { if (shown < list.length && box.scrollTop + box.clientHeight > box.scrollHeight - 200) more(); }, { passive: true });
    filter('');
  }

  function pick(it) {
    Object.assign(edit.look, { id: it.nid, type: it.type, mime: it.mime, name: displayName(it), album: it.album, zoom: 100, x: 0, y: 0, start: 0 });
    rerender();
  }

  /* ---------- Tela ---------- */

  function open(id) {
    const w = id == null ? null : info.items.find((i) => i.id === id);
    edit = { id: w ? w.id : null, size: edit.size, look: { ...DEFAULTS, ...((w && w.look) || {}) } };
    saved = w && w.look ? JSON.stringify(edit.look) : '';
    rerender();
  }

  const chips = (options, value, onpick) => {
    const row = el('div', { class: 'view-row', role: 'group' });
    options.forEach(([v, label]) => row.append(el('button', { class: 'chip' + (v === value ? ' on' : ''), type: 'button', 'aria-pressed': String(v === value), onclick: () => onpick(v) }, label)));
    return row;
  };

  function slider(label, min, max, key) {
    const input = el('input', { type: 'range', min, max, step: 1, 'aria-label': label });
    const out = el('output');
    const row = el('label', {}, `<span>${label}</span>`);
    row.append(input, out);
    input.addEventListener('input', () => {
      edit.look[key] = +input.value;
      if (key === 'start' && media && media.node.tagName === 'VIDEO') media.node.currentTime = edit.look.start;
      paint();
      app.commands();
    });
    return { row, input, out };
  }

  function colorPicker() {
    const box = el('div', { class: 'wg-color' });
    const swatches = el('div', { class: 'swatches' });
    const bars = el('div', { class: 'sliders' });
    const bar = (label, min, max) => {
      const input = el('input', { type: 'range', min, max, step: 1, 'aria-label': label });
      const row = el('label', {}, `<span>${label}</span>`);
      row.append(input);
      bars.append(row);
      return input;
    };
    const hue = bar('Matiz', 0, 359), sat = bar('Saturação', 0, 100), lum = bar('Brilho', 5, 95);
    let [h, s, l] = hexToHsl(edit.look.color);
    const show = () => {
      hue.value = h; sat.value = s; lum.value = l;
      sat.style.background = `linear-gradient(90deg, ${hslToHex(h, 0, l)}, ${hslToHex(h, 100, l)})`;
      lum.style.background = `linear-gradient(90deg, ${hslToHex(h, s, 5)}, ${hslToHex(h, s, 50)}, ${hslToHex(h, s, 95)})`;
      swatches.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('on', b.dataset.c === edit.look.color));
      paint();
      app.commands();
    };
    colors.forEach(([label, c]) => swatches.append(el('button', {
      class: 'swatch', type: 'button', title: label, 'aria-label': label, 'data-c': c, style: `background:${c}`,
      onclick: () => { edit.look.color = c; [h, s, l] = hexToHsl(c); show(); }
    })));
    [hue, sat, lum].forEach((i) => i.addEventListener('input', () => {
      h = +hue.value; s = +sat.value; l = +lum.value;
      edit.look.color = hslToHex(h, s, l);
      show();
    }));
    box.append(swatches, bars);
    return { box, show };
  }

  function render(content) {
    if (edit.id != null && !info.items.some((i) => i.id === edit.id)) { edit.id = null; saved = ''; }
    const { look } = edit;
    const it = itemOf(look);
    const page = el('div', { class: 'wg' });
    ui = {
      desk: el('div', { class: 'wg-desk' }), box: el('div', { class: 'wg-box' }),
      layer: el('div', { class: 'wg-gloss' }, '<span class="wg-shine"></span><span class="wg-glow"></span>'), edge: el('div', { class: 'wg-edge' })
    };
    ui.shine = ui.layer.firstChild;
    ui.glow = ui.layer.lastChild;
    ui.box.append(ui.layer, ui.edge, el('button', { class: 'wg-pick', type: 'button', onclick: choose }, `${icon('i-photos')}<span>Escolher</span>`));
    ui.desk.append(ui.box);
    dropMedia();

    if (info.items.length) {
      const strip = el('div', { class: 'wg-list', role: 'group', 'aria-label': 'Widgets na tela inicial' });
      strip.append(el('button', { class: 'wg-item' + (edit.id == null ? ' on' : ''), type: 'button', onclick: () => open(null) }, `${icon('i-import')}<span>Novo</span>`));
      info.items.forEach((w, n) => {
        const of = itemOf(w.look);
        const b = el('button', { class: 'wg-item' + (edit.id === w.id ? ' on' : ''), type: 'button', onclick: () => open(w.id) },
          `${of ? `<img src="${thumbSrc(of)}" alt="">` : icon('i-photos')}<span>${of ? `Widget ${n + 1}` : 'Vazio'}</span>`);
        strip.append(b);
      });
      page.append(strip);
    }
    page.append(ui.desk);

    const form = el('div', { class: 'wg-form view-pick' });
    const group = (title, ...nodes) => form.append(el('h4', {}, title), ...nodes);
    const set = (key) => (v) => {
      look[key] = v;
      if (key === 'fit') look.zoom = Math.max(limits().min, look.zoom);
      rerender();
    };
    if (edit.id == null) {
      group('Tamanho', chips(Object.keys(info.sizes).map((s) => [s, s.replace('x', '×')]), edit.size, (s) => { edit.size = s; rerender(); }));
    }
    form.append(el('p', { class: 'wg-note' }, edit.id == null
      ? 'Depois de colocado, toque e segure o widget na tela inicial e arraste as bordas para mudar o tamanho.'
      : 'Para mudar o tamanho, toque e segure o widget na tela inicial e arraste as bordas.'));
    group('Encaixe', chips(FITS, look.fit, set('fit')));
    group('Fundo', chips(BACKS, look.bg, set('bg')));
    const picker = look.bg === 'glass' ? colorPicker() : null;
    if (picker) form.append(picker.box);

    const sliders = el('div', { class: 'wg-sliders' });
    ui.zoom = slider('Zoom', limits().min, limits().max, 'zoom');
    ui.x = slider('Posição X', -100, 100, 'x');
    ui.y = slider('Posição Y', -100, 100, 'y');
    ui.gloss = slider('Brilho glossy', 0, 100, 'gloss');
    const length = it && it.type === 'video' && it.duration ? Math.floor(it.duration - 1) : 0;
    ui.start = slider('Início', 0, Math.max(1, length), 'start');
    ui.still = el('p', { class: 'wg-note' }, 'Para mover a imagem, aumente o zoom ou use "Ajustar".');
    sliders.append(ui.zoom.row, ui.x.row, ui.y.row, ui.still, ui.gloss.row);
    if (length > info.loop - 1) sliders.append(ui.start.row);
    form.append(el('h4', {}, 'Ajustes'), sliders);
    if (it && it.type === 'video') form.append(el('p', { class: 'wg-note' }, `O widget repete até ${info.loop} segundos do vídeo, sem som.`));
    page.append(form);
    content.append(page);
    loadMedia();
    if (picker) picker.show();
    else paint();
  }

  /* ---------- Ações ---------- */

  async function apply() {
    if (busy || !itemOf(edit.look)) return;
    const { id, size } = edit;
    const look = { ...edit.look };
    busy = true;
    app.commands();
    try {
      if (id == null) {
        const r = await NM.widgets.pin(size, look);
        if (!r.asked) throw new Error('recusado');
        pinned = true;
      } else {
        const r = await NM.widgets.save(id, look);
        saved = JSON.stringify(look);
        const still = look.type !== 'image' && r.frames < 2;
        toast('Widget atualizado', still ? 'Este arquivo não pôde ser animado: aparece parado.' : r.frames > 1 ? `Animação com ${plural(r.frames, 'quadro', 'quadros')}.` : 'A tela inicial já mostra a mudança.', 'i-photos');
      }
    } catch (e) {
      if (e && e.code === 'GONE') toast('Widget removido', 'Ele não está mais na tela inicial.', 'i-warning');
      else toast('Não foi possível aplicar', (e && e.message !== 'recusado' && e.message) || 'A tela inicial não aceitou o widget.', 'i-warning', 5000);
    }
    busy = false;
    await refresh();
  }

  function howTo() {
    dialog({
      title: 'Colocar o widget', icon: 'i-info',
      message: 'Esta tela inicial não aceita widgets enviados pelo app.',
      detail: 'Toque e segure um espaço vazio da tela inicial, abra "Widgets", procure o FoldAero e arraste o tamanho desejado. Depois, toque nele para escolher a foto.',
      buttons: [{ label: 'OK', value: true, primary: true }]
    });
  }

  function commands(bar, cmd) {
    const it = itemOf(edit.look);
    bar.append(
      cmd(it ? 'Trocar mídia' : 'Escolher mídia', 'i-photos', choose, { disabled: busy, cls: 'labeled' }),
      el('span', { class: 'cmd-spacer' }),
      edit.id == null
        ? cmd(busy ? 'Preparando…' : 'Colocar na tela inicial', 'i-check', info.canPin ? apply : howTo, { disabled: busy || !it, cls: 'labeled' })
        : cmd(busy ? 'Aplicando…' : 'Aplicar', 'i-check', apply, { disabled: busy || !it || !dirty(), cls: 'labeled' })
    );
  }

  async function refresh() {
    const known = new Set(info.items.filter((i) => i.look).map((i) => i.id));
    info = await NM.widgets.list();
    // O widget recém-colocado passa a ser o que está em edição
    const fresh = info.items.filter((i) => !known.has(i.id) && i.look);
    if (pinned && edit.id == null && fresh.length === 1 && String(fresh[0].look.id) === String(edit.look.id)) {
      pinned = false;
      edit.id = fresh[0].id;
      saved = JSON.stringify(edit.look);
    }
    app.refreshed();
  }

  /* ---------- Proteção ---------- */

  // Foto excluída, ocultada ou trancada não pode continuar à vista na tela inicial
  async function check() {
    const gone = info.items.filter((w) => {
      if (!w.look) return false;
      const it = itemOf(w.look);
      return !it || it.deletedAt || isLocked(it.album);
    });
    if (!gone.length) return;
    await NM.widgets.clear(gone.map((w) => w.id));
    toast('Widget esvaziado', 'A foto dele saiu da galeria ou foi protegida.', 'i-info', 5000);
    await refresh();
  }

  return { render, leave, paint, commands, refresh, check, open, count: () => info.items.length };
};

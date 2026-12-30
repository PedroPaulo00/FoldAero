// FoldAero — lógica principal: roteamento, grade, álbuns, pastas, favoritos, lixeira e visualizador.
(() => {
  'use strict';

  const APP_VERSION = '2.0';
  const GITHUB_URL = 'https://github.com/PedroPaulo00/FoldAero';
  const TRASH_DAYS = 30;
  const CHUNK = 72;
  const FIRST_PAGE = 300; // mídias mostradas antes de a galeria inteira terminar de carregar
  const DAY = 86400000;
  const ALBUM_ORDER = ['Câmera', 'Screenshots', 'Downloads', 'WhatsApp', 'Imagens de Exemplo'];
  const THEMES = [
    { id: 'light', label: 'Claro', bar: '#1c6fb8', dot: 'linear-gradient(135deg, #fff, #bcd9f2)' },
    { id: 'dark', label: 'Escuro', bar: '#000000', dot: 'linear-gradient(135deg, #4b4f58, #050506)' },
    { id: 'pink', label: 'Rosa', bar: '#c8417f', dot: 'linear-gradient(135deg, #ffd3e6, #d94c8e)' },
    { id: 'green', label: 'Verde', bar: '#2e7d32', dot: 'linear-gradient(135deg, #cdf2b4, #2e7d32)' }
  ];
  const TABS = { geral: 'Geral', albuns: 'Álbuns', favoritos: 'Favoritos', lixeira: 'Lixeira', ocultos: 'Pasta oculta', limpeza: 'Limpeza Inteligente', widgets: 'Widgets' };
  const MAX_SHARE = 200; // acima disso o Android pode recusar a lista de arquivos
  const MAX_WIDE_COLS = 14;
  const FAVORITE_BATCH = 500; // o Android recusa pedidos grandes demais
  const PLAYER_QUEUE_SIDE = 200;
  const NM = window.NativeMedia; // null no navegador
  const IS_NATIVE = !!NM;

  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, attrs = {}, html = '') => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    if (html) n.innerHTML = html;
    return n;
  };
  const icon = (id, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* armazenamento indisponível */ } }
  };

  const ui = {
    content: $('#content'),
    commandbar: $('#commandbar'),
    statusbar: $('#statusbar'),
    breadcrumb: $('#breadcrumb'),
    back: $('#btn-back'),
    start: $('#btn-start'),
    startMenu: $('#start-menu'),
    viewer: $('#viewer'),
    stage: $('#v-stage'),
    vbar: $('#v-bar'),
    modal: $('#modal'),
    balloon: $('#balloon'),
    fileInput: $('#file-input'),
    folderInput: $('#folder-input')
  };

  const state = {
    items: [],
    index: new Map(),
    meta: new Map(),
    folders: [],
    route: { tab: 'geral', album: null, folder: null },
    search: { open: false, text: '', from: '', to: '' },
    sort: store.get('dv-sort', 'new'),
    stack: store.get('dv-stack', '1') !== '0',
    filter: { kind: '', fav: false }, // vale só para a tela atual
    organizing: false, // tela de Álbuns no modo de organizar
    selecting: false,
    selected: new Set(),
    pickFor: null, // { folder } ou { album } que está recebendo itens (modo "Adicionar")
    pick: null, // outro app pediu uma foto ou vídeo: { multiple, mimes }
    lock: { configured: false, kind: '', appLock: false, hiddenLock: false, biometricEnabled: false, biometricAvailable: false, folders: [], appLocked: false, foldersLocked: false, retryAfter: 0 },
    cols: Math.min(6, Math.max(2, +store.get('dv-cols', 4) || 4)),
    rendered: 0,
    observer: null,
    loading: true,
    complete: false, // a lista tem a galeria inteira (e não só a primeira página)
    access: 'granted', // app nativo: granted | limited | prompt | denied
    askedAccess: false,
    forceRoute: false,
    albumColors: (() => { try { return JSON.parse(store.get('dv-album-colors', '{}')) || {}; } catch (e) { return {}; } })(),
    version: 0,
    modalCancel: null,
    cleanup: {
      scanning: false, done: false, progress: null, failed: 0, res: null, key: '', rev: 0, loading: false,
      filter: null, list: [], heads: new Map(), keepers: new Set(), days: 60
    }
  };

  /* ======================= Utilidades ======================= */

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const fmtDate = (t) => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmtClock = (s) => {
    s = Math.max(0, Math.round(s) || 0);
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  };
  const fmtDuration = (s) => (s && isFinite(s) ? fmtClock(s) : '');
  const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const fmtSize = (b) => {
    if (b < 1024) return `${b} B`;
    const [v, unit] = b < 1048576 ? [b / 1024, 'KB'] : b < 1073741824 ? [b / 1048576, 'MB'] : [b / 1073741824, 'GB'];
    return `${v.toLocaleString('pt-BR', { maximumFractionDigits: v < 100 ? 1 : 0 })} ${unit}`;
  };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const daysLeft = (it) => Math.max(0, Math.ceil(((it.expires || it.deletedAt + TRASH_DAYS * DAY) - Date.now()) / DAY));
  const byDate = (a, b) => b.date - a.date;
  const byId = (id) => state.index.get(id);
  const displayName = (it) => it.name || fmtDate(it.date);

  const fmtDay = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  const fmtMonth = new Intl.DateTimeFormat('pt-BR', { month: 'long' });

  // Agrupamento: dias no mês atual, meses no ano atual e anos nos anos anteriores
  function grouper() {
    const now = new Date();
    const cy = now.getFullYear(), cm = now.getMonth(), cd = now.getDate();
    const yesterday = new Date(cy, cm, cd - 1);
    return {
      key(t) {
        const d = new Date(t);
        const y = d.getFullYear(), m = d.getMonth();
        if (y > cy || (y === cy && m >= cm)) return `d${y}-${m}-${d.getDate()}`;
        if (y === cy) return `m${m}`;
        return `y${y}`;
      },
      label(key, t) {
        const d = new Date(t);
        if (key[0] === 'y') return String(d.getFullYear());
        if (key[0] === 'm') return capitalize(fmtMonth.format(d));
        if (d.getFullYear() === cy && d.getMonth() === cm && d.getDate() === cd) return 'Hoje';
        if (d.getFullYear() === yesterday.getFullYear() && d.getMonth() === yesterday.getMonth() && d.getDate() === yesterday.getDate()) return 'Ontem';
        return capitalize(fmtDay.format(d));
      }
    };
  }

  function summary(list) {
    const c = { image: 0, gif: 0, video: 0 };
    list.forEach((i) => c[i.type]++);
    const parts = [];
    if (c.image) parts.push(plural(c.image, 'foto', 'fotos'));
    if (c.video) parts.push(plural(c.video, 'vídeo', 'vídeos'));
    if (c.gif) parts.push(plural(c.gif, 'GIF', 'GIFs'));
    return parts.join(', ');
  }

  /* ======================= Dados e caches ======================= */

  // Toda mudança de dados incrementa a versão e invalida as listas memorizadas
  const memoStore = new Map();
  function changed() {
    state.version++;
    memoStore.clear(); // senão as listas antigas ficam na memória até serem pedidas de novo
    guardWidgets();
  }

  function setItems(items) {
    state.items = items;
    state.index = new Map(items.map((i) => [i.id, i]));
    changed();
    pruneSelection();
  }

  // O que saiu desta lista (excluído, restaurado ou trancado) não pode continuar marcado: uma ação o atingiria sem ser visto
  function pruneSelection() {
    const inTrash = state.route.tab === 'lixeira';
    state.selected.forEach((id) => {
      const i = byId(id);
      if (!i || !!i.deletedAt !== inTrash || (i.src !== 'hidden' && lockedAlbum(i.album))) state.selected.delete(id);
    });
  }

  function memo(name, fn) {
    const m = memoStore.get(name);
    if (m && m.v === state.version) return m.val;
    const val = fn();
    memoStore.set(name, { v: state.version, val });
    return val;
  }

  const lockedAlbum = (name) => state.lock.foldersLocked && state.lock.folders.includes(name);
  const pickable = (i) => !state.pick || state.pick.mimes.some((m) => m === '*/*' || m === i.mime || (m.endsWith('/*') && (i.mime || '').startsWith(m.slice(0, -1))));
  const active = () => memo('active', () => state.items.filter((i) => !i.deletedAt && i.src !== 'hidden' && !lockedAlbum(i.album) && pickable(i)).sort(byDate));
  const hiddenItems = () => memo('hidden', () => state.items.filter((i) => i.src === 'hidden').sort(byDate));
  const trashed = () => memo('trash', () => state.items.filter((i) => i.deletedAt && !lockedAlbum(i.album)).sort((a, b) => b.deletedAt - a.deletedAt));
  const folderById = (id) => state.folders.find((f) => f.id === id);
  const folderItems = (f) => memo('f:' + f.id, () => f.items.map(byId).filter((i) => i && !i.deletedAt).sort(byDate));
  const sortedFolders = () => memo('folders', () => [...state.folders].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')));

  function albumsList() {
    return memo('albums', () => {
      const map = new Map();
      active().forEach((i) => {
        if (!map.has(i.album)) map.set(i.album, []);
        map.get(i.album).push(i);
      });
      const rank = (n) => { const r = ALBUM_ORDER.indexOf(n); return r < 0 ? 99 : r; };
      return [...map.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0], 'pt-BR'));
    });
  }

  const normalize = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const searching = () => { const s = state.search; return s.open && !!(s.text.trim() || s.from || s.to); };
  const startOfDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };

  const SHOT_NAME = /screen[ _-]?shot|captura(s)? de tela|^captura|^scr[_-]/;
  const isShot = (i) => i.type === 'image' && (SHOT_NAME.test(normalize(i.album || '')) || SHOT_NAME.test(normalize(i.name || '')) || /(^|\/)screenshots?\//i.test(i.path || ''));

  // O que a busca reconhece além do nome: o tipo, o álbum e, no navegador, as pastas do app
  const TYPE_WORDS = { image: 'foto fotos imagem imagens', video: 'video videos', gif: 'gif gifs' };
  const foldersOf = () => memo('foldersOf', () => {
    const map = new Map();
    state.folders.forEach((f) => f.items.forEach((id) => map.set(id, `${map.get(id) || ''} ${f.name}`)));
    return map;
  });
  const searchTexts = () => memo('searchTexts', () => new Map());
  function searchText(i) {
    const known = searchTexts();
    let text = known.get(i.id);
    if (text === undefined) known.set(i.id, text = searchWords(i));
    return text;
  }
  const searchWords = (i) => normalize(`${i.name || ''} ${i.album || ''} ${foldersOf().get(i.id) || ''} ${TYPE_WORDS[i.type]}${isShot(i) ? ' captura capturas de tela screenshot screenshots' : ''}${places.on ? ` ${(places.of.get(i.id) || {}).words || ''}` : ''}`);

  const byName = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
  // Itens sem nome ou sem tamanho conhecido ficam no fim, em qualquer sentido
  const SORTS = {
    new: ['Mais recentes', byDate],
    old: ['Mais antigas', (a, b) => a.date - b.date],
    az: ['Nome (A a Z)', (a, b) => !a.name - !b.name || byName.compare(a.name, b.name) || byDate(a, b)],
    za: ['Nome (Z a A)', (a, b) => !a.name - !b.name || byName.compare(b.name, a.name) || byDate(a, b)],
    big: ['Maiores', (a, b) => (b.size || 0) - (a.size || 0) || byDate(a, b)],
    small: ['Menores', (a, b) => !a.size - !b.size || a.size - b.size || byDate(a, b)]
  };
  const KINDS = { '': 'Tudo', image: 'Fotos', video: 'Vídeos', gif: 'GIFs', shot: 'Capturas de tela' };
  // A Lixeira segue a ordem de exclusão, e a Limpeza tem a própria organização
  const sortable = () => !['lixeira', 'limpeza', 'widgets'].includes(state.route.tab);
  const sortKey = () => (sortable() && SORTS[state.sort] ? state.sort : 'new');
  const filtering = () => sortable() && !!(state.filter.kind || (state.filter.fav && state.route.tab !== 'favoritos'));

  // Rajada aparece como uma foto só. Buscando ou filtrando, cada foto conta por si
  const burstMap = () => memo('bursts', () => Special.bursts(active()));
  let stacked = { from: null, version: -1, list: [] };
  function currentList() {
    const list = everyItem();
    const { tab, album, folder } = state.route;
    if (!state.stack || state.pick || state.pickFor || folder || !(tab === 'geral' || (tab === 'albuns' && album)) || searching() || filtering()) return list;
    if (!burstMap().size) return list;
    if (stacked.from !== list || stacked.version !== state.version) stacked = { from: list, version: state.version, list: Special.stack(list, burstMap()) };
    return stacked.list;
  }
  // Rajada que o bloco representa na lista atual, ou null
  const stackOf = (id) => (currentList() !== everyItem() && burstMap().get(id)) || null;
  // Marcar o bloco de uma rajada marca todas as fotos dela
  const idsOf = (id) => { const b = stackOf(id); return b ? b.items.map((i) => i.id) : [id]; };

  let found = { key: null, version: -1, list: [] };
  function everyItem() {
    // Na Limpeza, a lista é a que a tela montou: os índices dos blocos apontam para ela
    if (state.route.tab === 'limpeza') return state.cleanup.list;
    const scope = scopeList();
    const search = searching(), filter = filtering(), sort = sortKey();
    if (!search && !filter && sort === 'new') return scope;
    const { text, from, to } = search ? state.search : { text: '', from: '', to: '' };
    const { kind, fav } = filter ? state.filter : { kind: '', fav: false };
    const { tab, album, folder } = state.route;
    const key = [tab, album, folder, text, from, to, kind, fav, sort].join('|');
    if (found.key === key && found.version === state.version) return found.list;
    const words = normalize(text).split(/\s+/).filter(Boolean);
    // Datas invertidas valem como o mesmo intervalo
    const [a, b] = from && to && from > to ? [to, from] : [from, to];
    const lo = a ? startOfDay(a) : -Infinity;
    const hi = b ? startOfDay(b) + DAY : Infinity;
    const list = scope.filter((i) => {
      if (i.date < lo || i.date >= hi) return false;
      if (fav && !i.favorite) return false;
      if (kind && (kind === 'shot' ? !isShot(i) : i.type !== kind)) return false;
      if (!words.length) return true;
      const hay = searchText(i);
      return words.every((w) => hay.includes(w));
    });
    // filter() já devolveu uma cópia: ordenar não mexe na lista de origem
    if (sort !== 'new') list.sort(SORTS[sort][1]);
    found = { key, version: state.version, list };
    return list;
  }

  function scopeList() {
    const { tab, album, folder } = state.route;
    return memo(`list:${tab}:${album || ''}:${folder || ''}`, () => {
      if (tab === 'lixeira') return trashed();
      if (tab === 'limpeza' || tab === 'widgets') return [];
      if (tab === 'ocultos') return hiddenItems();
      if (tab === 'favoritos') return active().filter((i) => i.favorite);
      if (folder) { const f = folderById(folder); return f ? folderItems(f) : []; }
      if (album) return active().filter((i) => i.album === album);
      if (tab === 'albuns') return [];
      return active();
    });
  }

  // Salva favorito/lixeira: arquivos importados ficam em "media"; mídias do aparelho em "meta"
  async function persist(list) {
    const local = [], meta = [], clear = [];
    list.forEach((i) => {
      // Quem está na lixeira do sistema não precisa da marcação do app
      const mark = i.trashed ? null : i.deletedAt;
      if (i.src === 'local') local.push(i);
      else if (i.src !== 'device') return;
      else if ((i.favorite && !i.sysFav) || mark || i.alias) {
        // O favorito do Android já está guardado no próprio arquivo
        meta.push({ id: i.id, favorite: !!i.favorite && !i.sysFav, deletedAt: mark || null, name: i.alias ? i.name : null });
      } else clear.push(i.id);
    });
    meta.forEach((m) => state.meta.set(m.id, m));
    clear.forEach((id) => state.meta.delete(id));
    try {
      await Promise.all([
        local.length && DB.putMany('media', local),
        meta.length && DB.putMany('meta', meta),
        clear.length && DB.remove('meta', clear)
      ]);
    } catch (e) {
      toast('Erro ao salvar', 'Não foi possível gravar a alteração neste dispositivo.', 'i-warning');
    }
  }

  const saveFolders = (list) => DB.putMany('folders', list).catch(() => toast('Erro ao salvar', 'Não foi possível gravar a pasta.', 'i-warning'));

  /* ======================= Limpeza Inteligente ======================= */

  // O motor (smart-cleanup-engine.js) não conhece o bloqueio: tudo o que ele pode ler passa por aqui
  const CLEANUP_MAX_DELETE = 500; // acima disso o Android pode recusar o pedido ao sistema
  const cleanupSizes = new Map(); // iOS: a lista não traz o tamanho dos arquivos
  let cleanupLoading = null;

  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = el('script', { src, onload: resolve, onerror: () => { s.remove(); reject(new Error(src)); } });
    document.head.append(s);
  });

  // Carregado só quando pedido: não pesa na abertura do app
  function loadCleanup() {
    if (!cleanupLoading) {
      cleanupLoading = loadScript('js/cleanup-math.js')
        .then(() => loadScript('js/smart-cleanup-engine.js'))
        .catch((e) => { cleanupLoading = null; throw e; });
    }
    return cleanupLoading;
  }
  const cleanupEngine = () => (typeof SmartCleanup === 'undefined' ? null : SmartCleanup);

  // Pasta oculta nunca entra. Pasta com bloqueio também não, mesmo depois de desbloqueada
  const cleanupAllowed = (i) => (i.src === 'local' || i.src === 'device') && !i.deletedAt && !state.lock.appLocked && !state.pick && !state.lock.folders.includes(i.album);
  const fileSize = (i) => i.size || (i.blob && i.blob.size) || 0;
  const cleanupItems = () => state.items.filter(cleanupAllowed);
  // Só com a galeria inteira: a varredura apaga o cache de quem não está na lista
  const cleanupReady = () => !state.loading && state.complete && !state.pick && !state.lock.appLocked;

  async function cleanupSource(i) {
    if (i.src === 'local') return { data: i.thumb || (i.type === 'video' ? null : i.blob), full: !i.thumb };
    return { data: NM.thumbUrl(i), full: false };
  }

  // Arquivo original, só para conferir cópias idênticas
  async function cleanupBytes(i) {
    if (i.src === 'local') return i.blob.arrayBuffer();
    const res = await fetch(NM.fullUrl(i) || await NM.loadFull(i));
    if (!res.ok) throw new Error('arquivo');
    return res.arrayBuffer();
  }

  // iOS: as miniaturas precisam ser geradas pelo plugin antes da leitura
  const cleanupPrepare = (batch) => NM.loadThumbs(batch.filter((i) => i.src === 'device'), () => {});

  async function cleanupScan(onProgress) {
    await loadCleanup();
    // O Cancelar pode ter sido tocado enquanto o motor ainda carregava
    if (state.cleanup.aborted || !cleanupReady()) return { cancelled: true, total: 0, failed: 0 };
    return SmartCleanup.scan({
      items: cleanupItems(),
      allow: cleanupAllowed,
      source: cleanupSource,
      bytes: cleanupBytes,
      sha: NM && NM.digest,
      prepare: NM && NM.async ? cleanupPrepare : null,
      onProgress
    });
  }

  const cleanupCancel = () => {
    state.cleanup.aborted = true;
    const e = cleanupEngine();
    if (e) e.cancel();
  };

  const cleanupKnownBytes = (res) => [...res.reasons.keys()].reduce((a, id) => a + (cleanupSizes.get(id) || 0), 0);
  let cleanupSizing = false;

  // iOS: pergunta os tamanhos um a um, sem segurar a tela. Ficam fora do item: mudar it.size invalidaria o cache
  async function cleanupFetchSizes() {
    if (cleanupSizing || !NM || !NM.details) return;
    cleanupSizing = true;
    let asked = 0;
    while (!state.lock.appLocked) {
      const res = state.cleanup.res;
      const id = res && [...res.reasons.keys()].find((k) => !cleanupSizes.has(k));
      if (!id) break;
      const it = byId(id);
      cleanupSizes.set(id, it ? await NM.details(it).then((r) => r.size || 0).catch(() => 0) : 0);
      if (++asked % 40 === 0) cleanupShowSizes();
    }
    cleanupSizing = false;
    if (asked) cleanupShowSizes();
  }

  // Sugestões atuais; refaça a cada exclusão, bloqueio ou troca do prazo
  async function cleanupResults(days) {
    await loadCleanup();
    await SmartCleanup.open();
    const out = SmartCleanup.results({ items: cleanupItems(), allow: cleanupAllowed, days });
    if (NM && NM.details) out.bytes = cleanupKnownBytes(out);
    return out;
  }

  // Apaga do cache o que não pode ser analisado (itens de pastas que passaram a ter bloqueio)
  async function cleanupForget(ids) {
    if (!ids.length) return;
    try {
      await loadCleanup();
      await SmartCleanup.forget(ids);
    } catch (e) { /* sem o motor, a próxima varredura limpa */ }
  }
  const cleanupForgetLocked = () => cleanupForget(state.items.filter((i) => state.lock.folders.includes(i.album)).map((i) => i.id));

  // A única saída para exclusão: o mesmo fluxo da galeria, com a confirmação de sempre
  async function cleanupDelete(ids) {
    const list = ids.map(byId).filter((i) => i && cleanupAllowed(i)).map((i) => i.id);
    if (!list.length) return false;
    const part = list.slice(0, CLEANUP_MAX_DELETE);
    const done = await moveToTrash(part);
    if (done) {
      renderTaskbarBadges();
      if (list.length > part.length) {
        toast('Movido para a Lixeira', `Foram ${part.length} itens de uma vez. Faltam ${list.length - part.length}: selecione de novo.`, 'i-trash', 6000);
      }
    }
    return done;
  }

  /* ---------- Tela ---------- */

  const CLEANUP_FILTERS = [['similar', 'Parecidas'], ['old', 'Antigas'], ['quality', 'Borradas e escuras'], ['big', 'Vídeos grandes'], ['other', 'Outras']];
  const CLEANUP_DAYS = [30, 60, 90, 180];
  const cl = state.cleanup;
  if (CLEANUP_DAYS.includes(+store.get('dv-cleanup-days'))) cl.days = +store.get('dv-cleanup-days');

  const cleanupReasonText = (id) => {
    const it = byId(id);
    return ((cl.res && cl.res.reasons.get(id)) || []).map((r) => (r === 'similar' && it && it.type === 'video' ? 'Parecido' : SmartCleanup.REASONS[r])).join(', ');
  };
  const cleanupKey = () => [state.version, cl.days, cl.rev].join('|');
  const onCleanup = () => state.route.tab === 'limpeza';

  // Recalcula as sugestões (rápido, a partir do cache) e redesenha a tela
  async function cleanupRefresh() {
    if (cl.loading) return;
    cl.loading = true;
    try {
      let key;
      do {
        key = cleanupKey();
        await cleanupForgetLocked();
        cl.res = await cleanupResults(cl.days);
        cl.key = key;
      } while (key !== cleanupKey());
    } catch (e) {
      cl.res = null;
      cl.key = cleanupKey();
      toast('Limpeza indisponível', 'Não foi possível carregar a análise.', 'i-warning', 5000);
    }
    cl.loading = false;
    if (onCleanup()) render({ keepScroll: true });
  }

  const cleanupInvalidate = () => { cl.rev++; cleanupRefresh(); };

  // Monta a lista na ordem da tela: nos grupos, a foto que fica vem primeiro
  function cleanupLayout() {
    const list = [], heads = new Map(), keepers = new Set();
    const res = cl.done && cl.res;
    if (res) {
      const usable = (id) => { const i = byId(id); return i && cleanupAllowed(i) ? i : null; };
      if (cl.filter === 'similar') {
        res.groups.forEach((g) => {
          const keep = usable(g.keep);
          const rest = g.items.filter((x) => res.reasons.has(x.id)).map((x) => usable(x.id)).filter(Boolean);
          if (!keep || !rest.length) return;
          heads.set(list.length, rest.map((i) => i.id));
          keepers.add(keep.id);
          list.push(keep, ...rest);
        });
      } else {
        list.push(...(res.byCategory[cl.filter] || []).map(usable).filter(Boolean).sort(cl.filter === 'big' ? (a, b) => fileSize(b) - fileSize(a) : byDate));
      }
    }
    cl.list = list;
    cl.heads = heads;
    cl.keepers = keepers;
  }

  // Sugeridas do filtro atual; a melhor de cada grupo nunca entra
  const cleanupSuggested = () => cl.list.filter((i) => !cl.keepers.has(i.id) && cl.res.reasons.has(i.id)).map((i) => i.id);

  function cleanupSelect(ids) {
    if (!state.selecting) enterSelection();
    ids.forEach((id) => state.selected.add(id));
    syncSelection();
  }

  async function cleanupRunScan() {
    if (cl.scanning || !cleanupReady()) return;
    if (state.selecting) exitSelection(false);
    cl.scanning = true;
    cl.aborted = false;
    cl.progress = { phase: 'measure', done: 0, total: 0 };
    render();
    try {
      const r = await cleanupScan((p) => { cl.progress = p; paintCleanupProgress(); });
      if (!r.cancelled) {
        cl.done = true;
        cl.failed = r.failed;
        cl.filter = null;
        cl.rev++;
        if (!onCleanup()) toast('Análise concluída', 'Abra a Limpeza Inteligente para ver as sugestões.', 'i-cleanup', 5000);
      }
    } catch (e) {
      toast('Não foi possível analisar', 'A análise parou. Seus arquivos não foram alterados.', 'i-warning', 5000);
    }
    cl.scanning = false;
    if (onCleanup()) render();
  }

  function cleanupProgressText() {
    const p = cl.progress;
    if (p.phase === 'verify') return `Conferindo cópias idênticas: ${p.done} de ${p.total}`;
    if (p.phase === 'group') return 'Comparando itens parecidos…';
    return p.total ? `Analisando: ${p.done} de ${p.total}` : 'Preparando…';
  }

  function cleanupSummary() {
    const total = cl.res.reasons.size;
    const size = cl.res.bytes ? ` · ${NM && NM.details ? 'cerca de ' : ''}${fmtSize(cl.res.bytes)}` : '';
    const text = total ? `${plural(total, 'sugestão', 'sugestões')}${size}. Confira antes de excluir.` : 'Nenhuma sugestão. Sua galeria está em ordem.';
    return text + (cl.failed ? ` ${plural(cl.failed, 'foto não pôde ser lida', 'fotos não puderam ser lidas')}.` : '');
  }

  function cleanupShowSizes() {
    if (!cl.res) return;
    cl.res.bytes = cleanupKnownBytes(cl.res);
    const line = $('#cl-summary');
    if (line) line.textContent = cleanupSummary();
  }

  function paintCleanupProgress() {
    const box = $('#cl-progress');
    if (!box) return;
    const p = cl.progress;
    const pct = p.total ? Math.round(p.done / p.total * 100) : 0;
    box.setAttribute('aria-valuenow', pct);
    box.firstChild.style.width = pct + '%';
    $('#cl-progress-text').textContent = cleanupProgressText();
  }

  function renderCleanup(minCount) {
    if (cl.scanning) {
      const box = el('div', { class: 'empty' }, `${icon('i-cleanup')}<h2>Analisando a galeria</h2>
        <div class="progress" id="cl-progress" role="progressbar" aria-label="Análise" aria-valuemin="0" aria-valuemax="100"><span></span></div>
        <p id="cl-progress-text"></p>`);
      box.append(el('button', { class: 'btn', onclick: cleanupCancel }, 'Cancelar'));
      ui.content.append(box);
      paintCleanupProgress();
      return;
    }
    if (!cl.done) {
      const box = el('div', { class: 'empty' }, `${icon('i-cleanup')}<h2>Limpeza Inteligente</h2>
        <p>Encontra fotos parecidas, antigas, borradas ou escuras, e vídeos repetidos ou grandes. A análise é feita só neste aparelho.</p>
        <p>Nada é apagado sozinho: você revisa e escolhe. A Pasta oculta e as pastas bloqueadas ficam de fora.</p>`);
      const row = el('div', { class: 'row' });
      row.append(el('button', { class: 'btn primary', onclick: cleanupRunScan, disabled: !cleanupReady() }, `${icon('i-search')}Analisar galeria`));
      box.append(row);
      ui.content.append(box);
      return;
    }
    // Só quando algo mudou: se a carga falhar, não fica tentando sem parar
    if (cl.key !== cleanupKey()) cleanupRefresh();
    const res = cl.res;
    if (!res) {
      const box = el('div', { class: 'empty' }, `${icon('i-cleanup')}<p>${cl.loading ? 'Preparando as sugestões…' : 'Não foi possível mostrar as sugestões.'}</p>`);
      if (!cl.loading) box.append(el('button', { class: 'btn', onclick: cleanupInvalidate }, 'Tentar novamente'));
      ui.content.append(box);
      return;
    }

    const total = res.reasons.size;
    ui.content.append(el('div', { class: 'info-strip' }, `${icon('i-info')}<span id="cl-summary">${esc(cleanupSummary())}</span>`));
    if (total) cleanupFetchSizes();

    const tabs = el('div', { class: 'cl-tabs', role: 'tablist' });
    CLEANUP_FILTERS.forEach(([id, label]) => {
      tabs.append(el('button', {
        class: 'cl-tab' + (id === cl.filter ? ' on' : ''), role: 'tab', 'aria-selected': String(id === cl.filter),
        onclick: () => {
          if (state.selecting) exitSelection(false);
          cl.filter = id;
          render();
        }
      }, `${label} <small>(${res.byCategory[id].length})</small>`));
    });
    ui.content.append(tabs);

    if (cl.filter === 'old') {
      const select = el('select', { class: 'textbox', 'aria-label': 'Idade mínima' });
      CLEANUP_DAYS.forEach((d) => select.append(el('option', { value: d, selected: d === cl.days }, `${d} dias`)));
      select.addEventListener('change', () => {
        cl.days = +select.value;
        store.set('dv-cleanup-days', cl.days);
        if (state.selecting) exitSelection(false);
        cleanupRefresh();
      });
      const line = el('label', { class: 'cl-days' }, 'Downloads e capturas com mais de');
      line.append(select);
      ui.content.append(line);
    }

    if (!cl.list.length) {
      ui.content.append(el('p', { class: 'cl-none' }, 'Nada nesta categoria.'));
      return;
    }
    renderChunks(cl.list, {
      header: (i) => {
        const ids = cl.heads.get(i);
        if (!ids) return null;
        const h = el('h3', { class: 'group-header' }, `Grupo <small>(${ids.length + 1})</small>`);
        h.append(el('button', { class: 'btn cl-group-btn', onclick: () => cleanupSelect(ids) }, 'Selecionar sugeridas'));
        return h;
      },
      label: (it) => (cl.keepers.has(it.id) ? { text: 'Manter', keep: true } : { text: cl.filter === 'big' ? fmtSize(fileSize(it)) : cleanupReasonText(it.id) })
    }, minCount);
  }

  async function cleanupIgnore(ids) {
    try {
      await SmartCleanup.ignore(ids);
    } catch (e) {
      toast('Não foi possível ignorar', 'A escolha não foi gravada.', 'i-warning');
      return false;
    }
    toast('Sugestão ignorada', `${plural(ids.length, 'foto não será sugerida', 'fotos não serão sugeridas')} de novo.`, 'i-ignore');
    cl.rev++;
    return true;
  }

  async function cleanupConfirmDelete(ids) {
    const chosen = new Set(ids);
    let start = null;
    let whole = false;
    [...cl.heads.keys(), cl.list.length].forEach((end) => {
      if (start != null && cl.list.slice(start, end).every((i) => chosen.has(i.id))) whole = true;
      start = end;
    });
    if (cl.filter === 'similar' && whole) {
      const ok = await confirmBox({
        title: 'Grupo inteiro selecionado', icon: 'i-warning',
        message: 'Você selecionou todas as fotos de um grupo, inclusive a marcada como "Manter".',
        detail: 'Nenhuma cópia desse grupo vai sobrar na galeria. Continuar?', ok: 'Continuar', cancel: 'Voltar'
      });
      if (!ok) return false;
    }
    return cleanupDelete(ids);
  }

  function renderCleanupCommands(bar) {
    if (cl.scanning || !cl.done || !cl.res) return;
    if (state.selecting) {
      const ids = () => [...state.selected];
      const n = state.selected.size;
      bar.append(
        cmd('Cancelar', 'i-close', () => exitSelection(), { cls: 'cancel' }),
        el('span', { class: 'cmd-label' }, `${n}<span class="cmd-label-long"> ${n === 1 ? 'selecionado' : 'selecionados'}</span>`),
        cmd('Sugeridas', 'i-select', () => cleanupSelect(cleanupSuggested()), { cls: 'labeled' }),
        el('span', { class: 'cmd-sep' }),
        cmd('Ignorar', 'i-ignore', afterSelection(() => cleanupIgnore(ids())), { disabled: !n, cls: 'labeled' }),
        cmd('Excluir selecionadas', 'i-trash', afterSelection(() => cleanupConfirmDelete(ids())), { disabled: !n, cls: 'danger labeled' })
      );
      return;
    }
    bar.append(
      cmd('Analisar de novo', 'i-restore', cleanupRunScan, { disabled: !cleanupReady() }),
      cmd('Selecionar', 'i-select-off', () => enterSelection(), { disabled: !cl.list.length }),
      cmd('Sugeridas', 'i-select', () => cleanupSelect(cleanupSuggested()), { disabled: !cl.list.length })
    );
    if (SmartCleanup.ignoredCount) {
      bar.append(el('span', { class: 'cmd-spacer' }), cmd('Ignoradas', 'i-restore', async () => {
        await SmartCleanup.unignore().catch(() => {});
        cleanupInvalidate();
        toast('Ignoradas restauradas', 'Elas voltam a ser sugeridas.', 'i-restore');
      }, { cls: 'labeled' }));
    }
  }

  // Cartão na tela de Álbuns
  function cleanupCard() {
    const card = folderCard('#/limpeza', 'Limpeza Inteligente', [], '#7fd0ff', {});
    card.setAttribute('data-cleanup', '');
    $('.folder-art', card).insertAdjacentHTML('beforeend', `<span class="folder-lock">${icon('i-cleanup')}</span>`);
    $('.folder-count', card).textContent = 'Sugestões de exclusão';
    delete card.dataset.key; // não é um álbum: fica de fora da organização
    delete card.dataset.album;
    return card;
  }

  /* ======================= Fontes de imagem ======================= */

  const urls = new Map();
  function blobUrl(item, kind) {
    const blob = kind === 'thumb' ? (item.thumb || item.blob) : item.blob;
    const key = item.id + (blob === item.thumb ? ':t' : ':f');
    if (!urls.has(key)) urls.set(key, URL.createObjectURL(blob));
    return urls.get(key);
  }
  function revoke(item) {
    [':t', ':f'].forEach((s) => {
      const u = urls.get(item.id + s);
      if (u) { URL.revokeObjectURL(u); urls.delete(item.id + s); }
    });
  }
  const thumbSrc = (it) => (it.src === 'local' ? blobUrl(it, 'thumb') : NM.thumbUrl(it));
  const fullSrc = (it) => (it.src === 'local' ? blobUrl(it, 'full') : NM.fullUrl(it));

  // iOS: miniaturas/GIFs chegam de forma assíncrona; aplica nos blocos já desenhados
  function hydrate(items) {
    if (!NM || !NM.async) return;
    const setSrc = (it, url) => {
      const img = ui.content.querySelector(`.tile[data-id="${CSS.escape(it.id)}"] img`);
      if (img && url && img.getAttribute('src') !== url) img.src = url;
    };
    const missing = items.filter((i) => i.src === 'device' && !NM.thumbUrl(i));
    if (missing.length) NM.loadThumbs(missing, (batch) => batch.forEach((i) => setSrc(i, NM.thumbUrl(i))));
    items.filter((i) => i.type === 'gif' && i.src === 'device' && !NM.fullUrl(i))
      .forEach((i) => NM.loadFull(i).then((url) => setSrc(i, url)).catch(() => {}));
  }

  /* ======================= Importação (navegador) ======================= */

  const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|3gp|avi|ogv)$/i;
  const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|heic|heif|avif|svg|tiff?)$/i;

  function typeOf(file) {
    const n = file.name, m = file.type || '';
    if (m === 'image/gif' || /\.gif$/i.test(n)) return 'gif';
    if (m.startsWith('video/') || VIDEO_EXT.test(n)) return 'video';
    if (m.startsWith('image/') || IMAGE_EXT.test(n)) return 'image';
    return null;
  }

  // Simula as pastas do sistema a partir do caminho ou do padrão de nome do arquivo
  function albumFor(file) {
    const rel = file.webkitRelativePath;
    if (rel && rel.includes('/')) {
      const parts = rel.split('/');
      const folder = parts[parts.length - 2];
      if (/^(dcim|camera|câmera|100andro|100apple)$/i.test(folder)) return 'Câmera';
      return folder;
    }
    const n = file.name;
    if (/screenshot|screen_?shot|captura|^scr[_-]/i.test(n)) return 'Screenshots';
    if (/whatsapp|-WA\d+/i.test(n)) return 'WhatsApp';
    if (/^(IMG|VID|PXL|DSC|DSCN|MVIMG|PANO|MOV)[-_]/i.test(n) || /^\d{8}_\d{6}/.test(n)) return 'Câmera';
    return 'Downloads';
  }

  function dateFor(file) {
    const m = file.name.match(/(20\d{2}|19\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[-_ T.]?(\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2}))?/);
    if (m) {
      const [, y, mo, d, h = '12', mi = '0', s = '0'] = m;
      const t = new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime();
      if (!isNaN(t) && +mo >= 1 && +mo <= 12 && +d >= 1 && +d <= 31 && t <= Date.now() + DAY) return t;
    }
    return file.lastModified || Date.now();
  }

  const canvasBlob = (c) => new Promise((r) => c.toBlob(r, 'image/jpeg', .82));

  function drawThumb(source, w, h, max = 420) {
    const k = Math.min(1, max / Math.min(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
    return canvasBlob(c);
  }

  async function imageThumb(file) {
    if (!window.createImageBitmap || file.size < 250 * 1024) return null;
    try {
      const bmp = await createImageBitmap(file);
      const out = { thumb: await drawThumb(bmp, bmp.width, bmp.height), w: bmp.width, h: bmp.height };
      bmp.close && bmp.close();
      return out;
    } catch (e) {
      return null;
    }
  }

  function videoThumb(file) {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      const url = URL.createObjectURL(file);
      let done = false;
      const finish = (thumb) => {
        if (done) return;
        done = true;
        const duration = isFinite(v.duration) ? v.duration : null;
        v.removeAttribute('src'); v.load();
        URL.revokeObjectURL(url);
        resolve({ thumb, duration });
      };
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.onloadeddata = () => {
        v.currentTime = isFinite(v.duration) && v.duration > 1 ? Math.min(1, v.duration / 3) : 0.05;
      };
      v.onseeked = async () => {
        try { finish(await drawThumb(v, v.videoWidth, v.videoHeight)); } catch (e) { finish(null); }
      };
      v.onerror = () => finish(null);
      setTimeout(() => finish(null), 8000);
      v.src = url;
    });
  }

  async function importFiles(fileList, opts = {}) {
    const files = Array.from(fileList).filter((f) => typeOf(f));
    if (!files.length) {
      toast('Nada para importar', 'Nenhuma foto, vídeo ou GIF foi encontrado na seleção.', 'i-warning');
      return;
    }
    const sigs = new Set(state.items.map((i) => i.sig));
    const fresh = files.filter((f) => !sigs.has(`${f.name}|${f.size}|${f.lastModified}`));
    const skipped = files.length - fresh.length;
    toast('Importando…', `Preparando ${plural(fresh.length, 'item', 'itens')}.`, 'i-import', 0);

    const added = [];
    let failed = false;
    try {
      let batch = [];
      for (let n = 0; n < fresh.length; n++) {
        const f = fresh[n];
        const type = typeOf(f);
        const item = {
          id: uid(),
          src: 'local',
          sig: `${f.name}|${f.size}|${f.lastModified}`,
          name: f.name,
          type,
          mime: f.type,
          album: opts.album || albumFor(f),
          guessedAlbum: !opts.album && !(f.webkitRelativePath || '').includes('/'),
          date: opts.dateFn ? opts.dateFn(f, n) : dateFor(f),
          added: Date.now(),
          favorite: false,
          deletedAt: null,
          blob: f,
          thumb: null,
          duration: null
        };
        if (type === 'video') Object.assign(item, await videoThumb(f));
        else if (type === 'image') Object.assign(item, await imageThumb(f));
        batch.push(item);
        if (batch.length >= 20 || n === fresh.length - 1) {
          await DB.putMany('media', batch);
          added.push(...batch); // só o que foi gravado: o resto sumiria ao reabrir
          batch = [];
          toast('Importando…', `${n + 1} de ${fresh.length} itens copiados.`, 'i-import', 0);
        }
      }
    } catch (e) {
      failed = true;
    }
    if (failed && !added.length) {
      toast('Falha na importação', 'Não foi possível copiar os arquivos (talvez falte espaço).', 'i-warning', 5000);
      return;
    }
    if (!added.length && !skipped) return;
    setItems([...state.items, ...added]);
    const folder = opts.folder && folderById(opts.folder);
    if (folder && added.length) await addToFolder(folder, added.map((i) => i.id), { quiet: true });
    render({ keepScroll: true });
    const extra = skipped ? ` ${plural(skipped, 'item já existia e foi ignorado', 'itens já existiam e foram ignorados')}.` : '';
    if (failed) {
      toast('Importação incompleta', `${added.length} de ${plural(fresh.length, 'item foi copiado', 'itens foram copiados')}. Talvez falte espaço.${extra}`, 'i-warning', 5000);
      return;
    }
    toast('Importação concluída', `${plural(added.length, 'item adicionado', 'itens adicionados')} à galeria.${extra}`, 'i-info');
  }

  async function loadSamples() {
    toast('Gerando imagens de exemplo…', 'Desenhando papéis de parede Aero.', 'i-sample', 0);
    // Carregado só quando pedido: não pesa na abertura do app
    if (!window.Samples) {
      await new Promise((resolve, reject) => {
        document.head.append(el('script', { src: 'js/samples.js', onload: resolve, onerror: reject }));
      });
    }
    const files = await Samples.images();
    try {
      const timeout = new Promise((r) => setTimeout(() => r(null), 10000));
      const v = await Promise.race([Samples.video(), timeout]);
      if (v && v.size) files.push(v);
    } catch (e) { /* sem MediaRecorder: só imagens */ }
    const now = Date.now();
    await importFiles(files, { album: 'Imagens de Exemplo', dateFn: (f, i) => now - i * 9 * DAY - 3600000 });
  }

  /* ======================= Galeria do aparelho (app nativo) ======================= */

  let lastScan = 0, scanning = null;

  // Junta a lista do aparelho com favoritos/lixeira/apelidos salvos pelo app
  function applyDevice(list, complete) {
    const ids = new Set();
    list.forEach((it) => {
      ids.add(it.id);
      const m = state.meta.get(it.id);
      if (m) {
        it.favorite = it.sysFav || !!m.favorite;
        it.deletedAt = m.deletedAt || null;
        if (m.name) { it.name = m.name; it.alias = true; }
      }
      if (it.trashed) it.deletedAt = it.expires ? it.expires - TRASH_DAYS * DAY : Date.now();
    });
    // Remove marcações de mídias que não existem mais no aparelho (só com a lista completa)
    if (complete) {
      // No acesso limitado, uma foto fora da escolha atual ainda existe: as marcações dela ficam guardadas
      const stale = state.access !== 'granted' ? [] : [...state.meta.keys()].filter((k) => !ids.has(k));
      if (stale.length) {
        stale.forEach((k) => state.meta.delete(k));
        DB.remove('meta', stale).catch(() => {});
      }
      lastScan = Date.now();
    }
    state.complete = complete;
    setItems([...state.items.filter((i) => i.src !== 'device'), ...list]);
    if (complete) { syncFolderRecords(); loadHints(); }
    // A lista é recriada: o visualizador aberto passa a usar os novos objetos
    if (!ui.viewer.hidden) view.list = view.list.map((i) => byId(i.id) || i);
  }

  async function loadDevice() {
    applyDevice((await NM.list()).items, true);
  }

  // Ao voltar para o app, procura fotos novas (ex.: tiradas com a câmera)
  function rescan(force = false, quiet = false) {
    if (!IS_NATIVE || scanning || state.lock.appLocked || (!force && !stale && Date.now() - lastScan < 4000)) return scanning;
    stale = false;
    scanning = (async () => {
      const before = state.access;
      try {
        state.access = await NM.status();
        await NM.init();
        syncManageItem();
        if (state.access === 'granted' || state.access === 'limited') {
          const version = state.version;
          const { items } = await NM.list();
          if (!force && state.complete && (state.version !== version || NM.writing)) {
            galleryChanged(); // algo mudou enquanto lia: esta lista já pode estar velha
          } else if (state.complete && before === state.access && sameDevice(items)) {
            lastScan = Date.now();
          } else {
            applyDevice(items, true);
            render({ keepScroll: true });
          }
        } else if (before !== state.access) {
          state.complete = false;
          cleanupCancel();
          setItems(state.items.filter((i) => i.src !== 'device'));
          render();
        }
        if (force && !quiet) toast('Galeria atualizada', `${plural(active().length, 'item', 'itens')} na galeria.`, 'i-info');
      } catch (e) {
        if (force) toast('Falha ao atualizar', 'Não foi possível ler a galeria do aparelho.', 'i-warning');
      } finally {
        scanning = null;
      }
    })();
    return scanning;
  }

  /* ---------- Atualização automática ---------- */

  // O Android avisa quando a galeria muda. A leitura espera um momento calmo: refazer a grade no meio de um
  // gesto ou de uma operação do próprio app tiraria as coisas do lugar.
  const AUTO_GAP_MS = 2500;
  const AUTO_RETRY_MS = 700;
  let stale = false;
  let autoTimer = 0;

  const busyNow = () => !!(scanning || state.loading || !state.complete || held || sweep || pinch || fast.grab || gest || view.closing || !ui.modal.hidden || !eui.root.hidden || NM.writing);

  function galleryChanged() {
    stale = true;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(autoRefresh, Math.max(0, lastScan + AUTO_GAP_MS - Date.now()));
  }

  function autoRefresh() {
    // Fora da tela, quem lê é a volta ao app; bloqueado ou sem acesso, não há o que ler
    if (!stale || document.visibilityState !== 'visible' || state.lock.appLocked || (state.access !== 'granted' && state.access !== 'limited')) return;
    if (busyNow()) {
      autoTimer = setTimeout(autoRefresh, AUTO_RETRY_MS);
      return;
    }
    stale = false;
    const version = state.version;
    scanning = (async () => {
      try {
        const { items } = await NM.list();
        scanning = null;
        // Algo mudou enquanto lia: esta lista já pode estar velha
        if (busyNow() || state.version !== version) return galleryChanged();
        lastScan = Date.now();
        if (sameDevice(items)) return;
        applyDevice(items, true);
        render({ keepScroll: true });
      } catch (e) { /* tenta de novo no próximo aviso ou na volta ao app */ } finally {
        scanning = null;
      }
    })();
  }

  function sameDevice(items) {
    const had = state.items.filter((i) => i.src === 'device');
    return had.length === items.length && items.every((n) => {
      const o = byId(n.id);
      return o && o.mod === n.mod && o.date === n.date && o.album === n.album && o.path === n.path && o.size === n.size && !!o.sysFav === !!n.sysFav && !!o.deletedAt === !!(n.trashed || (state.meta.get(n.id) || {}).deletedAt) && (o.alias || o.name === n.name);
    });
  }

  async function requestAccess() {
    try {
      if (state.access === 'denied' && state.askedAccess) {
        await NM.openSettings();
        return;
      }
      state.askedAccess = true;
      state.access = await NM.request();
      if (state.access === 'granted' || state.access === 'limited') {
        state.loading = true;
        render();
        await loadDevice();
        state.loading = false;
      } else {
        toast('Acesso negado', 'Permita o acesso às fotos nas configurações do aparelho.', 'i-warning', 5000);
      }
    } catch (e) {
      toast('Falha ao pedir acesso', 'Tente novamente pelas configurações do aparelho.', 'i-warning');
    }
    state.loading = false;
    render();
  }

  /* ---------- Primeira abertura ---------- */

  async function firstRun() {
    if (!state.pick && !view.fromIntent) await hiddenFolderNotice();
    if (state.access === 'granted' || state.access === 'limited' || store.get('dv-asked')) return;
    store.set('dv-asked', '1');
    await requestAccess();
  }

  // O Android não avisa o app antes de desinstalar: o único momento de alertar é agora
  async function hiddenFolderNotice() {
    if (store.get('dv-hidden-notice')) return;
    store.set('dv-hidden-notice', '1');
    const hasItems = hiddenItems().length > 0;
    const choice = await dialog({
      title: 'Antes de começar',
      icon: 'i-warning',
      message: 'Desinstalar o FoldAero apaga a Pasta oculta.',
      detail: 'O que você ocultar fica só dentro do app, fora da galeria e do backup. Se o app for desinstalado ou os dados dele forem apagados, esses itens são perdidos para sempre e não há como recuperar. Antes de desinstalar, abra a Pasta oculta e toque em "Exportar tudo".',
      buttons: hasItems
        ? [{ label: 'Exportar tudo', value: 'export', primary: true }, { label: 'Entendi', value: true }]
        : [{ label: 'Entendi', value: true, primary: true }]
    }).promise;
    if (choice === 'export') await exportAllHidden();
  }

  async function exportAllHidden() {
    const ids = hiddenItems().map((i) => i.id);
    if (!ids.length) return false;
    const ok = await confirmBox({
      title: 'Exportar tudo',
      icon: 'i-import',
      message: `Exportar ${plural(ids.length, 'item', 'itens')} da Pasta oculta?`,
      detail: 'Uma cópia de cada item vai para a pasta "FoldAero Exportados", visível na galeria e em outros apps. Os itens continuam ocultos aqui.',
      ok: 'Exportar',
      cancel: 'Cancelar'
    });
    return ok ? unhideItems(ids, true) : false;
  }

  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') {
      // O conteúdo não pode aparecer nos apps recentes nem no instante da volta
      if (state.lock.configured) lui.cover.hidden = false;
      return;
    }
    await syncLockState().catch(() => {});
    if (document.visibilityState !== 'visible') return; // saiu de novo: a capa fica
    lui.cover.hidden = true;
    if (!ui.viewer.hidden) syncSystemBars();
    if (view.inPlayer) {
      view.inPlayer = false;
      if (!ui.viewer.hidden) {
        const key = await NM.playerCurrent().catch(() => null);
        const i = view.list.findIndex((v) => v.id === key);
        if (i >= 0 && i !== view.index) {
          view.index = i;
          showSlide();
        }
      }
    }
    rescan();
  });

  /* ======================= Ações sobre mídias ======================= */

  async function setFavorite(ids, value) {
    const refused = new Set();
    // Android 11+: vale a marcação do sistema, a mesma que as outras galerias leem
    if (NM && NM.canFavorite) {
      const targets = ids.map(byId).filter((i) => i && i.src === 'device' && !!i.sysFav !== value);
      for (let k = 0; k < targets.length; k += FAVORITE_BATCH) {
        const part = targets.slice(k, k + FAVORITE_BATCH);
        const ok = await NM.favorite(part, value).catch(() => false);
        part.forEach(({ id }) => {
          const i = byId(id); // a lista pode ter sido refeita durante o pedido
          if (ok && i) i.sysFav = value;
          else refused.add(id);
        });
      }
    }
    // Sem o sistema, o novo favorito vale só no app; já um favorito do sistema continua marcado
    const list = ids.map(byId).filter((i) => i && (value || !refused.has(i.id)));
    list.forEach((i) => (i.favorite = value));
    changed();
    await persist(list);
    if (refused.size) {
      toast('Favoritos do Android', value ? 'O Android não aceitou a marcação: ela vale só no FoldAero.' : 'O Android não permitiu retirar a marcação.', 'i-warning', 5000);
    }
    return !refused.size;
  }

  // Favoritos marcados antes de o app usar os do sistema: só vão para lá se a pessoa quiser
  function renderFavoriteStrip() {
    if (!NM || !NM.canFavorite || state.pick || state.selecting || state.route.tab !== 'favoritos') return;
    const mine = active().filter((i) => i.favorite && i.src === 'device' && !i.sysFav);
    if (!mine.length) return;
    const strip = el('div', { class: 'info-strip' }, `${icon('i-star')}<span>${mine.length === 1 ? '1 favorito está' : `${mine.length} favoritos estão`} só no FoldAero.</span>`);
    strip.append(el('button', { class: 'btn', onclick: async () => {
      if (await setFavorite(mine.map((i) => i.id), true)) toast('Favoritos do Android', 'Outras galerias do aparelho agora também mostram estes favoritos.', 'i-star');
      render({ keepScroll: true });
    } }, 'Enviar ao Android'));
    ui.content.append(strip);
  }

  // Modo da lixeira: "system" no Android 11+, "direct" no iPhone (vai para Apagados, no Fotos) e "app" nos demais
  const trashMode = () => (IS_NATIVE ? NM.trashMode : 'app');
  // O sistema pergunta sozinho, a menos que o usuário tenha liberado o gerenciamento de mídia
  const systemAsks = () => IS_NATIVE && NM.systemConfirm && !NM.canManage;

  async function moveToTrash(ids, { ask = true } = {}) {
    if (!ids.length) return false;
    const mode = trashMode();
    const list = ids.map(byId).filter(Boolean);
    const device = list.filter((i) => i.src === 'device');
    if (ask && !(mode !== 'app' && device.length === list.length && systemAsks())) {
      const ok = await confirmBox({
        title: 'Excluir',
        icon: 'i-trash',
        message: list.length === 1
          ? 'Tem certeza de que deseja mover este arquivo para a Lixeira?'
          : `Tem certeza de que deseja mover estes ${list.length} itens para a Lixeira?`,
        detail: mode === 'direct' ? 'No iPhone, os itens ficam em "Apagados", no app Fotos.' : `Os itens ficam na Lixeira por ${TRASH_DAYS} dias.`
      });
      if (!ok) return false;
    }
    const now = Date.now();
    try {
      if (mode === 'direct' && device.length) {
        if (!(await NM.remove(device))) return false;
        await dropItems(device);
        toast('Excluído', `${plural(device.length, 'item foi', 'itens foram')} para "Apagados", no app Fotos.`, 'i-trash');
        return true;
      }
      if (mode === 'system' && device.length && !(await NM.trash(device, true))) return false;
    } catch (e) {
      toast('Não foi possível excluir', 'O sistema não permitiu excluir estes arquivos.', 'i-warning');
      return false;
    }
    list.forEach((i) => {
      i.deletedAt = now;
      if (mode === 'system' && i.src === 'device') {
        i.trashed = true;
        i.expires = now + TRASH_DAYS * DAY;
      }
    });
    changed();
    await Promise.all([persist(list), forgetPlaces(ids)]);
    toast('Movido para a Lixeira', `${plural(list.length, 'item', 'itens')} na Lixeira.`, 'i-trash');
    return true;
  }

  async function restore(ids) {
    const list = ids.map(byId).filter(Boolean);
    const system = list.filter((i) => i.trashed);
    try {
      if (system.length && !(await NM.trash(system, false))) return false;
    } catch (e) {
      toast('Não foi possível restaurar', 'O sistema não permitiu restaurar estes arquivos.', 'i-warning');
      return false;
    }
    list.forEach((i) => Object.assign(i, { deletedAt: null, trashed: false, expires: 0 }));
    changed();
    await persist(list);
    toast('Restaurado', `${plural(list.length, 'item voltou', 'itens voltaram')} para a galeria.`, 'i-restore');
    return true;
  }

  // Tira itens da lista e limpa as referências em pastas e metadados
  async function dropItems(list) {
    const set = new Set(list.map((i) => i.id));
    list.forEach(revoke);
    setItems(state.items.filter((i) => !set.has(i.id)));
    const touched = state.folders.filter((f) => f.items.some((id) => set.has(id)));
    touched.forEach((f) => (f.items = f.items.filter((id) => !set.has(id))));
    if (cleanupEngine()) cleanupEngine().forget([...set]).catch(() => {});
    const localIds = list.filter((i) => i.src === 'local').map((i) => i.id);
    const metaIds = list.filter((i) => i.src === 'device').map((i) => i.id);
    metaIds.forEach((id) => state.meta.delete(id));
    await Promise.all([
      localIds.length && DB.remove('media', localIds),
      forgetPlaces(list.map((i) => i.id)),
      metaIds.length && DB.remove('meta', metaIds),
      touched.length && saveFolders(touched)
    ]).catch(() => {});
  }

  async function purge(ids, { ask = true } = {}) {
    if (!ids.length) return false;
    const list = ids.map(byId).filter(Boolean);
    const device = list.filter((i) => i.src === 'device');
    // No Android 11+ e no iOS o próprio sistema pede a confirmação da exclusão
    if (ask && !(device.length === list.length && systemAsks())) {
      const ok = await confirmBox({
        title: 'Excluir permanentemente',
        icon: 'i-warning',
        message: list.length === 1
          ? 'Tem certeza de que deseja excluir este arquivo permanentemente?'
          : `Tem certeza de que deseja excluir estes ${list.length} itens permanentemente?`,
        detail: 'Esta ação não pode ser desfeita.',
        ok: 'Excluir'
      });
      if (!ok) return false;
    }
    if (device.length) {
      try {
        if (!(await NM.remove(device))) return false;
      } catch (e) {
        toast('Não foi possível excluir', 'O sistema não permitiu excluir estes arquivos.', 'i-warning');
        return false;
      }
    }
    await dropItems(list);
    await cleanRemovedFolders();
    return true;
  }

  // Itens marcados por versões anteriores passam para a lixeira do sistema
  async function migrateTrash() {
    if (!IS_NATIVE || NM.trashMode !== 'system') return;
    const marks = state.items.filter((i) => i.src === 'device' && i.deletedAt && !i.trashed);
    if (!marks.length) return;
    const ok = await confirmBox({
      title: 'Lixeira',
      icon: 'i-trash-full',
      message: `${plural(marks.length, 'item está', 'itens estão')} na Lixeira, mas ${marks.length === 1 ? 'continua visível' : 'continuam visíveis'} em outros apps.`,
      detail: `Mover para a lixeira do sistema? Os arquivos somem dos outros apps e são apagados do aparelho em ${TRASH_DAYS} dias.`,
      ok: 'Mover',
      cancel: 'Depois'
    });
    if (!ok) return;
    try {
      if (!(await NM.trash(marks, true))) return;
    } catch (e) {
      toast('Não foi possível mover', 'O sistema não permitiu mover estes arquivos.', 'i-warning');
      return;
    }
    const now = Date.now();
    marks.forEach((i) => Object.assign(i, { trashed: true, expires: now + TRASH_DAYS * DAY, deletedAt: now }));
    changed();
    await persist(marks);
    render({ keepScroll: true });
  }

  async function purgeExpired() {
    const limit = Date.now() - TRASH_DAYS * DAY;
    const expired = state.items.filter((i) => i.deletedAt && !i.trashed && i.deletedAt < limit);
    if (!expired.length) return;
    const local = expired.filter((i) => i.src === 'local').map((i) => i.id);
    if (local.length) await purge(local, { ask: false });
    // Arquivos do aparelho precisam da confirmação do sistema
    const device = expired.filter((i) => i.src === 'device').map((i) => i.id);
    if (device.length) {
      const ok = await confirmBox({
        title: 'Lixeira',
        icon: 'i-trash-full',
        message: `${plural(device.length, 'item está', 'itens estão')} na Lixeira há mais de ${TRASH_DAYS} dias.`,
        detail: 'Deseja excluí-los permanentemente do aparelho agora?'
      });
      if (ok) await purge(device, { ask: false });
    }
  }

  /* ======================= Pastas do usuário ======================= */

  // Nomes em uso: pastas do usuário e, no app nativo, as pastas reais do aparelho
  const folderNames = () => [...state.folders.filter((f) => !f.removing).map((f) => f.name), ...(IS_NATIVE ? [...albumsList().map(([n]) => n), ...state.lock.folders] : [])];

  function validName(name, except) {
    name = (name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!name) return null;
    if (/[\\/:*?"<>|]/.test(name) || /^\.+$/.test(name)) {
      toast('Nome inválido', 'O nome não pode conter: \\ / : * ? " < > |', 'i-warning');
      return null;
    }
    if (IS_NATIVE && name.startsWith('.')) {
      toast('Nome inválido', 'O Android esconde pastas cujo nome começa com ponto.', 'i-warning');
      return null;
    }
    const lower = (s) => s.toLocaleLowerCase('pt-BR');
    if (folderNames().some((n) => n !== except && lower(n) === lower(name))) {
      toast('Nome em uso', `Já existe uma pasta chamada "${name}".`, 'i-warning');
      return null;
    }
    return name;
  }

  function suggestName() {
    const used = folderNames();
    let n = 'Nova pasta', k = 2;
    while (used.includes(n)) n = `Nova pasta (${k++})`;
    return n;
  }

  // No app nativo a pasta só passa a existir no aparelho ao receber o primeiro arquivo
  async function newFolder() {
    const raw = await promptBox({ title: 'Nova pasta', message: 'Digite o nome da nova pasta:', value: suggestName(), ok: 'Criar' });
    const name = raw == null ? null : validName(raw);
    if (!name) return null;
    // Uma pasta excluída que ainda esperava esvaziar dá lugar à nova com o mesmo nome
    const replaced = state.folders.filter((x) => x.removing && x.name === name);
    if (replaced.length) {
      state.folders = state.folders.filter((x) => !replaced.includes(x));
      await DB.remove('folders', replaced.map((x) => x.id)).catch(() => {});
    }
    const f = { id: uid(), name, created: Date.now(), items: [], real: IS_NATIVE, path: IS_NATIVE && NM.android ? `Pictures/${name}/` : '' };
    state.folders.push(f);
    if (f.real) movePrefs('a:' + name); // não herda o que valia para uma pasta antiga de mesmo nome
    changed();
    await saveFolders([f]);
    return f;
  }

  async function addToFolder(f, ids, { quiet = false } = {}) {
    const set = new Set(f.items);
    const before = set.size;
    ids.forEach((id) => set.add(id));
    f.items = [...set];
    changed();
    await saveFolders([f]);
    if (!quiet) toast('Adicionado à pasta', `${plural(set.size - before, 'item adicionado', 'itens adicionados')} a "${f.name}".`, 'i-folder');
  }

  async function removeFromFolder(f, ids) {
    const set = new Set(ids);
    f.items = f.items.filter((id) => !set.has(id));
    changed();
    await saveFolders([f]);
    toast('Removido da pasta', `${plural(ids.length, 'item continua', 'itens continuam')} na galeria.`, 'i-folder');
  }

  async function renameFolder(f) {
    const raw = await promptBox({ title: 'Renomear pasta', message: 'Novo nome da pasta:', value: f.name, ok: 'Renomear' });
    const name = raw == null ? null : validName(raw, f.name);
    if (!name || name === f.name) return;
    const before = f.name;
    const dir = f.real ? f.path : '';
    if (state.lock.folders.includes(before)) await setFolderLocks(state.lock.folders.map((n) => (n === before ? name : n)));
    f.name = name;
    if (f.real) movePrefs('a:' + before, 'a:' + name);
    if (f.real && NM.android) f.path = `Pictures/${name}/`;
    changed();
    await saveFolders([f]);
    if (dir && NM.removeEmptyDirs) await NM.removeEmptyDirs([dir]).catch(() => {});
    else if (f.real && !NM.android) await NM.renameAlbum(before, name).catch(() => {});
    render({ keepScroll: true });
  }

  async function deleteFolder(f) {
    const inTrash = f.real ? state.items.filter((i) => i.deletedAt && i.album === f.name).length : 0;
    const ok = await confirmBox({
      title: 'Excluir pasta',
      icon: 'i-folder',
      message: `Excluir a pasta "${f.name}"?`,
      detail: f.items.length
        ? 'As fotos e vídeos continuam na galeria. Só a pasta é removida.'
        : inTrash
          ? `A pasta está vazia, mas ${plural(inTrash, 'item dela está', 'itens dela estão')} na Lixeira. Ela sai do aparelho quando ${inTrash === 1 ? 'ele for excluído' : 'eles forem excluídos'}.`
          : 'A pasta está vazia.'
    });
    if (!ok) return;
    if (state.lock.folders.includes(f.name)) await setFolderLocks(state.lock.folders.filter((n) => n !== f.name));
    movePrefs(f.real ? 'a:' + f.name : 'p:' + f.id);
    if (f.real) {
      f.removing = true;
      changed();
      await saveFolders([f]);
      await cleanRemovedFolders();
    } else {
      state.folders = state.folders.filter((x) => x !== f);
      changed();
      await DB.remove('folders', [f.id]).catch(() => {});
    }
    go('#/albuns');
    toast('Pasta excluída', `"${f.name}" foi removida.`, 'i-folder');
  }

  // Escolhe (ou cria) a pasta de destino para os itens selecionados (navegador)
  async function chooseFolder() {
    const list = el('div', { class: 'pick-list' });
    const res = dialog({
      title: 'Adicionar à pasta',
      icon: 'i-folder',
      message: 'Escolha a pasta de destino:',
      body: list,
      buttons: [{ label: 'Cancelar', value: null }]
    });
    list.append(el('button', { class: 'pick-item', onclick: () => res.close('new') }, `${icon('i-import')}<span>Nova pasta…</span>`));
    sortedFolders().forEach((f) => {
      list.append(el('button', { class: 'pick-item', onclick: () => res.close(f.id) },
        `${icon('i-folder')}<span>${esc(f.name)}</span><small>${plural(folderItems(f).length, 'item', 'itens')}</small>`));
    });
    const v = await res.promise;
    if (v === 'new') return newFolder();
    return v ? folderById(v) : null;
  }

  const hrefOf = (target) => (target.folder ? `#/albuns/p/${encodeURIComponent(target.folder)}` : `#/albuns/a/${encodeURIComponent(target.album)}`);

  function startPick(target) {
    state.pickFor = target;
    const from = history.state;
    go('#/geral');
    // No navegador, a escolha ocupa o lugar da pasta no histórico e o devolve ao terminar
    if (!IS_NATIVE) history.replaceState({ picking: true, from }, '');
    enterSelection();
    toast(IS_NATIVE ? 'Mover para a pasta' : 'Adicionar à pasta', `Toque nas fotos e vídeos e depois em "${IS_NATIVE ? 'Mover para cá' : 'Adicionar'}".`, 'i-folder');
  }

  /* ---------- Pastas reais (app nativo) ---------- */

  // Pastas em que o Android aceita gravar cada tipo de mídia
  const pathAllowed = (it, path) => (it.type === 'video' ? /^(DCIM|Movies|Pictures)\// : /^(DCIM|Pictures)\//).test(path);
  const albumItems = (name) => (albumsList().find(([n]) => n === name) || [null, []])[1];

  function pathInAlbum(name, it) {
    const same = albumItems(name).find((i) => i.path && pathAllowed(it, i.path));
    if (same) return same.path;
    const record = recordOf(name);
    return record && record.path && pathAllowed(it, record.path) ? record.path : `Pictures/${name}/`;
  }

  function renamedPath(it, name) {
    const parts = (it.path || '').split('/').filter(Boolean);
    if (parts.length > 1 && pathAllowed(it, it.path)) return [...parts.slice(0, -1), name].join('/') + '/';
    return `Pictures/${name}/`;
  }

  const recordOf = (name) => state.folders.find((f) => f.real && f.name === name);

  // O registro continua existindo com a pasta cheia: é ele que faz a pasta aparecer quando esvazia
  function syncFolderRecords() {
    if (state.pick) return;
    const dirty = [];
    state.folders.filter((f) => f.real).forEach((f) => {
      const items = albumItems(f.name);
      if (!items.length) return;
      const inside = items.find((i) => i.path && pathAllowed(i, i.path));
      const path = inside ? inside.path : f.path;
      if (!f.color && !f.removing && path === f.path) return;
      if (f.color) state.albumColors[f.name] = f.color;
      delete f.color;
      delete f.removing;
      f.path = path;
      dirty.push(f);
    });
    if (!dirty.length) return;
    store.set('dv-album-colors', JSON.stringify(state.albumColors));
    changed();
    saveFolders(dirty);
  }

  // Pastas excluídas saem do disco quando ficam vazias de verdade (arquivos na Lixeira ainda ocupam a pasta)
  async function cleanRemovedFolders() {
    if (!IS_NATIVE) return;
    const list = state.folders.filter((f) => f.removing);
    if (!list.length) return;
    let gone = list;
    if (NM.removeEmptyDirs) {
      const r = await NM.removeEmptyDirs(list.map((f) => f.path).filter(Boolean)).catch(() => ({ removed: [] }));
      const removed = new Set(r.removed || []);
      gone = list.filter((f) => !f.path || removed.has(f.path) || !/^(DCIM|Pictures|Movies)\//.test(f.path));
    } else {
      await Promise.all(list.map((f) => NM.deleteAlbum(f.name).catch(() => {})));
    }
    if (!gone.length) return;
    state.folders = state.folders.filter((f) => !gone.includes(f));
    changed();
    await DB.remove('folders', gone.map((f) => f.id)).catch(() => {});
  }

  // Move ou copia de verdade e relê a galeria; resolve false se nada mudou
  async function transfer(name, items, copy = false) {
    const list = items.filter((i) => i && i.src === 'device' && (copy || i.album !== name));
    if (!list.length) {
      toast('Nada para mover', `Os itens selecionados já estão em "${name}".`, 'i-info');
      return true;
    }
    const plan = list.map((item) => ({ item, path: pathInAlbum(name, item) }));
    if (copy) await NM.ensureOriginalAccess().catch(() => {}); // sem ela a cópia perderia o GPS
    toast(copy ? 'Copiando…' : 'Movendo…', `${plural(list.length, 'item', 'itens')} para "${name}".`, 'i-folder', 0);
    let r;
    try {
      r = copy ? await NM.copy(plan, name) : await NM.move(plan, name);
      if (r.cancelled) {
        ui.balloon.hidden = true;
        return false;
      }
      await loadDevice();
    } catch (e) {
      toast('Não foi possível concluir', 'O sistema não permitiu alterar estes arquivos.', 'i-warning', 5000);
      return false;
    }
    const failed = (r.failed || []).length;
    const ok = list.length - failed;
    if (failed) toast('Concluído em parte', `${plural(ok, 'item foi', 'itens foram')} para "${name}"; ${plural(failed, 'falhou', 'falharam')}.`, 'i-warning', 5000);
    else toast(copy ? 'Copiado' : 'Movido', `${plural(ok, 'item foi', 'itens foram')} para "${name}".`, 'i-folder');
    return true;
  }

  // Resolve com { name, copy } ou null ao cancelar
  async function chooseDestination() {
    const current = state.route.album;
    const names = [...new Set(folderNames())].filter((n) => n !== current && !lockedAlbum(n)).sort((a, b) => a.localeCompare(b, 'pt-BR'));
    const list = el('div', { class: 'pick-list' });
    const keep = el('label', { class: 'check-row' }, '<input type="checkbox">Manter também onde está (copiar)');
    const body = el('div');
    body.append(list, keep);
    const res = dialog({ title: 'Mover para pasta', icon: 'i-folder', message: 'Escolha a pasta de destino:', body, buttons: [{ label: 'Cancelar', value: null }] });
    list.append(el('button', { class: 'pick-item', onclick: () => res.close({ create: true }) }, `${icon('i-import')}<span>Nova pasta…</span>`));
    names.forEach((n) => {
      const row = el('button', { class: 'pick-item', onclick: () => res.close({ name: n }) }, `${icon('i-folder')}<span></span><small>${plural(albumItems(n).length, 'item', 'itens')}</small>`);
      $('span', row).textContent = n;
      list.append(row);
    });
    const box = $('input', keep);
    const v = await res.promise;
    if (!v) return null;
    if (v.create) {
      const wanted = box.checked;
      const f = await newFolder();
      return f && { name: f.name, copy: wanted };
    }
    return { name: v.name, copy: box.checked };
  }

  async function renameAlbum(name) {
    const raw = await promptBox({ title: 'Renomear pasta', message: 'Novo nome da pasta:', value: name, ok: 'Renomear' });
    const to = raw == null ? null : validName(raw, name);
    if (!to || to === name) return;
    const items = albumItems(name);
    const oldDirs = [...new Set(items.map((i) => i.path).filter(Boolean))];
    let left = false; // sobrou algo na pasta antiga
    toast('Renomeando…', `Movendo ${plural(items.length, 'item', 'itens')} para "${to}".`, 'i-rename', 0);
    try {
      if (NM.android) {
        const r = await NM.move(items.map((item) => ({ item, path: renamedPath(item, to) })), to);
        if (r.cancelled) { ui.balloon.hidden = true; return; }
        left = !!(r.failed || []).length;
        if (left) toast('Concluído em parte', `${plural(r.failed.length, 'item não pôde', 'itens não puderam')} ser movidos.`, 'i-warning', 5000);
        else ui.balloon.hidden = true;
      } else {
        if (!(await NM.renameAlbum(name, to))) { ui.balloon.hidden = true; return; }
        ui.balloon.hidden = true;
      }
      const record = recordOf(name);
      if (record) {
        record.name = to;
        await saveFolders([record]);
      }
      if (state.lock.folders.includes(name)) await setFolderLocks(state.lock.folders.flatMap((n) => (n !== name ? [n] : left ? [name, to] : [to])));
      await loadDevice();
      if (NM.removeEmptyDirs) await NM.removeEmptyDirs(oldDirs).catch(() => {});
    } catch (e) {
      toast('Não foi possível renomear', 'O sistema não permitiu alterar esta pasta.', 'i-warning', 5000);
      return;
    }
    movePrefs('a:' + name, 'a:' + to);
    go(`#/albuns/a/${encodeURIComponent(to)}`);
  }

  async function deleteAlbum(name) {
    const items = albumItems(name);
    if (!NM.android) {
      const ok = await confirmBox({
        title: 'Excluir álbum',
        icon: 'i-folder',
        message: `Excluir o álbum "${name}"?`,
        detail: 'As fotos e vídeos continuam na biblioteca do iPhone. Só o álbum é removido.'
      });
      if (!ok) return;
      try {
        if (!(await NM.deleteAlbum(name))) return;
        movePrefs('a:' + name);
        await loadDevice();
      } catch (e) {
        toast('Não foi possível excluir', 'O sistema não permitiu excluir este álbum.', 'i-warning');
        return;
      }
      go('#/albuns');
      return;
    }
    const ok = await confirmBox({
      title: 'Excluir pasta',
      icon: 'i-trash',
      message: `Excluir a pasta "${name}"?`,
      detail: `${plural(items.length, 'item vai', 'itens vão')} para a Lixeira e ${items.length === 1 ? 'é apagado' : 'são apagados'} do aparelho em ${TRASH_DAYS} dias.`
    });
    if (!ok || !(await moveToTrash(items.map((i) => i.id), { ask: false }))) return;
    movePrefs('a:' + name);
    if (state.lock.folders.includes(name)) await setFolderLocks(state.lock.folders.filter((n) => n !== name));
    const record = recordOf(name);
    if (record) {
      record.removing = true;
      await saveFolders([record]);
      await cleanRemovedFolders();
    }
    go('#/albuns');
  }

  // Pastas virtuais de versões anteriores: a foto é movida para a primeira pasta e copiada para as outras.
  // copyOnly marca que os movimentos já aconteceram, para uma conversão interrompida continuar só com as cópias.
  async function migrateFolders() {
    if (!IS_NATIVE || (state.access !== 'granted' && state.access !== 'limited')) return;
    const legacy = state.folders.filter((f) => !f.real).sort((a, b) => a.created - b.created);
    if (!legacy.length) return;
    const seen = new Set(), moves = [], copies = [];
    legacy.forEach((f) => {
      folderItems(f).filter((i) => i.src === 'device').forEach((item) => {
        if (!f.copyOnly && !seen.has(item.id)) {
          seen.add(item.id);
          moves.push({ f, item });
        } else copies.push({ f, id: item.id });
      });
    });
    const bytes = copies.reduce((t, c) => t + (byId(c.id).size || 0), 0);
    const ok = await confirmBox({
      title: 'Pastas reais',
      icon: 'i-folder',
      message: `Converter ${plural(legacy.length, 'pasta', 'pastas')} em ${legacy.length === 1 ? 'pasta real' : 'pastas reais'} no aparelho?`,
      detail: `${plural(moves.length, 'item será movido', 'itens serão movidos')}.${copies.length ? ` Quem estava em mais de uma pasta ganha ${plural(copies.length, 'cópia', 'cópias')}, ocupando ${fmtSize(bytes)} a mais.` : ''}`,
      ok: 'Converter',
      cancel: 'Depois'
    });
    if (!ok) return;
    toast('Convertendo pastas…', 'Não feche o app.', 'i-folder', 0);
    try {
      if (moves.length) {
        const r = await NM.move(moves.map(({ f, item }) => ({ item, path: pathInAlbum(f.name, item), name: f.name })), null);
        if (r.cancelled) { ui.balloon.hidden = true; return; }
        const failed = new Set((r.failed || []).map(String));
        moves.forEach(({ f, item }) => {
          if (!failed.has(String(item.nid))) f.items = f.items.filter((id) => id !== item.id);
        });
      }
      legacy.forEach((f) => { f.copyOnly = true; });
      await saveFolders(legacy);
      await loadDevice();
      const plan = copies.filter((c) => byId(c.id)).map((c) => ({ item: byId(c.id), path: pathInAlbum(c.f.name, byId(c.id)), name: c.f.name, f: c.f }));
      if (plan.length) {
        await NM.ensureOriginalAccess().catch(() => {});
        const r = await NM.copy(plan, null);
        (r.copies || []).forEach(({ from, to }) => {
          const done = plan.find((p) => String(p.item.nid) === String(from) && p.f.items.includes(p.item.id));
          if (!done) return;
          done.f.items = done.f.items.filter((id) => id !== done.item.id);
          if (done.item.favorite && to) {
            const meta = { id: 'd:' + to, favorite: true, deletedAt: null, name: null };
            state.meta.set(meta.id, meta);
            DB.putMany('meta', [meta]).catch(() => {});
          }
        });
        await saveFolders(legacy);
        await loadDevice();
      }
    } catch (e) {
      toast('Conversão incompleta', 'Vamos tentar de novo na próxima abertura do app.', 'i-warning', 5000);
      return;
    }
    // Pasta concluída: a cor passa para a pasta real; pasta sem arquivos fica planejada
    const finished = legacy.filter((f) => !folderItems(f).length);
    finished.forEach((f) => {
      f.real = true;
      f.items = [];
      f.path = NM.android ? `Pictures/${f.name}/` : '';
      delete f.copyOnly;
    });
    await saveFolders(finished);
    changed();
    syncFolderRecords();
    const left = legacy.length - finished.length;
    if (left) toast('Conversão incompleta', `${plural(left, 'pasta ainda tem', 'pastas ainda têm')} itens para converter.`, 'i-warning', 5000);
    else toast('Pastas convertidas', 'Suas pastas agora existem de verdade no aparelho.', 'i-folder');
    render({ keepScroll: true });
  }

  /* ---------- Pasta oculta (app nativo) ---------- */

  async function loadHidden() {
    if (!IS_NATIVE) return;
    const locked = state.lock.appLocked || (state.lock.hiddenLock && state.lock.foldersLocked);
    const hidden = locked || state.pick ? [] : await NM.hiddenList();
    setItems([...state.items.filter((i) => i.src !== 'hidden'), ...hidden]);
  }

  async function hideItems(ids) {
    const list = ids.map(byId).filter((i) => i && i.src === 'device');
    if (!list.length) return false;
    const ok = await confirmBox({
      title: 'Ocultar',
      icon: 'i-hide',
      message: list.length === 1 ? 'Ocultar este item?' : `Ocultar estes ${list.length} itens?`,
      detail: `Eles saem da galeria do aparelho e ficam só dentro do FoldAero. Se o app for desinstalado ou seus dados forem apagados, os itens ocultos são perdidos para sempre: exporte-os antes.${NM.keepsLocation ? '' : ' O Android pode pedir acesso à localização das mídias: sem ele, o GPS gravado nos arquivos não é mantido.'}`,
      ok: 'Ocultar',
      cancel: 'Cancelar'
    });
    if (!ok) return false;
    await NM.ensureOriginalAccess().catch(() => {});
    toast('Ocultando…', `${plural(list.length, 'item', 'itens')}.`, 'i-hide', 0);
    try {
      const r = await NM.hide(list);
      if (r.cancelled) {
        ui.balloon.hidden = true;
        return false;
      }
      const moved = new Set((r.hidden || []).map(String));
      await dropItems(list.filter((i) => moved.has(String(i.nid))));
      await loadHidden();
      const failed = list.length - moved.size;
      if (failed) toast('Concluído em parte', `${plural(moved.size, 'item oculto', 'itens ocultos')}; ${plural(failed, 'falhou', 'falharam')}.`, 'i-warning', 5000);
      else toast('Oculto', `${plural(moved.size, 'item está', 'itens estão')} na Pasta oculta.`, 'i-hide');
      return moved.size > 0;
    } catch (e) {
      toast('Não foi possível ocultar', 'Os arquivos continuam na galeria.', 'i-warning', 5000);
      return false;
    }
  }

  async function unhideItems(ids, exporting = false) {
    const list = ids.map(byId).filter((i) => i && i.src === 'hidden');
    if (!list.length) return false;
    toast(exporting ? 'Exportando…' : 'Reexibindo…', `${plural(list.length, 'item', 'itens')}.`, exporting ? 'i-import' : 'i-restore', 0);
    try {
      const r = await NM.unhide(list, exporting);
      await loadHidden();
      await loadDevice();
      const failed = (r.failed || []).length;
      const ok = (r.done || []).length;
      if (failed) toast('Concluído em parte', `${plural(ok, 'item concluído', 'itens concluídos')}; ${plural(failed, 'falhou', 'falharam')}.`, 'i-warning', 5000);
      else if (exporting) toast('Exportado', `${plural(ok, 'cópia está', 'cópias estão')} em "FoldAero Exportados".`, 'i-import');
      else toast('Reexibido', `${plural(ok, 'item voltou', 'itens voltaram')} para a galeria.`, 'i-restore');
      return ok > 0;
    } catch (e) {
      toast('Não foi possível concluir', 'Os itens continuam na Pasta oculta.', 'i-warning', 5000);
      return false;
    }
  }

  async function deleteHidden(ids) {
    const list = ids.map(byId).filter((i) => i && i.src === 'hidden');
    if (!list.length) return false;
    const ok = await confirmBox({
      title: 'Excluir permanentemente',
      icon: 'i-warning',
      message: list.length === 1 ? 'Excluir este item oculto permanentemente?' : `Excluir estes ${list.length} itens ocultos permanentemente?`,
      detail: 'Esta ação não pode ser desfeita.',
      ok: 'Excluir'
    });
    if (!ok) return false;
    try {
      await NM.deleteHidden(list);
    } catch (e) {
      toast('Não foi possível excluir', 'Os itens continuam na Pasta oculta.', 'i-warning');
      return false;
    }
    await loadHidden();
    return true;
  }

  // Foto ou vídeo aberto a partir de outro app
  async function openFromIntent() {
    if (!NM || !NM.takeOpenIntent) return;
    const open = await NM.takeOpenIntent().catch(() => null);
    if (!open) return;
    await refreshLock();
    if (state.lock.appLocked && !(await askUnlock({ scope: 'app', cancelable: false }))) return;
    if (!ui.modal.hidden && state.modalCancel) state.modalCancel();
    if (!eui.root.hidden) closeEditor();
    const known = open.mediaId && byId('d:' + open.mediaId);
    const list = known && !known.deletedAt ? active() : [];
    if (known && list.includes(known)) {
      openViewer(list, list.indexOf(known), { fromIntent: true });
      return;
    }
    openViewer([NM.externalItem(open)], 0, { external: true, fromIntent: true });
  }

  /* ======================= Cores das pastas ======================= */

  const DEFAULT_FOLDER_COLOR = '#ffd966';
  const FOLDER_COLORS = [
    ['Azul', '#5aa9ff'], ['Turquesa', '#45d0c8'], ['Verde', '#8fd94a'], ['Laranja', '#ffa53d'], ['Vermelho', '#ff6a55'],
    ['Rosa', '#ff8cc6'], ['Roxo', '#a98bff'], ['Cinza', '#b4bfca'], ['Grafite', '#5d6773']
  ];

  function hexToHsl(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (d) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
    }
    return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
  }

  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
  }

  // Tons da pasta (fundo, aba, frente e bordas) derivados da cor escolhida; sem cor fica o amarelo padrão do CSS
  function folderStyle(hex) {
    if (!hex) return null;
    const [h, s, l] = hexToHsl(hex);
    const c = (sat, lum, a = 1) => `hsla(${h}, ${Math.round(sat)}%, ${Math.round(lum)}%, ${a})`;
    const up = (k) => l + (100 - l) * k;
    const down = (k) => l * (1 - k);
    return [
      `--fd-back1:${c(s * .9, up(.03))}`,
      `--fd-back2:${c(s * .7, down(.27))}`,
      `--fd-tab:${c(s * .85, down(.04))}`,
      `--fd-edge:${c(s * .8, down(.46))}`,
      `--fd-front1:${c(s, up(.53), .92)}`,
      `--fd-front2:${c(s, l, .95)}`,
      `--fd-front3:${c(s * .85, down(.17), .97)}`,
      `--fd-front-edge:${c(s * .8, down(.4))}`
    ].join(';');
  }

  // Resolve com a cor escolhida (null = padrão) ou undefined se cancelar
  async function chooseColor(name, current) {
    let value = current || null;
    let [h, s, l] = hexToHsl(value || DEFAULT_FOLDER_COLOR);
    const body = el('div', { class: 'color-picker' });
    const preview = el('div', { class: 'folder-art' }, '<div class="folder-back"></div><div class="folder-front"></div>');
    const swatches = el('div', { class: 'swatches' });
    const sliders = el('div', { class: 'sliders' });
    const slider = (label, min, max) => {
      const input = el('input', { type: 'range', min, max, step: 1, 'aria-label': label });
      const row = el('label', {}, `<span>${label}</span>`);
      row.append(input);
      sliders.append(row);
      return input;
    };
    const hue = slider('Matiz', 0, 359);
    const sat = slider('Saturação', 0, 100);
    const lum = slider('Brilho', 15, 85);

    const paint = () => {
      preview.setAttribute('style', folderStyle(value) || '');
      swatches.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('on', (b.dataset.c || null) === value));
      hue.value = h; sat.value = s; lum.value = l;
      sat.style.background = `linear-gradient(90deg, ${hslToHex(h, 0, l)}, ${hslToHex(h, 100, l)})`;
      lum.style.background = `linear-gradient(90deg, ${hslToHex(h, s, 15)}, ${hslToHex(h, s, 50)}, ${hslToHex(h, s, 85)})`;
    };
    const pick = (c) => {
      value = c;
      [h, s, l] = hexToHsl(c || DEFAULT_FOLDER_COLOR);
      paint();
    };
    [['Padrão', null], ...FOLDER_COLORS].forEach(([label, c]) => {
      swatches.append(el('button', {
        class: 'swatch', type: 'button', title: label, 'aria-label': label, 'data-c': c,
        style: `background:${c || DEFAULT_FOLDER_COLOR}`, onclick: () => pick(c)
      }));
    });
    [hue, sat, lum].forEach((input) => input.addEventListener('input', () => {
      h = +hue.value; s = +sat.value; l = +lum.value;
      value = hslToHex(h, s, l);
      paint();
    }));

    body.append(el('div', { class: 'color-top' }), sliders);
    body.firstChild.append(preview, swatches);
    paint();
    const d = dialog({
      title: 'Cor da pasta',
      icon: 'i-palette',
      message: `Escolha uma cor para "${name}" ou ajuste a sua:`,
      body,
      buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Cancelar', value: null }]
    });
    return (await d.promise) === 'ok' ? value : undefined;
  }

  // target: { folder: id } para pastas do usuário ou { album: nome } para pastas do aparelho/importadas
  async function editColor(target) {
    const f = target.folder && folderById(target.folder);
    if (target.folder && !f) return;
    const name = f ? f.name : target.album;
    const color = await chooseColor(name, f ? f.color : state.albumColors[name]);
    if (color === undefined) return;
    if (f) {
      if (color) f.color = color; else delete f.color;
      await saveFolders([f]);
    } else {
      if (color) state.albumColors[name] = color; else delete state.albumColors[name];
      store.set('dv-album-colors', JSON.stringify(state.albumColors));
    }
    render({ keepScroll: true });
    toast('Cor da pasta', color ? `"${name}" está com a nova cor.` : `"${name}" voltou à cor padrão.`, 'i-palette');
  }

  /* ======================= Widgets da tela inicial ======================= */

  const WIDGET_CHECK_MS = 600;
  let widgetTimer = 0;
  const studio = NM && NM.widgets ? window.WidgetStudio({
    NM, el, icon, dialog, toast, plural, byId, active, displayName, hexToHsl, hslToHex, thumbSrc: (it) => thumbSrc(it), fullSrc: (it) => fullSrc(it),
    colors: FOLDER_COLORS,
    isLocked: (album) => state.lock.folders.includes(album), // mesmo com a pasta aberta agora
    rerender: () => { if (state.route.tab === 'widgets') render({ keepScroll: true }); },
    commands: () => { if (state.route.tab === 'widgets') renderCommandbar(); },
    refreshed: () => { if (state.route.tab === 'widgets') render({ keepScroll: true }); }
  }) : null;

  // Só com a galeria inteira lida: antes disso, uma foto ausente pode apenas não ter chegado ainda
  function guardWidgets() {
    if (!IS_NATIVE || !NM.widgets || state.pick) return;
    clearTimeout(widgetTimer);
    widgetTimer = setTimeout(() => {
      if (studio && state.complete && !state.loading && state.access === 'granted') studio.check().catch(() => {});
    }, WIDGET_CHECK_MS);
  }

  // A pessoa tocou num widget vazio ou pediu para configurá-lo na tela inicial
  async function editFromIntent() {
    const id = await NM.widgets.takeEdit().catch(() => null);
    if (id == null) return;
    await refreshLock();
    if (state.lock.appLocked && !(await askUnlock({ scope: 'app', cancelable: false }))) return;
    if (!ui.modal.hidden && state.modalCancel) state.modalCancel();
    if (!eui.root.hidden) closeEditor();
    view.fromIntent = false; // fechar a foto que outro app abriu não pode minimizar o FoldAero agora
    if (!ui.viewer.hidden) hideViewer();
    await studio.refresh();
    go('#/widgets');
    studio.open(id);
  }

  /* ======================= Roteamento ======================= */

  function parseRoute() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').map((p) => { try { return decodeURIComponent(p); } catch (e) { return p; } });
    const tab = TABS[parts[0]] ? parts[0] : 'geral';
    const r = { tab, album: null, folder: null };
    if (tab === 'albuns' && parts[2]) {
      if (parts[1] === 'p') r.folder = parts[2];
      else if (parts[1] === 'a') r.album = parts[2];
    }
    return r;
  }

  const sameRoute = (a, b) => a.tab === b.tab && a.album === b.album && a.folder === b.folder;
  const isDrill = (hash) => /^#\/albuns\/[ap]\//.test(hash);

  // Abas trocam o endereço sem empilhar histórico; abrir uma pasta empilha (no navegador)
  function go(hash) {
    // Subir de uma pasta aberta no navegador volta no histórico em vez de empilhar
    if (hash === '#/albuns' && !IS_NATIVE && history.state && history.state.drill) {
      history.back();
      return;
    }
    if (location.hash !== hash) {
      if (isDrill(hash) && history.state && history.state.picking) history.replaceState(history.state.from, '', hash);
      else if (isDrill(hash) && !IS_NATIVE) history.pushState({ drill: true }, '', hash);
      else history.replaceState(null, '', hash);
    }
    onRoute();
  }

  function onRoute() {
    const r = parseRoute();
    if ((r.tab === 'limpeza' || r.tab === 'widgets') && state.pick) return go('#/geral');
    if (r.tab === 'widgets' && !studio) return go('#/geral');
    if (r.folder && !state.loading) {
      const f = folderById(r.folder);
      if (!f) return go('#/albuns');
      if (f.real && albumItems(f.name).length) return go(`#/albuns/a/${encodeURIComponent(f.name)}`);
    }
    if (!state.loading && lockedRoute(r)) {
      const wanted = location.hash;
      history.replaceState(null, '', routeHash(state.route));
      askUnlock({ scope: 'folders', title: 'Pasta bloqueada' }).then((ok) => {
        if (ok) go(wanted);
        else if (lockedRoute(state.route)) go('#/albuns');
      });
      return;
    }
    if (sameRoute(r, state.route) && !state.forceRoute) return;
    state.forceRoute = false;
    state.route = r;
    state.filter = { kind: '', fav: false };
    state.organizing = false;
    closeSearch(false);
    if (state.selecting && !state.pick && !(state.pickFor && r.tab === 'geral')) exitSelection(false);
    closeStart();
    render();
    announce(`${r.album || (r.folder && (folderById(r.folder) || {}).name) || TABS[r.tab]}. ${ui.statusbar.textContent}`);
  }

  window.addEventListener('hashchange', onRoute);
  window.addEventListener('popstate', () => {
    if (!ui.viewer.hidden) { hideViewer(); return; }
    onRoute();
  });

  // Links internos (#/...) passam pelo roteador
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#/"]');
    if (!a) return;
    e.preventDefault();
    go(a.getAttribute('href'));
  });

  const goUp = () => go(state.route.tab === 'widgets' ? '#/geral' : '#/albuns');

  /* ======================= Renderização ======================= */

  // Com a Pasta oculta aberta, o Android não deixa capturar a tela nem mostra o app nos recentes
  const SECURE_OFF_MS = 400; // a tela anterior precisa sair de vista antes
  let secured = false;
  let secureTimer = null;

  function secureScreen(on) {
    if (!NM || !NM.secure) return;
    clearTimeout(secureTimer);
    if (on === secured) return;
    if (on) { secured = true; NM.secure(true); }
    else secureTimer = setTimeout(() => { secured = false; NM.secure(false); }, SECURE_OFF_MS);
  }

  function render({ keepScroll = false } = {}) {
    const { tab } = state.route;
    secureScreen(tab === 'ocultos');
    const scroll = keepScroll ? ui.content.scrollTop : 0;
    const minCount = keepScroll ? state.rendered : 0;
    const spot = keepScroll ? gridSpot() : null;

    document.querySelectorAll('.task').forEach((t) => t.classList.toggle('active', t.dataset.tab === (tab === 'limpeza' ? 'albuns' : tab)));
    ui.back.disabled = !(state.route.album || state.route.folder || tab === 'limpeza' || tab === 'widgets');
    renderBreadcrumb();
    renderTaskbarBadges();

    if (state.observer) { state.observer.disconnect(); state.observer = null; }
    closeGrid();
    ui.content.innerHTML = '';
    ui.content.classList.toggle('selecting', state.selecting);
    state.rendered = 0;

    if (tab === 'limpeza') {
      cleanupLayout();
      // Ao abrir, escolhe o primeiro filtro com sugestões
      if (cl.done && cl.res && cl.key === cleanupKey() && !cl.filter) {
        cl.filter = (CLEANUP_FILTERS.find(([id]) => cl.res.byCategory[id].length) || CLEANUP_FILTERS[0])[0];
        cleanupLayout();
      }
      if (state.selecting) {
        const shown = new Set(cl.list.map((i) => i.id));
        state.selected.forEach((id) => { if (!shown.has(id)) state.selected.delete(id); });
      }
    }
    if (studio && tab !== 'widgets') studio.leave();
    const list = currentList();
    if (state.loading) ui.content.append(el('div', { class: 'empty' }, `${icon('i-photos')}<p>Carregando a galeria…</p>`));
    else if (needsAccess()) renderAccess();
    else if (tab === 'albuns' && !state.route.album && !state.route.folder) renderAlbums();
    else if (tab === 'limpeza') renderCleanup(minCount);
    else if (tab === 'widgets') studio.render(ui.content);
    else if (!list.length) { renderFilterStrip(); renderEmpty(); }
    else {
      renderFilterStrip();
      renderFavoriteStrip();
      if (tab === 'lixeira') {
        ui.content.append(el('div', { class: 'info-strip' },
          `${icon('i-info')}<span>Itens excluídos ficam aqui por ${TRASH_DAYS} dias antes de serem removidos permanentemente.</span>`));
      } else if (tab === 'ocultos') {
        ui.content.append(el('div', { class: 'info-strip' },
          `${icon('i-warning')}<span>Estes itens existem só dentro do FoldAero. Desinstalar o app ou apagar os dados dele os perde para sempre: exporte antes.</span>`));
      } else if (IS_NATIVE && state.access === 'limited' && tab === 'geral') {
        const strip = el('div', { class: 'info-strip' },
          `${icon('i-info')}<span>Acesso limitado: o app vê só as fotos que você escolheu.</span>`);
        strip.append(el('button', { class: 'btn', onclick: requestAccess }, 'Gerenciar'));
        ui.content.append(strip);
      }
      // Os títulos de data (e a alça de rolagem rápida) só fazem sentido na ordem por data
      renderGrid(list, { headers: tab !== 'lixeira' && (sortKey() === 'new' || sortKey() === 'old'), trash: tab === 'lixeira' });
    }
    ui.content.scrollTop = scroll;
    if (spot) restoreSpot(spot);
    else fillVisible();
    if (!fastUsable()) hideFast();
    renderCommandbar();
    renderStatus();
  }

  const needsAccess = () => IS_NATIVE && state.access !== 'granted' && state.access !== 'limited' && state.route.tab !== 'lixeira' && state.route.tab !== 'ocultos';

  function renderAccess() {
    const denied = state.access === 'denied' && state.askedAccess;
    const box = el('div', { class: 'empty' }, `${icon('i-photos')}
      <h2>Permita o acesso às suas fotos</h2>
      <p>O FoldAero mostra as fotos, vídeos e GIFs do seu celular automaticamente. Nada sai do aparelho.</p>`);
    const row = el('div', { class: 'row' });
    row.append(el('button', { class: 'btn primary', onclick: requestAccess }, `${icon('i-photos')}${denied ? 'Abrir configurações' : 'Permitir acesso'}`));
    box.append(row);
    ui.content.append(box);
  }

  function renderBreadcrumb() {
    const { tab, album, folder } = state.route;
    const sep = icon('i-chevron', 'sep');
    const f = folder && folderById(folder);
    const deep = tab === 'limpeza' || album || f;
    let html = `<img src="assets/icon-64.png" alt=""><span class="crumb-root">Bibliotecas</span>${sep}`;
    if (tab === 'limpeza') html += `<a href="#/albuns">Álbuns</a>${sep}<span>${TABS[tab]}</span>`;
    else if (album || f) html += `<a href="#/albuns">Álbuns</a>${sep}<span>${esc(album || f.name)}</span>`;
    else html += `<span>${TABS[tab]}</span>`;
    ui.breadcrumb.innerHTML = html;
    ui.breadcrumb.classList.toggle('deep', !!deep);
  }

  function renderTaskbarBadges() {
    const n = trashed().length;
    const task = $('.task[data-tab="lixeira"]');
    $('img', task).src = `assets/task/${n ? 'trash-full' : 'trash'}.png`;
    let badge = $('.count', task);
    if (n) {
      if (!badge) task.append(badge = el('span', { class: 'count' }));
      badge.textContent = n > 99 ? '99+' : n;
    } else if (badge) badge.remove();
  }

  // Lista que cresce conforme a rolagem, para grades com cabeçalhos próprios (Limpeza)
  function renderChunks(list, opts, minCount) {
    const grid = el('div', { class: 'grid' });
    const sentinel = el('div', { class: 'sentinel' });
    ui.content.append(grid);
    let i = 0;
    const appendChunk = () => {
      const frag = document.createDocumentFragment();
      const start = i;
      const end = Math.min(list.length, i + CHUNK);
      for (; i < end; i++) {
        const it = list[i];
        const head = opts.header && opts.header(i);
        if (head) frag.append(head);
        frag.append(tile(it, opts, i));
      }
      grid.append(frag);
      grid.append(sentinel);
      state.rendered = i;
      hydrate(list.slice(start, end));
      if (i >= list.length && state.observer) { state.observer.disconnect(); state.observer = null; }
    };

    do appendChunk(); while (i < list.length && i < minCount);

    if (i < list.length) {
      state.observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) appendChunk();
      }, { root: ui.content, rootMargin: '900px 0px' });
      state.observer.observe(sentinel);
    }
  }

  /* ---------- Grade em blocos ---------- */

  // A grade é dividida em blocos de altura conhecida, e só os próximos da tela têm as fotos desenhadas. Assim a
  // altura total e o lugar de cada data são exatos, e uma galeria enorme não pesa mais que uma pequena.
  const BLOCK_ITEMS = 120; // divisível por quase toda quantidade de colunas: um bloco termina em linha cheia
  const BLOCK_MARGIN = 1200;
  const BLOCK_KEEP = 4000; // distância a partir da qual as fotos já desenhadas são soltas
  let grid = null;

  function closeGrid() {
    if (grid) grid.observer.disconnect();
    grid = null;
  }

  function renderGrid(list, opts) {
    const per = BLOCK_ITEMS % gridCols ? gridCols * Math.round(BLOCK_ITEMS / gridCols) : BLOCK_ITEMS;
    const root = el('div', { class: 'blocks' });
    grid = { list, opts, root, per, blocks: [], size: null, observer: null };
    const g = opts.headers ? grouper() : null;
    const packs = g && list === currentList() && list !== everyItem() ? burstMap() : null;
    const photos = (it) => { const b = packs && packs.get(it.id); return b ? b.items.length : 1; };
    for (let i = 0; i < list.length;) {
      const key = g && g.key(list[i].date);
      let end = i + 1, count = photos(list[i]);
      while (end < list.length && (!g || g.key(list[end].date) === key)) count += photos(list[end++]);
      for (let start = i; start < end; start += per) {
        const b = { start, end: Math.min(end, start + per), el: el('div', { class: 'grid block' }), head: null, filled: false };
        if (g && start === i) {
          b.head = el('h3', { class: 'group-header' }, `${esc(g.label(key, list[i].date))} <small>(${count})</small>`);
          b.el.append(b.head);
        }
        b.el.block = b;
        grid.blocks.push(b);
        root.append(b.el);
      }
      i = end;
    }
    ui.content.append(root);
    sizeBlocks();
    grid.observer = new IntersectionObserver((entries) => {
      if (!fast.rushing) entries.forEach((e) => { if (e.isIntersecting) fillBlock(e.target.block); });
    }, { root: ui.content, rootMargin: `${BLOCK_MARGIN}px 0px` });
    grid.blocks.forEach((b) => grid.observer.observe(b.el));
  }

  const blockRows = (b) => Math.ceil((b.end - b.start) / gridCols);
  const headSpace = (b) => (b.head ? grid.size.head + grid.size.gap : 0);

  // Mede uma vez e reserva a altura de cada bloco, com ou sem as fotos dentro
  function sizeBlocks() {
    if (!grid || !grid.blocks.length) return;
    const first = grid.blocks[0];
    const gap = parseFloat(getComputedStyle(first.el).columnGap) || 0;
    const width = grid.root.getBoundingClientRect().width;
    let head = 0;
    if (first.head) {
      const s = getComputedStyle(first.head);
      head = first.head.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom);
    }
    grid.size = { gap, tile: (width - gap * (gridCols + 1)) / gridCols, head };
    grid.blocks.forEach((b) => {
      const rows = blockRows(b);
      b.el.style.height = `${gap + headSpace(b) + rows * grid.size.tile + (rows - 1) * gap}px`;
    });
  }

  function fillBlock(b) {
    if (b.filled) return;
    b.filled = true;
    const frag = document.createDocumentFragment();
    for (let i = b.start; i < b.end; i++) frag.append(tile(grid.list[i], grid.opts, i));
    b.el.append(frag);
    hydrate(grid.list.slice(b.start, b.end));
  }

  function emptyBlock(b) {
    b.filled = false;
    while (b.el.lastChild && b.el.lastChild !== b.head) b.el.lastChild.remove();
  }

  // Desenha já o que está à vista (o observador só avisa no quadro seguinte) e solta o que ficou longe
  function fillVisible() {
    if (!grid) return;
    const r = ui.content.getBoundingClientRect();
    const spots = grid.blocks.map((b) => { const q = b.el.getBoundingClientRect(); return [b, q.top - r.bottom, r.top - q.bottom]; });
    spots.forEach(([b, below, above]) => {
      if (below < BLOCK_MARGIN && above < BLOCK_MARGIN) fillBlock(b);
      else if (b.filled && (below > BLOCK_KEEP || above > BLOCK_KEEP) && !b.el.contains(document.activeElement)) emptyBlock(b);
    });
  }

  // Posição da linha do item, a partir do topo visível da grade
  function itemTop(index) {
    const b = grid.blocks.find((x) => index < x.end);
    const { gap, tile: size } = grid.size;
    return b.el.getBoundingClientRect().top - ui.content.getBoundingClientRect().top + gap + headSpace(b) + Math.floor((index - b.start) / gridCols) * (size + gap);
  }

  // Item no canto superior do que está à vista
  function topIndex() {
    const top = ui.content.getBoundingClientRect().top;
    let hit = grid.blocks[0];
    for (const b of grid.blocks) {
      if (b.el.getBoundingClientRect().top > top + 1) break;
      hit = b;
    }
    const { gap, tile: size } = grid.size;
    const y = top - hit.el.getBoundingClientRect().top - gap - headSpace(hit);
    return Math.min(hit.end - 1, hit.start + Math.max(0, Math.floor(y / (size + gap) + .5)) * gridCols);
  }

  // Guarda as fotos à vista para a grade não sair do lugar quando a lista ou as colunas mudam
  function gridSpot() {
    if (!grid || !grid.size || ui.content.scrollTop < 4) return null;
    const i = topIndex();
    const top = itemTop(i);
    return grid.list.slice(i, i + gridCols * 8).map((it, k) => ({ id: it.id, top: top + Math.floor(k / gridCols) * (grid.size.tile + grid.size.gap) }));
  }

  function restoreSpot(spot) {
    if (!grid || !grid.size || !spot) return;
    const at = new Map(grid.list.map((it, i) => [it.id, i]));
    const keep = spot.find((s) => at.has(s.id));
    if (keep) ui.content.scrollTop += itemTop(at.get(keep.id)) - keep.top;
    fillVisible();
  }

  // Leva a grade até a foto, se ela não estiver inteira à vista
  function revealItem(id) {
    if (!grid || !grid.size) return;
    const i = grid.list.findIndex((it) => it.id === id);
    if (i < 0) return;
    const top = itemTop(i), size = grid.size.tile, room = ui.content.clientHeight;
    if (top < 0 || top + size > room) ui.content.scrollTop += top - (room - size) / 2;
    fillVisible();
  }

  /* ---------- Rolagem rápida por data ---------- */

  const FAST_MIN_SCREENS = 3;
  const FAST_HIDE_MS = 1500;
  const FAST_SETTLE_MS = 90;
  const fast = { root: $('#fast'), handle: $('#fast-handle'), label: $('#fast-label'), grab: null, rushing: false, hide: 0, settle: 0 };

  const fastRoom = () => ui.content.scrollHeight - ui.content.clientHeight;
  const fastUsable = () => !!grid && !!grid.size && grid.opts.headers && ui.content.scrollHeight > FAST_MIN_SCREENS * ui.content.clientHeight;

  function hideFast() {
    clearTimeout(fast.hide);
    fast.root.classList.remove('on');
  }

  function syncFast() {
    if (!fastUsable() || sweep) return hideFast();
    fast.root.classList.add('on');
    const track = fast.root.clientHeight - fast.handle.offsetHeight;
    fast.handle.style.transform = `translateY(${ui.content.scrollTop / fastRoom() * track}px)`;
    clearTimeout(fast.hide);
    if (!fast.grab) fast.hide = setTimeout(hideFast, FAST_HIDE_MS);
  }

  function dragFast(y) {
    const track = fast.root.clientHeight - fast.handle.offsetHeight;
    const f = Math.max(0, Math.min(1, (y - fast.root.getBoundingClientRect().top - fast.grab.offset) / track));
    const before = ui.content.scrollTop;
    ui.content.scrollTop = f * fastRoom();
    // Correndo pela galeria, as fotos do caminho não são carregadas: só as de onde o dedo desacelera
    fast.rushing = Math.abs(ui.content.scrollTop - before) > ui.content.clientHeight / 2;
    clearTimeout(fast.settle);
    if (fast.rushing) fast.settle = setTimeout(() => { fast.rushing = false; fillVisible(); }, FAST_SETTLE_MS);
    else fillVisible();
    fast.label.textContent = capitalize(new Date(grid.list[topIndex()].date).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }));
    syncFast();
  }

  function releaseFast() {
    if (!fast.grab) return;
    fast.grab = null;
    fast.rushing = false;
    clearTimeout(fast.settle);
    fast.root.classList.remove('dragging');
    fillVisible();
    syncFast();
  }

  fast.handle.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || !fastUsable()) return;
    e.preventDefault();
    try { fast.handle.setPointerCapture(e.pointerId); } catch (err) { /* ponteiro já encerrado */ }
    fast.grab = { id: e.pointerId, offset: e.clientY - fast.handle.getBoundingClientRect().top };
    fast.root.classList.add('dragging');
    dragFast(e.clientY);
  });
  fast.handle.addEventListener('pointermove', (e) => {
    if (!fast.grab || e.pointerId !== fast.grab.id) return;
    if (!fastUsable()) return releaseFast(); // a lista mudou no meio do gesto
    dragFast(e.clientY);
  });
  fast.handle.addEventListener('pointerup', releaseFast);
  fast.handle.addEventListener('pointercancel', releaseFast);
  ui.content.addEventListener('scroll', syncFast, { passive: true });

  /* ---------- Fotos especiais: reconhecidas pelo próprio arquivo (js/special.js) ---------- */

  const SPECIAL_KEEP = 2000;
  const SPECIAL_ICON = { motion: 'i-motion', pano: 'i-pano' };
  const SPECIAL_LABEL = { motion: 'foto em movimento', pano: 'panorama' };
  const specialJobs = new Map(), specialKnown = new Map();
  let hints = new Map(); // o que o índice do Android já sabe, sem abrir as fotos

  const specialKey = (it) => `${it.id}|${it.mod || 0}|${it.size || (it.blob && it.blob.size) || 0}`;

  // Lê só trechos do arquivo: { size, read(posição, tamanho) }
  function partsOf(it) {
    if (it.src === 'local') return { size: it.blob.size, read: async (at, n) => new Uint8Array(await it.blob.slice(at, at + n).arrayBuffer()) };
    const url = NM && NM.rawUrl && NM.rawUrl(it);
    if (!url) return null;
    const src = {
      size: 0,
      async read(at, n) {
        const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}at=${at}&n=${n}`);
        if (!res.ok) throw new Error('arquivo');
        src.size = +res.headers.get('X-File-Size');
        return new Uint8Array(await res.arrayBuffer());
      }
    };
    return src;
  }

  // -> { motion, hdr, pano }, só com o que a foto tiver. Nunca falha: foto ilegível conta como comum
  function specialOf(it) {
    const src = it.type === 'image' && partsOf(it);
    if (!src) return Promise.resolve({});
    const key = specialKey(it);
    if (!specialJobs.has(key)) {
      if (specialJobs.size >= SPECIAL_KEEP) { specialJobs.clear(); specialKnown.clear(); }
      specialJobs.set(key, Special.inspect(src).then((s) => {
        specialKnown.set(key, s);
        return s;
      }, () => { specialJobs.delete(key); return {}; }));
    }
    return specialJobs.get(key);
  }

  // O que uma foto regravada pelo editor deixa de ter, por extenso ('' se nada)
  async function lostBy(it) {
    const s = await specialOf(it);
    const lost = [s.motion && 'o movimento', s.hdr && 'o brilho HDR', s.pano && 'a visão panorâmica'].filter(Boolean);
    return lost.length > 1 ? `${lost.slice(0, -1).join(', ')} e ${lost[lost.length - 1]}` : lost.join('');
  }

  function specialKind(it) {
    if (it.type !== 'image') return '';
    const s = specialKnown.get(specialKey(it));
    if (s) return s.pano ? 'pano' : s.motion ? 'motion' : '';
    return (it.src === 'device' && hints.get(it.nid)) || '';
  }

  // Põe o selo nos blocos já desenhados
  function markTiles(ids) {
    ui.content.querySelectorAll('.tile').forEach((t) => {
      const it = (!ids || ids.has(t.dataset.id)) && byId(t.dataset.id);
      const kind = it && specialKind(it);
      if (!kind || $('.badge-type', t)) return;
      t.append(el('span', { class: 'badge badge-type' + ($('.badge-reason', t) ? ' up' : '') }, icon(SPECIAL_ICON[kind])));
      t.setAttribute('aria-label', `${t.getAttribute('aria-label')}, ${SPECIAL_LABEL[kind]}`);
    });
  }

  async function loadHints() {
    if (!NM || !NM.specials) return;
    try { hints = await NM.specials(); } catch (e) { return; }
    if (hints.size) markTiles();
  }

  // O nome sozinho não diz ao leitor de tela o que os selos mostram
  function tileLabel(it) {
    const parts = [displayName(it)];
    if (it.type === 'video') parts.push(`vídeo${it.duration ? ', ' + fmtClock(it.duration) : ''}`);
    if (it.type === 'gif') parts.push('GIF');
    const burst = stackOf(it.id);
    if (burst) parts.push(`rajada de ${burst.items.length} fotos`);
    else if (specialKind(it)) parts.push(SPECIAL_LABEL[specialKind(it)]);
    if (it.favorite) parts.push('favorito');
    return parts.join(', ');
  }

  function tile(it, opts, idx) {
    const b = el('button', { class: 'tile' + (state.selected.has(it.id) ? ' selected' : ''), 'data-id': it.id, 'data-idx': idx, 'aria-label': tileLabel(it), 'aria-pressed': state.selecting ? String(state.selected.has(it.id)) : null });
    // GIFs usam o arquivo original para animar na grade
    const src = (it.type === 'gif' && fullSrc(it)) || thumbSrc(it);
    let html = '';
    if (it.src === 'local' && it.type === 'video' && !it.thumb) {
      html += `<video src="${blobUrl(it, 'full')}#t=0.1" muted playsinline preload="metadata"></video>`;
    } else {
      html += `<img ${src ? `src="${src}"` : ''} alt="" loading="lazy" decoding="async">`;
    }
    if (it.type === 'video') {
      html += `<span class="badge badge-play">${icon('i-play')}</span>`;
      html += `<span class="badge badge-type">${fmtDuration(it.duration)}</span>`;
    }
    if (it.type === 'gif') html += '<span class="badge badge-type gif">GIF</span>';
    if (it.type === 'image') {
      const burst = stackOf(it.id), kind = specialKind(it);
      if (burst) html += `<span class="badge badge-type">${icon('i-stack')}${burst.items.length}</span>`;
      else if (kind) html += `<span class="badge badge-type">${icon(SPECIAL_ICON[kind])}</span>`;
      else if (it.src === 'local' && !specialKnown.has(specialKey(it))) specialOf(it).then((s) => { if (s.motion || s.pano) markTiles(new Set([it.id])); });
    }
    if (it.favorite && !opts.trash) html += `<span class="badge badge-fav">${icon('i-star')}</span>`;
    if (opts.trash) html += `<span class="badge badge-days">${plural(daysLeft(it), 'dia', 'dias')}</span>`;
    html += `<span class="check">${icon('i-check')}</span>`;
    const tag = opts.label && opts.label(it);
    if (tag) {
      // A etiqueta ocupa o rodapé: a duração do vídeo sobe para o topo
      html = html.replace('badge badge-type"', 'badge badge-type up"');
      html += `<span class="badge badge-reason${tag.keep ? ' keep' : ''}">${esc(tag.text)}</span>`;
      b.setAttribute('aria-label', `${tileLabel(it)}, ${tag.text}`);
    }
    b.innerHTML = html;
    return b;
  }

  function folderCard(href, name, items, color, target, locked = false) {
    const key = keyOf(target);
    const previews = coverFirst(key, items).slice(0, 3).reverse().map((i) => {
      const src = (i.type === 'gif' && fullSrc(i)) || thumbSrc(i);
      return i.src === 'local' && i.type === 'video' && !i.thumb
        ? '<span></span>'
        : `<img ${src ? `src="${src}"` : ''} alt="" loading="lazy" data-id="${esc(i.id)}">`;
    }).join('');
    return el('a', { class: 'folder', href, style: folderStyle(color), 'data-folder': target.folder, 'data-album': target.album, 'data-locked': locked, 'data-key': key }, `
      <div class="folder-art">
        <div class="folder-back"></div>
        <div class="folder-papers">${previews}</div>
        <div class="folder-front"></div>
        ${locked ? `<span class="folder-lock">${icon('i-lock')}</span>` : ''}
      </div>
      <span class="folder-name">${esc(name)}</span>
      <span class="folder-count">${locked ? 'Bloqueada' : plural(items.length, 'item', 'itens')}</span>`);
  }

  // Pastas guardadas pelo app. No nativo, as criadas pelo usuário só aparecem aqui enquanto estão vazias
  function shownFolders() {
    if (!IS_NATIVE) return sortedFolders();
    if (state.pick) return [];
    return sortedFolders().filter((f) => !f.real || (!f.removing && !albumItems(f.name).length && !lockedAlbum(f.name)));
  }

  const lockedNames = () => (state.lock.foldersLocked && !state.pick ? [...state.lock.folders].sort((a, b) => a.localeCompare(b, 'pt-BR')) : []);

  function renderAlbums() {
    const albums = albumsList();
    const folders = shownFolders();
    const locked = lockedNames();
    if (!albums.length && !folders.length && !locked.length) return renderEmpty();
    const previews = [];
    const entry = (group, href, name, items, color, target, isLocked) =>
      ({ group, href, name, items, color, target, locked: isLocked, key: keyOf(target) });
    const fromFolder = (f) => entry(f.real ? 'empty' : 'pending', `#/albuns/p/${encodeURIComponent(f.id)}`, f.name, folderItems(f), f.color || state.albumColors[f.name], { folder: f.id });
    const fromName = (group, name, items, isLocked) => entry(group, `#/albuns/a/${encodeURIComponent(name)}`, name, items, state.albumColors[name], { album: name }, isLocked);
    const all = [
      ...folders.map(fromFolder),
      ...locked.map((name) => fromName('locked', name, [], true)),
      ...albums.map(([name, items]) => fromName('device', name, items))
    ];
    // Ordem escolhida pela pessoa; o que ela nunca moveu fica depois, na ordem de sempre
    const rank = (e) => { const i = albumPrefs.order.indexOf(e.key); return i < 0 ? albumPrefs.order.length : i; };
    all.sort((a, b) => rank(a) - rank(b));
    const hidden = all.filter((e) => albumPrefs.hide.includes(e.key));
    const shown = all.filter((e) => !albumPrefs.hide.includes(e.key));
    const pinned = shown.filter((e) => albumPrefs.pin.includes(e.key));
    const group = (g) => shown.filter((e) => e.group === g && !albumPrefs.pin.includes(e.key));
    const card = (e) => {
      previews.push(...coverFirst(e.key, e.items).slice(0, 3));
      const c = folderCard(e.href, e.name, e.items, e.color, e.target, e.locked);
      if (state.organizing) {
        c.setAttribute('role', 'button');
        if (!albumPrefs.hide.includes(e.key)) c.append(el('span', { class: 'folder-grip', 'aria-hidden': 'true' }, '<span></span>'));
      }
      return c;
    };
    const section = (title, cards) => {
      if (!cards.length) return;
      if (title) ui.content.append(el('h3', { class: 'group-header' }, `${title} <small>(${cards.length})</small>`));
      const wrap = el('div', { class: 'folders' + (state.organizing ? ' organizing' : '') });
      wrap.append(...cards);
      ui.content.append(wrap);
    };
    const titled = pinned.length || state.organizing && hidden.length || shown.some((e) => e.group !== 'device');
    const extra = !state.pick && !state.organizing;
    section('Fixadas', pinned.map(card));
    section(IS_NATIVE ? 'Pastas a converter' : 'Minhas pastas', group('pending').map(card));
    section('Pastas vazias', group('empty').map(card));
    section('Pastas bloqueadas', group('locked').map(card));
    const device = group('device').map(card);
    if (extra && titled) section('', [cleanupCard()]);
    // Sem outras seções, o cartão da Limpeza divide a linha com os álbuns
    if (extra && !titled) device.unshift(cleanupCard());
    section(titled ? (IS_NATIVE ? 'Pastas do aparelho' : 'Pastas importadas') : '', device);
    if (state.organizing) section('Ocultas da lista', hidden.map(card));
    else if (hidden.length && !state.pick) {
      ui.content.append(el('div', { class: 'hidden-albums' },
        `<button class="btn" type="button">${icon('i-hide')}Fora da lista (${hidden.length})</button>`));
      $('.hidden-albums button', ui.content).addEventListener('click', () => {
        setOrganizing(true);
        ui.content.scrollTop = ui.content.scrollHeight;
      });
    }
    // iOS: miniaturas das capas chegam depois
    if (NM && NM.async) {
      NM.loadThumbs(previews.filter((i) => i.src === 'device'), (batch) => batch.forEach((i) => {
        ui.content.querySelectorAll(`.folder-papers img[data-id="${CSS.escape(i.id)}"]`).forEach((img) => { img.src = NM.thumbUrl(i); });
      }));
    }
  }

  function renderEmpty() {
    const { tab, album, folder } = state.route;
    if (searching()) {
      const box = el('div', { class: 'empty' }, `${icon('i-search')}<h2>Nenhum resultado</h2><p>Tente outro nome, tipo, pasta ou período.</p>`);
      ui.content.append(box);
      return;
    }
    // Com filtro e nada para mostrar, o aviso no topo já traz o botão para limpar
    if (filtering() && scopeList().length) {
      ui.content.append(el('div', { class: 'empty' }, `${icon('i-sort')}<h2>Nada com este filtro</h2><p>Limpe o filtro para ver todos os itens.</p>`));
      return;
    }
    const states = {
      geral: ['i-photos', 'Sua galeria está vazia', IS_NATIVE
        ? 'Nenhuma foto ou vídeo foi encontrado no aparelho.'
        : 'Importe fotos, vídeos e GIFs do seu dispositivo para começar.'],
      albuns: ['i-folder', 'Nenhum álbum ainda', IS_NATIVE
        ? 'Crie uma pasta para organizar suas fotos do seu jeito.'
        : 'Importe uma pasta e cada pasta vira um álbum, como no Windows Explorer.'],
      favoritos: ['i-star', 'Nenhum favorito', 'Toque na estrela ao visualizar uma mídia para guardá-la aqui.'],
      lixeira: ['i-trash', 'A Lixeira está vazia', trashMode() === 'direct'
        ? 'No iPhone, os itens excluídos ficam em "Apagados", no app Fotos.'
        : `Itens excluídos ficam aqui por ${TRASH_DAYS} dias antes da exclusão permanente.`],
      ocultos: ['i-hide', 'Nenhum item oculto', 'Selecione fotos ou vídeos na galeria e toque em "Ocultar". Eles saem da galeria e ficam só dentro do FoldAero.']
    };
    let [ico, h, p] = states[tab];
    if (album) [ico, h, p] = ['i-folder', 'Esta pasta está vazia', 'Não há itens neste álbum.'];
    if (folder) [ico, h, p] = ['i-folder', 'Esta pasta está vazia', 'Toque em "Adicionar" para escolher fotos e vídeos.'];
    const box = el('div', { class: 'empty' }, `${icon(ico)}<h2>${h}</h2><p>${p}</p>`);
    const row = el('div', { class: 'row' });
    if (folder) {
      row.append(el('button', { class: 'btn primary', onclick: () => startPick({ folder }) }, `${icon('i-photos')}Adicionar`));
    } else if (tab === 'albuns') {
      row.append(el('button', { class: 'btn primary', onclick: () => newFolder().then((f) => f && render()) }, `${icon('i-folder')}Nova pasta`));
    }
    if (!IS_NATIVE && (tab === 'geral' || (tab === 'albuns' && !folder))) {
      row.append(
        el('button', { class: 'btn' + (tab === 'geral' ? ' primary' : ''), onclick: () => ui.fileInput.click() }, `${icon('i-photos')}Importar`),
        el('button', { class: 'btn', onclick: loadSamples }, `${icon('i-sample')}Imagens de exemplo`)
      );
    }
    if (row.children.length) box.append(row);
    ui.content.append(box);
  }

  function cmd(label, ico, onclick, extra = {}) {
    return el('button', { class: 'cmd' + (extra.cls ? ' ' + extra.cls : ''), onclick, disabled: extra.disabled, 'aria-label': label, title: label },
      `${ico ? icon(ico) : ''}<span>${label}</span>`);
  }

  function zoomControl() {
    const box = el('div', { class: 'zoom-ctl' });
    const range = el('input', { type: 'range', min: 2, max: 6, step: 1, value: 8 - state.cols, 'aria-label': 'Tamanho dos ícones' });
    range.addEventListener('input', () => setCols(8 - +range.value));
    box.append(
      el('button', { class: 'cmd', 'aria-label': 'Ícones menores', onclick: () => setCols(state.cols + 1) }, icon('i-zoom-out')),
      range,
      el('button', { class: 'cmd', 'aria-label': 'Ícones maiores', onclick: () => setCols(state.cols - 1) }, icon('i-zoom'))
    );
    return box;
  }

  // Executa uma ação da seleção e redesenha mantendo a rolagem
  const afterSelection = (fn) => async () => {
    if ((await fn()) === false) return;
    exitSelection(false);
    render({ keepScroll: true });
  };

  function renderCommandbar() {
    const { tab, album, folder } = state.route;
    const bar = ui.commandbar;
    bar.innerHTML = '';
    bar.classList.toggle('selecting', state.selecting);
    if (tab === 'limpeza') return renderCleanupCommands(bar);
    if (tab === 'widgets') {
      if (!state.loading && !needsAccess()) studio.commands(bar, cmd);
      return;
    }
    const isTrash = tab === 'lixeira';
    const list = state.loading || needsAccess() ? [] : currentList();
    const f = folder && folderById(folder);

    if (state.organizing) {
      bar.append(cmd('Concluir', 'i-check', () => setOrganizing(false), { cls: 'accept' }),
        el('span', { class: 'cmd-label' }, 'Organizar álbuns'));
      return;
    }

    if (state.selecting) {
      const n = state.selected.size;
      const ids = () => [...state.selected];
      const every = list.length ? everyItem() : []; // com as fotos que estão dentro das rajadas
      const full = n > 0 && every.every((i) => state.selected.has(i.id));
      if (state.pick) {
        bar.append(cmd('Cancelar', 'i-close', () => finishPick([]), { cls: 'cancel' }));
        if (state.pick.multiple) bar.append(el('span', { class: 'cmd-label' }, `${n}<span class="cmd-label-long"> ${n === 1 ? 'selecionado' : 'selecionados'}</span>`));
        bar.append(cmd('Pesquisar', 'i-search', toggleSearch, { cls: 'ico' + (state.search.open ? ' on' : ''), disabled: !scopeList().length }), el('span', { class: 'cmd-spacer' }));
        if (state.pick.multiple) bar.append(cmd('Escolher', 'i-check', () => finishPick(ids().map(byId)), { disabled: !n, cls: 'accept' }));
        return;
      }
      bar.append(
        cmd('Cancelar', 'i-close', () => {
          const back = state.pickFor;
          exitSelection();
          if (back) go(hrefOf(back));
        }, { cls: 'cancel' }),
        el('span', { class: 'cmd-label' }, `${n}<span class="cmd-label-long"> ${n === 1 ? 'selecionado' : 'selecionados'}</span>`),
        cmd(full ? 'Nenhum' : 'Todos', n ? 'i-select' : 'i-select-off', () => {
          if (full) state.selected.clear();
          else every.forEach((i) => state.selected.add(i.id));
          syncSelection();
        }),
        el('span', { class: 'cmd-sep' })
      );
      const pick = state.pickFor;
      if (pick) {
        bar.append(cmd(IS_NATIVE ? 'Mover para cá' : 'Adicionar', 'i-import', async () => {
          if (IS_NATIVE) {
            const name = pick.album || folderById(pick.folder).name;
            if (!(await transfer(name, ids().map(byId)))) return;
            exitSelection(false);
            go(`#/albuns/a/${encodeURIComponent(name)}`);
            return;
          }
          await addToFolder(folderById(pick.folder), ids());
          exitSelection(false);
          go(hrefOf(pick));
        }, { disabled: !n, cls: 'accept' }));
      } else if (isTrash) {
        bar.append(
          cmd('Restaurar', 'i-restore', afterSelection(() => restore(ids())), { disabled: !n }),
          cmd('Excluir', 'i-delete', afterSelection(() => purge(ids())), { disabled: !n, cls: 'danger' })
        );
      } else if (tab === 'ocultos') {
        bar.append(
          cmd('Reexibir', 'i-restore', afterSelection(() => unhideItems(ids())), { disabled: !n }),
          cmd('Exportar', 'i-import', afterSelection(() => unhideItems(ids(), true)), { disabled: !n }),
          cmd('Excluir', 'i-delete', afterSelection(() => deleteHidden(ids())), { disabled: !n, cls: 'danger' })
        );
      } else {
        const allFav = n > 0 && ids().every((id) => byId(id).favorite);
        bar.append(cmd(allFav ? 'Desfavoritar' : 'Favoritar', 'i-star', afterSelection(() => setFavorite(ids(), !allFav)), { disabled: !n }));
        if (canShare) bar.append(cmd('Compartilhar', 'i-share', () => shareItems(ids().map(byId)), { disabled: !n }));
        if (IS_NATIVE) {
          bar.append(
            cmd('Mover', 'i-folder', afterSelection(async () => {
              const to = await chooseDestination();
              return to ? transfer(to.name, ids().map(byId), to.copy) : false;
            }), { disabled: !n }),
            cmd('Ocultar', 'i-hide', afterSelection(() => hideItems(ids())), { disabled: !n })
          );
        } else if (f) {
          bar.append(cmd('Remover da pasta', 'i-folder', afterSelection(() => removeFromFolder(f, ids())), { disabled: !n }));
        } else {
          bar.append(cmd('Adicionar à pasta', 'i-folder', afterSelection(async () => {
            const target = await chooseFolder();
            if (!target) return false;
            await addToFolder(target, ids());
          }), { disabled: !n }));
        }
        bar.append(cmd('Excluir', 'i-trash', afterSelection(() => moveToTrash(ids())), { disabled: !n, cls: 'danger' }));
      }
      return;
    }

    if (tab === 'albuns' && !album && !folder) {
      bar.append(cmd('Nova pasta', 'i-import', () => newFolder().then((nf) => nf && render({ keepScroll: true }))));
      if (IS_NATIVE) bar.append(cmd('Atualizar', 'i-restore', () => rescan(true)));
      else bar.append(cmd('Importar pasta', 'i-folder', () => ui.folderInput.click()));
      if (!state.pick) bar.append(cmd('Organizar', 'i-adjust', () => setOrganizing(true), { disabled: !$('.folder[data-key]', ui.content) }));
      return;
    }

    if (f && IS_NATIVE && !f.real) {
      bar.append(cmd('Converter', 'i-import', migrateFolders));
    } else if (f) {
      bar.append(cmd('Adicionar', 'i-import', () => startPick({ folder: f.id })));
    } else if (album && IS_NATIVE) {
      bar.append(cmd('Adicionar', 'i-import', () => startPick({ album })));
    } else if (isTrash) {
      bar.append(
        cmd('Esvaziar', 'i-delete', async () => {
          if (await purge(list.map((i) => i.id))) render();
        }, { disabled: !list.length, cls: 'danger' }),
        cmd('Restaurar tudo', 'i-restore', async () => { if (await restore(list.map((i) => i.id))) render(); }, { disabled: !list.length })
      );
    } else if (tab !== 'favoritos' && tab !== 'ocultos' && !IS_NATIVE) {
      bar.append(cmd('Importar', 'i-import', () => ui.fileInput.click()));
    }
    bar.append(cmd('Selecionar', 'i-select-off', () => enterSelection(), { disabled: !list.length }));
    bar.append(cmd('Pesquisar', 'i-search', toggleSearch, { cls: 'ico' + (state.search.open ? ' on' : ''), disabled: !scopeList().length }));
    if (sortable()) bar.append(cmd('Ordenar e filtrar', 'i-sort', chooseView, { cls: 'ico' + (filtering() || sortKey() !== 'new' ? ' on' : ''), disabled: !scopeList().length }));
    if (album || f) bar.append(cmd('Cor', 'i-palette', () => editColor({ album, folder }), { cls: 'ico' }));
    if (IS_NATIVE && (album || (f && f.real))) {
      const name = album || f.name;
      const on = state.lock.folders.includes(name);
      bar.append(cmd(on ? 'Desbloquear pasta' : 'Bloquear pasta', on ? 'i-unlock' : 'i-lock', () => toggleFolderLock(name), { cls: 'ico' }));
    }
    if (tab === 'ocultos') {
      const on = state.lock.hiddenLock;
      if (list.length) bar.append(cmd('Exportar tudo', 'i-import', exportAllHidden));
      bar.append(cmd(on ? 'Desbloquear pasta' : 'Bloquear pasta', on ? 'i-unlock' : 'i-lock', toggleHiddenLock, { cls: 'ico' }));
    }
    if (f) {
      bar.append(
        cmd('Renomear', 'i-rename', () => renameFolder(f), { cls: 'ico' }),
        cmd('Excluir pasta', 'i-delete', () => deleteFolder(f), { cls: 'ico' })
      );
    } else if (album && IS_NATIVE && NM.canEditAlbum(album)) {
      bar.append(
        cmd('Renomear', 'i-rename', () => renameAlbum(album), { cls: 'ico' }),
        cmd('Excluir pasta', 'i-delete', () => deleteAlbum(album), { cls: 'ico' })
      );
    }
    bar.append(el('span', { class: 'cmd-spacer' }), zoomControl());
  }

  function renderStatus() {
    const { tab, album, folder } = state.route;
    if (state.selecting) {
      if (state.selected.size) ui.statusbar.innerHTML = `${icon('i-select')}${plural(state.selected.size, 'item selecionado', 'itens selecionados')}`;
      else if (state.pick && !state.pick.multiple) ui.statusbar.textContent = 'Toque no item que deseja escolher';
      else ui.statusbar.textContent = 'Toque nos itens ou arraste o dedo sobre eles';
      return;
    }
    if (state.loading || needsAccess()) {
      ui.statusbar.textContent = '';
      return;
    }
    if (tab === 'limpeza') {
      ui.statusbar.innerHTML = `${icon('i-cleanup')}${state.cleanup.list.length ? plural(state.cleanup.list.length, 'item', 'itens') : 'Limpeza Inteligente'}`;
      return;
    }
    if (tab === 'widgets') {
      const n = studio.count();
      ui.statusbar.innerHTML = `${icon('i-photos')}${n ? `${plural(n, 'widget', 'widgets')} na tela inicial` : 'Nenhum widget na tela inicial'}`;
      return;
    }
    if (tab === 'albuns' && !album && !folder) {
      if (state.organizing) {
        ui.statusbar.textContent = 'Arraste pela alça ou toque numa pasta';
        return;
      }
      const n = albumsList().length + shownFolders().length + lockedNames().length;
      ui.statusbar.innerHTML = `${icon('i-folder')}${plural(n, 'pasta', 'pastas')} · ${plural(active().length, 'item', 'itens')}`;
      return;
    }
    const list = currentList();
    if (searching()) {
      ui.statusbar.innerHTML = `${icon('i-search')}${plural(list.length, 'resultado', 'resultados')}${filtering() ? ' (com filtro)' : ''}`;
      return;
    }
    const ico = tab === 'favoritos' ? 'i-star' : tab === 'lixeira' ? 'i-trash' : tab === 'ocultos' ? 'i-hide' : (album || folder) ? 'i-folder' : 'i-photos';
    const every = everyItem();
    const s = summary(every);
    ui.statusbar.innerHTML = `${icon(ico)}${plural(every.length, 'item', 'itens')}${s ? ' — ' + s : ''}${filtering() ? ' (com filtro)' : ''}`;
  }

  // Deitado, a grade ganha colunas para as miniaturas manterem o tamanho que têm em pé
  let gridCols = 4; // colunas em uso, já contando a tela deitada

  function syncCols() {
    const w = window.innerWidth, h = window.innerHeight;
    const cols = w > h ? Math.min(MAX_WIDE_COLS, Math.round(state.cols * w / h)) : state.cols;
    gridCols = cols;
    document.documentElement.style.setProperty('--cols', cols);
    sizeBlocks();
  }

  function setCols(n) {
    n = Math.min(6, Math.max(2, n));
    if (n === state.cols) return;
    const spot = gridSpot();
    state.cols = n;
    syncCols();
    restoreSpot(spot);
    if (!pinch) realignGrid();
    store.set('dv-cols', n);
    const range = $('.zoom-ctl input', ui.commandbar);
    if (range) range.value = 8 - n;
  }

  // Com 7, 9 ou 11 colunas os blocos antigos terminariam no meio da linha: refaz a divisão
  function realignGrid() {
    if (grid && grid.per % gridCols) render({ keepScroll: true });
  }

  /* ======================= Organizar álbuns ======================= */

  // Capa, fixação, ordem e o que sai da lista ficam só no app: nada é alterado no aparelho
  const albumPrefs = (() => {
    let p = {};
    try { p = JSON.parse(store.get('dv-albums', '{}')) || {}; } catch (e) { /* preferências ilegíveis */ }
    return { pin: p.pin || [], order: p.order || [], hide: p.hide || [], cover: p.cover || {} };
  })();
  const savePrefs = () => store.set('dv-albums', JSON.stringify(albumPrefs));

  // Pastas reais são reconhecidas pelo nome, como os álbuns; as guardadas só no app, pelo id
  function keyOf({ folder, album }) {
    if (!folder) return 'a:' + album;
    const f = folderById(folder);
    return f && f.real ? 'a:' + f.name : 'p:' + folder;
  }

  function coverFirst(key, items) {
    const cover = albumPrefs.cover[key] && items.find((i) => i.id === albumPrefs.cover[key]);
    return cover ? [cover, ...items.filter((i) => i !== cover)] : items;
  }

  // Renomear (to) ou excluir (sem to) uma pasta leva junto, ou descarta, o que foi escolhido para ela
  function movePrefs(from, to) {
    ['pin', 'order', 'hide'].forEach((n) => {
      albumPrefs[n] = albumPrefs[n].map((k) => (k === from ? to : k)).filter(Boolean);
    });
    if (to && albumPrefs.cover[from]) albumPrefs.cover[to] = albumPrefs.cover[from];
    delete albumPrefs.cover[from];
    savePrefs();
    if (!from.startsWith('a:')) return;
    const color = state.albumColors[from.slice(2)];
    if (!color) return;
    if (to) state.albumColors[to.slice(2)] = color;
    delete state.albumColors[from.slice(2)];
    store.set('dv-album-colors', JSON.stringify(state.albumColors));
  }

  function setOrganizing(on) {
    state.organizing = on;
    render({ keepScroll: true });
  }

  const togglePref = (name, key) => {
    const list = albumPrefs[name];
    albumPrefs[name] = list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
  };

  // Grava a ordem em que as pastas de uma seção estão na tela
  function saveOrder(wrap) {
    const keys = [...wrap.children].map((c) => c.dataset.key).filter(Boolean);
    albumPrefs.order = [...albumPrefs.order.filter((k) => !keys.includes(k)), ...keys];
    savePrefs();
  }

  function albumMenu(card) {
    const { key, folder, album } = card.dataset;
    const locked = card.dataset.locked != null;
    const hidden = albumPrefs.hide.includes(key);
    const name = $('.folder-name', card).textContent;
    const f = folder && folderById(folder);
    const items = f ? folderItems(f) : locked ? [] : albumItems(album);
    const list = el('div', { class: 'pick-list' });
    const res = dialog({ title: name, icon: 'i-folder', body: list, buttons: [{ label: 'Cancelar', value: null }] });
    const option = (label, ico, run) => {
      list.append(el('button', { class: 'pick-item', type: 'button', onclick: () => { res.close(true); run(); } }, `${icon(ico)}<span>${label}</span>`));
    };
    const apply = () => { savePrefs(); render({ keepScroll: true }); };
    if (!hidden) {
      option(albumPrefs.pin.includes(key) ? 'Desafixar do topo' : 'Fixar no topo', 'i-star', () => { togglePref('pin', key); apply(); });
      const wrap = card.parentElement;
      const move = (other, side) => () => { other[side](card); saveOrder(wrap); render({ keepScroll: true }); };
      const prev = card.previousElementSibling, next = card.nextElementSibling;
      if (prev && prev.dataset.key) option('Mover para antes', 'i-prev', move(prev, 'before'));
      if (next && next.dataset.key) option('Mover para depois', 'i-next', move(next, 'after'));
    }
    if (items.length) option('Escolher capa', 'i-photos', () => chooseCover(key, name, items));
    if (items.length && albumPrefs.cover[key]) option('Capa automática', 'i-restore', () => { delete albumPrefs.cover[key]; apply(); });
    if (!locked) option('Cor da pasta', 'i-palette', () => editColor({ folder, album }));
    option(hidden ? 'Mostrar na lista' : 'Ocultar da lista', hidden ? 'i-restore' : 'i-hide', () => {
      togglePref('hide', key);
      apply();
      if (!hidden) toast('Fora da lista', `"${name}" continua no aparelho e na aba Geral. Para trazer de volta, use "Organizar".`, 'i-info', 5000);
    });
  }

  const COVER_PAGE = 60;

  function chooseCover(key, title, items) {
    const box = el('div', { class: 'cover-grid' });
    const res = dialog({ title: 'Escolher capa', icon: 'i-photos', message: title, body: box, buttons: [{ label: 'Cancelar', value: null }] });
    let shown = 0;
    const more = () => {
      const page = items.slice(shown, shown + COVER_PAGE);
      shown += page.length;
      page.forEach((i) => {
        const src = thumbSrc(i);
        const media = i.src === 'local' && i.type === 'video' && !i.thumb ? '<span></span>' : `<img ${src ? `src="${src}"` : ''} alt="" loading="lazy">`;
        const b = el('button', {
          class: albumPrefs.cover[key] === i.id ? 'on' : '', type: 'button', 'aria-label': displayName(i), 'data-id': i.id,
          onclick: () => {
            albumPrefs.cover[key] = i.id;
            savePrefs();
            res.close(true);
            render({ keepScroll: true });
          }
        }, media);
        box.append(b);
      });
      // iOS: miniaturas chegam depois
      if (NM && NM.async) {
        NM.loadThumbs(page.filter((i) => i.src === 'device' && !NM.thumbUrl(i)), (batch) => batch.forEach((i) => {
          const img = box.querySelector(`[data-id="${CSS.escape(i.id)}"] img`);
          if (img) img.src = NM.thumbUrl(i);
        }));
      }
    };
    more();
    box.addEventListener('scroll', () => {
      if (shown < items.length && box.scrollTop + box.clientHeight > box.scrollHeight - 200) more();
    }, { passive: true });
  }

  /* ---------- Arrastar para ordenar ---------- */

  let drag = null;

  function placeDrag() {
    const under = document.elementFromPoint(drag.x, drag.y);
    const hit = under && under.closest('.folder');
    if (!hit || hit === drag.card || hit.parentElement !== drag.wrap || !hit.dataset.key) return;
    const all = [...drag.wrap.children];
    if (all.indexOf(drag.card) < all.indexOf(hit)) hit.after(drag.card);
    else hit.before(drag.card);
  }

  function dragScroll() {
    if (!drag) return;
    const r = ui.content.getBoundingClientRect();
    const step = drag.y < r.top + 60 ? -8 : drag.y > r.bottom - 60 ? 8 : 0;
    if (step) {
      ui.content.scrollTop += step;
      placeDrag();
    }
    requestAnimationFrame(dragScroll);
  }

  function endDrag() {
    if (!drag) return;
    if (drag.card.isConnected) saveOrder(drag.wrap);
    drag.card.classList.remove('moving');
    drag = null;
  }

  ui.content.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.folder-grip');
    if (!grip || drag || e.button > 0) return;
    e.preventDefault();
    const card = grip.closest('.folder');
    drag = { id: e.pointerId, card, wrap: card.parentElement, x: e.clientX, y: e.clientY };
    card.classList.add('moving');
    dragScroll();
  });
  // Na janela: mover o cartão de lugar solta a captura do ponteiro
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    placeDrag();
  });
  ['pointerup', 'pointercancel'].forEach((n) => window.addEventListener(n, (e) => { if (drag && e.pointerId === drag.id) endDrag(); }));

  // Organizando, tocar numa pasta abre as opções em vez de entrar nela
  ui.content.addEventListener('click', (e) => {
    const card = state.organizing && e.target.closest('.folder[data-key]');
    if (!card) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.target.closest('.folder-grip')) albumMenu(card);
  });

  /* ======================= Ordenar e filtrar ======================= */

  // iOS: a lista do aparelho não traz os nomes dos arquivos
  function loadNames() {
    if (NM && NM.indexNames) {
      NM.indexNames(state.items.filter((i) => i.src === 'device' && !i.name), () => {
        changed();
        if (searching() || sortKey() === 'az' || sortKey() === 'za') render({ keepScroll: true });
      });
    }
  }

  /* ---------- Busca por local ---------- */

  // Ligada só quando a pessoa pede. Guarda as coordenadas lidas (tabela "places"); a cidade é calculada na hora,
  // com a lista embutida. Pasta oculta, pastas trancadas e Lixeira nunca são lidas
  const PLACE_BATCH = 40;
  const HEAD_BYTES = 256 * 1024; // o EXIF fica no começo do arquivo
  const places = { on: store.get('dv-places', '0') === '1', of: new Map(), records: new Map(), index: null, ready: null, job: null, done: 0, total: 0, error: '' };
  const canPlaces = () => !IS_NATIVE || !!(NM && NM.locations);
  const placeSig = (i) => String(i.src === 'local' ? i.size || (i.blob && i.blob.size) || 0 : i.mod || 0);

  function loadPlaces() {
    if (!places.ready) {
      places.ready = (async () => {
        const [text, records] = await Promise.all([fetch('data/cities.txt').then((r) => { if (!r.ok) throw new Error('lista'); return r.text(); }), DB.all('places')]);
        const names = new Intl.DisplayNames(['pt-BR'], { type: 'region' });
        const country = (code) => { try { return names.of(code); } catch (e) { return code; } };
        const index = Places.create(), lines = text.split('\n');
        // Em pedaços: de uma vez, a lista inteira travaria a tela por um instante
        const rest = () => new Promise((r) => setTimeout(r));
        for (let k = 0; k < lines.length; k += 4000) { Places.add(index, lines.slice(k, k + 4000), country); await rest(); }
        places.index = index;
        for (let k = 0; k < records.length; k += 200) { records.slice(k, k + 200).forEach(keepPlace); await rest(); }
      })();
      places.ready.catch(() => { places.ready = null; });
    }
    return places.ready;
  }

  function keepPlace(r) {
    places.records.set(r.id, r);
    const p = r.lat === null ? null : Places.nearest(places.index, r.lat, r.lon);
    if (p) places.of.set(r.id, p); else places.of.delete(r.id);
  }

  async function readLocations(batch) {
    if (IS_NATIVE) {
      const found = new Map((await NM.locations(batch)).map((r) => [r.id, r]));
      return batch.map((i) => found.get(i.nid) || null);
    }
    return Promise.all(batch.map(async (i) => {
      if (!i.blob || i.type !== 'image') return null;
      return Places.gps(new Uint8Array(await i.blob.slice(0, HEAD_BYTES).arrayBuffer()));
    }));
  }

  // Lê o que falta, em lotes; pode ser chamada de novo a qualquer momento
  function scanPlaces() {
    if (!places.on || places.job) return places.job;
    places.error = '';
    places.job = (async () => {
      await loadPlaces();
      // Direto de state.items: no modo "escolher para outro app" a tela mostra só parte da galeria
      const items = state.items.filter((i) => !i.deletedAt && (i.src === 'local' || i.src === 'device') && !lockedAlbum(i.album));
      // Esquece o que saiu da galeria ou foi para uma pasta trancada
      if (!IS_NATIVE || state.complete) {
        const allowed = new Set(items.map((i) => i.id));
        const gone = [...places.records.keys()].filter((id) => !allowed.has(id));
        gone.forEach((id) => { places.records.delete(id); places.of.delete(id); });
        if (gone.length) await DB.remove('places', gone);
      }
      const pending = items.filter((i) => { const r = places.records.get(i.id); return !r || r.sig !== placeSig(i); });
      places.done = 0;
      places.total = pending.length;
      placesChanged();
      for (let k = 0; k < pending.length && places.on; k += PLACE_BATCH) {
        const batch = pending.slice(k, k + PLACE_BATCH);
        const found = await readLocations(batch);
        if (!places.on) return;
        const records = batch.map((i, n) => {
          const at = found[n] && Places.point(found[n].lat, found[n].lon);
          return { id: i.id, sig: placeSig(i), lat: at ? at.lat : null, lon: at ? at.lon : null };
        }).filter((r) => { const now = byId(r.id); return now && !now.deletedAt && !lockedAlbum(now.album); }); // pode ter saído durante a leitura
        await DB.putMany('places', records);
        records.forEach(keepPlace);
        places.done = k + batch.length;
        // Redesenhar a cada lote faria a grade piscar numa galeria grande
        if (places.done === pending.length || k % (PLACE_BATCH * 5) === 0) placesChanged();
        else paintPlaces();
      }
    })().catch((e) => {
      places.error = e && e.code === 'DENIED' ? 'Sem permissão para ler a localização das fotos.' : 'Não foi possível ler os locais.';
    }).finally(() => {
      places.job = null;
      placesChanged();
    });
    return places.job;
  }

  function placesChanged() {
    changed();
    if (searching()) render({ keepScroll: true });
    paintPlaces();
  }

  async function enablePlaces() {
    if (IS_NATIVE) {
      await NM.ensureOriginalAccess().catch(() => {});
      if (!NM.keepsLocation) {
        toast('Sem permissão', 'O Android não deixou ler a localização. Libere em Ajustes, nas permissões do FoldAero.', 'i-warning', 6000);
        return;
      }
    }
    places.on = true;
    store.set('dv-places', '1');
    paintPlaces();
    await places.job; // a leitura anterior, se ainda estiver parando
    scanPlaces();
  }

  // O que foi ocultado, excluído ou trancado não deixa coordenadas guardadas
  function forgetPlaces(ids) {
    if (!ids.length) return Promise.resolve();
    ids.forEach((id) => { places.records.delete(id); places.of.delete(id); });
    return DB.remove('places', ids).catch(() => {});
  }

  async function disablePlaces() {
    places.on = false;
    store.set('dv-places', '0');
    placesChanged();
    // Uma leitura em andamento ainda pode gravar um lote: apaga tudo só depois que ela parar
    await places.job;
    if (places.on) return; // religada enquanto isso
    places.records.clear();
    places.of.clear();
    placesChanged();
    await DB.clear('places').catch(() => {});
  }

  // Linha abaixo das datas: ligar, andamento e as cidades mais frequentes
  function paintPlaces() {
    const box = $('#s-places');
    box.hidden = !state.search.open || !canPlaces();
    $('#s-text').placeholder = places.on ? 'Nome, tipo, pasta ou cidade' : 'Nome, tipo ou pasta';
    if (box.hidden) return;
    const old = $('.place-chips', box), at = old ? old.scrollLeft : 0;
    box.textContent = '';
    if (!places.on) {
      box.append(el('button', { class: 'btn', type: 'button', onclick: enablePlaces }, 'Buscar também por cidade'));
      return;
    }
    const count = new Map();
    scopeList().forEach((i) => { const p = places.of.get(i.id); if (p) count.set(p.city, (count.get(p.city) || 0) + 1); });
    const busy = places.job && places.total > places.done;
    const note = places.error || (busy ? `Lendo locais: ${places.done} de ${places.total}` : !count.size && !places.job ? 'Nenhuma foto aqui tem localização.' : '');
    if (note) box.append(el('span', { role: 'status' }, note));
    const chips = el('div', { class: 'place-chips' });
    [...count].sort((a, b) => b[1] - a[1] || byName.compare(a[0], b[0])).slice(0, 12).forEach(([city, n]) => {
      chips.append(el('button', { class: 'chip' + (state.search.text === city ? ' on' : ''), type: 'button', onclick: () => { sui.text.value = state.search.text === city ? '' : city; readSearch(); paintPlaces(); } }, `${esc(city)} (${n})`));
    });
    box.append(chips, el('button', { class: 'btn', type: 'button', onclick: disablePlaces, title: 'Apaga os locais lidos' }, 'Desligar'));
    chips.scrollLeft = at;
  }

  function clearFilter() {
    state.filter = { kind: '', fav: false };
    render();
  }

  function renderFilterStrip() {
    if (!filtering()) return;
    const { kind, fav } = state.filter;
    const what = [kind && KINDS[kind], fav && state.route.tab !== 'favoritos' && 'Favoritos'].filter(Boolean).join(' · ');
    const strip = el('div', { class: 'info-strip filter-strip' }, `${icon('i-sort')}<span>Mostrando só: ${what}</span>`);
    strip.append(el('button', { class: 'btn', onclick: clearFilter }, 'Limpar'));
    ui.content.append(strip);
  }

  async function chooseView() {
    const draft = { sort: sortKey(), kind: state.filter.kind, fav: state.filter.fav, stack: state.stack };
    const body = el('div', { class: 'view-pick' });
    const group = (title, options, isOn, pick) => {
      const row = el('div', { class: 'view-row', role: 'group', 'aria-label': title });
      const paint = () => [...row.children].forEach((b, k) => {
        b.classList.toggle('on', isOn(options[k][0]));
        b.setAttribute('aria-pressed', isOn(options[k][0]));
      });
      options.forEach(([value, label]) => row.append(el('button', { class: 'chip', type: 'button', onclick: () => { pick(value); paint(); } }, label)));
      paint();
      body.append(el('h4', {}, title), row);
    };
    // No iPhone o sistema não informa o tamanho dos arquivos na lista
    const sorts = Object.entries(SORTS).filter(([id]) => !(NM && NM.async && (id === 'big' || id === 'small'))).map(([id, v]) => [id, v[0]]);
    group('Ordenar por', sorts, (v) => draft.sort === v, (v) => { draft.sort = v; });
    group('Mostrar', Object.entries(KINDS), (v) => draft.kind === v, (v) => { draft.kind = v; });
    if (state.route.tab !== 'favoritos') group('Favoritos', [[true, 'Só favoritos']], () => draft.fav, () => { draft.fav = !draft.fav; });
    if (burstMap().size || !state.stack) group('Rajadas', [[true, 'Agrupar em uma foto']], () => draft.stack, () => { draft.stack = !draft.stack; });
    const ok = await dialog({
      title: 'Ordenar e filtrar', icon: 'i-sort', body,
      buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancelar', value: null }]
    }).promise;
    if (!ok) return;
    state.sort = draft.sort;
    store.set('dv-sort', draft.sort);
    state.stack = draft.stack;
    store.set('dv-stack', draft.stack ? '1' : '0');
    state.filter = { kind: draft.kind, fav: draft.fav };
    if (draft.sort === 'az' || draft.sort === 'za') loadNames();
    render();
  }

  /* ======================= Pesquisa ======================= */

  const sui = { bar: $('#searchbar'), text: $('#s-text'), from: $('#s-from'), to: $('#s-to') };

  function readSearch() {
    Object.assign(state.search, { text: sui.text.value, from: sui.from.value, to: sui.to.value });
    render();
  }

  function clearSearchFields() {
    sui.text.value = sui.from.value = sui.to.value = '';
    Object.assign(state.search, { text: '', from: '', to: '' });
  }

  function toggleSearch() {
    if (state.search.open) return closeSearch();
    state.search.open = true;
    sui.bar.hidden = false;
    renderCommandbar();
    sui.text.focus();
    loadNames();
    paintPlaces();
    scanPlaces();
  }

  function closeSearch(redraw = true) {
    if (!state.search.open) return;
    const had = searching();
    state.search.open = false;
    sui.bar.hidden = true;
    clearSearchFields();
    if (redraw) { if (had) render(); else renderCommandbar(); }
  }

  let searchTimer = null;
  sui.text.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(readSearch, 200);
  });
  sui.from.addEventListener('input', readSearch);
  sui.to.addEventListener('input', readSearch);
  $('#s-clear').addEventListener('click', () => { clearSearchFields(); render(); });

  /* ======================= Compartilhar ======================= */

  const canShare = IS_NATIVE || !!navigator.share;

  async function shareItems(list) {
    if (!list.length) return;
    if (list.length > MAX_SHARE) {
      toast('Seleção grande demais', `Compartilhe até ${MAX_SHARE} itens por vez.`, 'i-warning');
      return;
    }
    try {
      if (IS_NATIVE) {
        await NM.share(list.filter((i) => i.src === 'device'));
        return;
      }
      const files = list.map((i) => new File([i.blob], i.name, { type: i.mime || i.blob.type }));
      if (navigator.canShare && !navigator.canShare({ files })) throw new Error('unsupported');
      await navigator.share({ files });
    } catch (e) {
      if (e.name !== 'AbortError') toast('Não foi possível compartilhar', 'Este aparelho não conseguiu enviar estes arquivos.', 'i-warning');
    }
  }

  /* ======================= Seleção ======================= */

  function enterSelection(firstId) {
    state.selecting = true;
    state.selected.clear();
    if (firstId) idsOf(firstId).forEach((id) => state.selected.add(id));
    ui.content.classList.add('selecting');
    syncSelection();
  }

  function exitSelection(redraw = true) {
    endSweep();
    state.selecting = false;
    state.pickFor = null;
    state.selected.clear();
    ui.content.classList.remove('selecting');
    if (redraw) syncSelection();
  }

  function syncSelection() {
    ui.content.querySelectorAll('.tile').forEach((t) => {
      t.classList.toggle('selected', state.selected.has(t.dataset.id));
      if (state.selecting) t.setAttribute('aria-pressed', state.selected.has(t.dataset.id));
      else t.removeAttribute('aria-pressed');
    });
    renderCommandbar();
    renderStatus();
  }

  function toggleSelected(tileEl) {
    const id = tileEl.dataset.id;
    const on = !state.selected.has(id);
    idsOf(id).forEach((i) => (on ? state.selected.add(i) : state.selected.delete(i)));
    tileEl.classList.toggle('selected', state.selected.has(id));
    tileEl.setAttribute('aria-pressed', state.selected.has(id));
    renderCommandbar();
    renderStatus();
  }

  /* ======================= Interação com a grade ======================= */

  // Seleção arrastando o dedo: começa com o toque longo ou, já no modo seleção, ao arrastar
  // para o lado (arrastar na vertical continua rolando a lista)
  let press = null; // toque em andamento sobre um bloco
  let held = false; // dedo ou botão pressionado sobre a grade
  ui.content.addEventListener('pointerdown', () => { held = true; }, true);
  ['pointerup', 'pointercancel'].forEach((n) => window.addEventListener(n, () => { held = false; }, true));
  let sweep = null;

  // Vídeo sem miniatura (codec que o aparelho não tem): fica o fundo do quadro, sem o ícone de imagem quebrada
  const markThumb = (e) => { if (e.target.tagName === 'IMG') e.target.classList.toggle('no-thumb', e.type === 'error'); };
  ui.content.addEventListener('error', markThumb, true);
  ui.content.addEventListener('load', markThumb, true);
  ui.content.addEventListener('pointerdown', (e) => {
    if (press) clearTimeout(press.timer);
    if (!e.isPrimary) { // segundo dedo: é uma pinça, e não um toque longo
      if (press && !press.long) press = null;
      return;
    }
    const t = e.target.closest('.tile');
    if (!t || e.button > 0 || (state.pick && !state.pick.multiple)) return;
    press = {
      el: t, x: e.clientX, y: e.clientY, long: false,
      timer: setTimeout(() => {
        press.long = true;
        navigator.vibrate && navigator.vibrate(15);
        const adding = !state.selected.has(press.el.dataset.id);
        if (!state.selecting) enterSelection();
        startSweep(press.el, adding, press.x, press.y);
      }, 450)
    };
  });
  ui.content.addEventListener('pointermove', (e) => {
    const mouse = e.pointerType === 'mouse';
    if (sweep) {
      if (mouse) sweepAt(e.clientX, e.clientY);
      return;
    }
    if (!press || press.long || Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 10) return;
    if (state.selecting && mouse) return beginDrag(e.clientX, e.clientY);
    if (state.selecting) return; // toque: a direção é decidida no touchmove
    clearTimeout(press.timer);
    press = null;
  });
  // Durante a seleção por arraste o dedo não rola a lista (a rolagem é automática nas bordas)
  ui.content.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (!sweep && press && !press.long && state.selecting) {
      const dx = x - press.x, dy = y - press.y;
      if (Math.hypot(dx, dy) > 10) {
        if (Math.abs(dx) > Math.abs(dy)) beginDrag(x, y);
        else { clearTimeout(press.timer); press = null; }
      }
    }
    if (!sweep) return;
    e.preventDefault();
    sweepAt(x, y);
  }, { passive: false });

  function beginDrag(x, y) {
    clearTimeout(press.timer);
    press.long = true; // o clique que vem em seguida não alterna o bloco
    startSweep(press.el, !state.selected.has(press.el.dataset.id), press.x, press.y);
    sweepAt(x, y);
  }
  const endPress = () => {
    if (press) clearTimeout(press.timer);
    endSweep();
  };
  ui.content.addEventListener('pointercancel', () => { endPress(); press = null; });
  ui.content.addEventListener('pointerup', endPress);
  ui.content.addEventListener('touchend', endSweep);
  ui.content.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.tile')) return e.preventDefault();
    // Toque longo (ou botão direito) numa pasta abre as opções dela
    const card = e.target.closest('.folder');
    if (!card) return;
    e.preventDefault();
    if (state.pick || drag || e.target.closest('.folder-grip') || !card.dataset.key) return;
    navigator.vibrate && navigator.vibrate(15);
    albumMenu(card);
  });

  function startSweep(tileEl, adding, x, y) {
    sweep = { anchor: +tileEl.dataset.idx, last: -1, adding, base: new Set(state.selected), x, y, raf: 0 };
    sweepTo(sweep.anchor);
    sweep.raf = requestAnimationFrame(sweepScroll);
  }

  function endSweep() {
    if (!sweep) return;
    cancelAnimationFrame(sweep.raf);
    sweep = null;
  }

  function sweepAt(x, y) {
    sweep.x = x;
    sweep.y = y;
    const hit = document.elementFromPoint(x, y);
    const t = hit && hit.closest('.tile');
    if (t && t.dataset.idx) sweepTo(+t.dataset.idx);
  }

  // Seleciona (ou desmarca) todo o intervalo entre o primeiro bloco e o bloco sob o dedo
  function sweepTo(idx) {
    if (!sweep || idx === sweep.last) return;
    sweep.last = idx;
    const list = currentList();
    const lo = Math.min(sweep.anchor, idx), hi = Math.max(sweep.anchor, idx);
    state.selected.clear();
    sweep.base.forEach((id) => state.selected.add(id));
    for (let i = lo; i <= hi && i < list.length; i++) {
      idsOf(list[i].id).forEach((id) => (sweep.adding ? state.selected.add(id) : state.selected.delete(id)));
    }
    syncSelection();
  }

  function sweepScroll() {
    if (!sweep) return;
    const r = ui.content.getBoundingClientRect();
    const edge = 72;
    let v = 0;
    if (sweep.y < r.top + edge) v = -(r.top + edge - sweep.y) / 3;
    else if (sweep.y > r.bottom - edge) v = (sweep.y - (r.bottom - edge)) / 3;
    if (v) {
      ui.content.scrollTop += Math.max(-28, Math.min(28, v));
      sweepAt(sweep.x, sweep.y);
    }
    sweep.raf = requestAnimationFrame(sweepScroll);
  }

  ui.content.addEventListener('click', (e) => {
    const t = e.target.closest('.tile');
    if (!t) return;
    const wasLong = press && press.long;
    press = null;
    if (wasLong) return;
    if (state.pick && !state.pick.multiple) return finishPick([byId(t.dataset.id)]);
    if (state.selecting) return toggleSelected(t);
    const list = currentList();
    openViewer(list, list.findIndex((i) => i.id === t.dataset.id));
  });

  // Pinça com dois dedos ajusta o tamanho da grade
  let pinch = null;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  ui.content.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) pinch = { d: dist(e.touches) };
  }, { passive: true });
  ui.content.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    const r = dist(e.touches) / pinch.d;
    if (r > 1.3) { setCols(state.cols - 1); pinch.d = dist(e.touches); }
    else if (r < 0.77) { setCols(state.cols + 1); pinch.d = dist(e.touches); }
  }, { passive: true });
  ui.content.addEventListener('touchend', () => {
    if (!pinch) return;
    pinch = null;
    realignGrid();
  });

  /* ======================= Visualizador ======================= */

  const MAX_ZOOM = 6;
  const view = { list: [], index: 0, zoom: 1, rot: 0, panX: 0, panY: 0, show: false, trash: false, hiddenView: false, external: false, fromIntent: false, dirty: false, autoplay: false, chrome: false, repeat: false, muted: false, volume: 1, speed: 1, seeking: false };

  /* ---------- Barras: ocultas ao abrir, alternadas só pelo toque ---------- */

  const vToggle = $('#v-toggle');

  function setChrome(on) {
    view.chrome = on;
    ui.viewer.classList.toggle('chrome-on', on);
    vToggle.setAttribute('aria-expanded', on);
    vToggle.textContent = on ? 'Ocultar controles' : 'Mostrar controles';
    syncSystemBars();
    syncFilm();
    if (on) paintVideo();
  }
  const toggleChrome = () => setChrome(!view.chrome);

  // Avisa o leitor de tela sem mover o foco
  function announce(text) {
    const box = $('#sr-status');
    if (box) box.textContent = text;
  }

  // Só o tema escuro tem o cromo escuro: nos outros, os botões do sistema precisam ser escuros
  function syncSystemBars() {
    if (!IS_NATIVE) return;
    const open = !ui.viewer.hidden;
    NM.immersive(open && !view.chrome, open && view.chrome && document.documentElement.dataset.theme !== 'dark');
  }
  vToggle.addEventListener('click', toggleChrome);

  function openViewer(list, index, opts = {}) {
    if (index < 0) return;
    // Cópia: a lista memorizada não pode ser alterada pelo visualizador
    Object.assign(view, {
      list: list.slice(), index, dirty: false, autoplay: true, external: false, fromIntent: false,
      trash: state.route.tab === 'lixeira' && !opts.fromIntent,
      hiddenView: state.route.tab === 'ocultos' && !opts.fromIntent
    }, opts);
    ui.viewer.hidden = false;
    document.documentElement.classList.add('viewing');
    view.returnFocus = document.activeElement;
    setChrome(false);
    if (!IS_NATIVE) history.pushState({ viewer: true }, '');
    showSlide();
    vToggle.focus({ preventScroll: true }); // o leitor de tela começa no botão que mostra os controles
    if (!store.get('dv-viewer-hint') && !(IS_NATIVE && current() && current().type === 'video')) {
      store.set('dv-viewer-hint', '1');
      toast('Controles escondidos', 'Toque na tela para mostrar ou esconder os controles. Deslize para baixo para fechar.', 'i-info', 4600);
    }
  }

  function closeViewer() {
    if (history.state && history.state.viewer) history.back();
    else hideViewer();
  }

  function hideViewer() {
    stopSlideshow();
    clearTimeout(tapTimer);
    closePano();
    const last = current();
    const shown = last && stackOf(last.id) ? stackOf(last.id).cover : last; // a rajada tem um bloco só
    ui.viewer.hidden = true;
    endDismissLook();
    document.documentElement.classList.remove('viewing');
    setChrome(false);
    clearStage();
    ahead = [];
    if (view.dirty) render({ keepScroll: true });
    // Volta para a foto que estava aberta, ou para onde o foco estava
    if (shown) revealItem(shown.id);
    const tileShown = shown && ui.content.querySelector(`.tile[data-id="${CSS.escape(shown.id)}"]`);
    const back = tileShown || (view.returnFocus && view.returnFocus.isConnected ? view.returnFocus : null);
    if (back) back.focus({ preventScroll: true });
    view.returnFocus = null;
    // Aberto por outro app: fechar devolve a pessoa para ele
    if (view.fromIntent) {
      view.fromIntent = false;
      NM.minimize();
    }
  }

  const current = () => view.list[view.index];

  // Libera o decodificador do vídeo antes de trocar de mídia
  function clearStage() {
    stopMotion();
    const v = webVideo();
    if (v) {
      if (document.pictureInPictureElement === v) document.exitPictureInPicture().catch(() => {});
      dropSubtitles(v);
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    ui.stage.innerHTML = '';
  }

  /* ---------- Fotos especiais no visualizador ---------- */

  const motion = { video: null, url: '' };
  let tagJob = 0;

  function paintTags() {
    const it = current(), job = ++tagJob;
    const box = $('#v-tags');
    box.querySelectorAll('.v-tag').forEach((b) => b.remove());
    if (!it || it.type !== 'image') return;
    const tag = (label, ico, onclick, cls = '') => {
      const b = el('button', { class: `btn v-tag ${cls}`, type: 'button', onclick }, `${icon(ico)}<span>${label}</span>`);
      box.append(b);
      return b;
    };
    const burst = !view.trash && !view.hiddenView && !view.external && burstMap().get(it.id);
    if (burst) {
      const here = new Set(view.list.map((i) => i.id));
      if (burst.items.some((i) => !here.has(i.id))) tag(`Rajada: ${burst.items.length} fotos`, 'i-stack', () => openBurst(it, burst));
      else tag('Manter só esta', 'i-stack', () => keepOnly(it, burst));
    }
    specialOf(it).then((s) => {
      if (job !== tagJob || current() !== it || ui.viewer.hidden) return;
      if (s.motion) tag('Movimento', 'i-motion', () => playMotion(it, s.motion), 'v-motion');
      if (s.pano) tag(s.pano.around ? 'Ver em 360°' : 'Ver panorama', 'i-pano', () => openPano(it, s.pano));
      if (s.hdr && NM && NM.canHdr) tag('Ver em HDR', 'i-hdr', () => openHdr(it));
      if (s.motion || s.pano) markTiles(new Set([it.id]));
    });
  }

  // As outras fotos da rajada entram na lista aberta, em volta desta
  function openBurst(it, burst) {
    const mine = new Set(burst.items.map((i) => i.id));
    const before = view.list.slice(0, view.index).filter((i) => !mine.has(i.id));
    const after = view.list.slice(view.index + 1).filter((i) => !mine.has(i.id));
    view.list = [...before, ...burst.items, ...after];
    view.index = view.list.findIndex((i) => i.id === it.id);
    updateViewerTitle(it);
    renderViewerBar();
    paintTags();
    film.at = -1;
    syncFilm();
    announce(`Rajada aberta: ${burst.items.length} fotos`);
  }

  async function keepOnly(it, burst) {
    const rest = burst.items.filter((i) => i.id !== it.id && !i.favorite);
    const kept = burst.items.length - 1 - rest.length;
    if (!rest.length) {
      toast('Nada para excluir', 'As outras fotos desta rajada são favoritas.', 'i-info');
      return;
    }
    const ok = await confirmBox({
      title: 'Manter só esta', icon: 'i-trash',
      message: `Mover ${rest.length === 1 ? 'a outra foto' : `as outras ${rest.length} fotos`} desta rajada para a Lixeira?`,
      detail: kept ? `${plural(kept, 'favorita também fica', 'favoritas também ficam')} na galeria.` : 'A foto aberta fica na galeria.',
      ok: 'Mover', cancel: 'Cancelar'
    });
    if (!ok || !(await moveToTrash(rest.map((i) => i.id), { ask: false }))) return;
    view.dirty = true;
    view.list = view.list.filter((i) => i.id === it.id || !(byId(i.id) || i).deletedAt);
    view.index = Math.max(0, view.list.findIndex((i) => i.id === it.id));
    if (!ui.viewer.hidden) showSlide();
  }

  function stopMotion() {
    if (!motion.video) return;
    motion.video.pause();
    motion.video.removeAttribute('src');
    motion.video.load();
    motion.video.remove();
    URL.revokeObjectURL(motion.url);
    motion.video = null;
    const b = $('.v-motion span');
    if (b) b.textContent = 'Movimento';
  }

  // O vídeo guardado na foto toca no lugar dela e devolve a foto ao terminar
  async function playMotion(it, clip) {
    if (motion.video) return stopMotion();
    stopSlideshow();
    const sorry = () => {
      stopMotion();
      toast('Não foi possível reproduzir', 'O vídeo desta foto está em um formato que o aparelho não abre aqui.', 'i-warning');
    };
    let data;
    try { data = await partsOf(it).read(clip.start, clip.length); } catch (e) { return sorry(); }
    if (current() !== it || ui.viewer.hidden || motion.video) return;
    setZoom(1);
    const v = motion.video = el('video', { class: 'motion', playsinline: true });
    motion.url = URL.createObjectURL(new Blob([data], { type: 'video/mp4' }));
    v.addEventListener('ended', stopMotion);
    v.addEventListener('error', () => { if (motion.video === v) sorry(); });
    v.style.transform = zoomable().style.transform;
    $('.slide', ui.stage).append(v);
    v.src = motion.url;
    const label = $('.v-motion span');
    if (label) label.textContent = 'Parar';
    try {
      await v.play();
    } catch (e) {
      // Sem um toque recente, o navegador só deixa tocar sem som
      if (e.name !== 'NotAllowedError' || motion.video !== v) return;
      v.muted = true;
      v.play().catch(sorry);
    }
  }

  function openHdr(it) {
    const guarded = it.src === 'hidden' ? state.lock.hiddenLock : state.lock.folders.includes(it.album);
    NM.showHdr(it, { title: displayName(it), theme: document.documentElement.dataset.theme, guarded })
      .catch(() => toast('Não foi possível abrir', 'A foto não pôde ser mostrada em HDR.', 'i-warning'));
  }

  /* ---------- Visão em 360° ---------- */

  const pano = { root: $('#pano'), scene: null, canvas: null, fingers: new Map(), loading: false };

  async function openPano(it, info) {
    if (pano.loading || pano.scene) return;
    pano.loading = true;
    stopSlideshow();
    stopMotion();
    try {
      if (!window.Panorama) await loadScript('js/panorama.js');
      const img = await loadImage(fullSrc(it));
      if (current() !== it || ui.viewer.hidden) return;
      pano.canvas = el('canvas');
      pano.root.prepend(pano.canvas);
      pano.root.hidden = false;
      pano.scene = Panorama.open(pano.canvas, img, info);
      ui.viewer.inert = true;
      pano.root.focus({ preventScroll: true });
      if (IS_NATIVE) NM.immersive(true, false);
    } catch (e) {
      closePano();
      toast('Não foi possível abrir', 'Este aparelho não conseguiu mostrar a visão em 360°.', 'i-warning');
    } finally {
      pano.loading = false;
    }
  }

  function closePano() {
    if (!pano.canvas) return;
    if (pano.scene) pano.scene.close();
    pano.canvas.remove();
    pano.scene = pano.canvas = null;
    pano.fingers.clear();
    pano.root.hidden = true;
    ui.viewer.inert = false;
    syncSystemBars();
  }

  $('#pano-back').addEventListener('click', closePano);
  pano.root.addEventListener('pointerdown', (e) => {
    if (e.target !== pano.canvas) return;
    pano.fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { pano.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ponteiro já encerrado */ }
  });
  pano.root.addEventListener('pointermove', (e) => {
    const p = pano.fingers.get(e.pointerId);
    if (!p || !pano.scene) return;
    const gap = () => { const [a, b] = [...pano.fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
    const before = pano.fingers.size === 2 && gap();
    const share = pano.fingers.size; // com dois dedos, cada um responde por metade do arraste
    pano.scene.drag((e.clientX - p.x) / share, (e.clientY - p.y) / share);
    p.x = e.clientX;
    p.y = e.clientY;
    if (before) pano.scene.zoom(gap() / before);
  });
  const liftFinger = (e) => pano.fingers.delete(e.pointerId);
  pano.root.addEventListener('pointerup', liftFinger);
  pano.root.addEventListener('pointercancel', liftFinger);
  pano.root.addEventListener('wheel', (e) => { if (pano.scene) { e.preventDefault(); pano.scene.zoom(Math.exp(-e.deltaY / 500)); } }, { passive: false });

  function panoKey(key) {
    const step = 40;
    const move = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[key];
    if (move) pano.scene.drag(...move);
    else if (key === '+' || key === '=') pano.scene.zoom(1.15);
    else if (key === '-') pano.scene.zoom(1 / 1.15);
  }

  function setMediaSrc(it, node, url) {
    if (current() === it && node.isConnected && url) node.src = url;
  }

  function updateViewerTitle(it) {
    $('#v-name').textContent = displayName(it);
    const browsing = !view.trash && !view.hiddenView && !view.external;
    $('#v-rename').hidden = !browsing;
    $('#v-hide').hidden = !browsing || !IS_NATIVE;
    const webVid = it.type === 'video' && !IS_NATIVE;
    const more = $('#v-more');
    more.hidden = !webVid && (!browsing || !NM || !NM.openWith || it.src !== 'device');
    more.title = webVid ? 'Opções do vídeo' : 'Abrir em outro app';
    more.setAttribute('aria-label', more.title);
    const meta = view.trash
      ? `Excluído · ${plural(daysLeft(it), 'dia restante', 'dias restantes')}`
      : `${fmtDate(it.date)} · ${it.album}`;
    const why = state.route.tab === 'limpeza' && !view.external && (state.cleanup.keepers.has(it.id) ? 'Manter' : cleanupReasonText(it.id));
    $('#v-meta').textContent = `${view.index + 1} de ${view.list.length} · ${why ? why + ' · ' : ''}${meta}`;
  }

  // No app nativo o vídeo abre no player próprio, com decodificação por hardware
  function playNative(it) {
    // Próximo e anterior andam pelos vídeos da lista aberta; as fotos ficam no visualizador
    const videos = view.list.filter((i) => i.type === 'video');
    const at = Math.max(0, videos.indexOf(it));
    const from = Math.max(0, at - PLAYER_QUEUE_SIDE);
    view.inPlayer = true;
    NM.play(it, {
      queue: videos.slice(from, at + PLAYER_QUEUE_SIDE + 1),
      index: at - from,
      title: displayName,
      guarded: (v) => (v.src === 'hidden' ? state.lock.hiddenLock : state.lock.folders.includes(v.album)),
      theme: document.documentElement.dataset.theme
    }).catch(() => toast('Não foi possível reproduzir', 'O vídeo não pôde ser aberto.', 'i-warning'));
  }

  // Lê a próxima e a anterior antes da hora: ao deslizar, a foto aparece logo
  const AHEAD_MAX = 30 * 1048576;
  let ahead = [];
  function readAhead() {
    if (!IS_NATIVE) return; // no navegador os arquivos já estão no próprio app
    ahead = [1, -1].map((d) => view.list[view.index + d]).filter((i) => i && i.type === 'image' && i.size < AHEAD_MAX).map((i) => {
      const url = fullSrc(i);
      if (!url) return null;
      const img = new Image();
      img.src = url;
      return img;
    });
  }

  function showSlide(dir = 0) {
    const it = current();
    if (!it) return closeViewer();
    clearTimeout(tapTimer);
    armSlide();
    view.zoom = 1; view.rot = 0; view.panX = 0; view.panY = 0; view.original = false; view.seeking = false;
    const slide = el('div', { class: 'slide' });
    let media;
    if (it.type === 'video' && IS_NATIVE) {
      media = el('img', { class: 'poster', alt: displayName(it), draggable: 'false' });
      const poster = NM.thumbUrl(it, 1080);
      if (poster) media.src = poster;
      else NM.loadThumbs([it], () => setMediaSrc(it, media, NM.thumbUrl(it)));
      slide.append(media, el('button', { class: 'vplay', 'aria-label': 'Reproduzir vídeo', onclick: () => playNative(it) }, icon('i-glyph-play')));
      if (view.autoplay && !view.show) playNative(it);
    } else {
      const full = fullSrc(it);
      if (it.type === 'video') {
        const poster = it.thumb && blobUrl(it, 'thumb');
        media = el('video', { autoplay: true, playsinline: true, poster: poster || false });
        media.addEventListener('ended', () => { if (view.show) go1(1, true); });
        bindVideo(media, slide);
      } else {
        media = el('img', { alt: displayName(it), draggable: 'false' });
        // Até a foto chegar, a miniatura que a grade já tinha ocupa o lugar dela
        const small = full && it.src !== 'local' && NM.android && thumbSrc(it);
        const hint = small ? el('img', { class: 'poster hint', src: small, alt: '', draggable: 'false' }) : null;
        if (hint) {
          hint.onerror = () => hint.remove();
          slide.append(hint);
        }
        media.addEventListener('load', () => {
          slide.classList.remove('broken');
          if (hint) hint.remove();
          if (slide.isConnected) readAhead();
        });
        slide.append(el('div', { class: 'slide-note', role: 'alert' }, `${icon('i-warning')}<b>Não foi possível abrir esta foto</b><span>O arquivo pode estar danificado ou em um formato que este aparelho não abre.</span>`));
        // Formato que o aparelho não decodifica: fica a prévia gerada pelo sistema
        media.addEventListener('error', () => {
          const preview = it.src !== 'local' && NM.thumbUrl(it, 1080);
          if (!preview || media.getAttribute('src') === preview) {
            slide.classList.add('broken');
            return;
          }
          media.src = preview;
          toast('Mostrando prévia', 'Este aparelho não abre este formato em tamanho original.', 'i-info');
        });
      }
      if (full) media.src = full;
      else {
        if (it.type !== 'video' && thumbSrc(it)) media.src = thumbSrc(it);
        NM.loadFull(it).then((url) => { setMediaSrc(it, media, url); if (current() === it) updateViewerTitle(it); })
          .catch(() => toast('Não foi possível abrir', 'O arquivo não está disponível.', 'i-warning'));
      }
      slide.append(media);
    }
    view.autoplay = false;
    clearStage();
    ui.stage.append(slide);
    if (dir) slide.animate([{ transform: `translateX(${dir * 40}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'ease-out' });
    updateViewerTitle(it);
    renderViewerBar();
    paintSaveRot();
    paintTags();
    syncFilm();
    announce(`${displayName(it)}. ${$('#v-meta').textContent}`);
  }

  /* ---------- Tira de miniaturas ---------- */

  // Só as miniaturas à vista existem na página: a lista pode ter milhares de itens
  const FILM_SPARE = 6;
  const FILM_SMOOTH = 12; // saltos maiores que isso vão direto, sem deslizar
  const film = { root: $('#v-film'), row: $('#v-film-row'), pitch: 0, nodes: new Map(), at: -1, raf: 0 };

  function syncFilm() {
    const on = view.chrome && view.list.length > 1;
    film.root.hidden = !on;
    if (!on) {
      film.at = -1;
      film.row.innerHTML = '';
      film.nodes.clear();
      return;
    }
    film.pitch = parseFloat(getComputedStyle(film.root).getPropertyValue('--film')) + 3;
    const side = (film.root.clientWidth - film.pitch) / 2; // a primeira e a última também chegam ao centro
    film.side = side;
    film.row.style.width = `${side * 2 + film.pitch * view.list.length}px`;
    const smooth = film.at >= 0 && Math.abs(view.index - film.at) <= FILM_SMOOTH && !calm.matches;
    film.at = view.index;
    film.root.scrollTo({ left: view.index * film.pitch, behavior: smooth ? 'smooth' : 'auto' });
    paintFilm();
  }

  function paintFilm() {
    if (film.root.hidden) return;
    const shown = Math.ceil(film.root.clientWidth / film.pitch);
    const mid = Math.round(film.root.scrollLeft / film.pitch);
    const lo = Math.max(0, mid - Math.ceil(shown / 2) - FILM_SPARE);
    const hi = Math.min(view.list.length - 1, mid + Math.ceil(shown / 2) + FILM_SPARE);
    film.nodes.forEach((node, i) => {
      const it = view.list[i];
      if (i < lo || i > hi || !it || node.dataset.id !== it.id) { node.remove(); film.nodes.delete(i); }
    });
    const missing = [];
    for (let i = lo; i <= hi; i++) {
      let node = film.nodes.get(i);
      if (!node) {
        const it = view.list[i];
        const src = thumbSrc(it);
        node = el('button', { class: 'film-item', type: 'button', 'data-idx': i, 'data-id': it.id, 'aria-label': `${i + 1} de ${view.list.length}: ${displayName(it)}` },
          `<img ${src ? `src="${src}"` : 'class="no-thumb"'} alt="" decoding="async" draggable="false">${it.type === 'video' ? icon('i-play') : ''}`);
        node.style.left = `${film.side + i * film.pitch}px`;
        film.nodes.set(i, node);
        film.row.append(node);
        if (!src && it.src === 'device') missing.push(it);
      }
      const now = i === view.index;
      node.classList.toggle('on', now);
      node.tabIndex = now ? 0 : -1;
      if (now) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    }
    if (missing.length && NM && NM.loadThumbs) {
      NM.loadThumbs(missing, (batch) => batch.forEach((it) => {
        const img = film.row.querySelector(`[data-id="${CSS.escape(it.id)}"] img`);
        if (img && NM.thumbUrl(it)) { img.src = NM.thumbUrl(it); img.classList.remove('no-thumb'); }
      }));
    }
  }

  film.root.addEventListener('scroll', () => {
    cancelAnimationFrame(film.raf);
    film.raf = requestAnimationFrame(paintFilm);
  }, { passive: true });
  film.root.addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('no-thumb'); }, true);
  film.root.addEventListener('click', (e) => {
    const node = e.target.closest('.film-item');
    if (!node) return;
    const i = +node.dataset.idx;
    if (i === view.index || !view.list[i]) return;
    const step = i > view.index ? 1 : -1;
    view.index = i;
    showSlide(step);
  });

  function vb(label, ico, onclick, extra = {}) {
    return el('button', { class: 'vb' + (extra.cls ? ' ' + extra.cls : ''), 'aria-label': label, title: label, onclick, disabled: extra.disabled }, icon(ico));
  }

  function renderViewerBar() {
    const it = current();
    const bar = ui.vbar;
    bar.innerHTML = '';
    const left = el('div', { class: 'vb-group' });
    const mid = el('div', { class: 'vb-group vb-mid' });
    const right = el('div', { class: 'vb-group vb-right' });
    const single = view.list.length < 2;
    const still = it.type !== 'video';
    const zoomBtn = () => vb('Zoom', view.zoom > 1 ? 'i-zoom-out' : 'i-zoom', () => setZoom(view.zoom > 1 ? 1 : 2.5));

    if (view.trash) {
      left.append(vb('Restaurar', 'i-restore', async () => {
        if (!(await restore([it.id]))) return;
        view.dirty = true;
        dropCurrent();
      }));
    } else if (view.hiddenView) {
      left.append(
        vb('Reexibir', 'i-restore', async () => {
          if (!(await unhideItems([it.id]))) return;
          view.dirty = true;
          dropCurrent();
        }),
        vb('Exportar', 'i-import', () => unhideItems([it.id], true))
      );
      if (still) left.append(zoomBtn());
    } else if (view.external) {
      if (still) left.append(zoomBtn());
    } else {
      if (canShare) left.append(vb('Compartilhar', 'i-share', () => shareItems([it])));
      left.append(
        vb(it.favorite ? 'Remover dos favoritos' : 'Favoritar', it.favorite ? 'i-star' : 'i-star-off', async () => {
          await setFavorite([it.id], !it.favorite);
          view.dirty = true;
          renderViewerBar();
        }, { cls: it.favorite ? 'on' : '' })
      );
      if (still) left.append(zoomBtn());
      if (state.route.tab === 'limpeza' && cl.res && cl.res.reasons.has(it.id) && !cl.keepers.has(it.id)) {
        left.append(vb('Ignorar sugestão', 'i-ignore', async () => {
          if (!(await cleanupIgnore([it.id]))) return;
          view.dirty = true;
          dropCurrent();
        }));
      }
    }

    const webVideoItem = it.type === 'video' && !IS_NATIVE;
    const prev = vb('Anterior', 'i-prev', () => go1(-1), { disabled: single });
    const next = vb('Próximo', 'i-next', () => go1(1), { disabled: single });
    if (webVideoItem) {
      // O orbe central toca o vídeo; a apresentação de slides fica com as ações do item
      mid.append(prev, vb(view.show ? 'Pausar apresentação' : 'Apresentação de slides', view.show ? 'i-pause' : 'i-slideshow', toggleSlideshow, { disabled: single }), next);
    } else {
      mid.append(
        prev,
        el('button', { class: 'vb vb-main', 'aria-label': view.show ? 'Pausar apresentação' : 'Apresentação de slides', onclick: toggleSlideshow, disabled: single },
          icon(view.show ? 'i-pause' : 'i-slideshow')),
        next
      );
    }

    if (!view.trash && !view.hiddenView && !view.external) {
      if (it.type === 'image') right.append(vb('Editar', 'i-crop', () => openEditor(it)));
      if (still) right.append(vb('Girar', 'i-rotate', rotate));
    } else if ((view.hiddenView || view.external) && still) {
      right.append(vb('Girar', 'i-rotate', rotate));
    }
    if (!view.external) {
      right.append(vb(view.trash || view.hiddenView ? 'Excluir permanentemente' : 'Excluir', 'i-delete', async () => {
        const ok = view.hiddenView ? await deleteHidden([it.id]) : view.trash ? await purge([it.id]) : await moveToTrash([it.id]);
        if (ok) { view.dirty = true; dropCurrent(); }
      }));
    }

    if (webVideoItem) {
      bar.append(videoSeekRow(), el('div', { class: 'wmp-row' }));
      const row = bar.lastChild;
      row.append(videoTransport(), el('div', { class: 'wmp-capsule wmp-actions' }));
      row.lastChild.append(left, mid, right);
      paintVideo();
      return;
    }
    const capsule = el('div', { class: 'wmp-capsule wmp-photo' });
    capsule.append(left, mid, right);
    bar.append(capsule);
  }

  /* ---------- Controles do vídeo no navegador (no app nativo quem cuida é o PlayerActivity) ---------- */

  const webVideo = () => $('.slide video:not(.motion)', ui.stage);
  const SEEK_STEP = 10;
  const SEEK_MAX = 1000;

  const fillRange = (input) => input.style.setProperty('--fill', `${(input.value - input.min) / (input.max - input.min) * 100}%`);

  function bindVideo(v, slide) {
    v.loop = view.repeat;
    v.muted = view.muted;
    v.volume = view.volume;
    v.defaultPlaybackRate = v.playbackRate = view.speed; // o padrão vale depois de carregar o arquivo
    // Parado ou no fim, o orbe grande fica visível mesmo com as barras escondidas
    const big = el('button', { class: 'vplay', 'aria-label': 'Reproduzir vídeo', hidden: true, onclick: () => togglePlay(v) }, icon('i-glyph-play'));
    slide.append(big);
    const sync = () => {
      big.hidden = !v.paused;
      paintPlayButton(v);
    };
    // Formato que o navegador não abre (.avi, por exemplo): avisa em vez de deixar a tela preta
    slide.append(el('div', { class: 'slide-note', role: 'alert' }, `${icon('i-warning')}<b>Não foi possível abrir este vídeo</b><span>O arquivo pode estar danificado ou em um formato que o navegador não reproduz, como .avi. O app para Android abre mais formatos.</span>`));
    v.addEventListener('error', () => { if (v.getAttribute('src')) { slide.classList.add('broken'); big.hidden = true; } });
    v.addEventListener('play', sync);
    v.addEventListener('pause', sync);
    v.addEventListener('ended', sync);
    v.addEventListener('canplay', () => setTimeout(sync, 300), { once: true });
    v.addEventListener('timeupdate', paintVideo);
    v.addEventListener('durationchange', paintVideo);
  }

  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const SUBTITLE_MAX = 8 * 1024 * 1024;

  function dropSubtitles(v) {
    v.querySelectorAll('track').forEach((t) => {
      URL.revokeObjectURL(t.src);
      t.remove();
    });
  }

  // O navegador só lê WebVTT: SRT é convertido. Legendas antigas em português costumam vir em Windows-1252.
  async function readSubtitles(file) {
    if (file.size > SUBTITLE_MAX) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text;
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) text = new TextDecoder('utf-16le').decode(bytes);
    else if (bytes[0] === 0xFE && bytes[1] === 0xFF) text = new TextDecoder('utf-16be').decode(bytes);
    else {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
    }
    text = text.replace(/\r\n?/g, '\n');
    if (text.startsWith('WEBVTT')) return text;
    if (!/^\s*\d+:\d\d:\d\d[,.]\d+\s*-->/m.test(text)) return null;
    return 'WEBVTT\n\n' + text.replace(/^.*-->.*$/gm, (line) => line.replace(/(\d+):(\d\d):(\d\d)[,.](\d{1,3})/g, (m, h, mi, s, ms) => `${h.padStart(2, '0')}:${mi}:${s}.${ms.padEnd(3, '0')}`))
      .replace(/\{\\[^}]*\}/g, '');
  }

  function pickSubtitles(v) {
    const input = el('input', { type: 'file', accept: '.srt,.vtt' });
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      const text = await readSubtitles(file).catch(() => null);
      if (!v.isConnected) return;
      if (!text) {
        toast('Não foi possível abrir a legenda', 'O arquivo não é uma legenda SRT ou VTT.', 'i-warning');
        return;
      }
      dropSubtitles(v);
      const track = el('track', { kind: 'subtitles', label: file.name, src: URL.createObjectURL(new Blob([text], { type: 'text/vtt' })) });
      v.append(track);
      track.track.mode = 'showing';
    });
    input.click();
  }

  async function saveVideoFrame(v, it) {
    v.pause();
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
    if (!blob) {
      toast('Não foi possível salvar', 'O quadro não pôde ser lido.', 'i-warning');
      return;
    }
    const s = Math.floor(v.currentTime);
    const name = `${it.name.replace(/\.[^.]+$/, '')}_quadro_${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s.jpg`;
    await importFiles([new File([blob], name, { type: 'image/jpeg', lastModified: Date.now() })], { album: it.album, dateFn: () => Date.now() });
    view.dirty = true;
  }

  function videoOptions(v, it) {
    const body = el('div');
    const speeds = el('div', { class: 'speed-row', role: 'group', 'aria-label': 'Velocidade' });
    SPEEDS.forEach((s) => speeds.append(el('button', {
      class: 'btn' + (s === view.speed ? ' primary' : ''), type: 'button', 'aria-pressed': s === view.speed,
      onclick: () => {
        view.speed = s;
        v.defaultPlaybackRate = v.playbackRate = s;
        res.close(null);
      }
    }, `${String(s).replace('.', ',')}×`)));
    const list = el('div', { class: 'pick-list' });
    const option = (label, ico, fn) => list.append(el('button', { class: 'pick-item', type: 'button', onclick: () => { res.close(null); fn(); } }, `${icon(ico)}<span>${esc(label)}</span>`));
    body.append(el('p', {}, 'Velocidade'), speeds, list);
    const res = dialog({ title: 'Opções do vídeo', icon: 'i-glyph-play', body, buttons: [{ label: 'Fechar', value: null }] });
    option('Escolher legenda…', 'i-folder', () => pickSubtitles(v));
    if (!view.trash && v.videoWidth) option('Salvar quadro como foto', 'i-photos', () => saveVideoFrame(v, it));
    if ($('track', v)) option('Desligar legenda', 'i-close', () => dropSubtitles(v));
    // Vídeo de pasta bloqueada não flutua: continuaria à vista depois de trancar
    if (document.pictureInPictureEnabled && v.requestPictureInPicture && !state.lock.folders.includes(it.album)) {
      option('Janela flutuante', 'i-restore', () => v.requestPictureInPicture().catch(() => toast('Não foi possível abrir', 'O navegador não permitiu a janela flutuante.', 'i-warning')));
    }
  }

  function togglePlay(v) {
    if (v.paused || v.ended) v.play().catch(() => toast('Não foi possível reproduzir', 'O navegador não abriu este vídeo.', 'i-warning'));
    else v.pause();
  }

  function paintPlayButton(v) {
    const b = $('#wmp-play', ui.vbar);
    if (!b) return;
    const playing = !v.paused && !v.ended;
    b.setAttribute('aria-label', playing ? 'Pausar' : 'Reproduzir');
    $('use', b).setAttribute('href', playing ? '#i-pause' : '#i-glyph-play');
  }

  // Com as barras escondidas não há o que pintar
  function paintVideo() {
    const v = webVideo();
    const seek = $('#wmp-seek', ui.vbar);
    if (!v || !seek || !view.chrome) return;
    const d = isFinite(v.duration) ? v.duration : 0;
    $('#wmp-dur', ui.vbar).textContent = fmtClock(d);
    if (view.seeking) return;
    seek.value = d ? v.currentTime / d * SEEK_MAX : 0;
    fillRange(seek);
    $('#wmp-pos', ui.vbar).textContent = fmtClock(v.currentTime);
    paintPlayButton(v);
  }

  function videoSeekRow() {
    const seek = el('input', { id: 'wmp-seek', class: 'wmp-range', type: 'range', min: 0, max: SEEK_MAX, step: 1, value: 0, 'aria-label': 'Posição do vídeo' });
    const target = () => {
      const v = webVideo();
      return v && isFinite(v.duration) ? seek.value / SEEK_MAX * v.duration : null;
    };
    seek.addEventListener('pointerdown', () => { view.seeking = true; });
    seek.addEventListener('input', () => {
      fillRange(seek);
      const t = target();
      if (t != null) $('#wmp-pos', ui.vbar).textContent = fmtClock(t);
    });
    seek.addEventListener('change', () => {
      const t = target();
      if (t != null) webVideo().currentTime = t;
      view.seeking = false;
    });
    seek.addEventListener('pointercancel', () => { view.seeking = false; });
    const row = el('div', { class: 'wmp-seek-row' }, '<span class="wmp-time" id="wmp-pos">0:00</span>');
    row.append(seek, el('span', { class: 'wmp-time', id: 'wmp-dur' }, '0:00'));
    return row;
  }

  function videoTransport() {
    const withVideo = (fn) => () => { const v = webVideo(); if (v) fn(v); };
    const seekBy = (delta) => withVideo((v) => { v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + delta)); paintVideo(); });
    const vol = el('input', { class: 'wmp-range wmp-volume', type: 'range', min: 0, max: 100, step: 1, value: view.muted ? 0 : Math.round(view.volume * 100), 'aria-label': 'Volume' });
    fillRange(vol);
    const mute = vb(view.muted ? 'Ativar o som' : 'Desativar o som', view.muted ? 'i-mute' : 'i-volume', withVideo((v) => {
      view.muted = !view.muted;
      v.muted = view.muted;
      paintMute();
    }));
    const paintMute = () => {
      const off = view.muted || !view.volume;
      mute.setAttribute('aria-label', off ? 'Ativar o som' : 'Desativar o som');
      $('use', mute).setAttribute('href', off ? '#i-mute' : '#i-volume');
      vol.value = view.muted ? 0 : Math.round(view.volume * 100);
      fillRange(vol);
    };
    vol.addEventListener('input', withVideo((v) => {
      view.volume = vol.value / 100;
      view.muted = false;
      v.volume = view.volume;
      v.muted = false;
      paintMute();
    }));
    const repeat = vb('Repetir', 'i-repeat', withVideo((v) => {
      view.repeat = !view.repeat;
      v.loop = view.repeat;
      repeat.classList.toggle('on', view.repeat);
      repeat.setAttribute('aria-pressed', view.repeat);
    }), { cls: view.repeat ? 'on' : '' });
    repeat.setAttribute('aria-pressed', view.repeat);

    const transport = el('div', { class: 'wmp-capsule wmp-transport' });
    const extras = el('div', { class: 'vb-group' });
    extras.append(repeat, vb('Parar', 'i-stop', withVideo((v) => { v.pause(); v.currentTime = 0; paintVideo(); })));
    const main = el('div', { class: 'vb-group vb-mid' });
    main.append(
      vb('Voltar 10 segundos', 'i-rew', seekBy(-SEEK_STEP)),
      el('button', { class: 'vb vb-main', id: 'wmp-play', 'aria-label': 'Reproduzir', onclick: withVideo(togglePlay) }, icon('i-glyph-play')),
      vb('Avançar 10 segundos', 'i-fwd', seekBy(SEEK_STEP))
    );
    const sound = el('div', { class: 'vb-group vb-right' });
    sound.append(mute, vol);
    transport.append(extras, main, sound);
    return transport;
  }

  // Remove o item atual da lista do visualizador (após excluir/restaurar)
  function dropCurrent() {
    view.list.splice(view.index, 1);
    if (!view.list.length) return closeViewer();
    view.index = Math.min(view.index, view.list.length - 1);
    showSlide();
  }

  function go1(step, wrap = false) {
    const n = view.list.length;
    let i = view.index + step;
    if (wrap || view.show) i = (i + n) % n;
    if (i < 0 || i >= n) return bump(step);
    view.index = i;
    showSlide(step);
  }

  function bump(step) {
    const s = $('.slide', ui.stage);
    s && s.animate([{ transform: 'none' }, { transform: `translateX(${-step * 24}px)` }, { transform: 'none' }], { duration: 220 });
  }

  /* ---------- Zoom livre (pinça), arrastar e girar ---------- */

  const zoomable = () => $('.slide img:not(.poster)', ui.stage);

  // Tamanho da foto na tela: ela é enquadrada (object-fit) dentro de um quadro do tamanho do palco
  function fittedSize(media) {
    const W = media.clientWidth, H = media.clientHeight;
    const nw = media.naturalWidth, nh = media.naturalHeight;
    if (!nw || !nh) return [W, H];
    const k = Math.min(W / nw, H / nh);
    return [nw * k, nh * k];
  }

  // Escala extra para a foto girada de lado continuar cabendo na tela
  function rotationFit(media) {
    if (!(view.rot % 180)) return 1;
    const [w, h] = fittedSize(media);
    return Math.min(ui.stage.clientWidth / h, ui.stage.clientHeight / w, 1.6);
  }

  // Impede que a foto ampliada seja arrastada para fora da tela
  function clampPan() {
    const media = zoomable();
    if (!media) return;
    const k = view.zoom * rotationFit(media);
    let [w, h] = fittedSize(media);
    w *= k;
    h *= k;
    if (view.rot % 180) [w, h] = [h, w];
    const mx = Math.max(0, (w - ui.stage.clientWidth) / 2);
    const my = Math.max(0, (h - ui.stage.clientHeight) / 2);
    view.panX = Math.max(-mx, Math.min(mx, view.panX));
    view.panY = Math.max(-my, Math.min(my, view.panY));
  }

  function applyTransform() {
    const media = zoomable();
    if (!media) return;
    media.style.transform = `translate(${view.panX}px, ${view.panY}px) rotate(${view.rot}deg) scale(${view.zoom * rotationFit(media)})`;
    if (motion.video) motion.video.style.transform = media.style.transform;
    if (view.zoom > 1.05) loadOriginal(media);
  }

  // Ao ampliar, troca a versão reduzida pelo arquivo em tamanho maior, quando houver um
  function loadOriginal(media) {
    const it = current();
    if (view.original || !it || it.src === 'local' || it.type !== 'image') return;
    view.original = true;
    NM.hires(it).then((url) => {
      if (!url) return null;
      const img = new Image();
      img.src = url;
      return img.decode().then(() => setMediaSrc(it, media, url));
    }).catch(() => {});
  }

  // Muda o zoom mantendo parado o ponto (x, y) da tela (centro da pinça ou do toque duplo)
  function zoomAt(z, x, y) {
    z = Math.max(1, Math.min(MAX_ZOOM, z));
    const r = ui.stage.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const k = z / view.zoom;
    view.panX = (x - cx) - k * (x - cx - view.panX);
    view.panY = (y - cy) - k * (y - cy - view.panY);
    view.zoom = z;
    if (z === 1) { view.panX = 0; view.panY = 0; }
    clampPan();
    applyTransform();
  }

  function setZoom(z) {
    const r = ui.stage.getBoundingClientRect();
    zoomAt(z, r.left + r.width / 2, r.top + r.height / 2);
    renderViewerBar();
  }

  function rotate() {
    view.rot = (view.rot + 90) % 360;
    clampPan();
    applyTransform();
    paintSaveRot();
  }

  // Fotos que o app pode regravar no lugar: as guardadas no navegador e, no Android, JPEG e PNG
  const canReplace = (it) => it.type === 'image' && (it.src === 'local' ? /^image\/(jpeg|png)$/i.test(it.mime || (it.blob && it.blob.type) || '') : !!NM && !!NM.canReplace && NM.canReplace(it));

  function paintSaveRot() {
    const it = current();
    $('#v-saverot').hidden = !it || !view.rot || view.trash || view.hiddenView || view.external || !canReplace(it);
  }

  // A foto mudou no lugar: recarrega o que está aberto
  async function reloadChanged(it) {
    if (it.src === 'device') await loadDevice();
    else changed();
    view.dirty = true;
    if (!ui.viewer.hidden) showSlide();
  }

  async function replaceBlob(it, blob) {
    const t = await imageThumb(blob);
    revoke(it);
    Object.assign(it, { blob, mime: blob.type, size: blob.size, thumb: t ? t.thumb : null });
    const img = await loadImage(blobUrl(it, 'full'));
    Object.assign(it, { w: img.naturalWidth, h: img.naturalHeight });
    await persist([it]);
  }

  async function saveRotation() {
    const it = current();
    const degrees = view.rot;
    const btn = $('#v-saverot');
    if (!it || !degrees || btn.disabled) return;
    stopSlideshow();
    btn.disabled = true;
    try {
      if (it.src === 'device' && NM.canTurn(it)) {
        if (!(await NM.turn(it, degrees))) return; // recusado na confirmação do sistema
      } else {
        const lost = await lostBy(it);
        if (lost && !(await confirmBox({
          title: 'Salvar giro', icon: 'i-warning',
          message: 'Girar esta foto grava a imagem de novo.', detail: `Com isso, ela perde ${lost}.`,
          ok: 'Girar mesmo assim', cancel: 'Cancelar'
        }))) return;
        const { c, reduced } = editCanvas(await loadImage(fullSrc(it)));
        if (reduced) {
          toast('Imagem muito grande', 'Este aparelho não consegue girar esta foto sem reduzi-la.', 'i-warning', 5000);
          return;
        }
        const turned = turnCanvas(c, degrees / 90, false);
        if (it.src === 'local') await replaceBlob(it, await canvasFile(turned, it.mime || it.blob.type));
        else if (!(await NM.overwrite(it, await canvasBase64(turned, it.mime)))) return;
      }
      await reloadChanged(it);
      toast('Giro salvo', 'A foto agora abre nesta posição em todos os apps.', 'i-rotate');
    } catch (e) {
      toast('Não foi possível salvar', 'O sistema não permitiu alterar esta foto.', 'i-warning');
    } finally {
      btn.disabled = false;
      paintSaveRot();
    }
  }
  $('#v-saverot').addEventListener('click', saveRotation);

  // Cada foto fica o tempo inteiro na tela, mesmo depois de a pessoa trocar com o dedo
  const SLIDE_MS = 3500;
  let slideTimer = 0;
  function armSlide() {
    clearTimeout(slideTimer);
    if (!view.show) return;
    slideTimer = setTimeout(() => {
      const it = current();
      // No navegador, vídeos avançam ao terminar; foto ampliada ou com o dedo em cima espera
      if ((it && it.type === 'video' && !IS_NATIVE) || view.zoom > 1 || gest) armSlide();
      else go1(1, true);
    }, SLIDE_MS);
  }

  function toggleSlideshow() {
    if (view.show) return stopSlideshow();
    view.show = true;
    armSlide();
    renderViewerBar();
    toast('Apresentação de slides', 'Toque no botão central para pausar.', 'i-slideshow');
    // Se a apresentação começa num vídeo já terminado, avança na hora
    const v = $('.slide video', ui.stage);
    if (v && v.ended) go1(1, true);
  }

  function stopSlideshow() {
    if (!view.show) return;
    clearTimeout(slideTimer);
    view.show = false;
    if (!ui.viewer.hidden) renderViewerBar();
  }

  // Gestos: deslizar navega, pinça amplia livremente, arrastar move a foto ampliada, toque duplo alterna o zoom
  const pts = new Map();
  let gest = null;
  let lastTap = { t: 0, x: 0, y: 0 };
  let tapTimer = 0;
  const DOUBLE_TAP_MS = 300;
  const LONG_PRESS_MS = 500;
  const midpoint = () => {
    const [a, b] = [...pts.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };
  const startPan = (p, moved = false) => ({ type: 'pan', x: p.x, y: p.y, lx: p.x, panX: view.panX, panY: view.panY, moved, t: Date.now() });

  ui.stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.vplay') || e.button > 0 || view.closing) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { ui.stage.setPointerCapture(e.pointerId); } catch (err) { /* ponteiro já encerrado */ }
    if (pts.size === 1) {
      gest = startPan(pts.get(e.pointerId));
    } else if (gest && gest.type === 'dismiss') {
      // outro dedo no meio do gesto de fechar não vira pinça
    } else if (pts.size === 2 && gest && !zoomable()) {
      gest.moved = true; // dois dedos em um vídeo não são um toque
    } else if (pts.size === 2 && zoomable()) {
      clearTimeout(tapTimer);
      const m = midpoint();
      const r = ui.stage.getBoundingClientRect();
      // Ponto da foto sob o centro da pinça, em coordenadas sem zoom
      gest = {
        type: 'pinch', d: m.d, z: view.zoom,
        qx: (m.x - r.left - r.width / 2 - view.panX) / view.zoom,
        qy: (m.y - r.top - r.height / 2 - view.panY) / view.zoom
      };
      const s = $('.slide', ui.stage);
      if (s) s.style.transform = '';
      ui.stage.classList.add('gesturing');
    }
  });

  ui.stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId) || !gest) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gest.type === 'pinch' && pts.size >= 2) {
      const m = midpoint();
      const r = ui.stage.getBoundingClientRect();
      const z = Math.max(1, Math.min(MAX_ZOOM, gest.z * m.d / gest.d));
      view.zoom = z;
      view.panX = m.x - r.left - r.width / 2 - z * gest.qx;
      view.panY = m.y - r.top - r.height / 2 - z * gest.qy;
      clampPan();
      applyTransform();
      return;
    }
    if (gest.type === 'dismiss') return dragDismiss(e, e.clientX - gest.x, e.clientY - gest.y);
    if (gest.type !== 'pan') return;
    const dx = e.clientX - gest.x, dy = e.clientY - gest.y;
    gest.lx = e.clientX;
    if (!gest.moved && (Math.abs(dx) > 6 || Math.abs(dy) > 6)) {
      gest.moved = true;
      if (view.zoom === 1 && dy > Math.abs(dx) * 1.2) startDismiss();
    }
    if (gest.type === 'dismiss') return dragDismiss(e, dx, dy);
    if (view.zoom > 1) {
      ui.stage.classList.add('gesturing');
      view.panX = gest.panX + dx;
      view.panY = gest.panY + dy;
      clampPan();
      applyTransform();
    } else {
      const s = $('.slide', ui.stage);
      if (s) s.style.transform = `translateX(${dx}px)`;
    }
  });

  /* ---------- Deslizar para baixo fecha ---------- */

  const DISMISS_PX = 120;
  const DISMISS_SPEED = .5; // px por ms: um movimento curto e rápido também fecha
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  function startDismiss() {
    stopSlideshow();
    Object.assign(gest, { type: 'dismiss', dy: 0, speed: 0, at: performance.now() });
    clearTimeout(view.settle);
    ui.viewer.classList.add('dismissing');
    document.documentElement.classList.remove('viewing'); // a galeria aparece por trás
  }

  function dragDismiss(e, dx, dy) {
    dy = Math.max(0, dy);
    const now = performance.now();
    if (now > gest.at) gest.speed = gest.speed * .4 + (dy - gest.dy) / (now - gest.at) * .6;
    Object.assign(gest, { dy, at: now });
    const k = Math.min(1, dy / (ui.stage.clientHeight || 1));
    const s = $('.slide', ui.stage);
    gest.look = `translate(${dx * .6}px, ${dy}px) scale(${1 - k * .35})`;
    if (s) s.style.transform = gest.look;
    ui.viewer.style.setProperty('--shade', Math.max(.15, 1 - k * 1.6));
  }

  function endDismiss(done) {
    const s = $('.slide', ui.stage);
    const from = gest.look || 'none';
    const still = performance.now() - gest.at > 120; // parou o dedo antes de soltar
    const close = done && (gest.dy > DISMISS_PX || (!still && gest.speed > DISMISS_SPEED && gest.dy > 30));
    if (!close) {
      ui.viewer.style.removeProperty('--shade');
      if (s) {
        s.style.transform = '';
        if (!calm.matches) s.animate([{ transform: from }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
      }
      view.settle = setTimeout(endDismissLook, 180);
      return;
    }
    if (!s || calm.matches) return closeViewer();
    view.closing = true;
    ui.viewer.style.setProperty('--shade', 0);
    s.animate([{ transform: from, opacity: 1 }, { transform: `translateY(${ui.stage.clientHeight * .7}px) scale(.5)`, opacity: 0 }], { duration: 170, easing: 'ease-in', fill: 'forwards' })
      .finished.catch(() => {}).then(() => { if (view.closing) closeViewer(); });
  }

  function endDismissLook() {
    clearTimeout(view.settle);
    view.closing = false;
    ui.viewer.classList.remove('dismissing');
    ui.viewer.style.removeProperty('--shade');
    if (!ui.viewer.hidden) document.documentElement.classList.add('viewing');
  }

  const endGesture = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (!gest) return;
    if (gest.type === 'pinch') {
      if (pts.size === 1) gest = startPan([...pts.values()][0], true); // continua arrastando com o dedo que ficou
      else if (!pts.size) gest = null;
      if (view.zoom < 1.05) zoomAt(1, 0, 0);
      ui.stage.classList.remove('gesturing');
      renderViewerBar();
      return;
    }
    if (pts.size) return;
    if (gest.type === 'dismiss') {
      endDismiss(e.type === 'pointerup');
      gest = null;
      return;
    }
    ui.stage.classList.remove('gesturing');
    const dx = gest.lx - gest.x;
    const s = $('.slide', ui.stage);
    if (view.zoom === 1 && s) {
      s.style.transform = '';
      if (gest.moved && Math.abs(dx) > 70) go1(dx < 0 ? 1 : -1);
    }
    const now = Date.now();
    if (!gest.moved && e.type === 'pointerup' && now - gest.t < LONG_PRESS_MS) {
      if (!zoomable()) {
        toggleChrome();
      } else if (now - lastTap.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
        clearTimeout(tapTimer);
        zoomAt(view.zoom > 1 ? 1 : 2.5, e.clientX, e.clientY);
        renderViewerBar();
        lastTap.t = 0;
      } else {
        // Só depois da janela do toque duplo dá para saber que foi um toque simples
        lastTap = { t: now, x: e.clientX, y: e.clientY };
        clearTimeout(tapTimer);
        tapTimer = setTimeout(toggleChrome, DOUBLE_TAP_MS);
      }
    }
    gest = null;
  };
  ui.stage.addEventListener('pointerup', endGesture);
  ui.stage.addEventListener('pointercancel', endGesture);

  $('#v-back').addEventListener('click', closeViewer);
  $('#v-rename').addEventListener('click', () => current() && renameItem(current()));
  $('#v-info').addEventListener('click', () => current() && showDetails(current()));
  $('#v-more').addEventListener('click', () => {
    const it = current();
    if (!it) return;
    if (webVideo()) return videoOptions(webVideo(), it);
    const list = el('div', { class: 'pick-list' });
    const res = dialog({ title: 'Abrir em outro app', icon: 'i-share', body: list, buttons: [{ label: 'Cancelar', value: null }] });
    const option = (label, ico, mode) => list.append(el('button', {
      class: 'pick-item', type: 'button',
      onclick: () => {
        res.close(true);
        NM.openWith(it, mode).catch(() => toast('Não foi possível abrir', 'Nenhum app do aparelho aceitou este arquivo.', 'i-warning'));
      }
    }, `${icon(ico)}<span>${label}</span>`));
    if (it.type !== 'video') option('Papel de parede ou foto de contato', 'i-photos', 'attach');
    option('Editar com…', 'i-crop', 'edit');
  });
  $('#v-hide').addEventListener('click', async () => {
    const it = current();
    if (it && (await hideItems([it.id]))) {
      view.dirty = true;
      dropCurrent();
    }
  });
  const vFull = $('#v-full');
  vFull.hidden = IS_NATIVE || !document.documentElement.requestFullscreen;
  vFull.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await enterFullscreen();
    } catch (e) {
      toast('Tela cheia indisponível', 'Este navegador não permite tela cheia aqui.', 'i-warning');
    }
  });

  /* ---------- Detalhes ---------- */

  // Sem dimensões no índice do sistema, usa as da mídia aberta (a capa do vídeo nativo não serve)
  function mediaSize(it) {
    if (it.w && it.h) return [it.w, it.h];
    const m = $('.slide img:not(.poster), .slide video', ui.stage);
    if (!m) return null;
    const w = m.naturalWidth || m.videoWidth, h = m.naturalHeight || m.videoHeight;
    return w && h ? [w, h] : null;
  }

  function showDetails(it) {
    const dim = mediaSize(it);
    const size = it.size || (it.blob && it.blob.size);
    const body = el('dl', { class: 'details' });
    const row = (label, value) => {
      const dd = el('dd');
      dd.textContent = value;
      body.append(el('dt', {}, esc(label)), dd);
      return dd;
    };
    row('Nome', displayName(it));
    row('Tipo', { image: 'Foto', video: 'Vídeo', gif: 'GIF' }[it.type]);
    row('Data', fmtDate(it.date));
    row('Pasta', it.album);
    if (it.path && it.src === 'device') row('Caminho', it.path);
    row('Dimensões', dim ? `${dim[0]} × ${dim[1]} px` : 'Indisponível');
    if (dim && it.type === 'image') row('Resolução', `${(dim[0] * dim[1] / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MP`);
    if (it.type === 'video' && it.duration) row('Duração', fmtDuration(it.duration));
    const burst = burstMap().get(it.id);
    if (burst) row('Rajada', `foto ${burst.items.findIndex((i) => i.id === it.id) + 1} de ${burst.items.length}`);
    specialOf(it).then((s) => {
      const kinds = [s.motion && 'Em movimento', s.hdr && 'Ultra HDR', s.pano && 'Panorama'].filter(Boolean);
      if (kinds.length) row('Especial', kinds.join(', '));
    });
    if (places.on && (it.src === 'local' || it.src === 'device')) {
      loadPlaces().then(() => { const p = places.of.get(it.id); if (p) row('Local', `perto de ${Places.label(p)}`); }).catch(() => {});
    }
    const sizeRow = row('Tamanho', size ? fmtSize(size) : 'Calculando…');
    const own = !view.trash && !view.hiddenView && !view.external;
    const canDate = own && (it.src === 'local' || (!!NM && !!NM.canDate && NM.canDate(it)));
    const d = dialog({ title: 'Detalhes', icon: 'i-info', body, buttons: [...(canDate ? [{ label: 'Corrigir data', value: 'date', wide: true }] : []), { label: 'OK', value: true, primary: true }] });
    d.promise.then((v) => { if (v === 'date') fixDate(it); });
    if (size) return;
    // iOS: o tamanho é consultado só quando pedido
    const job = it.src === 'device' && NM.details ? NM.details(it) : Promise.resolve({});
    job.then((d) => {
      if (d.size) it.size = d.size;
      sizeRow.textContent = d.size ? fmtSize(d.size) : 'Indisponível';
    }).catch(() => { sizeRow.textContent = 'Indisponível'; });
  }

  /* ---------- Renomear ---------- */

  const pad2 = (n) => String(n).padStart(2, '0');

  async function fixDate(it) {
    const now = new Date(it.date);
    const body = el('div', {}, `
      <div class="num-row"><label>Data</label><input class="textbox" type="date" min="1900-01-01" max="2100-12-31" aria-label="Data"></div>
      <div class="num-row"><label>Hora</label><input class="textbox" type="time" step="1" aria-label="Hora"></div>`);
    const [day, time] = body.querySelectorAll('input');
    day.value = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    time.value = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
    const ok = await dialog({
      title: 'Corrigir data', icon: 'i-info', message: 'Quando esta foto ou vídeo foi feito:',
      detail: it.src === 'device' ? 'A data é gravada no próprio arquivo e vale também nos outros apps.' : '',
      body, buttons: [{ label: 'Salvar', value: true, primary: true }, { label: 'Cancelar', value: null }]
    }).promise;
    if (!ok) return;
    const [y, m, d] = day.value.split('-').map(Number);
    const [h, mi, s = 0] = time.value.split(':').map(Number);
    const date = new Date(y, m - 1, d, h, mi, s).getTime();
    if (!day.value || !time.value || !(y >= 1900) || date > Date.now() + DAY) {
      toast('Data inválida', 'Preencha a data e a hora. Datas no futuro não são aceitas.', 'i-warning');
      return;
    }
    if (Math.floor(date / 1000) === Math.floor(it.date / 1000)) return;
    try {
      if (it.src === 'local') {
        it.date = date;
        await persist([it]);
      } else if (!(await NM.setDate(it, date))) return; // recusado na confirmação do sistema
      await reloadChanged(it);
      const got = byId(it.id);
      if (got && Math.abs(got.date - date) >= 1000) toast('A data não mudou', 'O Android não aceitou a nova data para este arquivo.', 'i-warning', 5000);
      else toast('Data corrigida', `Agora é ${fmtDate(date)}.`, 'i-info');
    } catch (e) {
      toast('Não foi possível corrigir', 'O sistema não permitiu alterar este arquivo.', 'i-warning');
    }
  }

  async function renameItem(it) {
    const dot = it.name.lastIndexOf('.');
    const ext = dot > 0 ? it.name.slice(dot) : '';
    const base = dot > 0 ? it.name.slice(0, dot) : it.name;
    const raw = await promptBox({ title: 'Renomear', icon: 'i-rename', message: 'Novo nome do arquivo:', value: base, ok: 'Renomear' });
    if (raw == null) return;
    const clean = raw.trim().replace(/\s+/g, ' ');
    if (!clean || /[\\/:*?"<>|]/.test(clean)) {
      toast('Nome inválido', 'O nome não pode ficar vazio nem conter: \\ / : * ? " < > |', 'i-warning');
      return;
    }
    const name = clean + ext;
    if (name === it.name) return;
    if (it.src === 'device' && NM.canRename) {
      try {
        const got = await NM.rename(it, name);
        if (!got) return; // usuário recusou na confirmação do sistema
        it.name = got;
      } catch (e) {
        toast('Não foi possível renomear', 'O sistema não permitiu alterar este arquivo.', 'i-warning');
        return;
      }
    } else {
      it.name = name;
      if (it.src === 'device') it.alias = true; // iOS: apelido guardado pelo app
    }
    changed();
    await persist([it]);
    view.dirty = true;
    if (current() === it) updateViewerTitle(it);
    toast('Renomeado', `Agora se chama "${it.name}".`, 'i-rename');
  }

  /* ======================= Editor de imagem ======================= */

  const RATIOS = [['free', 'Livre'], ['orig', 'Original'], [1, '1:1'], [4 / 3, '4:3'], [3 / 4, '3:4'], [16 / 9, '16:9'], [9 / 16, '9:16'], [3 / 2, '3:2'], [2 / 3, '2:3']];
  const MAX_EDIT = 8192;   // maior lado carregado no editor
  const MAX_EDIT_PIXELS = 50e6; // limite de memória do canvas
  const MAX_OUT = 8192;
  const ADJUSTS = [['b', 'Brilho'], ['c', 'Contraste'], ['s', 'Saturação']];
  const ed = { item: null, orig: null, src: null, crop: null, ratio: 'free', out: null, scale: 1, ox: 0, oy: 0, adj: { b: 0, c: 0, s: 0 }, turn: 0, flip: false, reduced: false, steps: [], at: 0 };
  const eui = {
    root: $('#editor'), stage: $('#e-stage'), canvas: $('#e-canvas'), crop: $('#e-crop'),
    ratios: $('#e-ratios'), size: $('#e-size'), meta: $('#e-meta'), save: $('#e-save'),
    adjust: $('#e-adjust'), adjustPanel: $('#e-adjust-panel')
  };

  const loadImage = (url) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });

  // Maior canvas que o aparelho aceita: quando passa do limite, ele fica em branco sem avisar
  function editCanvas(img) {
    const W = img.naturalWidth, H = img.naturalHeight;
    let k = Math.min(1, MAX_EDIT / Math.max(W, H), Math.sqrt(MAX_EDIT_PIXELS / (W * H)));
    for (;;) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(W * k));
      c.height = Math.max(1, Math.round(H * k));
      const g = c.getContext('2d');
      if (g) {
        g.fillRect(c.width - 1, c.height - 1, 1, 1);
        if (g.getImageData(c.width - 1, c.height - 1, 1, 1).data[3]) {
          g.clearRect(0, 0, c.width, c.height);
          g.drawImage(img, 0, 0, c.width, c.height);
          return { c, reduced: k < 1 };
        }
      }
      if (k < 0.1) throw new Error('canvas');
      k *= 0.7;
    }
  }

  // Espelha (se pedido) e depois gira {quarters} quartos de volta no sentido horário
  function turnCanvas(s, quarters, flip) {
    const c = document.createElement('canvas');
    const side = quarters % 2;
    c.width = side ? s.height : s.width;
    c.height = side ? s.width : s.height;
    const g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2);
    g.rotate(quarters * Math.PI / 2);
    if (flip) g.scale(-1, 1);
    g.drawImage(s, -s.width / 2, -s.height / 2);
    return c;
  }

  const canvasType = (mime) => (/png/i.test(mime) ? 'image/png' : 'image/jpeg');
  function canvasFile(c, mime) {
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas'))), canvasType(mime), 0.95));
  }

  // O plugin recebe a imagem em base64. toBlob espera a tela ficar ociosa e pode levar segundos; toDataURL sai na hora
  async function canvasBase64(c, mime) {
    await new Promise((resolve) => setTimeout(resolve, 60)); // o aviso "Salvando…" aparece antes
    const url = c.toDataURL(canvasType(mime), 0.95);
    if (!url.startsWith(`data:${canvasType(mime)}`)) throw new Error('canvas'); // grande demais para o aparelho
    return url.slice(url.indexOf(',') + 1);
  }

  /* ---------- Desfazer por etapas ---------- */

  // Cada etapa guarda só as escolhas: a imagem é refeita a partir da original, sem ocupar memória por etapa
  const MAX_STEPS = 60;
  const editState = () => ({ turn: ed.turn, flip: ed.flip, crop: { ...ed.crop }, ratio: ed.ratio, out: ed.out && { ...ed.out }, adj: { ...ed.adj } });

  function commitStep() {
    if (!ed.src) return;
    const s = JSON.stringify(editState());
    if (s === ed.steps[ed.at]) return;
    ed.steps = [...ed.steps.slice(0, ed.at + 1), s].slice(-MAX_STEPS);
    ed.at = ed.steps.length - 1;
    paintSteps();
  }

  function paintSteps() {
    $('#e-undo').disabled = ed.at < 1;
    $('#e-redo').disabled = ed.at >= ed.steps.length - 1;
    $('#e-reset').disabled = !ed.steps.length || ed.steps[ed.at] === ed.steps0;
  }

  function buildSrc() {
    ed.src = ed.turn || ed.flip ? turnCanvas(ed.orig, ed.turn, ed.flip) : ed.orig;
  }

  function goStep(at) {
    if (cropDrag || !ed.src || at < 0 || at >= ed.steps.length) return;
    ed.at = at;
    const s = JSON.parse(ed.steps[at]);
    const rebuild = s.turn !== ed.turn || s.flip !== ed.flip;
    Object.assign(ed, s);
    if (rebuild) buildSrc();
    syncAdjust();
    renderRatios();
    layoutEditor();
    paintSteps();
  }

  async function openEditor(it) {
    stopSlideshow();
    try {
      const url = (it.src !== 'local' && await NM.hires(it)) || fullSrc(it) || await NM.loadFull(it);
      const img = await loadImage(url);
      const now = current();
      if (ui.viewer.hidden || !now || now.id !== it.id) return; // a pessoa saiu desta foto enquanto ela carregava
      const { c, reduced } = editCanvas(img);
      Object.assign(ed, { item: it, orig: c, src: c, crop: { x: 0, y: 0, w: c.width, h: c.height }, ratio: 'free', out: null, adj: { b: 0, c: 0, s: 0 }, turn: 0, flip: false, reduced, steps: [], at: 0 });
      ed.steps = [ed.steps0 = JSON.stringify(editState())];
      if (reduced) toast('Imagem muito grande', `Editando em ${c.width} × ${c.height} px, o limite deste aparelho.`, 'i-info', 5000);
    } catch (e) {
      toast('Não foi possível editar', 'A imagem não pôde ser carregada.', 'i-warning');
      return;
    }
    eui.meta.textContent = displayName(it);
    eui.save.textContent = canReplace(it) ? 'Salvar' : 'Salvar cópia';
    eui.root.hidden = false;
    paintSteps();
    toggleAdjust(false);
    syncAdjust();
    renderRatios();
    layoutEditor();
  }

  function closeEditor() {
    eui.root.hidden = true;
    eui.canvas.width = eui.canvas.height = 0;
    ed.orig = ed.src = null;
  }

  /* ---------- Brilho, contraste e saturação ---------- */

  const adjSliders = {};
  ADJUSTS.forEach(([key, label]) => {
    const input = el('input', { type: 'range', min: -100, max: 100, step: 1, value: 0, 'aria-label': label });
    const value = el('output');
    input.addEventListener('input', () => { ed.adj[key] = +input.value; syncAdjust(); });
    input.addEventListener('change', commitStep);
    const row = el('label', {}, `<span>${label}</span>`);
    row.append(input, value);
    adjSliders[key] = { input, value };
    eui.adjustPanel.append(row);
  });

  // A prévia usa filtro de CSS; applyAdjust grava o mesmo resultado na cópia salva
  function syncAdjust() {
    const { b, c, s } = ed.adj;
    ADJUSTS.forEach(([key]) => {
      adjSliders[key].input.value = ed.adj[key];
      adjSliders[key].value.textContent = (ed.adj[key] > 0 ? '+' : '') + ed.adj[key];
    });
    eui.canvas.style.filter = b || c || s ? `brightness(${1 + b / 100}) contrast(${1 + c / 100}) saturate(${1 + s / 100})` : '';
  }

  function toggleAdjust(open = eui.adjustPanel.hidden) {
    eui.adjustPanel.hidden = !open;
    eui.ratios.hidden = open;
    eui.adjust.classList.toggle('on', open);
    layoutEditor();
  }

  // Mesmas fórmulas e ordem dos filtros de CSS, em faixas para não pedir a imagem inteira de uma vez
  function applyAdjust(canvas) {
    const { b, c, s } = ed.adj;
    if (!b && !c && !s) return;
    const bf = 1 + b / 100, cf = 1 + c / 100, sf = 1 + s / 100;
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) lut[i] = clamp01((clamp01(i / 255 * bf) - 0.5) * cf + 0.5);
    const rr = 0.213 + 0.787 * sf, rg = 0.715 - 0.715 * sf, rb = 0.072 - 0.072 * sf;
    const gr = 0.213 - 0.213 * sf, gg = 0.715 + 0.285 * sf, gb = 0.072 - 0.072 * sf;
    const br = 0.213 - 0.213 * sf, bg = 0.715 - 0.715 * sf, bb = 0.072 + 0.928 * sf;
    const g = canvas.getContext('2d');
    const STRIP = 512;
    for (let y = 0; y < canvas.height; y += STRIP) {
      const h = Math.min(STRIP, canvas.height - y);
      const img = g.getImageData(0, y, canvas.width, h);
      const d = img.data; // Uint8ClampedArray: arredonda e limita sozinho
      for (let i = 0; i < d.length; i += 4) {
        const R = lut[d[i]], G = lut[d[i + 1]], B = lut[d[i + 2]];
        d[i] = (rr * R + rg * G + rb * B) * 255;
        d[i + 1] = (gr * R + gg * G + gb * B) * 255;
        d[i + 2] = (br * R + bg * G + bb * B) * 255;
      }
      g.putImageData(img, 0, y);
    }
  }

  const ratioValue = () => (ed.ratio === 'free' ? null : ed.ratio === 'orig' ? ed.src.width / ed.src.height : ed.ratio);
  const outSize = () => ed.out || { w: Math.round(ed.crop.w), h: Math.round(ed.crop.h) };

  function renderRatios() {
    eui.ratios.innerHTML = '';
    RATIOS.forEach(([v, label]) => {
      eui.ratios.append(el('button', { class: 'chip' + (ed.ratio === v ? ' on' : ''), onclick: () => setRatio(v) }, label));
    });
  }

  // Maior área centralizada com a proporção escolhida
  function setRatio(v) {
    ed.ratio = v;
    const rv = ratioValue();
    if (rv) {
      const W = ed.src.width, H = ed.src.height;
      let w = W, h = W / rv;
      if (h > H) { h = H; w = H * rv; }
      ed.crop = { x: (W - w) / 2, y: (H - h) / 2, w, h };
    }
    ed.out = null;
    renderRatios();
    drawCrop();
    commitStep();
  }

  function layoutEditor() {
    if (eui.root.hidden || !ed.src) return;
    const sw = eui.stage.clientWidth, sh = eui.stage.clientHeight, pad = 26;
    const s = Math.min((sw - pad * 2) / ed.src.width, (sh - pad * 2) / ed.src.height);
    const dw = ed.src.width * s, dh = ed.src.height * s;
    Object.assign(ed, { scale: s, ox: (sw - dw) / 2, oy: (sh - dh) / 2 });
    const dpr = window.devicePixelRatio || 1;
    const c = eui.canvas;
    c.width = Math.round(dw * dpr);
    c.height = Math.round(dh * dpr);
    Object.assign(c.style, { width: dw + 'px', height: dh + 'px', left: ed.ox + 'px', top: ed.oy + 'px' });
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(ed.src, 0, 0, c.width, c.height);
    drawCrop();
  }

  function drawCrop() {
    const { crop: k, scale: s } = ed;
    Object.assign(eui.crop.style, {
      left: ed.ox + k.x * s + 'px', top: ed.oy + k.y * s + 'px',
      width: k.w * s + 'px', height: k.h * s + 'px'
    });
    eui.crop.classList.toggle('locked', !!ratioValue());
    const o = outSize();
    eui.size.textContent = `${o.w} × ${o.h} px`;
  }

  // Move ou redimensiona o recorte (dx, dy em pixels da imagem) respeitando a proporção escolhida
  function resizeCrop(c, h, dx, dy) {
    const W = ed.src.width, H = ed.src.height;
    const MIN = Math.max(16, Math.min(W, H) * 0.04);
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    if (h === 'move') return { x: clamp(c.x + dx, 0, W - c.w), y: clamp(c.y + dy, 0, H - c.h), w: c.w, h: c.h };
    let x1 = c.x, y1 = c.y, x2 = c.x + c.w, y2 = c.y + c.h;
    if (h.includes('w')) x1 = clamp(x1 + dx, 0, x2 - MIN);
    if (h.includes('e')) x2 = clamp(x2 + dx, x1 + MIN, W);
    if (h.includes('n')) y1 = clamp(y1 + dy, 0, y2 - MIN);
    if (h.includes('s')) y2 = clamp(y2 + dy, y1 + MIN, H);
    const rv = ratioValue();
    if (rv && h.length === 2) {
      // Canto com proporção fixa: o canto oposto fica parado
      const ax = h.includes('w') ? c.x + c.w : c.x;
      const ay = h.includes('n') ? c.y + c.h : c.y;
      let w = x2 - x1, hh = y2 - y1;
      if (Math.abs(dx) >= Math.abs(dy)) hh = w / rv; else w = hh * rv;
      const maxW = h.includes('w') ? ax : W - ax;
      const maxH = h.includes('n') ? ay : H - ay;
      if (w > maxW) { w = maxW; hh = w / rv; }
      if (hh > maxH) { hh = maxH; w = hh * rv; }
      if (w < MIN) { w = MIN; hh = w / rv; }
      x1 = h.includes('w') ? ax - w : ax;
      y1 = h.includes('n') ? ay - hh : ay;
      x2 = x1 + w;
      y2 = y1 + hh;
    }
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }

  let cropDrag = null;
  eui.crop.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    eui.crop.setPointerCapture(e.pointerId);
    cropDrag = { h: e.target.dataset.h || 'move', x: e.clientX, y: e.clientY, c: { ...ed.crop } };
  });
  eui.crop.addEventListener('pointermove', (e) => {
    if (!cropDrag) return;
    ed.crop = resizeCrop(cropDrag.c, cropDrag.h, (e.clientX - cropDrag.x) / ed.scale, (e.clientY - cropDrag.y) / ed.scale);
    ed.out = null;
    drawCrop();
  });
  const endCropDrag = () => { if (cropDrag) { cropDrag = null; commitStep(); } };
  eui.crop.addEventListener('pointerup', endCropDrag);
  eui.crop.addEventListener('pointercancel', endCropDrag);

  // Gira 90° no sentido horário (a imagem e o recorte)
  function rotateEdit() {
    const s = ed.src;
    const k = ed.crop;
    ed.crop = { x: s.height - (k.y + k.h), y: k.x, w: k.h, h: k.w };
    ed.turn = (ed.turn + 1) % 4;
    buildSrc();
    if (typeof ed.ratio === 'number') {
      const match = RATIOS.find(([v]) => typeof v === 'number' && Math.abs(v - 1 / ed.ratio) < 0.01);
      ed.ratio = match ? match[0] : 'free';
    }
    if (ed.out) ed.out = { w: ed.out.h, h: ed.out.w };
    renderRatios();
    layoutEditor();
    commitStep();
  }

  // Espelha a imagem e o recorte junto com ela
  function flipEdit(horizontal) {
    const s = ed.src;
    const k = ed.crop;
    ed.crop = horizontal ? { ...k, x: s.width - k.x - k.w } : { ...k, y: s.height - k.y - k.h };
    // Espelhar depois de girar equivale a girar ao contrário a imagem já espelhada
    ed.turn = (horizontal ? 4 - ed.turn : 6 - ed.turn) % 4;
    ed.flip = !ed.flip;
    buildSrc();
    layoutEditor();
    commitStep();
  }

  async function resizeDialog() {
    const cur = outSize();
    const base = { w: Math.round(ed.crop.w), h: Math.round(ed.crop.h) };
    const proportion = cur.w / cur.h;
    const body = el('div', {}, `
      <div class="num-row"><label>Largura</label><input class="textbox" type="number" min="1" max="${MAX_OUT}" inputmode="numeric"><span>px</span></div>
      <div class="num-row"><label>Altura</label><input class="textbox" type="number" min="1" max="${MAX_OUT}" inputmode="numeric"><span>px</span></div>
      <label class="check-row"><input type="checkbox" checked>Manter proporção</label>
      <div class="pct-row"></div>`);
    const [wi, hi] = body.querySelectorAll('.textbox');
    const lock = body.querySelector('input[type="checkbox"]');
    wi.value = cur.w;
    hi.value = cur.h;
    wi.addEventListener('input', () => { if (lock.checked && +wi.value) hi.value = Math.max(1, Math.round(wi.value / proportion)); });
    hi.addEventListener('input', () => { if (lock.checked && +hi.value) wi.value = Math.max(1, Math.round(hi.value * proportion)); });
    [25, 50, 75, 100].forEach((p) => {
      $('.pct-row', body).append(el('button', {
        class: 'chip', type: 'button',
        onclick: () => { wi.value = Math.max(1, Math.round(base.w * p / 100)); hi.value = Math.max(1, Math.round(base.h * p / 100)); }
      }, p + '%'));
    });
    const d = dialog({ title: 'Redimensionar', icon: 'i-resize', message: 'Novo tamanho da imagem:', body, buttons: [{ label: 'OK', value: 'ok', primary: true }, { label: 'Cancelar', value: null }] });
    if ((await d.promise) !== 'ok') return;
    const w = Math.round(+wi.value), h = Math.round(+hi.value);
    if (!(w >= 1 && h >= 1 && w <= MAX_OUT && h <= MAX_OUT)) {
      toast('Tamanho inválido', `Use valores entre 1 e ${MAX_OUT} px.`, 'i-warning');
      return;
    }
    ed.out = { w, h };
    drawCrop();
    commitStep();
  }

  async function askHowToSave() {
    const list = el('div', { class: 'pick-list' });
    const res = dialog({ title: 'Salvar', icon: 'i-crop', body: list, buttons: [{ label: 'Cancelar', value: null }] });
    [['copy', 'Salvar cópia', 'i-photos'], ['replace', 'Substituir original', 'i-restore']].forEach(([v, label, ico]) =>
      list.append(el('button', { class: 'pick-item', type: 'button', onclick: () => res.close(v) }, `${icon(ico)}<span>${label}</span>`)));
    const how = await res.promise;
    if (how !== 'replace') return how;
    const lost = await lostBy(ed.item);
    const ok = await confirmBox({
      title: 'Substituir original', message: `Substituir "${displayName(ed.item)}" pela versão editada?`,
      detail: `A foto original deixa de existir, e isso não pode ser desfeito.${ed.reduced ? ' Ela é maior que o limite deste aparelho e também perderia resolução.' : ''}${lost ? ` Também se perde ${lost} desta foto.` : ''}`,
      ok: 'Substituir', cancel: 'Cancelar'
    });
    return ok ? how : null;
  }

  // WebP e AVIF podem ter transparência, que o JPEG trocaria por preto
  function hasAlpha(canvas) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(canvas, 0, 0, 64, 64);
    return g.getImageData(0, 0, 64, 64).data.some((v, i) => i % 4 === 3 && v < 250);
  }

  async function saveEdit() {
    if (!ed.src || eui.save.disabled) return; // evita salvar duas vezes
    const how = canReplace(ed.item) ? await askHowToSave() : 'copy';
    if (!how || !ed.src) return;
    const replace = how === 'replace';
    eui.save.disabled = true;
    toast('Salvando…', replace ? 'Substituindo a foto original.' : 'Criando uma cópia editada.', 'i-crop', 0);
    try {
      const it = ed.item;
      const o = outSize();
      const c = document.createElement('canvas');
      c.width = o.w;
      c.height = o.h;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(ed.src, ed.crop.x, ed.crop.y, ed.crop.w, ed.crop.h, 0, 0, o.w, o.h);
      applyAdjust(c);
      const png = /png/i.test(it.mime || '') || /\.png$/i.test(it.name) || (!/jpe?g/i.test(it.mime || '') && hasAlpha(c));
      const mime = png ? 'image/png' : 'image/jpeg';
      const device = it.src === 'device';
      const out = await (device ? canvasBase64 : canvasFile)(c, mime).catch(() => null);
      c.width = c.height = 0;
      if (!out) {
        toast('Não foi possível salvar', 'A imagem ficou grande demais para este aparelho.', 'i-warning');
        return;
      }
      if (replace) {
        if (!device) await replaceBlob(it, out);
        else if (!(await NM.overwrite(it, out))) { ui.balloon.hidden = true; return; }
        closeEditor();
        await reloadChanged(it);
        toast('Foto substituída', `"${displayName(it)}" agora é a versão editada.`, 'i-crop');
        return;
      }
      const base = (it.name || 'imagem').replace(/\.[^.]+$/, '');
      const name = `${base}_editada.${png ? 'png' : 'jpg'}`;
      if (device) {
        let saved;
        try {
          saved = await NM.save(out, name, mime, it, state.lock.folders.includes(it.album));
        } catch (e) {
          if (e.code !== 'PROTECTED') throw e;
          ui.balloon.hidden = true;
          const ok = await confirmBox({
            title: 'Salvar fora da pasta bloqueada', icon: 'i-warning',
            message: 'O Android não deixa gravar a cópia nesta pasta. Salvar em "FoldAero"?',
            detail: 'A cópia ficará visível na galeria, sem o bloqueio da pasta original.',
            ok: 'Salvar', cancel: 'Cancelar'
          });
          if (!ok) return;
          saved = await NM.save(out, name, mime, it);
        }
        closeEditor();
        await rescan(true, true);
        toast('Cópia salva', `"${saved.name || name}" foi adicionada à galeria.`, 'i-crop');
      } else {
        closeEditor();
        await importFiles([new File([out], name, { type: mime, lastModified: Date.now() })], { album: it.album, dateFn: () => Date.now() });
      }
      view.dirty = true;
    } catch (e) {
      toast('Não foi possível salvar', `O sistema não permitiu gravar a ${replace ? 'foto. A original foi mantida' : 'cópia'}.`, 'i-warning');
    } finally {
      eui.save.disabled = false;
    }
  }

  $('#e-back').addEventListener('click', closeEditor);
  $('#e-save').addEventListener('click', saveEdit);
  $('#e-rotate').addEventListener('click', rotateEdit);
  eui.adjust.addEventListener('click', () => toggleAdjust());
  $('#e-flip-h').addEventListener('click', () => flipEdit(true));
  $('#e-flip-v').addEventListener('click', () => flipEdit(false));
  $('#e-resize').addEventListener('click', resizeDialog);
  $('#e-undo').addEventListener('click', () => goStep(ed.at - 1));
  $('#e-redo').addEventListener('click', () => goStep(ed.at + 1));
  document.addEventListener('keydown', (e) => {
    if (eui.root.hidden || !ui.modal.hidden || !(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k !== 'z' && k !== 'y') return;
    e.preventDefault();
    goStep(ed.at + (k === 'y' || e.shiftKey ? 1 : -1));
  });
  $('#e-reset').addEventListener('click', () => {
    Object.assign(ed, { src: ed.orig, crop: { x: 0, y: 0, w: ed.orig.width, h: ed.orig.height }, ratio: 'free', out: null, adj: { b: 0, c: 0, s: 0 }, turn: 0, flip: false });
    commitStep(); // recomeçar também pode ser desfeito
    syncAdjust();
    renderRatios();
    layoutEditor();
  });

  // Girar a tela: a grade continua na mesma foto e a foto aberta continua enquadrada.
  // Só a largura conta: o teclado e as barras do sistema mudam apenas a altura.
  let gridAnchor = null;
  let anchorTimer = 0;
  let lastWidth = window.innerWidth;

  function captureAnchor() {
    if (!ui.viewer.hidden || !eui.root.hidden) return;
    if (!ui.content.scrollTop) { gridAnchor = null; return; }
    const r = ui.content.getBoundingClientRect();
    if (grid) { gridAnchor = gridSpot(); return; }
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 8);
    const t = hit && hit.closest('.tile');
    if (t) gridAnchor = t;
  }
  ui.content.addEventListener('scroll', () => {
    clearTimeout(anchorTimer);
    anchorTimer = setTimeout(() => {
      captureAnchor();
      if (!fast.rushing) fillVisible(); // também solta as fotos que ficaram longe
    }, 120);
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (window.innerWidth !== lastWidth) {
      lastWidth = window.innerWidth;
      syncCols();
      if (!ui.viewer.hidden) syncSystemBars(); // o sistema refaz a aparência ao girar
      if (Array.isArray(gridAnchor)) {
        restoreSpot(gridAnchor);
        realignGrid();
      } else if (gridAnchor && gridAnchor.isConnected) {
        ui.content.scrollTop += gridAnchor.getBoundingClientRect().top - ui.content.getBoundingClientRect().top - 4;
      }
    }
    layoutEditor();
    clampPan();
    applyTransform();
    if (studio) studio.paint();
    if (!ui.viewer.hidden) syncFilm();
  });

  /* ======================= Tela cheia ======================= */

  async function enterFullscreen() {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  }

  /* ======================= Voltar (Android) / Esc ======================= */

  function handleBack() {
    if (!ui.modal.hidden) { state.modalCancel && state.modalCancel(); return true; }
    if (!lui.root.hidden) {
      if (!lockJob || !lockJob.cancelable) return false;
      lockJob.finish(false);
      return true;
    }
    if (!ui.startMenu.hidden) { closeStart(); return true; }
    if (pano.scene) { closePano(); return true; }
    if (!eui.root.hidden) { closeEditor(); return true; }
    if (!ui.viewer.hidden) { IS_NATIVE ? hideViewer() : closeViewer(); return true; }
    if (state.selecting && !state.pick) {
      const back = state.pickFor;
      exitSelection();
      if (back) go(hrefOf(back));
      return true;
    }
    if (state.search.open) { closeSearch(); return true; }
    if (filtering()) { clearFilter(); return true; }
    if (state.organizing) { setOrganizing(false); return true; }
    if (state.route.album || state.route.folder || state.route.tab === 'limpeza') { goUp(); return true; }
    if (IS_NATIVE && state.route.tab !== 'geral') { go('#/geral'); return true; }
    return false;
  }

  if (IS_NATIVE) NM.onBack(() => { if (!handleBack()) NM.exit(); });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { handleBack(); return; }
    if (!ui.modal.hidden || ui.viewer.hidden || !eui.root.hidden) return;
    if (pano.scene) return panoKey(e.key);
    if (e.target.closest('input')) return; // as setas ajustam a barra de progresso e o volume
    if (e.key === 'ArrowRight') go1(1);
    else if (e.key === 'ArrowLeft') go1(-1);
    else if ((e.key === ' ' || e.key === 'Enter') && !e.target.closest('button')) {
      e.preventDefault();
      const v = webVideo();
      if (v && e.key === ' ') togglePlay(v);
      else toggleChrome();
    }
  });

  /* ======================= Diálogos e notificações ======================= */

  // Caixa de diálogo genérica; resolve com o valor do botão (ou null ao cancelar)
  function dialog({ title, icon: ico = 'i-info', message = '', detail = '', body = null, buttons }) {
    stopSlideshow(); // senão a foto avança e a resposta vale para outro item
    if (!ui.modal.hidden && state.modalCancel) state.modalCancel(); // quem esperava a janela anterior recebe "cancelar"
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    const opener = document.activeElement;
    const behind = ['#window', '#taskbar', '#start-menu', '#viewer', '#editor', '#lock'].map((s) => $(s)).filter(Boolean);
    const close = (v) => {
      if (ui.modal.hidden) return;
      ui.modal.hidden = true;
      ui.modal.innerHTML = '';
      state.modalCancel = null;
      behind.forEach((n) => { n.inert = false; });
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
      resolve(v);
    };
    behind.forEach((n) => { n.inert = true; });
    ui.modal.innerHTML = '';
    const dlg = el('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title }, `
      <div class="dialog-title"><img src="assets/icon-64.png" alt="">${esc(title)}</div>
      <div class="dialog-body">${icon(ico)}<div>${message ? `<p>${esc(message)}</p>` : ''}${detail ? `<p>${esc(detail)}</p>` : ''}</div></div>`);
    if (body) $('.dialog-body > div', dlg).append(body);
    const actions = el('div', { class: 'dialog-actions' });
    buttons.forEach((b) => actions.append(el('button', { class: 'btn' + (b.primary ? ' primary' : '') + (b.wide ? ' wide' : ''), onclick: () => close(b.value) }, esc(b.label))));
    dlg.append(actions);
    ui.modal.append(dlg);
    // O segundo toque de um toque duplo cai no fundo da janela recém-aberta: não pode fechá-la
    const shownAt = performance.now();
    ui.modal.onclick = (e) => { if (e.target === ui.modal && performance.now() - shownAt > 400) close(null); };
    state.modalCancel = () => close(null);
    ui.modal.hidden = false;
    const focus = $('input', dlg) || $('.btn.primary', dlg);
    if (focus) focus.focus();
    return { promise, close };
  }

  async function confirmBox({ title, icon: ico = 'i-warning', message, detail = '', ok = 'Sim', cancel = 'Não' }) {
    const buttons = [{ label: ok, value: true, primary: true }];
    if (cancel) buttons.push({ label: cancel, value: false });
    return !!(await dialog({ title, icon: ico, message, detail, buttons }).promise);
  }

  async function promptBox({ title, message, value = '', ok = 'OK', icon: ico = 'i-folder' }) {
    const input = el('input', { class: 'textbox', type: 'text', value, maxlength: 120, autocomplete: 'off', enterkeyhint: 'done' });
    const d = dialog({ title, icon: ico, message, body: input, buttons: [{ label: ok, value: 'ok', primary: true }, { label: 'Cancelar', value: null }] });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') d.close('ok'); });
    setTimeout(() => input.select(), 30);
    return (await d.promise) === 'ok' ? input.value : null;
  }

  let balloonTimer = null;
  function toast(title, text, ico = 'i-info', ms = 3200) {
    clearTimeout(balloonTimer);
    ui.balloon.innerHTML = `${icon(ico)}<div><b>${esc(title)}</b>${esc(text)}</div>`;
    ui.balloon.hidden = false;
    if (ms) balloonTimer = setTimeout(() => (ui.balloon.hidden = true), ms);
  }
  ui.balloon.addEventListener('click', () => (ui.balloon.hidden = true));

  /* ======================= Menu Iniciar e tema ======================= */

  function closeStart() {
    ui.startMenu.hidden = true;
    ui.start.setAttribute('aria-expanded', 'false');
  }

  ui.start.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = ui.startMenu.hidden;
    ui.startMenu.hidden = !open;
    ui.start.setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('click', (e) => {
    if (!ui.startMenu.hidden && !ui.startMenu.contains(e.target)) closeStart();
  });

  ui.startMenu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) return closeStart();
    closeStart();
    const actions = {
      refresh: () => rescan(true),
      'import-files': () => ui.fileInput.click(),
      'import-folder': () => ui.folderInput.click(),
      'new-folder': async () => {
        const f = await newFolder();
        if (f) go(`#/albuns/p/${encodeURIComponent(f.id)}`);
      },
      samples: loadSamples,
      hidden: () => go('#/ocultos'),
      cleanup: () => go('#/limpeza'),
      widgets: () => go('#/widgets'),
      manage: () => NM.openManageMedia(),
      lock: lockSettings,
      'lock-now': lockEverything,
      theme: chooseTheme,
      about: showAbout
    };
    actions[b.dataset.action] && actions[b.dataset.action]();
  });

  // Android 12+: atalho para dispensar a confirmação do sistema a cada mover ou excluir
  function syncManageItem() {
    $('#start-manage').hidden = !(IS_NATIVE && NM.manageSupported && !NM.canManage);
    $('#start-lock-now').hidden = !state.lock.configured;
  }

  function showAbout() {
    const body = el('div', { class: 'about' }, `
      <p>${IS_NATIVE
        ? 'Galeria de fotos, vídeos e GIFs inspirada no Windows XP, Vista e 7. As mídias são lidas direto da galeria do aparelho.'
        : 'Galeria de fotos, vídeos e GIFs inspirada no Windows XP, Vista e 7. Seus arquivos ficam salvos apenas neste dispositivo.'}</p>
      <div class="about-oss">
        <b>Código aberto</b>
        <span>Todo o código do FoldAero é público. Qualquer pessoa pode conferir que o app só envia uma foto ou vídeo quando você pede para compartilhar. Fora isso, tudo fica no seu aparelho. A localização gravada nas fotos só é lida se você ligar a busca por cidade, e não sai do aparelho.${IS_NATIVE ? ' A permissão de localização de mídia também mantém o arquivo original intacto ao copiar.' : ''} Cidades: GeoNames (CC BY 4.0).</span>
      </div>
      <a class="btn github" href="${GITHUB_URL}" target="_blank" rel="noopener">${icon('i-github')}Código-fonte no GitHub</a>`);
    dialog({
      title: 'Sobre o FoldAero',
      icon: 'i-info',
      message: `FoldAero — versão ${APP_VERSION}`,
      detail: 'Um app da AquariusFresh Labs.',
      body,
      buttons: [{ label: 'OK', value: true, primary: true }]
    });
  }

  function paintThemeBar() {
    const t = THEMES.find((x) => x.id === document.documentElement.dataset.theme) || THEMES[0];
    $('meta[name="theme-color"]').setAttribute('content', t.bar);
  }

  function chooseTheme() {
    const now = document.documentElement.dataset.theme;
    const list = el('div', { class: 'pick-list' });
    const d = dialog({ title: 'Tema', icon: 'i-palette', message: 'Escolha o tema do app:', body: list, buttons: [{ label: 'Cancelar', value: null }] });
    THEMES.forEach((t) => {
      list.append(el('button', {
        class: 'pick-item',
        onclick: () => {
          document.documentElement.dataset.theme = t.id;
          store.set('dv-theme', t.id);
          paintThemeBar();
          d.close(t.id);
        }
      }, `<span class="swatch" style="background:${t.dot}"></span><span>${t.label}</span>${t.id === now ? '<small>Atual</small>' : ''}`));
    });
  }
  $('#btn-theme').addEventListener('click', chooseTheme);

  ui.back.addEventListener('click', goUp);

  /* ======================= Entradas de arquivo (navegador) ======================= */

  ui.fileInput.addEventListener('change', () => {
    const files = [...ui.fileInput.files];
    ui.fileInput.value = '';
    if (files.length) importFiles(files, { album: state.route.album || undefined, folder: state.route.folder || undefined });
  });
  ui.folderInput.addEventListener('change', () => {
    const files = [...ui.folderInput.files];
    ui.folderInput.value = '';
    if (files.length) importFiles(files);
  });

  /* ======================= Relógio da bandeja ======================= */

  const clock = $('#clock');
  const tick = () => {
    clock.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    setTimeout(tick, 60000 - (Date.now() % 60000) + 50);
  };
  tick();

  /* ======================= Escolher para outro app ======================= */

  function enterPick() {
    document.documentElement.classList.add('picking');
    document.documentElement.classList.toggle('pick-single', !state.pick.multiple);
    state.selecting = true;
  }

  // A abertura sai assim que o app está pronto, sem esperar nenhuma animação
  function hideBoot() {
    const boot = $('#boot');
    if (!boot) return;
    document.documentElement.dataset.ready = '1';
    document.documentElement.classList.remove('booting');
    boot.classList.add('done');
    setTimeout(() => boot.remove(), 200);
  }

  function finishPick(list) {
    NM.finishPick(list.filter(Boolean));
  }

  /* ======================= Bloqueio ======================= */

  const lui = {
    root: $('#lock'), title: $('#lock-title'), msg: $('#lock-msg'), dots: $('#lock-dots'), pass: $('#lock-pass'), pad: $('#lock-pad'),
    ok: $('#lock-ok'), bio: $('#lock-bio'), forgot: $('#lock-forgot'), cancel: $('#lock-cancel'), cover: $('#lock-cover')
  };
  const MAX_PIN = 12;
  let lockJob = null, lockEntry = '', lockTimer = null;

  async function refreshLock() {
    if (!IS_NATIVE) return;
    state.lock = await NM.lock.status();
    changed();
    syncManageItem();
  }

  const routeHash = (r) => (r.folder ? `#/albuns/p/${encodeURIComponent(r.folder)}` : r.album ? `#/albuns/a/${encodeURIComponent(r.album)}` : `#/${r.tab}`);

  function lockedRoute(r) {
    if (r.tab === 'ocultos') return state.lock.hiddenLock && state.lock.foldersLocked;
    const f = r.folder && folderById(r.folder);
    return lockedAlbum(r.album || (f && f.name));
  }

  function paintEntry() {
    lui.dots.textContent = '●'.repeat(lockEntry.length);
  }

  function waitLock(ms) {
    clearInterval(lockTimer);
    const until = Date.now() + ms;
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      lui.root.classList.toggle('waiting', left > 0);
      lui.msg.textContent = left > 0 ? `Muitas tentativas. Tente de novo em ${left} s.` : '';
      if (left <= 0) clearInterval(lockTimer);
    };
    tick();
    lockTimer = setInterval(tick, 1000);
  }

  // Resolve true ao liberar. scope: 'app', 'folders' ou 'all'
  function askUnlock({ scope, title = 'FoldAero bloqueado', cancelable = true }) {
    if (lockJob) return lockJob.promise;
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    hideBoot();
    lockJob = {
      promise, scope, cancelable,
      finish(ok) {
        clearInterval(lockTimer);
        lui.root.classList.remove('waiting');
        lui.root.hidden = true;
        lockEntry = '';
        lui.pass.value = '';
        lockJob = null;
        resolve(ok);
      }
    };
    const pin = state.lock.kind !== 'password';
    lui.title.textContent = title;
    lui.msg.textContent = '';
    lui.root.classList.toggle('lock-pin', pin);
    lui.cancel.hidden = !cancelable;
    lui.bio.hidden = !(state.lock.biometricEnabled && state.lock.biometricAvailable);
    paintEntry();
    lui.root.hidden = false;
    closeStart();
    if (state.lock.retryAfter > 0) waitLock(state.lock.retryAfter);
    if (!pin) lui.pass.focus();
    if (!lui.bio.hidden) tryBiometric();
    return promise;
  }

  async function lockOpened() {
    const job = lockJob;
    await refreshLock();
    await loadHidden().catch(() => {});
    if (job) job.finish(true);
    if (!state.loading) render({ keepScroll: true });
  }

  async function tryBiometric() {
    const job = lockJob;
    if (!job) return;
    const ok = await NM.lock.biometric(job.scope).catch(() => false);
    if (ok && lockJob === job) await lockOpened();
  }

  async function submitLock() {
    const job = lockJob;
    const secret = state.lock.kind === 'password' ? lui.pass.value : lockEntry;
    if (!job || !secret || job.busy) return;
    // A verificação é lenta de propósito, para dificultar tentativas em série
    job.busy = true;
    lui.root.classList.add('waiting');
    lui.msg.textContent = 'Verificando…';
    let r;
    try {
      r = await NM.lock.verify(secret, job.scope);
    } catch (e) {
      lui.msg.textContent = 'Não foi possível verificar. Tente de novo.';
      lui.root.classList.remove('waiting');
      job.busy = false;
      return;
    }
    job.busy = false;
    lui.root.classList.remove('waiting');
    lui.msg.textContent = '';
    lockEntry = '';
    lui.pass.value = '';
    paintEntry();
    if (r.ok) return lockOpened();
    if (r.retryAfter > 0) waitLock(r.retryAfter);
    else lui.msg.textContent = state.lock.kind === 'password' ? 'Senha incorreta.' : 'PIN incorreto.';
  }

  ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'apagar', '0', 'ok'].forEach((key) => {
    // Ícone próprio: a fonte do app não tem o símbolo de apagar
    const label = key === 'apagar' ? icon('i-backspace') : key === 'ok' ? 'OK' : key;
    lui.pad.append(el('button', {
      class: 'lock-key' + (key === 'ok' ? ' ok' : ''), type: 'button', 'aria-label': { ok: 'Confirmar', apagar: 'Apagar' }[key] || key,
      onclick: () => {
        if (key === 'ok') return submitLock();
        lui.msg.textContent = '';
        if (key === 'apagar') lockEntry = lockEntry.slice(0, -1);
        else if (lockEntry.length < MAX_PIN) lockEntry += key;
        paintEntry();
      }
    }, label));
  });
  lui.ok.addEventListener('click', submitLock);
  lui.pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitLock(); });
  lui.bio.addEventListener('click', tryBiometric);
  lui.cancel.addEventListener('click', () => lockJob && lockJob.finish(false));
  lui.forgot.addEventListener('click', () => {
    const bio = state.lock.biometricEnabled && state.lock.biometricAvailable;
    dialog({
      title: 'Esqueci o PIN ou a senha',
      icon: 'i-lock',
      message: bio ? 'Entre com a biometria e troque o PIN ou a senha em "Bloqueio", no Menu Iniciar.' : 'Sem biometria ativa, não há como recuperar: o FoldAero não tem servidor nem guarda uma cópia.',
      detail: bio ? '' : 'As fotos da galeria continuam no aparelho e abrem em outros apps. Reinstalar o FoldAero remove o bloqueio, mas apaga a Pasta oculta.',
      buttons: [{ label: 'OK', value: true, primary: true }]
    });
  });

  // Quem já entrou nesta sessão não precisa digitar de novo
  async function confirmLock() {
    await refreshLock();
    if (!state.lock.appLocked && !state.lock.foldersLocked) return true;
    return askUnlock({ scope: 'all', title: 'Confirme para continuar' });
  }

  async function setFolderLocks(folders) {
    state.lock = await NM.lock.configure({ folders });
    changed();
    await cleanupForgetLocked();
    await forgetPlaces(state.items.filter((i) => lockedAlbum(i.album) || folders.includes(i.album)).map((i) => i.id));
  }

  async function setupLock({ changing = false } = {}) {
    let kind = changing && state.lock.kind === 'password' ? 'password' : 'pin';
    const first = el('input', { class: 'textbox', type: 'password', autocomplete: 'off', 'aria-label': 'Novo PIN ou senha' });
    const second = el('input', { class: 'textbox', type: 'password', autocomplete: 'off', 'aria-label': 'Repita' });
    second.placeholder = 'Repita';
    const pinChip = el('button', { class: 'chip', type: 'button' }, 'PIN');
    const passChip = el('button', { class: 'chip', type: 'button' }, 'Senha');
    const sync = () => {
      pinChip.classList.toggle('on', kind === 'pin');
      passChip.classList.toggle('on', kind === 'password');
      first.placeholder = kind === 'pin' ? 'PIN: de 4 a 12 números' : 'Senha: 6 caracteres ou mais';
      [first, second].forEach((i) => i.setAttribute('inputmode', kind === 'pin' ? 'numeric' : 'text'));
    };
    pinChip.addEventListener('click', () => { kind = 'pin'; sync(); });
    passChip.addEventListener('click', () => { kind = 'password'; sync(); });
    sync();
    const body = el('div', { class: 'lock-setup' });
    const chips = el('div', { class: 'pct-row' });
    chips.append(pinChip, passChip);
    body.append(chips, first, second);
    const d = dialog({
      title: changing ? 'Trocar PIN ou senha' : 'Criar bloqueio',
      icon: 'i-lock',
      message: changing ? 'Escolha o novo PIN ou a nova senha:' : 'Escolha um PIN ou uma senha:',
      detail: 'Guarde bem: não há recuperação por e-mail. Se você esquecer e não tiver biometria ativa, os itens protegidos ficam inacessíveis, e reinstalar o app apaga a Pasta oculta.',
      body,
      buttons: [{ label: changing ? 'Trocar' : 'Criar', value: 'ok', primary: true }, { label: 'Cancelar', value: null }]
    });
    if ((await d.promise) !== 'ok') return false;
    const secret = first.value;
    const valid = kind === 'pin' ? /^\d{4,12}$/.test(secret) : secret.length >= 6;
    if (!valid || secret !== second.value) {
      toast(valid ? 'Não confere' : 'Muito curto', valid ? 'Os dois campos precisam ser iguais.' : (kind === 'pin' ? 'Use de 4 a 12 números.' : 'Use 6 caracteres ou mais.'), 'i-warning');
      return false;
    }
    toast(changing ? 'Trocando…' : 'Criando o bloqueio…', 'Só um instante.', 'i-lock', 0);
    try {
      state.lock = await NM.lock.create(secret, kind);
    } catch (e) {
      toast('Não foi possível criar', 'O aparelho não aceitou gravar o bloqueio.', 'i-warning');
      return false;
    }
    toast(changing ? 'Trocado' : 'Bloqueio criado', kind === 'pin' ? 'Use o novo PIN da próxima vez.' : 'Use a nova senha da próxima vez.', 'i-lock');
    changed();
    syncManageItem();
    if (state.lock.biometricAvailable && !state.lock.biometricEnabled) {
      const use = await confirmBox({
        title: 'Biometria',
        icon: 'i-lock',
        message: 'Usar digital ou rosto para desbloquear?',
        detail: 'É a única forma de entrar se você esquecer o PIN ou a senha.',
        ok: 'Usar',
        cancel: 'Agora não'
      });
      if (use && (await NM.lock.biometric('all').catch(() => false))) state.lock = await NM.lock.configure({ biometric: true });
    }
    return true;
  }

  async function lockSettings() {
    await refreshLock();
    if (!state.lock.configured) {
      if (!(await setupLock())) return;
    } else if (!(await confirmLock())) return;
    const body = el('div', { class: 'lock-settings' });
    const option = (label, name, value) => {
      const row = el('label', { class: 'check-row' }, `<input type="checkbox">${esc(label)}`);
      const input = $('input', row);
      input.checked = value;
      input.addEventListener('change', async () => {
        if (name === 'biometric' && input.checked && !(await NM.lock.biometric('all').catch(() => false))) {
          input.checked = false;
          return;
        }
        state.lock = await NM.lock.configure({ [name]: input.checked });
        changed();
      });
      body.append(row);
    };
    option('Pedir ao abrir o app', 'appLock', state.lock.appLock);
    option('Bloquear a Pasta oculta', 'hiddenLock', state.lock.hiddenLock);
    if (state.lock.biometricAvailable) option('Desbloquear com digital ou rosto', 'biometric', state.lock.biometricEnabled);
    const count = state.lock.folders.length;
    body.append(el('p', { class: 'lock-note' }, count ? `${plural(count, 'pasta bloqueada', 'pastas bloqueadas')}. Para mudar, abra a pasta e toque no cadeado.` : 'Para bloquear uma pasta, abra-a e toque no cadeado.'));
    const d = dialog({
      title: 'Bloqueio',
      icon: 'i-lock',
      body,
      buttons: [{ label: 'OK', value: null, primary: true }, { label: 'Trocar', value: 'change' }, { label: 'Remover', value: 'remove' }]
    });
    const action = await d.promise;
    if (action === 'change') await setupLock({ changing: true });
    if (action === 'remove') {
      const ok = await confirmBox({
        title: 'Remover bloqueio',
        icon: 'i-warning',
        message: 'Remover o PIN ou a senha?',
        detail: 'O app, as pastas e a Pasta oculta deixam de pedir desbloqueio.',
        ok: 'Remover',
        cancel: 'Cancelar'
      });
      if (ok) {
        state.lock = await NM.lock.remove();
        changed();
        syncManageItem();
        toast('Bloqueio removido', 'Nada mais pede PIN ou senha.', 'i-unlock');
      }
    }
    await loadHidden().catch(() => {});
    render({ keepScroll: true });
  }

  async function toggleFolderLock(name) {
    if (!state.lock.configured && !(await setupLock())) return;
    if (!(await confirmLock())) return;
    const on = state.lock.folders.includes(name);
    await setFolderLocks(on ? state.lock.folders.filter((n) => n !== name) : [...state.lock.folders, name]);
    if (on) {
      renderCommandbar();
      toast('Pasta desbloqueada', `"${name}" não pede mais PIN ou senha.`, 'i-unlock');
      return;
    }
    await NM.lock.now('folders');
    await syncLockState();
    toast('Pasta bloqueada', `"${name}" some da galeria até ser desbloqueada. Outros apps ainda podem ver os arquivos.`, 'i-lock', 5000);
  }

  async function toggleHiddenLock() {
    if (!state.lock.configured && !(await setupLock())) return;
    if (!(await confirmLock())) return;
    const on = !state.lock.hiddenLock;
    state.lock = await NM.lock.configure({ hiddenLock: on });
    changed();
    if (!on) {
      renderCommandbar();
      toast('Pasta desbloqueada', 'A Pasta oculta não pede mais PIN ou senha.', 'i-unlock');
      return;
    }
    await NM.lock.now('folders');
    await syncLockState();
    toast('Pasta bloqueada', 'A Pasta oculta agora pede PIN ou senha.', 'i-lock');
  }

  async function lockEverything() {
    await NM.lock.now('all');
    await syncLockState();
    if (!state.lock.appLocked) toast('Bloqueado', 'As pastas protegidas estão trancadas.', 'i-lock');
  }

  // Aplica o estado do bloqueio guardado no plugin (ao voltar para o app ou ao trancar)
  async function syncLockState() {
    if (!IS_NATIVE || !state.lock.configured) return;
    const before = state.lock;
    await refreshLock();
    if (!before.foldersLocked && state.lock.foldersLocked) {
      pruneSelection();
      await loadHidden().catch(() => {});
      if (!ui.viewer.hidden && (view.hiddenView || view.list.some((i) => lockedAlbum(i.album)))) hideViewer();
      if (lockedRoute(state.route)) go(state.route.tab === 'ocultos' ? '#/geral' : '#/albuns');
      else render({ keepScroll: true });
    }
    if (!state.lock.appLocked) return;
    cleanupCancel();
    if (lockJob && lockJob.scope !== 'app') lockJob.finish(false);
    if (!ui.modal.hidden && state.modalCancel) state.modalCancel();
    if (!eui.root.hidden) closeEditor();
    askUnlock({ scope: 'app', cancelable: !!state.pick }).then((ok) => {
      if (ok) rescan();
      else if (state.pick) finishPick([]);
    });
  }

  /* ======================= Inicialização ======================= */

  async function init() {
    syncCols();
    paintThemeBar();
    if (!location.hash) history.replaceState(null, '', '#/geral');
    state.route = parseRoute();
    render();

    // Banco local e galeria do aparelho são lidos em paralelo
    const dbJob = Promise.all([DB.all('media'), DB.all('meta'), DB.all('folders')])
      .then(([media, meta, folders]) => {
        state.meta = new Map(meta.map((m) => [m.id, m]));
        state.folders = folders;
        setItems(media.map((i) => Object.assign(i, { src: 'local' })));
        if (!IS_NATIVE) state.complete = true;
      })
      .catch(() => toast('Armazenamento indisponível', 'Não foi possível abrir o banco de dados local. As alterações não serão salvas.', 'i-warning', 6000));

    let rest = null;
    if (IS_NATIVE) {
      try {
        await NM.init();
        state.pick = NM.pick;
        if (state.pick) enterPick();
        await refreshLock();
        if (state.lock.appLocked && !(await askUnlock({ scope: 'app', cancelable: !!state.pick }))) {
          finishPick([]);
          return;
        }
        state.access = await NM.status();
        if (state.access === 'granted' || state.access === 'limited') {
          // Fase 1: só as mídias mais recentes, para a primeira tela aparecer logo
          const [first] = await Promise.all([NM.list(FIRST_PAGE), dbJob]);
          applyDevice(first.items, first.complete);
          // Fase 2: o resto da galeria chega em segundo plano
          if (!first.complete) {
            rest = NM.list();
            rest.catch(() => {}); // a falha é tratada mais abaixo, onde o resultado é esperado
          }
        }
      } catch (e) {
        toast('Falha ao ler a galeria', 'Não foi possível acessar as fotos do aparelho.', 'i-warning', 5000);
      }
    }
    await dbJob;
    if (IS_NATIVE) await loadHidden().catch(() => {});
    state.loading = false;
    state.forceRoute = true;
    onRoute();
    hideBoot();
    if (IS_NATIVE && !state.pick) {
      NM.onOpenIntent(openFromIntent);
      NM.onChange(galleryChanged);
      if (studio) {
        $('#start-widgets').hidden = false;
        NM.widgets.onChange(() => studio.refresh().catch(() => {}));
        NM.widgets.onEdit(editFromIntent);
        await studio.refresh().catch(() => {});
        guardWidgets();
      }
      await openFromIntent();
      if (studio) await editFromIntent().catch(() => {});
    }
    // Sem await: abandonar um diálogo (do app ou do sistema) não pode travar a inicialização
    if (IS_NATIVE) firstRun().catch(() => {});

    let complete = true;
    if (rest) {
      try {
        const full = await rest;
        applyDevice(full.items, true);
        render({ keepScroll: true });
      } catch (e) {
        complete = false;
        toast('Falha ao ler a galeria', 'Parte das mídias não pôde ser carregada.', 'i-warning', 5000);
      }
    }
    // Sem interromper quem só veio ver um arquivo de outro app
    if (complete && !view.fromIntent && !state.pick) {
      await migrateFolders().catch(() => {});
      await migrateTrash().catch(() => {});
      await cleanRemovedFolders().catch(() => {});
    }
    const v = state.version;
    if (!state.pick) await purgeExpired().catch(() => {});
    if (state.version !== v) render({ keepScroll: true });

    if (!IS_NATIVE && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  // Erro depois de aberto: avisa sem derrubar o que está na tela
  let lastErrorToast = 0;
  const reportError = (e) => {
    if (e && e.name === 'AbortError') return;
    if (!document.documentElement.dataset.ready || Date.now() - lastErrorToast < 10000) return;
    lastErrorToast = Date.now();
    toast('Algo deu errado', 'Se algo parecer estranho, feche e abra o app de novo. Seus arquivos não foram alterados.', 'i-warning', 5000);
  };
  window.addEventListener('error', (e) => reportError(e.error));
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason));

  window.FoldAeroStarted = true;
  init().catch((e) => {
    if (document.documentElement.dataset.ready) reportError(e);
    else window.FoldAeroCrash(e && e.message);
  });
})();

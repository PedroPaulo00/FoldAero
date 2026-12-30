// Ponte com o app nativo (Android/iOS via Capacitor + plugin DreamMedia). No navegador fica null.
window.NativeMedia = (() => {
  const cap = window.Capacitor;
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return null;

  const plugin = cap.registerPlugin('DreamMedia');
  const appPlugin = cap.registerPlugin('App');
  const android = cap.getPlatform() === 'android';
  const widgetPlugin = android ? cap.registerPlugin('FoldWidgets') : null;

  // Conta as alterações em andamento: a atualização automática espera elas terminarem
  let writing = 0;
  async function write(method, options) {
    writing++;
    try { return await plugin[method](options); } finally { writing--; }
  }

  // Nomes das pastas do sistema no estilo do app
  const ALBUMS = {
    Camera: 'Câmera', DCIM: 'Câmera', '100ANDRO': 'Câmera',
    Download: 'Downloads', Downloads: 'Downloads',
    Screenshots: 'Screenshots', 'Capturas de tela': 'Screenshots',
    'WhatsApp Images': 'WhatsApp', 'WhatsApp Video': 'WhatsApp', 'WhatsApp Animated Gifs': 'WhatsApp'
  };
  // Formatos que a WebView não abre: o plugin converte para JPEG
  const CONVERT_MIME = /^image\/(hei[cf]|tiff|dng|x-)/i;
  const RAW_NAME = /\.(dng|cr2|cr3|nef|nrw|arw|srf|sr2|orf|rw2|raf|pef|srw)$/i;
  const needsConversion = (i) => i.type === 'image' && (CONVERT_MIME.test(i.mime) || RAW_NAME.test(i.name));
  const NAME_BATCH = 200;
  const THUMB_BATCH = 40;

  // iOS: arquivos exportados pelo plugin (Android serve tudo por URL direta)
  const thumbs = new Map();
  const fulls = new Map();
  const originals = new Map();
  const fullJobs = new Map();
  const names = new Map();
  let info = { systemDeleteConfirm: true };

  // Sem data EXIF (arquivo copiado/baixado): tenta a data do nome, ex. IMG_20240815_150000.jpg
  function nameDate(name) {
    const m = /(?:^|\D)(20\d{2}|19\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[-_ T.]?(\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2}))?/.exec(name || '');
    if (!m) return 0;
    const [, y, mo, d, h = '12', mi = '0', s = '0'] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return 0;
    const t = new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime();
    return isNaN(t) || t > Date.now() + 86400000 ? 0 : t;
  }

  function toItem(r) {
    return {
      id: 'd:' + r.id,
      nid: r.id,
      src: 'device',
      type: r.type,
      mime: r.mime || '',
      name: r.name || names.get(r.id) || '',
      date: r.taken > 0 || !android ? r.date || 0 : nameDate(r.name) || r.date || 0,
      mod: r.mod || 0,
      album: ALBUMS[r.album] || r.album || 'Câmera',
      duration: r.duration || null,
      w: r.w || 0,
      h: r.h || 0,
      size: r.size || 0,
      path: r.path || '',
      trashed: !!r.trashed,
      expires: (r.expires || 0) * 1000,
      sysFav: !!r.favorite, // marcado no próprio Android
      favorite: !!r.favorite,
      deletedAt: null
    };
  }

  function toHidden(r) {
    return {
      id: 'h:' + r.hiddenId,
      nid: r.hiddenId,
      src: 'hidden',
      type: r.type,
      mime: r.mime || '',
      name: r.name || '',
      date: r.date || 0,
      mod: 0,
      album: r.album || '',
      duration: r.duration || null,
      w: r.w || 0,
      h: r.h || 0,
      size: r.size || 0,
      favorite: false,
      deletedAt: null,
      thumbFile: r.thumbPath ? cap.convertFileSrc(r.thumbPath) : null,
      file: r.filePath ? cap.convertFileSrc(r.filePath) : null
    };
  }

  // Dados de cada item que precisam sobreviver fora da galeria
  const describe = (i) => ({
    id: i.nid, type: i.type, mime: i.mime, name: i.name, date: i.date, album: i.album,
    path: i.path, w: i.w, h: i.h, size: i.size, duration: i.duration
  });
  const planned = ({ item, path, name }, album) => ({ ...describe(item), path, album: album || name, from: item.album });

  // Busca miniaturas em lotes e avisa a cada lote pronto (só iOS)
  async function loadThumbs(items, onBatch) {
    const need = items.filter((i) => !thumbs.has(i.id));
    for (let k = 0; k < need.length; k += THUMB_BATCH) {
      const batch = need.slice(k, k + THUMB_BATCH);
      try {
        const res = await plugin.thumbnails({ ids: batch.map((i) => i.nid), size: 384 });
        batch.forEach((i) => {
          const p = res.thumbs && res.thumbs[i.nid];
          if (p) thumbs.set(i.id, cap.convertFileSrc(p));
        });
        onBatch(batch);
      } catch (e) { /* ignora lote com erro */ }
    }
  }

  function fetchFull(item, original) {
    const cache = original ? originals : fulls;
    if (cache.has(item.id)) return Promise.resolve(cache.get(item.id));
    const job = (original ? 'o:' : 'f:') + item.id;
    if (!fullJobs.has(job)) {
      fullJobs.set(job, plugin.full({ id: item.nid, original }).then((r) => {
        if (r.name && !item.alias) item.name = r.name;
        if (r.mime) item.mime = r.mime;
        const url = cap.convertFileSrc(r.path);
        cache.set(item.id, url);
        return url;
      }).finally(() => fullJobs.delete(job)));
    }
    return fullJobs.get(job);
  }
  const loadFull = (item) => fetchFull(item, false);

  // Nomes dos arquivos em lotes, avisando a cada lote pronto (só iOS)
  async function indexNames(items, onBatch) {
    for (let k = 0; k < items.length; k += NAME_BATCH) {
      const batch = items.slice(k, k + NAME_BATCH);
      try {
        const res = await plugin.names({ ids: batch.map((i) => i.nid) });
        batch.forEach((i) => {
          const name = res.names && res.names[i.nid];
          if (!name) return;
          names.set(i.nid, name);
          if (!i.alias) i.name = name;
        });
        onBatch();
      } catch (e) { /* ignora lote com erro */ }
    }
  }

  return {
    android,
    async: !android,
    async init() {
      try { info = await plugin.info(); } catch (e) { /* mantém padrão */ }
    },
    get systemConfirm() { return !!info.systemDeleteConfirm; },
    // iOS não renomeia arquivos da biblioteca de Fotos: o app guarda um apelido
    get canRename() { return !!info.canRename; },
    async status() { return (await plugin.checkAccess()).status; },
    async request() { return (await plugin.requestAccess()).status; },
    openSettings: () => plugin.openSettings(),
    // limit > 0: só os mais recentes (abre a primeira tela rápido); complete=false nesse caso
    async list(limit = 0) {
      const r = await plugin.list({ limit });
      return { items: (r.items || []).map(toItem), complete: r.complete !== false };
    },
    // iOS: a lista não traz o tamanho do arquivo
    details: android ? null : (i) => plugin.details({ id: i.nid }),
    // guarded: o vídeo vem de um lugar protegido e não pode continuar depois que ele for trancado
    play(i, { queue = [i], index = 0, guarded = () => false, title = (v) => v.name, theme = 'dark' } = {}) {
      const target = (v) => (v.src === 'hidden' ? { hidden: v.nid } : v.src === 'external' ? { token: v.nid } : { id: v.nid });
      return plugin.playVideo({
        ...target(i), // o iPhone toca só o vídeo pedido
        title: title(i),
        theme,
        index,
        queue: queue.map((v) => ({ ...target(v), key: v.id, title: title(v), guarded: guarded(v) }))
      });
    },
    // SHA-256 calculado pelo plugin; no iPhone a lista não traz o tamanho, então não há o que conferir
    digest: android ? async (i) => (await plugin.digest({ id: i.nid, type: i.type })).sha : null,
    // Endereço do arquivo como ele é, sem conversão; aceita leitura por trechos (só Android)
    rawUrl(i) {
      if (!android) return null;
      if (i.src === 'hidden') return `/_dv_hidden/file/${i.nid}`;
      if (i.src === 'external') return `/_dv_external/file/${i.nid}`;
      return `/_dv_media/${i.type}/${i.nid}?m=${i.mod}`;
    },
    // Map id do aparelho -> 'motion' | 'pano', sem abrir as fotos
    specials: android ? async () => {
      const r = await plugin.specials();
      return new Map([...(r.motion || []).map((id) => [id, 'motion']), ...(r.pano || []).map((id) => [id, 'pano'])]);
    } : null,
    // A tela mostra o brilho estendido das fotos Ultra HDR
    get canHdr() { return !!info.hdr; },
    showHdr(i, { title, theme, guarded }) {
      const target = i.src === 'hidden' ? { hidden: i.nid } : i.src === 'external' ? { token: i.nid } : { id: i.nid };
      return plugin.showHdr({ ...target, title, theme, guarded });
    },
    // Vídeo em que o player parou, para o visualizador acompanhar
    playerCurrent: android ? async () => (await plugin.playerCurrent()).key || null : async () => null,
    async rename(i, name) {
      const r = await write('rename', { id: i.nid, type: i.type, name });
      return r.renamed ? r.name : null;
    },
    // guarded: o original está em pasta bloqueada; se a cópia só couber fora dela, falha com o código PROTECTED
    async save(base64, name, mime, near, guarded = false) {
      return write('save', { data: base64, name, mime, near: near ? near.nid : undefined, guarded });
    },
    thumbUrl(i, size) {
      if (i.src === 'hidden') return android ? `/_dv_hidden/thumb/${i.nid}` : i.thumbFile;
      if (i.src === 'external') return `/_dv_external/thumb/${i.nid}`;
      return android ? `/_dv_thumb/${i.type}/${i.nid}?m=${i.mod}${size ? `&s=${size}` : ''}` : thumbs.get(i.id) || null;
    },
    fullUrl(i) {
      if (i.src === 'hidden') return android ? `/_dv_hidden/file/${i.nid}` + (needsConversion(i) ? '?jpeg=1' : '') : i.file;
      if (i.src === 'external') return `/_dv_external/file/${i.nid}` + (needsConversion(i) ? '?jpeg=1' : '');
      // Com a data de modificação no endereço, uma foto alterada não aparece com a imagem antiga
      if (android) return `/_dv_media/${i.type}/${i.nid}?m=${i.mod}` + (needsConversion(i) ? '&jpeg=1' : '');
      return fulls.get(i.id) || null;
    },
    // Versão de maior resolução, quando a normal é reduzida; null se a normal já é o original
    hires(i) {
      if (i.type !== 'image') return Promise.resolve(null);
      if (i.src === 'hidden' || i.src === 'external') {
        if (!android || !needsConversion(i)) return Promise.resolve(null);
        return Promise.resolve(i.src === 'hidden' ? `/_dv_hidden/file/${i.nid}?jpeg=1&hi=1` : `/_dv_external/file/${i.nid}?jpeg=1&hi=1`);
      }
      if (!android) return fetchFull(i, true);
      return Promise.resolve(needsConversion(i) ? `/_dv_media/${i.type}/${i.nid}?jpeg=1&hi=1&m=${i.mod}` : null);
    },
    share: (items) => plugin.share({ items: items.map((i) => ({ id: i.nid, type: i.type })) }),
    // Só no Android: papel de parede ou contato ("attach") e edição em outro app ("edit")
    openWith: android ? (i, mode) => plugin.openWith({ id: i.nid, type: i.type, mode }) : null,
    secure(on) { if (android) plugin.setSecure({ on }).catch(() => {}); },
    // Só no Android, e só nos formatos que o app sabe regravar sem perder nada
    canReplace: (i) => android && i.src === 'device' && /^image\/(jpeg|png)$/i.test(i.mime),
    canDate: (i) => android && i.src === 'device' && /^image\/(jpeg|png|webp)$/i.test(i.mime),
    canTurn: (i) => /^image\/jpeg$/i.test(i.mime),
    async turn(i, degrees) { return !!(await write('rotate', { id: i.nid, degrees, date: i.date })).changed; },
    async setDate(i, date) { return !!(await write('setDate', { id: i.nid, date })).changed; },
    async overwrite(i, base64) { return !!(await write('overwrite', { id: i.nid, data: base64, date: i.date })).changed; },
    get canFavorite() { return !!info.favorites; },
    async favorite(items, value) {
      return !!(await write('favorite', { items: items.map((i) => ({ id: i.nid, type: i.type })), value })).done;
    },
    indexNames: android ? null : indexNames,
    loadThumbs,
    loadFull,
    async remove(items) {
      const r = await write('delete', { items: items.map((i) => ({ id: i.nid, type: i.type })) });
      return !!r.deleted;
    },
    get pick() { return info.pick || null; },
    finishPick: (items) => plugin.finishPick({ items: items.map((i) => ({ id: i.nid, type: i.type })) }),
    // Sem a permissão de localização de mídia, o Android zera o GPS ao entregar o arquivo
    get keepsLocation() { return !android || !!info.originalAccess; },
    async ensureOriginalAccess() {
      if (!android || info.originalAccess) return;
      await plugin.requestOriginalAccess();
      info = await plugin.info();
    },
    // Coordenadas gravadas nos arquivos (só Android): [{ id do aparelho, lat, lon }]
    locations: android ? async (items) => (await plugin.locations({ items: items.map((i) => ({ id: i.nid, type: i.type === 'video' ? 'video' : 'image' })) })).found : null,
    removeEmptyDirs: android ? (paths) => plugin.removeEmptyDirs({ paths }) : null,
    lock: {
      status: () => plugin.lockStatus(),
      create: (secret, kind) => plugin.lockCreate({ secret, kind }),
      verify: (secret, scope) => plugin.lockVerify({ secret, scope }),
      async biometric(scope) { return !!(await plugin.lockBiometric({ scope })).ok; },
      configure: (changes) => plugin.lockConfigure(changes),
      remove: () => plugin.lockRemove(),
      now: (scope) => plugin.lockNow({ scope })
    },
    get trashMode() { return info.trashMode || 'app'; },
    get canManage() { return !!info.canManage; },
    get manageSupported() { return !!info.manageSupported; },
    openManageMedia: () => plugin.openManageMedia(),
    async trash(items, value) {
      const r = await write('trash', { items: items.map((i) => ({ id: i.nid, type: i.type })), value });
      return !!r.deleted;
    },
    move: (plan, album) => write('move', { items: plan.map((p) => planned(p, album)) }),
    copy: (plan, album) => write('copy', { items: plan.map((p) => planned(p, album)) }),
    // No iPhone, "Câmera" e "Screenshots" não são álbuns editáveis
    canEditAlbum: (name) => android || (name !== 'Câmera' && name !== 'Screenshots'),
    async renameAlbum(from, to) { return !!(await write('renameAlbum', { from, to })).done; },
    async deleteAlbum(name) { return !!(await write('deleteAlbum', { name })).done; },
    hide: (items) => write('hide', { items: items.map(describe) }),
    async hiddenList() { return ((await plugin.hiddenList()).items || []).map(toHidden); },
    unhide: (items, exporting) => write('unhide', { ids: items.map((i) => i.nid), export: !!exporting }),
    deleteHidden: (items) => write('deleteHidden', { ids: items.map((i) => i.nid) }),
    takeOpenIntent: android ? async () => (await plugin.takeOpenIntent()).open || null : null,
    // Widgets da tela inicial (só Android)
    widgets: android ? {
      list: () => widgetPlugin.list(),
      save: (id, look) => widgetPlugin.save({ id, look }),
      pin: (size, look) => widgetPlugin.pin({ size, look }),
      clear: (ids) => widgetPlugin.clear({ ids }),
      async takeEdit() { const { id } = await widgetPlugin.takeEdit(); return id == null ? null : id; },
      onChange(fn) { widgetPlugin.addListener('change', fn); },
      onEdit(fn) { widgetPlugin.addListener('edit', fn); }
    } : null,
    get writing() { return writing > 0; },
    // Só no Android: a galeria do aparelho mudou (foto nova, download, exclusão em outro app)
    onChange(fn) { if (android) plugin.addListener('mediaChanged', fn); },
    onOpenIntent(fn) { if (android) plugin.addListener('openIntent', fn); },
    externalItem: (o) => ({
      id: 'x:' + o.token, nid: o.token, src: 'external', type: o.type, mime: o.mime, name: o.name,
      date: Date.now(), mod: 0, album: 'Arquivo externo', size: o.size || 0, w: 0, h: 0, favorite: false, deletedAt: null, duration: null
    }),
    // Esconde as barras do sistema; um gesto na borda as mostra por alguns instantes
    immersive(on, lightNav = false) { if (android) plugin.setImmersive({ on, lightNav }).catch(() => {}); },
    minimize() { if (android) appPlugin.minimizeApp(); },
    onBack(fn) { appPlugin.addListener('backButton', fn); },
    exit() { appPlugin.exitApp(); }
  };
})();

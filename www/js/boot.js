// Roda antes do primeiro paint: política de segurança, tema (evita flash) e proteção da tela de abertura.
(function () {
  var w = window.webkit;
  var androidApp = !!window.androidBridge;
  var native = androidApp || !!(w && w.messageHandlers && w.messageHandlers.bridge);

  // Nada de scripts em linha nem de rede: um nome de arquivo malicioso não vira código, e nada sai do aparelho.
  // WebView muito antiga: o Capacitor injeta a própria ponte em linha, e a política a bloquearia.
  var chrome = /Chrome\/(\d+)/.exec(navigator.userAgent);
  if (!(androidApp && chrome && +chrome[1] < 100)) {
    var csp = document.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy';
    csp.content = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; " +
      "media-src 'self' blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'";
    document.head.appendChild(csp);
  }

  var t = null;
  try { t = localStorage.getItem('dv-theme'); } catch (e) {}
  if (!t) t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  // O tema azul não existe mais
  if (t === 'blue') t = 'light';
  document.documentElement.dataset.theme = t;
  if (native) document.documentElement.classList.add('native');
  document.documentElement.classList.add('booting');

  setTimeout(function () { var b = document.getElementById('boot'); if (b) b.remove(); document.documentElement.classList.remove('booting'); }, 20000);

  // Tela de erro: não depende de app.js nem de styles.css, que podem ser justamente o que falhou
  window.FoldAeroCrash = function (detail) {
    if (document.getElementById('crash') || !document.body) return;
    var box = document.createElement('div');
    box.id = 'crash';
    box.setAttribute('role', 'alertdialog');
    box.style.cssText = 'position:fixed;inset:0;z-index:400;display:grid;place-items:center;padding:20px;overflow:auto;font-family:Frutiger,"Segoe UI",Tahoma,Roboto,sans-serif;background:linear-gradient(160deg,#0a63c9,#1d8be0 45%,#47b6f0 70%,#0b4fa3)';
    var card = document.createElement('div');
    card.style.cssText = 'width:min(380px,100%);border:1px solid rgba(30,70,120,.6);border-radius:8px;background:#f4f8fc;color:#0c2340;box-shadow:0 8px 30px rgba(0,0,0,.45);overflow:hidden';
    var title = document.createElement('div');
    title.textContent = 'FoldAero';
    title.style.cssText = 'padding:8px 12px;font-size:13px;background:linear-gradient(180deg,#dcf0ff,#aad2f5 48%,#8cbeeb 50%,#afd7f8)';
    var body = document.createElement('div');
    body.style.cssText = 'padding:16px 14px;font-size:14px;line-height:1.4';
    var h = document.createElement('h1');
    h.textContent = 'O app não conseguiu abrir';
    h.style.cssText = 'margin:0 0 8px;font-size:18px;font-weight:400;color:#1a3a8f';
    var p = document.createElement('p');
    p.textContent = 'Suas fotos e vídeos não foram alterados. Tente abrir de novo; se continuar, reinicie o aparelho ou atualize o app.';
    p.style.margin = '0';
    body.appendChild(h);
    body.appendChild(p);
    if (detail) {
      var code = document.createElement('p');
      code.textContent = 'Detalhe: ' + String(detail).slice(0, 160);
      code.style.cssText = 'margin:10px 0 0;font-size:12px;color:#556;overflow-wrap:anywhere';
      body.appendChild(code);
    }
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;justify-content:flex-end;padding:10px 12px;background:#e6edf5;border-top:1px solid #c5d3e2';
    var again = document.createElement('button');
    again.textContent = 'Tentar novamente';
    again.style.cssText = 'min-height:40px;padding:0 16px;font:inherit;font-size:14px;border:1px solid #3c7fb1;border-radius:3px;background:linear-gradient(180deg,#f6fbff,#cfe6f8);color:#0c2340';
    again.addEventListener('click', function () { location.reload(); });
    row.appendChild(again);
    card.appendChild(title);
    card.appendChild(body);
    card.appendChild(row);
    box.appendChild(card);
    document.body.appendChild(box);
    again.focus();
  };
  // Algum script não carregou ou quebrou ao ler: app.js nunca chegou a iniciar
  window.addEventListener('load', function () {
    if (!window.FoldAeroStarted) window.FoldAeroCrash('falha ao carregar os arquivos do app');
  });
  // Iniciou mas nunca ficou pronto
  setTimeout(function () {
    if (!document.documentElement.dataset.ready) window.FoldAeroCrash('o carregamento demorou demais');
  }, 60000);
})();

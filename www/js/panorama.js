// Visão em 360°: desenha a foto equirretangular por dentro de uma esfera, com WebGL. Carregado só quando pedido.
window.Panorama = (() => {
  const MAX_TEXTURE = 6144; // acima disso, a memória de vídeo de aparelhos comuns não dá conta
  const FOV = { start: 80, min: 25, max: 100 }; // graus, no maior lado da tela
  const RAD = Math.PI / 180;

  const VERTEX = 'attribute vec2 a; varying vec2 p; void main() { p = a; gl_Position = vec4(a, 0.0, 1.0); }';
  const FRAGMENT = `precision highp float;
    varying vec2 p;
    uniform sampler2D photo;
    uniform vec2 tangent, turn; // tangente do meio campo de visão; giro e inclinação
    uniform vec4 area;
    const float PI = 3.14159265358979;
    void main() {
      vec3 d = normalize(vec3(p * tangent, -1.0));
      float c = cos(turn.y), s = sin(turn.y);
      d = vec3(d.x, d.y * c - d.z * s, d.y * s + d.z * c);
      float u = fract((atan(d.x, -d.z) + turn.x) / (2.0 * PI) + 0.5);
      float v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI;
      vec2 at = (vec2(u, v) - area.xy) / area.zw;
      bool out_ = at.x < 0.0 || at.x > 1.0 || at.y < 0.0 || at.y > 1.0;
      gl_FragColor = out_ ? vec4(0.0, 0.0, 0.0, 1.0) : texture2D(photo, at);
    }`;

  function program(gl) {
    const pr = gl.createProgram();
    [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]].forEach(([type, text]) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      gl.attachShader(pr, s);
    });
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('shader');
    return pr;
  }

  function fitted(img, max) {
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    if (k === 1) return img;
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  // pano: { area: { x, y, w, h }, around, heading }. Devolve os comandos da visão; lança erro se não houver WebGL
  function open(canvas, img, pano) {
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('sem WebGL');
    const { area } = pano;
    const pr = program(gl);
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(pr, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]
      .forEach(([k, v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
    const source = fitted(img, Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), MAX_TEXTURE));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    if (source !== img) source.width = source.height = 0;
    if (gl.getError()) throw new Error('textura');
    const at = (n) => gl.getUniformLocation(pr, n);
    const uTangent = at('tangent'), uTurn = at('turn');
    gl.uniform4f(at('area'), area.x, area.y, area.w, area.h);

    // Limites da parte fotografada, em radianos a partir do meio da esfera
    const west = (area.x - 0.5) * 2 * Math.PI, east = west + area.w * 2 * Math.PI;
    const north = (0.5 - area.y) * Math.PI, south = north - area.h * Math.PI;
    const view = { yaw: pano.heading != null ? pano.heading * RAD : (west + east) / 2, pitch: (north + south) / 2, fov: FOV.start };
    if (area.h >= 0.99) view.pitch = 0;
    let raf = 0, closed = false;

    // Meio campo de visão em cada eixo; num panorama parcial, nunca maior que a foto
    function half() {
      const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1, big = Math.max(w, h);
      const t = Math.tan(view.fov * RAD / 2);
      const x = Math.min(1, area.w * Math.PI < 1.5 ? Math.tan(area.w * Math.PI) / (t * w / big) : 1);
      const y = Math.min(1, area.h * Math.PI / 2 < 1.5 ? Math.tan(area.h * Math.PI / 2) / (t * h / big) : 1);
      const k = Math.min(x, y);
      return [t * k * w / big, t * k * h / big];
    }

    function clamp([tx, ty]) {
      const keep = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));
      const hx = Math.atan(tx), hy = Math.atan(ty);
      view.pitch = area.h >= 0.99 ? keep(view.pitch, -Math.PI / 2, Math.PI / 2) : keep(view.pitch, south + hy, north - hy);
      if (!pano.around) view.yaw = keep(view.yaw, west + hx, east - hx);
      else view.yaw = ((view.yaw + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    }

    function draw() {
      raf = 0;
      if (closed) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      const t = half();
      clamp(t);
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uTangent, t[0], t[1]);
      gl.uniform2f(uTurn, view.yaw, view.pitch);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    const paint = () => { if (!raf && !closed) raf = requestAnimationFrame(draw); };
    const resized = new ResizeObserver(paint);
    resized.observe(canvas);
    paint();

    return {
      view,
      paint,
      // Arraste em pixels: a imagem acompanha o dedo
      drag(dx, dy) {
        const [tx, ty] = half();
        view.yaw -= dx / canvas.clientWidth * 2 * Math.atan(tx);
        view.pitch += dy / canvas.clientHeight * 2 * Math.atan(ty);
        paint();
      },
      zoom(k) {
        view.fov = Math.max(FOV.min, Math.min(FOV.max, view.fov / k));
        paint();
      },
      close() {
        closed = true;
        cancelAnimationFrame(raf);
        resized.disconnect();
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext(); // devolve a memória de vídeo na hora
      }
    };
  }

  return { open };
})();

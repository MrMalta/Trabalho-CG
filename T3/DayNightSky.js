import * as THREE from 'three';

/* =====================================================================
 *  SKYSPHERE DIA/NOITE ANIMADA (ShaderMaterial)  --  versão 2
 *
 *  O QUE TEM:
 *   - imagem de dia e de noite com transição (uMix)         [já existia]
 *   - ondulação de nuvens/água da imagem, ligável (uOnda)    [já existia]
 *   - brilhos na água (dia)                                  [já existia]
 *   - ESTRELAS v2: camadas, cores, magnitudes, cintilação    [novo]
 *   - ASTRO (sol de dia / lua à noite) que segue a sua luz   [novo]
 *   - NUVENS procedurais (fbm) com vento, clima e luz        [novo]
 *   - PÔR DO SOL: brilho laranja perto do horizonte          [novo]
 *   - NÉVOA no horizonte (opcional)                          [novo]
 *
 *  Uso:
 *    const sky = await DayNightSky.create('texturas/panorama.png');
 *    scene.add(sky.mesh);
 *
 *    // todo frame, depois de mover a câmera e a luz, antes do render:
 *    sky.seguirLuz(minhaLuz);      // astro, cor e brilho acompanham a luz
 *    sky.update(camera, delta);
 *
 *    sky.setTarget(1);             // 0 = dia, 1 = noite
 *    sky.setNublado(0.8);          // 0 = limpo, 1 = fechado
 *    sky.setVento(2);              // 1 = normal
 *    sky.setRotacao(0.02);         // giro do céu inteiro (rad/s). 0 = parado
 *    sky.uniforms.uOnda.value = 0; // para a ondulação da imagem
 * ===================================================================== */

const VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;   // o cubo está centrado na câmera: posição = direção do olhar
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position.z = gl_Position.w * 0.9999;   // sempre no fundo, não depende do "far"
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D uDia;
  uniform sampler2D uNoite;
  uniform float uMix;      // 0 = dia, 1 = noite
  uniform float uTime;     // segundos
  uniform float uRot;      // giro do céu (rad)
  uniform float uAgua;     // 1 = panorama com água no horizonte; 0 = terra
  uniform float uOnda;     // 1 = imagem ondulando; 0 = parada

  uniform vec4  uPlanoDia;   // região da textura usada na projeção plana do zênite
  uniform vec4  uPlanoNoite; // (vMin, vAltura, larguraPx, alturaPx)
  uniform float uPlanar;     // 1 = zênite por projeção plana (createFotos)

  uniform vec3  uSolDir;   // direção PARA o astro (vem da sua luz)
  uniform vec3  uSolCor;   // cor da luz
  uniform float uSolForca; // intensidade da luz (0..~1.5)
  uniform float uDisco;    // 1 = desenha disco procedural; 0 = só halo (a imagem já tem o astro)

  uniform float uNuvens;   // força das nuvens procedurais (0 = desligadas)
  uniform float uNublado;  // 0 = limpo, 1 = fechado
  uniform vec3  uNuvemOff; // deslocamento acumulado pelo vento

  uniform float uNevoa;    // força da névoa no horizonte (0 = desligada)
  uniform vec3  uNevoaCor;

  varying vec3 vDir;

  const float PI = 3.14159265359;

  /* ------------------------- utilidades ------------------------- */

  float hash(vec2 p) {   // número "aleatório" estável a partir de uma coordenada
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise3(vec3 x) {   // ruído suave 3D (interpola 8 cantos de cubo)
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
          mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
          mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y),
      f.z);
  }

  float fbm(vec3 p) {   // 4 camadas de ruído: detalhe grande + pequeno
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * noise3(p); p *= 2.0; a *= 0.5; }
    return v;
  }

  /* ---------------------- imagem + animação ---------------------- */

  // Distorce levemente as coordenadas da imagem ao longo do tempo.
  // (as frequências em az são inteiras: a ondulação fecha a volta de 360° sem emenda)
  vec2 animarUV(vec2 uv, float az, float elev, float ceu, float agua, float t) {
    float k = uOnda;
    uv.x += (sin(az * 5.0 + elev * 8.0 + t * 0.35) + sin(az * 11.0 - elev * 5.0 + t * 0.23)) * 0.002 * ceu * k;
    uv.y += sin(az * 7.0 + t * 0.30) * 0.0015 * ceu * k;
    uv.x += sin(elev * 260.0 + az * 30.0 + t * 1.4) * 0.0006 * agua * k;
    return uv;
  }

  // ZÊNITE: a projeção equirretangular estica a imagem na horizontal por 1/cos(elevação),
  // então perto do zênite tudo vira risco. Lá em cima trocamos por uma projeção PLANA
  // (olhando o céu de baixo para cima), que não distorce, e misturamos entre as duas.
  float pesoZenite(float elev) { return smoothstep(0.45, 1.0, elev) * uPlanar; }

  vec3 zenitePlano(sampler2D tex, vec4 pl, vec3 d) {
    float pxPorRad = pl.z / (2.0 * PI);                       // px da textura por radiano
    vec2 px = d.xz / (d.y + 0.3) * pxPorRad * 1.3;            // 1.3 = 1 + 0.3: mesma escala do equirretangular
    vec2 m = 1.0 - abs(fract(px / pl.zw * 0.5) * 2.0 - 1.0);  // espelha nas bordas (sem emenda)
    return texture2D(tex, vec2(m.x, pl.x + pl.y * m.y)).rgb;
  }

  vec3 skyDia(vec3 d, vec2 uv, float az, float elev, float ceu, float agua, float t) {
    vec3 c = texture2D(uDia, animarUV(uv, az, elev, ceu, agua, t)).rgb;
    float zen = pesoZenite(elev);
    if (zen > 0.0) c = mix(c, zenitePlano(uDia, uPlanoDia, d), zen);

    // brilhos do sol cintilando: só nos pontos claros da água
    float luma = dot(c, vec3(0.299, 0.587, 0.114));
    float refletido = smoothstep(0.35, 0.8, luma) * agua;
    float cintila = pow(max(0.0, sin(az * 180.0 + elev * 500.0 + t * 2.5)
                               * sin(az * 97.0 - elev * 310.0 - t * 1.7)), 6.0);
    return c + cintila * refletido * 0.6;
  }

  /* --------------------------- estrelas --------------------------- */

  // Uma camada de estrelas. n = linhas de células entre -90° e +90° (célula ~ 180°/n).
  // dens = fração de células com estrela; raio = tamanho (mantenha <= 0.18).
  // Perto do zênite os círculos de elevação ficam menores, então cada linha tem MENOS células
  // (nx ~ cos(elevação)): a célula continua ~quadrada em graus e a estrela fica redonda em
  // qualquer ponto do céu. A estrela tem uma "janela" que a zera antes da borda da célula.
  vec3 camadaEstrelas(float az, float elev, float n, float dens, float raio, float t) {
    float py = (elev / PI + 0.5) * n;
    float row = floor(py);
    float fy = py - row;
    float elevC = ((row + 0.5) / n - 0.5) * PI;               // elevação do centro da linha
    float nx = max(1.0, floor(2.0 * n * cos(elevC) + 0.5));   // células nessa linha
    float px = (az / (2.0 * PI) + 0.5) * nx;
    float col = floor(px);
    float fx = px - col;

    vec2 cel = vec2(mod(col, nx) + n * 17.0, row);            // + n*17: cada camada sorteia diferente
    if (hash(cel) < 1.0 - dens) return vec3(0.0);             // célula sem estrela

    vec2 pos = 0.3 + 0.4 * vec2(hash(cel + 7.1), hash(cel + 3.3));
    float larg = (2.0 * n / nx) * cos(elev);                  // largura/altura da célula (~1)
    float dd = length(vec2((fx - pos.x) * larg, fy - pos.y));

    float mag = pow(hash(cel + 21.3), 3.0);                   // maioria fraca, poucas fortes
    float r = min(raio * (0.5 + mag), 0.26);                  // as fortes também são maiores

    float nucleo = pow(1.0 - smoothstep(0.0, r, dd), 2.0);
    float halo   = exp(-dd * dd / (r * r * 5.0)) * 0.35 * mag;
    float janela = 1.0 - smoothstep(0.18, 0.27, dd);          // zera antes da borda da célula

    float temp = hash(cel + 9.7);                             // cor por temperatura
    vec3 cor = mix(vec3(0.6, 0.75, 1.0), vec3(1.0, 0.96, 0.88), smoothstep(0.0, 0.6, temp));
    cor = mix(cor, vec3(1.0, 0.7, 0.5), smoothstep(0.85, 1.0, temp));

    float vel = 1.5 + hash(cel + 11.7) * 4.0;                 // cintilação irregular
    float fase = hash(cel + 5.9) * 50.0;
    float pisca = 0.75 + 0.25 * sin(t * vel + fase) * sin(t * vel * 0.37 + fase * 1.7);

    return cor * (nucleo + halo) * janela * (0.4 + 1.8 * mag) * pisca;
  }

  vec3 skyNoite(vec3 d, vec2 uv, float az, float elev, float ceu, float agua, float t) {
    vec3 c = texture2D(uNoite, animarUV(uv, az, elev, ceu, agua, t)).rgb;
    float zen = pesoZenite(elev);
    if (zen > 0.0) c = mix(c, zenitePlano(uNoite, uPlanoNoite, d), zen);

    // com a foto de estrelas, a primeira camada é opcional (comente se ficar estrelas demais)
    vec3 estrelas = camadaEstrelas(az, elev, 120.0, 0.10, 0.12, t)   // muitas, pequenas, fracas
                  + camadaEstrelas(az, elev,  60.0, 0.08, 0.14, t)   // médias
                  + camadaEstrelas(az, elev,  30.0, 0.06, 0.12, t);  // poucas, grandes e brilhantes

    // só aparecem onde o céu está escuro (não sobre nuvens da imagem) e longe do horizonte
    float luma = dot(c, vec3(0.299, 0.587, 0.114));
    float escuro = 1.0 - smoothstep(0.04, 0.15, luma);
    float alto = smoothstep(0.1, 0.4, elev);
    return c + estrelas * escuro * alto * (1.0 - uNublado);
  }

  /* ------------------------ astro (sol/lua) ------------------------ */

  // Um só astro, na direção da sua luz: de dia parece sol, à noite parece lua
  // (a cor vem da luz, então o halo muda junto com ela).
  vec3 astro(vec3 d) {
    float s = max(dot(d, uSolDir), 0.0);
    float acimaDoHorizonte = smoothstep(-0.05, 0.05, d.y);

    float disco = smoothstep(0.9990, 0.9996, s) * uDisco * acimaDoHorizonte;
    float halo  = pow(s, 80.0) * 0.5 + pow(s, 8.0) * 0.15;   // fino + largo

    float encoberto = 1.0 - uNublado * 0.7;                  // nublado esconde o astro
    return uSolCor * (disco * 1.5 + halo) * uSolForca * encoberto;
  }

  /* --------------------------- nuvens --------------------------- */

  vec3 nuvens(vec3 cor, vec3 d) {
    if (d.y < 0.02 || uNuvens <= 0.0) return cor;            // só acima do horizonte

    vec3 p = d * 3.0 + uNuvemOff;                            // 3.0 = tamanho; vento = offset
    float n  = fbm(p);
    float n2 = fbm(p + uSolDir * 0.12);                      // densidade um passo em direção ao sol

    // O fbm fica quase todo entre 0.25 e 0.65 (mediana ~0.42, máximo ~0.73), então o corte
    // precisa ficar perto de 0.42: céu limpo ~30% coberto; nublado=1 ~95% coberto.
    float lo = mix(0.42, 0.22, uNublado);
    float massa = smoothstep(lo, lo + 0.12, n)
                * smoothstep(0.02, 0.25, d.y) * uNuvens;

    // se há MENOS nuvem na direção do sol, esta parte está iluminada
    float luz = clamp(0.5 + (n - n2) * 4.0, 0.0, 1.0);

    vec3 corLuz    = mix(vec3(1.0), vec3(0.20, 0.24, 0.38), uMix) * mix(vec3(1.0), uSolCor, 0.5);
    vec3 corSombra = mix(vec3(0.55, 0.60, 0.70), vec3(0.03, 0.04, 0.09), uMix) * (1.0 - 0.4 * uNublado);
    vec3 nc = mix(corSombra, corLuz, luz);

    // borda prateada nas nuvens finas perto do astro
    float s = max(dot(d, uSolDir), 0.0);
    float borda = 1.0 - smoothstep(lo, lo + 0.25, n);
    nc += uSolCor * pow(s, 6.0) * borda * 0.6 * uSolForca;

    return mix(cor, nc, massa * 0.95);
  }

  /* -------------------- pôr do sol e névoa -------------------- */

  vec3 poente(vec3 d) {
    // quanto mais perto do horizonte está o astro, mais forte o efeito
    float baixo = 1.0 - smoothstep(0.0, 0.35, abs(uSolDir.y));
    float faixa = 1.0 - smoothstep(0.0, 0.4, abs(d.y));      // forte perto do horizonte
    float lado  = pow(max(dot(d, uSolDir), 0.0), 3.0);       // forte do lado do astro
    vec3 laranja = mix(vec3(1.0, 0.45, 0.2), uSolCor, 0.3);
    return laranja * faixa * lado * baixo * 0.6 * (1.0 - uNublado * 0.5);
  }

  vec3 nevoa(vec3 cor, vec3 d) {
    float faixa = 1.0 - smoothstep(0.0, 0.25, abs(d.y));
    return mix(cor, uNevoaCor, faixa * uNevoa);
  }

  /* ----------------------------- main ----------------------------- */

  void main() {
    vec3 d = normalize(vDir);
    float az = atan(d.x, -d.z) + uRot;               // centro da imagem fica na direção -Z
    float elev = asin(clamp(d.y, -1.0, 1.0));        // 0 = horizonte
    vec2 uv = vec2(az / (2.0 * PI) + 0.5, elev / PI + 0.5);

    float ceu  = smoothstep(0.15, 0.5, elev);                      // 0 no horizonte, 1 no alto
    float agua = (1.0 - smoothstep(-0.30, -0.03, elev)) * uAgua;   // 1 na água, 0 no horizonte

    vec3 dia   = skyDia(d, uv, az, elev, ceu, agua, uTime);
    vec3 noite = skyNoite(d, uv, az, elev, ceu, agua, uTime);

    // ---- receita: do fundo para a frente (o que vem depois pinta por cima) ----
    vec3 cor = mix(dia, noite, uMix);   // 1. imagem (+ estrelas)
    cor += astro(d);                    // 2. sol / lua
    cor = nuvens(cor, d);               // 3. nuvens (cobrem o astro)
    cor += poente(d);                   // 4. brilho do pôr do sol
    cor = nevoa(cor, d);                // 5. névoa do horizonte

    gl_FragColor = vec4(cor, 1.0);
    #include <colorspace_fragment>
  }
`;

export class DayNightSky {
  static async create(url, options = {}) {
    const opts = {
      faixaAltura: 466,    // altura de cada faixa (px), sem a linha branca do meio
      diaY: 0,             // y onde começa a faixa do dia
      noiteY: 475,         // y onde começa a faixa da noite
      blendEmenda: 100,    // px usados para esconder a emenda esquerda/direita
      horizonteY: 280,     // linha (dentro da faixa) onde está o horizonte da água
      fade: 90,            // px de transição até a cor sólida acima/abaixo da imagem
      velocidade: 3.0,     // mesma da Iluminacao (transitionSpeed = 3)
      rotacaoY: 0,         // gira o céu (radianos)
      rotacaoVel: 0.012,   // velocidade do giro contínuo (rad/s): volta completa em ~8 min
      ...options,
    };
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Erro ao carregar ' + url));
      i.src = url;
    });
    return new DayNightSky(
      DayNightSky._equirect(img, opts.diaY, opts),
      DayNightSky._equirect(img, opts.noiteY, opts),
      { agua: 1, ...opts });
  }

  /**
   * Duas imagens equirretangulares 2:1 prontas (uma de dia, outra de noite), horizonte no meio.
   *   const sky = await DayNightSky.createEquirect('texturas/sky_dia.jpg', 'texturas/sky_noite.jpg');
   */
  static async createEquirect(urlDia, urlNoite, options = {}) {
    const opts = { velocidade: 3.0, rotacaoY: 0, rotacaoVel: 0.012, agua: 0, ...options };
    const carregar = (url) => new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Erro ao carregar ' + url));
      i.src = url;
    });
    const [dia, noite] = await Promise.all([carregar(urlDia), carregar(urlNoite)]);
    return new DayNightSky(DayNightSky._textura(dia), DayNightSky._textura(noite), opts);
  }

  /**
   * Para FOTOS comuns (não panoramas 360°): uma de dia e outra de noite, com a linha do
   * horizonte na parte de baixo da foto.
   *   - cada foto é espelhada lado a lado (foto + foto invertida): fecha os 360° SEM emenda
   *     e faz os ~2000 px da foto cobrirem só 180° (o dobro da nitidez de esticar em 360°);
   *   - o fundo da foto vira o horizonte; abaixo dele entra uma cor sólida (a da borda da foto).
   *   const sky = await DayNightSky.createFotos('texturas/ceu_dia.jpg', 'texturas/ceu_noite.jpg');
   * options.diaCorte = quantas linhas da foto do dia usar (corta o mar; 1070 serve para a 4488.jpg)
   */
  static async createFotos(urlDia, urlNoite, options = {}) {
    const carregar = (url) => new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Erro ao carregar ' + url));
      i.src = url;
    });
    const [dia, noite] = await Promise.all([carregar(urlDia), carregar(urlNoite)]);

    const base = {
      velocidade: 3.0, rotacaoY: 0,
      rotacaoVel: 0.012,         // céu girando devagar (as nuvens da foto "andam" pelo horizonte)
      agua: 0, onda: 0,          // sem efeito de água e sem ondulação (são fotos estáticas)
      blendEmenda: 0,            // a emenda já é resolvida pelo espelhamento
      planar: true,              // zênite em projeção plana (sem a distorção de olhar para cima)
      fade: 120,
      diaCorte: 1070,
      ...options,
    };
    const hDia = Math.min(base.diaCorte, dia.height);
    const hNoite = noite.height;

    const texDia = DayNightSky._equirect(DayNightSky._espelhar(dia), 0,
      { ...base, faixaAltura: hDia, horizonteY: hDia });
    const texNoite = DayNightSky._equirect(DayNightSky._espelhar(noite), 0,
      { ...base, faixaAltura: hNoite, horizonteY: hNoite });
    return new DayNightSky(texDia, texNoite, base);
  }

  /** foto + foto espelhada (largura dobrada): a borda direita encaixa na esquerda. */
  static _espelhar(img) {
    const cv = document.createElement('canvas');
    cv.width = img.width * 2; cv.height = img.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    ctx.save();
    ctx.translate(cv.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
    return cv;
  }

  static _textura(img) {
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter;   // sem mipmap: evita linha na emenda do atan()
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  constructor(texDia, texNoite, opts) {
    this.opts = opts;
    this.factor = 0;   // 0 = dia, 1 = noite
    this.target = 0;
    this.tempo = 0;

    this.nublado = opts.nublado ?? 0;        // valor atual (suavizado)
    this.nubladoAlvo = this.nublado;
    this.vento = opts.vento ?? 1;            // 1 = velocidade normal das nuvens
    this.rot = opts.rotacaoY ?? 0;           // giro atual do céu (rad), acumulado a cada frame
    this.rotVel = opts.rotacaoVel ?? 0;      // velocidade do giro (rad/s)

    this._pos = new THREE.Vector3();
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();

    this.uniforms = {
      uDia: { value: texDia },
      uNoite: { value: texNoite },
      uMix: { value: 0 },
      uTime: { value: 0 },
      uRot: { value: opts.rotacaoY },
      uAgua: { value: opts.agua ?? 1 },
      uOnda: { value: opts.onda ?? 1 },
      uPlanoDia:   { value: texDia.userData.plano   ?? new THREE.Vector4(0, 1, 1, 1) },
      uPlanoNoite: { value: texNoite.userData.plano ?? new THREE.Vector4(0, 1, 1, 1) },
      uPlanar: { value: opts.planar ? 1 : 0 },

      // astro (sol/lua): atualizados por seguirLuz()
      uSolDir: { value: new THREE.Vector3(0, 1, 0) },
      uSolCor: { value: new THREE.Color(1, 0.9, 0.7) },
      uSolForca: { value: 1 },
      // false = só halo (a imagem já tem sol e lua pintados). true = desenha o disco também.
      uDisco: { value: opts.discoAstros ? 1 : 0 },

      // nuvens procedurais
      uNuvens: { value: opts.nuvens ?? 1.0 },   // 0 desliga
      uNublado: { value: this.nublado },
      uNuvemOff: { value: new THREE.Vector3() },

      // névoa do horizonte (0 = desligada)
      uNevoa: { value: opts.nevoa ?? 0 },
      uNevoaCor: { value: new THREE.Color(0.7, 0.75, 0.8) },
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.BackSide,
      depthTest: false,    // sempre ao fundo
      depthWrite: false,
      fog: false,
    });

    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    this.mesh.userData.noShadow = true;   // a Iluminacao não liga sombra nele
    this.mesh.userData.noCast = true;
  }

  /** Recorta a faixa, esconde a emenda e monta a textura equirretangular completa (360° x 180°). */
  static _equirect(img, y0, opts) {
    const { faixaAltura: h, blendEmenda: B, horizonteY, fade } = opts;
    const W = img.width;
    const outW = W - B;

    const src = document.createElement('canvas');
    src.width = W; src.height = h;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(img, 0, y0, W, h, 0, 0, W, h);
    const s = sctx.getImageData(0, 0, W, h).data;

    // faixa com a emenda esquerda/direita misturada
    const strip = document.createElement('canvas');
    strip.width = outW; strip.height = h;
    const stctx = strip.getContext('2d');
    const out = stctx.createImageData(outW, h);
    const o = out.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < outW; x++) {
        const i = (y * outW + x) * 4, head = (y * W + x) * 4;
        if (x < B) {
          const t = x / B, tail = (y * W + (W - B + x)) * 4;
          for (let c = 0; c < 3; c++) o[i + c] = s[tail + c] * (1 - t) + s[head + c] * t;
        } else {
          for (let c = 0; c < 3; c++) o[i + c] = s[head + c];
        }
        o[i + 3] = 255;
      }
    }
    stctx.putImageData(out, 0, 0);

    // cor média das 10 linhas do topo e do fundo
    const media = (yIni, yFim) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = yIni; y < yFim; y++) for (let x = 0; x < outW; x++) {
        const i = (y * outW + x) * 4; r += o[i]; g += o[i + 1]; b += o[i + 2]; n++;
      }
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    };
    const topo = media(0, 10), fundo = media(h - 10, h);

    // equirretangular completa: largura outW => altura outW/2 (180°), mesma escala em px/grau
    const H = Math.round(outW / 2);
    const cv = document.createElement('canvas');
    cv.width = outW; cv.height = H;
    const ctx = cv.getContext('2d');

    // o horizonte da imagem (linha horizonteY) vai para o meio da textura (elevação 0°)
    const yTop = Math.round(H / 2 - horizonteY);
    const yBot = yTop + h;
    ctx.drawImage(strip, 0, yTop);

    const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
    if (yTop > 0) {                       // acima da imagem: cor sólida que esvanece para dentro
      const f = Math.min(yTop + fade, H);
      const g = ctx.createLinearGradient(0, 0, 0, f);
      g.addColorStop(0, rgba(topo, 1));
      g.addColorStop(yTop / f, rgba(topo, 1));
      g.addColorStop(1, rgba(topo, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, outW, f);
    }
    if (yBot < H) {                       // abaixo da imagem
      const f0 = Math.max(yBot - fade, 0);
      const g = ctx.createLinearGradient(0, f0, 0, H);
      g.addColorStop(0, rgba(fundo, 0));
      g.addColorStop((yBot - f0) / (H - f0), rgba(fundo, 1));
      g.addColorStop(1, rgba(fundo, 1));
      ctx.fillStyle = g;
      ctx.fillRect(0, f0, outW, H - f0);
    }

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;          // a ondulação pode passar da borda
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter;        // sem mipmap: evita linha na emenda do atan()
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    // região da textura (só imagem, sem as cores sólidas nem o brilho do horizonte) que a
    // projeção plana do zênite usa: o 45% de cima da parte visível da foto
    const visTop = Math.max(yTop, 0), visBot = Math.min(yBot, H);
    const rA = visTop, rB = visTop + 0.45 * (visBot - visTop);
    tex.userData.plano = new THREE.Vector4(1 - rB / H, (rB - rA) / H, outW, rB - rA);
    return tex;
  }

  /* ------------------------- dia / noite ------------------------- */

  get isNight() { return this.target === 1; }
  toggle() { this.target = this.target === 0 ? 1 : 0; }
  setTarget(v) { this.target = THREE.MathUtils.clamp(v, 0, 1); }
  setInstant(v) {
    this.factor = this.target = THREE.MathUtils.clamp(v, 0, 1);
    this.uniforms.uMix.value = this.factor;
  }

  /* --------------------------- clima --------------------------- */

  /** 0 = céu limpo, 1 = fechado. A mudança é suave (ou instantânea com instantaneo = true). */
  setNublado(v, instantaneo = false) {
    this.nubladoAlvo = THREE.MathUtils.clamp(v, 0, 1);
    if (instantaneo) this.nublado = this.nubladoAlvo;
  }

  /** Velocidade com que a imagem do céu gira em volta do jogador (rad/s). 0 = parado. */
  setRotacao(v) { this.rotVel = v; }

  /** 1 = vento normal, 0 = nuvens paradas, 3 = tempestade. */
  setVento(v) { this.vento = Math.max(0, v); }

  /** Copia a cor da névoa da cena (scene.fog) e liga o efeito. */
  seguirNevoa(fog, forca = 0.6) {
    if (!fog) { this.uniforms.uNevoa.value = 0; return; }
    this.uniforms.uNevoaCor.value.copy(fog.color);
    this.uniforms.uNevoa.value = forca;
  }

  /* --------------------------- luz --------------------------- */

  /**
   * Faz o astro do céu acompanhar a sua DirectionalLight (direção, cor e intensidade).
   * Chame todo frame, depois de a luz ser atualizada.
   */
  seguirLuz(luz) {
    luz.getWorldPosition(this._v1);
    luz.target.getWorldPosition(this._v2);
    this.uniforms.uSolDir.value.subVectors(this._v1, this._v2).normalize();
    this.uniforms.uSolCor.value.copy(luz.color);
    this.uniforms.uSolForca.value = THREE.MathUtils.clamp(luz.intensity, 0, 1.5);
  }

  /** Todo frame, DEPOIS de mover a câmera e ANTES do render. */
  update(camera, delta) {
    this.tempo += delta;

    // dia <-> noite (suavização exponencial: mesma duração em qualquer FPS)
    this.factor = THREE.MathUtils.lerp(
      this.factor, this.target, 1 - Math.exp(-this.opts.velocidade * delta)
    );
    this.nublado = THREE.MathUtils.lerp(
      this.nublado, this.nubladoAlvo, 1 - Math.exp(-0.5 * delta)
    );

    // o vento ACUMULA o deslocamento (se usasse vento * tempo, mudar o vento faria as nuvens "pularem")
    const off = this.uniforms.uNuvemOff.value;
    off.x += this.vento * 0.02 * delta;
    off.z += this.vento * 0.01 * delta;

    // giro contínuo da imagem (acumula, como o vento; mantém o valor em 0..2π para não perder precisão)
    this.rot = (this.rot + this.rotVel * delta) % (Math.PI * 2);
    this.uniforms.uRot.value = this.rot;

    this.uniforms.uMix.value = this.factor;
    this.uniforms.uTime.value = this.tempo;
    this.uniforms.uNublado.value = this.nublado;

    camera.getWorldPosition(this._pos);   // posição MUNDIAL (a câmera é filha do playerMesh)
    this.mesh.position.copy(this._pos);
  }
}

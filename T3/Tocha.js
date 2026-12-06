import * as THREE from 'three';
import { aplicarTextura, texturas } from './Texturas.js';

/* =====================================================================
 *  TOCHAS COM FOGO (shader gerado neste arquivo)
 *
 *  Cada tocha tem:
 *   1) um modelo 3D feito por código (cabo de madeira texturizado + suporte de ferro);
 *   2) uma chama com ShaderMaterial (billboard + ruído fbm animado, mistura aditiva);
 *   3) uma luz pontual (PointLight) que tremula junto com a chama.
 *
 *  Como funciona o fogo (resumo para a apresentação):
 *   - A chama é um quadrado (PlaneGeometry) que SEMPRE olha para a câmera. O vertex shader
 *     faz isso: pega o centro do objeto no espaço da câmera e soma o deslocamento do vértice
 *     (position.xy * escala) ali, sem usar a rotação do objeto.
 *   - O fragment shader desenha a chama "no pixel": uma forma que afunila com a altura,
 *     deformada por ruído que sobe com o tempo (uTime), e cortada no topo por outro ruído.
 *     A densidade resultante escolhe a cor (vermelho -> laranja -> amarelo -> quase branco)
 *     e a transparência.
 *   - Duas chamas por tocha: a externa (grande, vermelha/laranja) e o núcleo (menor,
 *     amarelo). O tamanho é só a escala do quadrado, então a mesma chama serve para
 *     tochas pequenas ou grandes.
 *
 *  Uso (ver Main.js):
 *    tochas = instalarTochas(castle, interior);    // DEPOIS de criar o castelo
 *    tochas.update(delta, elapsedTime, playerPos); // todo frame
 *    tochas.setNoite(luz.isNight);                 // luz mais forte à noite
 *
 *  LUZES: o castelo tem dezenas de tochas e o MeshLambertMaterial calcula TODAS as luzes
 *  pontuais em cada pixel. Por isso as chamas existem em todas as tochas, mas as PointLights
 *  vêm de um conjunto fixo (LUZES_ATIVAS) que acompanha as tochas mais próximas do jogador:
 *  cada tocha perto ganha uma luz (com fade suave) e a luz volta para o conjunto ao se afastar.
 *  O número de luzes na cena nunca muda, então o three não recompila shaders no meio do jogo.
 * ===================================================================== */

// ------------------------------- SHADER DO FOGO -------------------------------
const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    // escala do objeto (largura/altura da chama), lida da matriz do modelo
    float sx = length(modelMatrix[0].xyz);
    float sy = length(modelMatrix[1].xyz);
    // billboard: centro no espaço da câmera + deslocamento do vértice (base ancorada em y = 0)
    vec4 centro = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    centro.xy += vec2(position.x * sx, position.y * sy);
    gl_Position = projectionMatrix * centro;
  }
`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;      // diferente em cada tocha: as chamas não ficam sincronizadas
  uniform float uNucleo;    // 0 = chama externa, 1 = núcleo (mais amarelo/branco)
  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p *= 2.02;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    float t = uTime * (1.0 + uNucleo * 0.35) + uSeed * 10.0;
    float x = (vUv.x - 0.5) * 2.0;     // -1 .. 1 (0 = eixo da chama)
    float y = vUv.y;                   // 0 (base) .. 1 (ponta)

    // dois ruídos subindo com o tempo: um deforma o lado, outro corrói a ponta
    float n1 = fbm(vec2(vUv.x * 3.0 + uSeed, vUv.y * 2.0 - t * 1.8));
    float n2 = fbm(vec2(vUv.x * 6.0 + 5.0, vUv.y * 4.0 - t * 2.6));

    // a chama balança mais quanto mais alto
    x += (n1 - 0.5) * 0.8 * y + sin(t * 3.0 + uSeed * 6.0) * 0.07 * y;

    // largura: larga na base, afunila até a ponta
    float largura = mix(0.75, 0.08, pow(y, 0.8));
    float forma = 1.0 - smoothstep(0.0, 1.0, abs(x) / largura);

    // ponta irregular (corte por ruído) e base suave
    float topo = 1.0 - smoothstep(0.55, 1.0, y + (n2 - 0.5) * 0.5);
    float base = smoothstep(0.0, 0.06, y);

    float dens = forma * topo * base;
    dens = smoothstep(0.08, 0.7, dens);
    dens *= 1.0 - y * 0.35;            // mais fraca (mais vermelha) no alto

    // cor pela densidade: borda vermelha -> laranja -> amarelo -> centro quase branco
    vec3 vermelho = vec3(0.85, 0.12, 0.02);
    vec3 laranja  = vec3(1.00, 0.50, 0.05);
    vec3 amarelo  = vec3(1.00, 0.85, 0.35);
    vec3 cor = mix(vermelho, laranja, smoothstep(0.15, 0.5, dens));
    cor = mix(cor, amarelo, smoothstep(0.5, 0.9, dens));
    cor = mix(cor, vec3(1.0, 0.95, 0.8), uNucleo * smoothstep(0.6, 1.0, dens));
    cor += vec3(0.0, 0.05, 0.25) * (1.0 - smoothstep(0.0, 0.12, y)) * dens;   // base azulada sutil

    gl_FragColor = vec4(cor, dens * 0.9);   // mistura aditiva: rgb * alfa é somado à cena
  }
`;

let _geoChama = null;
function geometriaChama() {
    if (!_geoChama) {
        _geoChama = new THREE.PlaneGeometry(1, 1);
        _geoChama.translate(0, 0.5, 0);      // base em y = 0, ponta em y = 1
    }
    return _geoChama;
}

function materialChama(seed, nucleo) {
    return new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uSeed: { value: seed }, uNucleo: { value: nucleo } },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,                   // a chama não "esconde" o que está atrás dela
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
    });
}

// ------------------------------- MATERIAIS DO MODELO -------------------------------
let _mats = null;
function materiais() {
    if (_mats) return _mats;
    const madeira = new THREE.MeshLambertMaterial({ color: 0x6b4a2b });
    if (texturas.madeira) aplicarTextura(madeira, 'madeira', { tile: 0.6, normalScale: 0.8 });
    _mats = {
        madeira,
        ferro: new THREE.MeshLambertMaterial({ color: 0x2b2b30 }),
        ferroDuplo: new THREE.MeshLambertMaterial({ color: 0x2b2b30, side: THREE.DoubleSide }),   // copa aberta
    };
    return _mats;
}

const COR_LUZ = 0xff8c3a;
const mesh = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    return m;
};

// ------------------------------- TOCHA -------------------------------
export class Tocha {
    /**
     * @param {Object} o
     * @param {'parede'|'poste'} o.tipo  parede = fixada na parede; poste = em pé no chão
     * @param {THREE.Vector3} o.position parede: ponto de contato com a parede | poste: ponto no chão
     * @param {number} o.yaw             direção para onde a tocha "olha" (rad): na parede, o lado
     *                                   de fora dela; é a rotação em Y com +Z local = (sin yaw, cos yaw)
     * @param {boolean} o.luz            cria a luz pontual (padrão true)
     * @param {number} o.intensidade     intensidade da luz
     * @param {number} o.alcance         distância máxima da luz (m)
     * @param {number} o.corLuz          cor da luz
     */
    constructor({
        tipo = 'parede', position = new THREE.Vector3(), yaw = 0,
        luz = true, intensidade = 10, alcance = 14, corLuz = COR_LUZ,
    } = {}) {
        const m = materiais();
        this.tipo = tipo;
        this.seed = Math.random() * 100;

        this.group = new THREE.Group();
        this.group.position.copy(position);
        this.group.rotation.y = yaw;

        let ancora;          // ponto onde nasce a chama
        let alturaChama;

        if (tipo === 'poste') {
            this.group.add(
                mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.08, 12), m.ferro, 0, 0.04, 0),
                mesh(new THREE.CylinderGeometry(0.05, 0.07, 1.5, 8), m.madeira, 0, 0.83, 0),
                mesh(new THREE.CylinderGeometry(0.17, 0.09, 0.22, 12, 1, true), m.ferroDuplo, 0, 1.6, 0),
            );
            ancora = new THREE.Object3D();
            ancora.position.set(0, 1.64, 0);
            this.group.add(ancora);
            alturaChama = 0.9;
        } else {
            // placa na parede + braço + cabo inclinado para fora
            this.group.add(
                mesh(new THREE.BoxGeometry(0.2, 0.32, 0.05), m.ferro, 0, 0, 0.025),
                mesh(new THREE.BoxGeometry(0.06, 0.06, 0.3), m.ferro, 0, -0.12, 0.18),
            );
            const L = 0.85;
            const cabo = new THREE.Group();
            cabo.position.set(0, -0.15, 0.3);
            cabo.rotation.x = 0.32;                      // topo inclinado para longe da parede
            cabo.add(
                mesh(new THREE.CylinderGeometry(0.045, 0.06, L, 8), m.madeira, 0, L / 2, 0),
                mesh(new THREE.CylinderGeometry(0.11, 0.065, 0.18, 10, 1, true), m.ferroDuplo, 0, L - 0.02, 0),
            );
            const aro = mesh(new THREE.TorusGeometry(0.075, 0.015, 6, 12), m.ferro, 0, 0.3, 0);
            aro.rotation.x = Math.PI / 2;
            cabo.add(aro);
            ancora = new THREE.Object3D();
            ancora.position.set(0, L + 0.04, 0);
            cabo.add(ancora);
            this.group.add(cabo);
            alturaChama = 0.75;
        }

        // chamas: externa + núcleo (mesma geometria, escalas diferentes)
        const w = alturaChama * 0.6;
        this.matExterna = materialChama(this.seed, 0);
        this.matNucleo = materialChama(this.seed + 7.3, 1);
        this.externa = new THREE.Mesh(geometriaChama(), this.matExterna);
        this.nucleo = new THREE.Mesh(geometriaChama(), this.matNucleo);
        this.externa.scale.set(w, alturaChama, 1);
        this.nucleo.scale.set(w * 0.55, alturaChama * 0.62, 1);
        this.alturaChama = alturaChama;
        this.larguraChama = w;
        for (const f of [this.externa, this.nucleo]) {
            f.userData.noShadow = true;      // Iluminacao.js: chama não projeta/recebe sombra
            f.frustumCulled = false;         // o billboard é deslocado no shader
            f.renderOrder = 2;
            ancora.add(f);
        }
        this.nucleo.renderOrder = 3;

        // dados da luz (a PointLight real é emprestada pelo TochaSistema quando o jogador está perto)
        this.temLuz = luz;
        this.intensidade = intensidade;
        this.alcance = alcance;
        this.corLuz = new THREE.Color(corLuz);
        this.flicker = 1;          // fator de tremulação atual (usado na luz emprestada)
        this.slot = null;          // entrada do conjunto de luzes que está com esta tocha
        this._ancora = ancora;
        this.luzMundo = new THREE.Vector3();
    }

    /** Posição da tocha no mundo (para distância ao jogador). */
    get posicao() {
        return this.group.position;
    }

    /**
     * @param {number} t      tempo total (s)
     * @param {boolean} ativa false = longe do jogador: esconde a chama (barato)
     */
    update(t, ativa) {
        this.externa.visible = this.nucleo.visible = ativa;
        if (!ativa) return;
        this.matExterna.uniforms.uTime.value = t;
        this.matNucleo.uniforms.uTime.value = t;

        // tremulação: soma de senos em frequências diferentes (a luz e o tamanho da chama)
        const s = this.seed;
        const f = 0.82 + 0.10 * Math.sin(t * 11.3 + s) + 0.06 * Math.sin(t * 23.7 + s * 2.1)
            + 0.04 * Math.sin(t * 37.1 + s * 3.3);
        this.flicker = f;
        this.externa.scale.y = this.alturaChama * (0.94 + 0.12 * f);
        this.nucleo.scale.y = this.alturaChama * 0.62 * (0.94 + 0.12 * f);
    }
}

// ------------------------------- SISTEMA -------------------------------
export class TochaSistema {
    /**
     * @param {number} o.distanciaMax  além disso a chama some
     * @param {number} o.luzesAtivas   quantas PointLights existem (fixo; ver cabeçalho)
     * @param {number} o.distanciaLuz  só tochas mais perto que isso podem receber luz
     */
    constructor(scene, { distanciaMax = 70, luzesAtivas = 10, distanciaLuz = 35 } = {}) {
        this.scene = scene;
        this.tochas = [];
        this.distanciaMax = distanciaMax;
        this.distanciaLuz = distanciaLuz;
        this.fatorLuz = 1;
        this.fatorAlvo = 1;

        // conjunto fixo de luzes (criadas já, com intensidade 0)
        this.pool = [];
        for (let i = 0; i < luzesAtivas; i++) {
            const light = new THREE.PointLight(COR_LUZ, 0, 14, 2);
            scene.add(light);
            this.pool.push({ light, torch: null, nivel: 0, alvo: 0 });
        }
    }

    add(opcoes) {
        const t = new Tocha(opcoes);
        this.scene.add(t.group);
        t.group.updateMatrixWorld(true);
        t._ancora.localToWorld(t.luzMundo.set(0, t.alturaChama * 0.45, 0));   // onde a luz fica
        this.tochas.push(t);
        return t;
    }

    /** À noite as luzes valem 100%; de dia, 55% (o sol já ilumina). Transição suave no update. */
    setNoite(noite) {
        this.fatorAlvo = noite ? 1 : 0.55;
    }

    update(delta, tempo, playerPos = null) {
        this.fatorLuz += (this.fatorAlvo - this.fatorLuz) * (1 - Math.exp(-delta * 3));
        const maxChama2 = this.distanciaMax * this.distanciaMax;
        const maxLuz2 = this.distanciaLuz * this.distanciaLuz;

        // 1) chamas (todas) e candidatas a receber luz
        const candidatas = [];
        for (const t of this.tochas) {
            let d2 = 0;
            if (playerPos) {
                const dx = t.posicao.x - playerPos.x, dy = t.posicao.y - playerPos.y, dz = t.posicao.z - playerPos.z;
                d2 = dx * dx + dy * dy + dz * dz;
            }
            t.update(tempo, d2 < maxChama2);
            t._d2 = d2;
            if (t.temLuz && d2 < maxLuz2) candidatas.push(t);
        }
        candidatas.sort((a, b) => a._d2 - b._d2);
        const desejadas = new Set(candidatas.slice(0, this.pool.length));

        // 2) luzes cujas tochas saíram do grupo: apagam (fade) e depois ficam livres
        for (const e of this.pool) {
            if (!e.torch) continue;
            if (!desejadas.has(e.torch)) e.alvo = 0;
            else e.alvo = 1;                                   // voltou antes de apagar
            if (e.alvo === 0 && e.nivel < 0.02) { e.torch.slot = null; e.torch = null; }
        }

        // 3) tochas novas no grupo pegam uma luz livre
        for (const t of desejadas) {
            if (t.slot) continue;
            const e = this.pool.find((p) => !p.torch);
            if (!e) break;                                     // todas ainda apagando: tenta no próximo frame
            e.torch = t; t.slot = e;
            e.alvo = 1; e.nivel = 0;
            e.light.position.copy(t.luzMundo);
            e.light.color.copy(t.corLuz);
            e.light.distance = t.alcance;
        }

        // 4) aplica a intensidade (tremulação da tocha * dia/noite * fade)
        const k = 1 - Math.exp(-delta * 8);
        for (const e of this.pool) {
            e.nivel += (e.alvo - e.nivel) * k;
            e.light.intensity = e.torch ? e.torch.intensidade * e.torch.flicker * this.fatorLuz * e.nivel : 0;
        }
    }
}

// ------------------------------- POSICIONAMENTO NO CASTELO -------------------------------
// Ajuste fino: mude os números aqui se alguma tocha ficar dentro de uma seteira, atrás de um
// detalhe do pórtico etc. Alturas (y) em metros a partir do chão; o nível da laje é layout.hi.
const POS = {
    porticoAfastamento: 1.2,   // além da borda da passagem, para cada lado
    porticoAltura: 4.0,
    torreQuadradaAltura: 5.3,  // entre as duas fiadas de seteiras
    torreCantoAltura: 2.4,     // acima da laje (hi)
    casaAltura: 3.2,
    pedestalLado: 1.15,        // distância lateral do poste ao centro do pedestal
    portaAltura: 2.2,          // tochas ao lado de portas, no térreo
    portaSuperior: 1.4,        // idem, no nível da laje de ronda (somado a hi)
    portaFolga: 0.4,           // distância da borda da porta ao centro da tocha (além da meia largura)
    casaFolga: 2.7,            // distância do centro da porta da casa à tocha
    passagemP: 1.2,            // tochas da passagem da guarita: distância da saída para o pátio
};

/**
 * Cria todas as tochas do castelo (chamar DEPOIS de `new Castle(...)`, pois usa o layout
 * e os pedestais do interior).
 *  - pórtico: 2 (uma de cada lado do arco, por fora)
 *  - torres cilíndricas de canto: 1 por torre, na parede interna oposta à abertura
 *  - torres quadradas (laterais e guarita): 1 por torre dentro, uma de cada lado de cada porta
 *    (face do pátio e faces laterais, no térreo e no nível da laje), e 2 na passagem da guarita
 *  - construções internas (casas): 1 por casa, na parede do fundo, + uma de cada lado da porta
 *  - pedestais: 1 poste ao lado de cada pedestal (luz levemente tingida pela cor da chave)
 */
export function instalarTochas(castle, interior, { scene = castle.scene, distanciaMax = 70 } = {}) {
    const sis = new TochaSistema(scene, { distanciaMax });
    const { layout, cfg } = castle;
    const { hi, runs, corners, frames } = layout;
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    const yawDe = (nx, nz) => Math.atan2(nx, nz);

    // 1) PÓRTICO: duas tochas, uma de cada lado do arco, voltadas para fora
    const front = frames.front;
    const g = cfg.gatehouse;
    const pMax = cfg.wall.projection;
    for (const s of [-1, 1]) {
        const w = front.toWorld(s * (g.passageWidth / 2 + POS.porticoAfastamento), pMax);
        sis.add({ tipo: 'parede', position: V(w.x, POS.porticoAltura, w.z), yaw: yawDe(front.nx, front.nz) });
    }

    // 2) TORRES CILÍNDRICAS DE CANTO: na parede interna oposta ao trecho aberto (que olha para dentro)
    const rInterno = cfg.cornerTower.radius - cfg.cornerTower.wallThickness - 0.02;
    for (const c of corners) {
        const sx = Math.sin(c.facing), cz = Math.cos(c.facing);   // direção do canto para o pátio
        sis.add({
            tipo: 'parede',
            position: V(c.x - sx * rInterno, hi + POS.torreCantoAltura, c.z - cz * rInterno),
            yaw: yawDe(sx, cz),                                    // olha para o centro da torre
        });
    }

    // 3) TORRES QUADRADAS
    const tt = cfg.tower.wallThickness;
    const dw = cfg.tower.doorWidth;
    const folga = dw / 2 + POS.portaFolga;
    const pMin = pMax - layout.towerDepth;
    const pc = (pMin + pMax) / 2;
    const corridorP = (-cfg.wall.outerThickness / 2 - cfg.wall.gap + cfg.wall.innerThickness / 2) / 2;
    const yNivel = (nivel) => (nivel === 'terreo' ? POS.portaAltura : hi + POS.portaSuperior);
    const niveisDe = (tipo) => (tipo === 'both' ? ['terreo', 'superior'] : tipo === 'upper' ? ['superior'] : []);

    // 3a) uma tocha no térreo, na face interna da parede de fora, olhando para dentro da torre
    const torreQuadrada = (f, a) => {
        const w = f.toWorld(a, pMax - tt - 0.02);
        sis.add({ tipo: 'parede', position: V(w.x, POS.torreQuadradaAltura, w.z), yaw: yawDe(-f.nx, -f.nz) });
    };

    // 3b) uma tocha de cada lado de cada porta da torre
    //  - face do pátio ('in', porta do térreo): tochas no lado do pátio
    //  - faces laterais (tp/tm): tochas no lado de fora da torre (corredor entre os muros ou, na
    //    guarita, a passagem), uma em cada lado da porta, no nível de cada porta (térreo e/ou laje)
    const portasDaTorre = (f, a, lenA, faces, doorP = {}) => {
        // face do pátio
        for (const s of [-1, 1]) {
            const w = f.toWorld(a + s * folga, pMin);
            sis.add({ tipo: 'parede', position: V(w.x, yNivel('terreo'), w.z), yaw: yawDe(-f.nx, -f.nz) });
        }
        // faces laterais: [tipo da face, a da face externa, sentido, p da porta]
        const lados = [
            [faces.tp, a + lenA / 2, +1, doorP.tp ?? corridorP],
            [faces.tm, a - lenA / 2, -1, doorP.tm ?? corridorP],
        ];
        for (const [tipo, aFace, sentido, pPorta] of lados) {
            for (const nivel of niveisDe(tipo)) {
                for (const s of [-1, 1]) {
                    const w = f.toWorld(aFace, pPorta + s * folga);
                    sis.add({
                        tipo: 'parede', position: V(w.x, yNivel(nivel), w.z),
                        yaw: yawDe(f.tx * sentido, f.tz * sentido),
                    });
                }
            }
        }
    };

    for (const run of runs) {
        const fr = run.frame;
        if (run.gate) {
            // mesmas faces de Castelo.buildGatehouse
            const aTorre = g.passageWidth / 2 + g.towerLength / 2;
            torreQuadrada(fr, -aTorre);
            torreQuadrada(fr, aTorre);
            portasDaTorre(fr, -aTorre, g.towerLength, { tp: 'upper', tm: 'both' }, { tp: pc });
            portasDaTorre(fr, aTorre, g.towerLength, { tp: 'both', tm: 'upper' }, { tm: pc });

            // passagem da guarita: um par de tochas nas paredes, perto da saída para o pátio
            for (const s of [-1, 1]) {
                const w = fr.toWorld(s * g.passageWidth / 2, pMin + POS.passagemP);
                sis.add({ tipo: 'parede', position: V(w.x, POS.portaAltura, w.z), yaw: yawDe(-s * fr.tx, -s * fr.tz) });
            }
        } else if (run.mid !== undefined) {
            torreQuadrada(fr, run.mid);
            portasDaTorre(fr, run.mid, cfg.sideTower.length, { tp: 'both', tm: 'both' });
        }
    }

    // 4) CONSTRUÇÕES INTERNAS: parede do fundo (oposta à porta), voltada para a porta
    const t = 0.8;   // espessura das paredes das casas (Interior.buildHouse)
    for (const h of interior.houses) {
        const dir = h.door === 'east' ? 1 : -1;
        const xIn = h.x - dir * (h.w / 2 - t);
        sis.add({ tipo: 'parede', position: V(xIn, POS.casaAltura, h.z), yaw: yawDe(dir, 0) });

        // uma tocha de cada lado da porta, por fora (parede leste/oeste da casa)
        const xOut = h.x + dir * h.w / 2;
        for (const s of [-1, 1]) {
            sis.add({ tipo: 'parede', position: V(xOut, POS.portaAltura, h.z + s * POS.casaFolga), yaw: yawDe(dir, 0) });
        }
    }

    // 5) PEDESTAIS: poste ao lado de cada um (não esconde a face colorida nem a runa)
    const c0 = interior.hatchCenter;
    for (const p of interior.pedestals) {
        const rx = p.pos.x - c0.x, rz = p.pos.z - c0.z;
        const len = Math.hypot(rx, rz) || 1;
        const tx = -rz / len, tz = rx / len;                       // tangente (ao lado do pedestal)
        const tocha = sis.add({
            tipo: 'poste',
            position: V(p.pos.x + tx * POS.pedestalLado, 0, p.pos.z + tz * POS.pedestalLado),
            yaw: 0,
            intensidade: 8,
            alcance: 10,
            corLuz: new THREE.Color(COR_LUZ).lerp(new THREE.Color(p.color), 0.3),
        });
        tocha.pedestalCor = p.color;
    }

    return sis;
}

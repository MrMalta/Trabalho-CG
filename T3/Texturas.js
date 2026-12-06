import * as THREE from 'three';

/* =====================================================================
 *  TEXTURAS
 *  1) carregarTexturas(): carrega as imagens (assíncrono; chame ANTES de criar o castelo)
 *  2) metricUV(): reescreve as UVs de uma geometria em METROS (ver explicação abaixo)
 *  3) aplicarTextura(): põe cor + normal map no material, com o tamanho do ladrilho em metros
 *
 *  Conjuntos (pasta texturas/): <nome>_cor.jpg  [+ <nome>_normal.png]  [+ <nome>_emissiva.jpg]
 *    parede   pedra de castelo   -> muros, torres, pórtico
 *    tijolos  parede de tijolos  -> casas, escadas e ponte
 *    piso     lajotas            -> chão do pátio
 *    caminho  lajotas em espinha -> caminhos de fora e da ponte
 *    chao     grama com pedras   -> chão de fora do castelo
 *    telhado  telhas de madeira  -> telhado das casas
 *    rocha    rocha              -> portão em ruínas da ponte
 *    casca    casca de árvore    -> troncos
 *    folhaA / folhaB             -> copas das árvores (a B tem mapa emissivo)
 *    madeira  tábuas             -> portas e portão principal
 *
 *  Por que reescrever as UVs?
 *  O BoxGeometry do three tem UV de 0 a 1 em CADA face: o ladrilho inteiro da textura seria
 *  esticado por cima do muro todo (um muro de 40 m teria poucas pedras). Com UV em metros, a
 *  textura só precisa de `repeat = 1 / tamanhoDoLadrilho` e a pedra fica do mesmo tamanho
 *  em qualquer peça (muro, torre, casa), não importa a dimensão dela.
 * ===================================================================== */

/** Texturas carregadas: texturas[nome] = { map, normalMap }. Preenchido por carregarTexturas(). */
export const texturas = {};

// normal: tem <nome>_normal.png | emissiva: tem <nome>_emissiva.jpg | estilizar: passa pelo filtro ESTILO
// (as texturas desenhadas do pacote novo já são "de desenho": não precisam do filtro; a madeira é foto)
const CONJUNTOS = {
    parede:  { normal: true },
    tijolos: { normal: true },
    piso:    { normal: true },
    caminho: { normal: true },
    chao:    { normal: true },
    telhado: { normal: true },
    rocha:   { normal: true },
    casca:   { normal: true },
    folhaA:  { normal: false },
    folhaB:  { normal: false, emissiva: true },
    madeira: { normal: true, estilizar: true },
};
const variantes = new Map();   // cache de clones por (nome, chave, tile)

/* ---------------------------------------------------------------------
 *  ESTILO "PINTADO À MÃO" (aplicado na textura de COR ao carregar)
 *  Tira o ruído fotográfico (desfoque), aumenta a saturação, esquenta os tons
 *  e simplifica as cores em poucos níveis. Ajuste os valores ao gosto;
 *  ESTILO.ativo = false volta às texturas originais.
 * ------------------------------------------------------------------- */
export const ESTILO = {
    ativo: true,
    suavizar: 0.002,     // desfoque como fração da largura da textura (0 = sem)
    saturacao: 1.35,     // 1 = original
    contraste: 0.92,     // < 1 deixa mais "chapado"/suave
    calor: 0.05,         // > 0 empurra para tons quentes (casa com as nuvens pêssego)
    niveis: 8,           // posterização suave (menos = mais "cel"); 0 desliga
    mistura: 0.5,        // quanto da posterização entra (0..1)
    normalForca: 0.5,    // multiplica o relevo do normal map (menos relevo fotográfico)
    tamanhoMax: 2048,    // reduz texturas maiores que isso (mais rápido e mais suave)
};

/** Devolve um canvas com a imagem estilizada (ladrilhável: o desfoque "enrola" nas bordas). */
function estilizarImagem(img) {
    const k = Math.min(1, ESTILO.tamanhoMax / img.width);
    const w = Math.round(img.width * k), h = Math.round(img.height * k);
    const blur = w * ESTILO.suavizar;
    const pad = Math.ceil(blur * 3) + 2;

    // desenha a imagem 3x3 (só o que cabe na margem) para o desfoque não escurecer as bordas
    const cv = document.createElement('canvas');
    cv.width = w + 2 * pad; cv.height = h + 2 * pad;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) ctx.drawImage(img, pad + i * w, pad + j * h, w, h);
    if (blur > 0 && 'filter' in ctx) {            // (Safari antigo não tem ctx.filter: segue sem desfoque)
        const tmp = document.createElement('canvas');
        tmp.width = cv.width; tmp.height = cv.height;
        const t = tmp.getContext('2d');
        t.filter = `blur(${blur}px)`;
        t.drawImage(cv, 0, 0);
        ctx.clearRect(0, 0, cv.width, cv.height);
        ctx.drawImage(tmp, 0, 0);
    }

    const id = ctx.getImageData(pad, pad, w, h);
    const d = id.data, n = ESTILO.niveis, m = ESTILO.mistura;
    const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
    for (let i = 0; i < d.length; i += 4) {
        let r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        r = l + (r - l) * ESTILO.saturacao;
        g = l + (g - l) * ESTILO.saturacao;
        b = l + (b - l) * ESTILO.saturacao;
        r += ESTILO.calor; b -= ESTILO.calor;
        r = (r - 0.5) * ESTILO.contraste + 0.5;
        g = (g - 0.5) * ESTILO.contraste + 0.5;
        b = (b - 0.5) * ESTILO.contraste + 0.5;
        if (n > 1) {
            const q = (v) => Math.round(clamp(v) * (n - 1)) / (n - 1);
            r = r * (1 - m) + q(r) * m;
            g = g * (1 - m) + q(g) * m;
            b = b * (1 - m) + q(b) * m;
        }
        d[i] = clamp(r) * 255; d[i + 1] = clamp(g) * 255; d[i + 2] = clamp(b) * 255;
    }
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    out.getContext('2d').putImageData(id, 0, 0);
    return out;
}

/** Carrega uma imagem; se falhar, o erro diz QUAL arquivo (o evento de erro do <img> não diz). */
function carregar(loader, url) {
    return loader.loadAsync(url).catch(() => {
        throw new Error(`textura não encontrada: ${new URL(url, document.baseURI).href}`);
    });
}

export async function carregarTexturas({ maxAnisotropy = 8, base = 'texturas/' } = {}) {
    const loader = new THREE.TextureLoader();      // usa o DefaultLoadingManager (conta na tela de loading)
    await Promise.all(Object.entries(CONJUNTOS).map(async ([nome, o]) => {
        const [cor, normal, emissiva] = await Promise.all([
            carregar(loader, `${base}${nome}_cor.jpg`),
            o.normal ? carregar(loader, `${base}${nome}_normal.png`) : null,
            o.emissiva ? carregar(loader, `${base}${nome}_emissiva.jpg`) : null,
        ]);
        cor.colorSpace = THREE.SRGBColorSpace;     // cor e emissiva são sRGB; o normal map é dado
        if (emissiva) emissiva.colorSpace = THREE.SRGBColorSpace;
        const estilizada = !!(o.estilizar && ESTILO.ativo);
        if (estilizada) { cor.image = estilizarImagem(cor.image); cor.needsUpdate = true; }
        for (const t of [cor, normal, emissiva]) {
            if (!t) continue;
            t.wrapS = t.wrapT = THREE.RepeatWrapping;  // permite repetir (ladrilhar)
            t.anisotropy = maxAnisotropy;              // nitidez em ângulos rasantes
        }
        texturas[nome] = { map: cor, normalMap: normal, emissiveMap: emissiva, estilizada };
    }));
}

/** Clone da textura com `repeat = 1/tile` (compartilha a imagem: não gasta memória extra). */
function comTile(nome, chave, tile) {
    const k = `${nome}|${chave}|${tile}`;
    if (!variantes.has(k)) {
        const t = texturas[nome][chave].clone();
        t.needsUpdate = true;
        t.repeat.set(1 / tile, 1 / tile);
        variantes.set(k, t);
    }
    return variantes.get(k);
}

/**
 * Aplica um conjunto de texturas ao material (Lambert): cor (+ normal map, + emissivo).
 * @param {THREE.MeshLambertMaterial} material
 * @param {string} nome           nome do conjunto (ver lista no topo)
 * @param {Object} o
 * @param {number} o.tile         lado do ladrilho da textura, em metros (maior = padrão maior)
 * @param {number} o.tint         cor que MULTIPLICA a textura (0xffffff = cor original)
 * @param {number} o.normalScale  força do relevo
 * @param {number} o.emissive     intensidade do mapa emissivo (só conjuntos que têm)
 * @param {boolean} o.sobrepor    true = puxa o material um pouco para a câmera no z-buffer
 *                                (polygonOffset). Use em superfícies finas por cima de outras
 *                                (caminhos, piso): evita o "flicker" (briga de profundidade) à distância.
 */
export function aplicarTextura(material, nome, { tile = 3, tint = 0xffffff, normalScale = 1.2, emissive = 0.5, sobrepor = false } = {}) {
    const t = texturas[nome];
    if (!t) { console.warn(`aplicarTextura: "${nome}" não carregada (chame carregarTexturas antes).`); return material; }
    material.map = comTile(nome, 'map', tile);
    if (t.normalMap) {
        material.normalMap = comTile(nome, 'normalMap', tile);
        const kn = t.estilizada ? ESTILO.normalForca : 1;
        material.normalScale = new THREE.Vector2(normalScale * kn, normalScale * kn);
    }
    if (t.emissiveMap) {
        material.emissiveMap = comTile(nome, 'emissiveMap', tile);
        material.emissive.set(0xffffff);
        material.emissiveIntensity = emissive;
    }
    material.color.set(tint);
    if (sobrepor) {
        material.polygonOffset = true;
        material.polygonOffsetFactor = -2;
        material.polygonOffsetUnits = -2;
    }
    material.needsUpdate = true;
    return material;
}

/**
 * Converte UVs "em metros locais" para UVs em coordenadas de MUNDO (peça posicionada em x, z).
 * Assim peças vizinhas do mesmo material (as 8 células do chão, os trechos de caminho) continuam o
 * mesmo padrão, sem emenda visível. Segue a mesma projeção do metricUV (topo: x,z; ±x: z; ±z: x).
 */
export function uvMundo(geometry, x, z) {
    const uv = geometry.attributes.uv, nor = geometry.attributes.normal;
    for (let i = 0; i < uv.count; i++) {
        const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
        let du = 0, dv = 0;
        if (ay >= ax && ay >= az) { du = x; dv = z; }
        else if (ax >= az)        { du = z; }
        else                      { du = x; }
        uv.setXY(i, uv.getX(i) + du, uv.getY(i) + dv);
    }
    uv.needsUpdate = true;
    return geometry;
}

/**
 * Reescreve as UVs em METROS, por triângulo:
 *  - faces laterais: u = posição horizontal, v = altura (as fiadas de tijolo ficam horizontais)
 *  - topo/fundo: u = x, v = z
 *  - `cylindrical`: faces de superfície curva (torres) usam u = comprimento de arco. O número de
 *    ladrilhos na volta é arredondado para um inteiro, para não aparecer emenda na costura.
 * Devolve uma geometria NÃO indexada (a original é descartada se for indexada).
 */
export function metricUV(geometry, { cylindrical = false, tile = 4 } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    if (g !== geometry) geometry.dispose();

    const pos = g.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    const P = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
    const TWO_PI = Math.PI * 2;

    for (let i = 0; i < pos.count; i += 3) {
        for (let j = 0; j < 3; j++) P[j].fromBufferAttribute(pos, i + j);
        e1.subVectors(P[1], P[0]);
        e2.subVectors(P[2], P[0]);
        fn.crossVectors(e1, e2).normalize();

        let radial = false, R = 0;
        if (cylindrical && Math.abs(fn.y) < 0.5) {
            const cx = (P[0].x + P[1].x + P[2].x) / 3, cz = (P[0].z + P[1].z + P[2].z) / 3;
            R = Math.hypot(cx, cz);
            radial = R > 1e-3 && Math.abs(fn.x * cx / R + fn.z * cz / R) > 0.8;   // a face "olha" para fora do eixo
        }

        if (radial) {
            const k = (Math.max(1, Math.round(TWO_PI * R / tile)) * tile) / TWO_PI;   // metros por radiano
            const a0 = Math.atan2(P[0].x, P[0].z);
            for (let j = 0; j < 3; j++) {
                let da = Math.atan2(P[j].x, P[j].z) - a0;
                if (da > Math.PI) da -= TWO_PI; else if (da < -Math.PI) da += TWO_PI;   // não cruza a costura
                uv[(i + j) * 2] = (a0 + da) * k;
                uv[(i + j) * 2 + 1] = P[j].y;
            }
        } else {
            const ax = Math.abs(fn.x), ay = Math.abs(fn.y), az = Math.abs(fn.z);
            for (let j = 0; j < 3; j++) {
                let u, v;
                if (ay >= ax && ay >= az) { u = P[j].x; v = P[j].z; }       // topo / fundo
                else if (ax >= az)        { u = P[j].z; v = P[j].y; }       // face voltada para ±x
                else                      { u = P[j].x; v = P[j].y; }       // face voltada para ±z
                uv[(i + j) * 2] = u;
                uv[(i + j) * 2 + 1] = v;
            }
        }
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    return g;
}

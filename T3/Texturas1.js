import * as THREE from 'three';

/* =====================================================================
 *  TEXTURAS
 *  1) carregarTexturas(): carrega as imagens (assíncrono; chame ANTES de criar o castelo)
 *  2) metricUV(): reescreve as UVs de uma geometria em METROS (ver explicação abaixo)
 *  3) aplicarTextura(): põe cor + normal map no material, com o tamanho do ladrilho em metros
 *
 *  Conjuntos (pasta texturas/): cada um tem <nome>_cor.jpg e <nome>_normal.png
 *    pedra    blocos medievais  -> muros, torres e casas
 *    tijolo   tijolo caiado     -> chão do pátio
 *    madeira  portão de madeira -> portas e portão principal
 *    calcada  paralelepípedo    -> piso da ponte
 *
 *  Por que reescrever as UVs?
 *  O BoxGeometry do three tem UV de 0 a 1 em CADA face: o ladrilho inteiro da textura seria
 *  esticado por cima do muro todo (um muro de 40 m teria poucas pedras). Com UV em metros, a
 *  textura só precisa de `repeat = 1 / tamanhoDoLadrilho` e a pedra fica do mesmo tamanho
 *  em qualquer peça (muro, torre, casa), não importa a dimensão dela.
 * ===================================================================== */

/** Texturas carregadas: texturas[nome] = { map, normalMap }. Preenchido por carregarTexturas(). */
export const texturas = {};

const CONJUNTOS = ['pedra', 'tijolo', 'madeira', 'calcada'];
const variantes = new Map();   // cache de clones por (nome, chave, tile)

export async function carregarTexturas({ maxAnisotropy = 8, base = 'texturas/' } = {}) {
    const loader = new THREE.TextureLoader();      // usa o DefaultLoadingManager (conta na tela de loading)
    await Promise.all(CONJUNTOS.map(async (nome) => {
        const [cor, normal] = await Promise.all([
            loader.loadAsync(`${base}${nome}_cor.jpg`),
            loader.loadAsync(`${base}${nome}_normal.png`),
        ]);
        cor.colorSpace = THREE.SRGBColorSpace;     // só a textura de COR é sRGB; o normal map é dado
        for (const t of [cor, normal]) {
            t.wrapS = t.wrapT = THREE.RepeatWrapping;  // permite repetir (ladrilhar)
            t.anisotropy = maxAnisotropy;              // nitidez em ângulos rasantes (muro visto de lado)
        }
        texturas[nome] = { map: cor, normalMap: normal };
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
 * Aplica um conjunto de texturas ao material (Lambert): cor + normal map.
 * @param {THREE.MeshLambertMaterial} material
 * @param {string} nome           'pedra' | 'tijolo' | 'madeira' | 'calcada'
 * @param {Object} o
 * @param {number} o.tile         lado do ladrilho da textura, em metros (maior = pedra/tábua maior)
 * @param {number} o.tint         cor que MULTIPLICA a textura (0xffffff = cor original)
 * @param {number} o.normalScale  força do relevo
 */
export function aplicarTextura(material, nome, { tile = 3, tint = 0xffffff, normalScale = 1.2 } = {}) {
    if (!texturas[nome]) { console.warn(`aplicarTextura: "${nome}" não carregada (chame carregarTexturas antes).`); return material; }
    material.map = comTile(nome, 'map', tile);
    material.normalMap = comTile(nome, 'normalMap', tile);
    material.normalScale = new THREE.Vector2(normalScale, normalScale);
    material.color.set(tint);
    material.needsUpdate = true;
    return material;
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

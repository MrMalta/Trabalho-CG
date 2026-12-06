import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRigidBody } from './Fisica.js';
import { aplicarTextura, metricUV } from './Texturas.js';

/* =====================================================================
 *  AMBIENTE EXTERNO
 *  Matriz 3x3 de células. A célula central é o castelo + fosso + caminho
 *  externo (layout.cell); as outras 8 são planos de grama do mesmo tamanho.
 *
 *  - Caminho em volta do fosso (anel de terra batida) + caminho reto que
 *    sai da ponte e atravessa a célula sul até a borda do mundo.
 *  - Árvores: 2 formas (pinheiro e carvalho) x 2 copas texturizadas (folhaA e folhaB) = 4 modelos,
 *    todos com o MESMO tronco (casca). Baixo número de polígonos, desenhadas com InstancedMesh
 *    (1 draw call por grupo de material) e com colisão no tronco. Ficam ao longo dos caminhos e
 *    espalhadas nas células de fora.
 *  - Todos os materiais são MeshLambertMaterial.
 *
 *  Os modelos de árvore são gerados por código (geometrias simples mescladas),
 *  sem arquivos externos. Para trocar por GLTF, substitua createPineGeometry /
 *  createOakGeometry.
 * ===================================================================== */

// gerador pseudo-aleatório com semente: o mundo é o mesmo a cada carregamento
function mulberry32(seed) {
    return () => {
        seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const T = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
const TS = (x, y, z, sx, sy, sz) => new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));

/** Tronco: mantém a UV do cilindro (u = volta, v = altura), então a casca fica na vertical. */
function trunk(geo, matrix) {
    const g = geo.toNonIndexed();
    g.applyMatrix4(matrix);
    return g;
}

/** Copa: UVs em metros (metricUV) ANTES de posicionar a peça, para a textura não esticar. */
function crown(geo, matrix) {
    const g = metricUV(geo);
    g.applyMatrix4(matrix);
    return g;
}

/** Junta tronco (grupo 0 = material da casca) e copa (grupo 1 = material da folha). */
function tree(trunkGeo, crownGeos) {
    return mergeGeometries([trunkGeo, mergeGeometries(crownGeos)], true);
}

/** Pinheiro: tronco + 3 cones empilhados (~70 triângulos). Altura ~8. */
export function createPineGeometry() {
    return tree(
        trunk(new THREE.CylinderGeometry(0.25, 0.38, 2, 6), T(0, 1, 0)),
        [
            crown(new THREE.ConeGeometry(2.1, 3.2, 8), T(0, 3.3, 0)),
            crown(new THREE.ConeGeometry(1.65, 2.8, 8), T(0, 5.0, 0)),
            crown(new THREE.ConeGeometry(1.2, 2.4, 8), T(0, 6.6, 0)),
        ]);
}

/** Carvalho: tronco + copa feita de 3 icosaedros (~190 triângulos). Altura ~6. */
export function createOakGeometry() {
    return tree(
        trunk(new THREE.CylinderGeometry(0.3, 0.45, 2.6, 6), T(0, 1.3, 0)),
        [
            crown(new THREE.IcosahedronGeometry(2.1, 1), TS(0, 4.1, 0, 1, 0.85, 1)),
            crown(new THREE.IcosahedronGeometry(1.4, 1), T(1.2, 3.5, 0.5)),
            crown(new THREE.IcosahedronGeometry(1.3, 1), T(-1.1, 3.7, -0.6)),
        ]);
}

export class Ambiente {
    /** @param {Castle} castle  usa castle.layout, castle.cfg, castle.mat e castle.createBox */
    constructor(castle) {
        this.castle = castle;
        this.scene = castle.scene;
        this.rand = mulberry32(20260);
    }

    build() {
        this.buildCells();
        this.buildPaths();
        this.buildTrees();
    }

    // ------------------------------------------------------------------
    //  PLANOS-BASE: as 8 células ao redor da célula central
    // ------------------------------------------------------------------
    buildCells() {
        const { w, d } = this.castle.layout.cell;
        const bed = this.castle.cfg.terrain.moatDepth;
        for (let i = -1; i <= 1; i++) {
            for (let j = -1; j <= 1; j++) {
                if (i === 0 && j === 0) continue;       // a central é o castelo (Castelo.buildTerrain)
                // topo em y = 0, igual ao terreno do castelo (as bordas se encontram sem sobrepor).
                // worldUV: o padrão de grama continua de uma célula para a outra, sem emenda.
                this.castle.createBox(w, bed, d, i * w, -bed / 2, j * d, { mat: this.castle.mat.grass, worldUV: true });
            }
        }
    }

    // ------------------------------------------------------------------
    //  CAMINHOS (textura "caminho", 0.04 acima do chão)
    //  Anti-flicker: o material usa polygonOffset (ver aplicarTextura/sobrepor), as peças não se
    //  sobrepõem (se tocam só nas bordas) e o padrão usa UVs de mundo (sem emenda entre peças).
    // ------------------------------------------------------------------
    buildPaths() {
        const { xo, zo } = this.castle.layout.moat;
        const { pathWidth: pw } = this.castle.cfg.outside;
        const H = 0.04;
        const mat = this.castle.mat.path;

        const slab = (w, len, x, z) => {
            const m = this.castle.createBox(w, H, len, x, H / 2, z, { mat, physics: false, worldUV: true });
            m.userData.noCast = true;
        };

        // anel em volta do fosso
        const outerX = xo + pw, outerZ = zo + pw;
        slab(2 * outerX, pw, 0, -(zo + pw / 2));                        // norte
        slab(2 * outerX, pw, 0, zo + pw / 2);                           // sul (a ponte termina em z = zo)
        slab(pw, 2 * zo, -(xo + pw / 2), 0);                            // oeste
        slab(pw, 2 * zo, xo + pw / 2, 0);                               // leste

        // caminho reto: do anel até a borda sul do mundo (atravessa a célula sul)
        const zStart = zo + pw, zEnd = this.castle.layout.cell.d * 1.5;
        slab(pw, zEnd - zStart, 0, (zStart + zEnd) / 2);
        this.path = { zStart, zEnd, outerX, outerZ, pw };
    }

    // ------------------------------------------------------------------
    //  ÁRVORES
    // ------------------------------------------------------------------
    buildTrees() {
        const { cell } = this.castle.layout;
        const { treeSpacing, scatterCount } = this.castle.cfg.outside;
        const { zStart, zEnd, outerX, outerZ, pw } = this.path;
        const r = this.rand;
        const spots = [];   // { x, z }

        // 1) dos dois lados do caminho reto (duas fileiras irregulares)
        for (let z = zStart; z < zEnd; z += treeSpacing * (0.7 + r() * 0.6)) {
            for (const side of [-1, 1]) {
                const off = pw / 2 + 2.5 + r() * 7;
                spots.push({ x: side * off, z: z + (r() - 0.5) * 3 });
            }
        }

        // 2) em volta do anel do fosso, no lado de fora do caminho
        const perim = 2 * (2 * outerX + 2 * outerZ);
        for (let s = 0; s < perim; s += treeSpacing * (0.7 + r() * 0.6)) {
            const off = 2.5 + r() * 7;
            const hx = outerX + off, hz = outerZ + off;
            let x, z, u = s;
            if (u < 2 * hx)        { x = -hx + u; z = -hz; }
            else if ((u -= 2 * hx) < 2 * hz) { x = hx; z = -hz + u; }
            else if ((u -= 2 * hz) < 2 * hx) { x = hx - u; z = hz; }
            else { u -= 2 * hx; x = -hx; z = hz - u; }
            if (z > 0 && Math.abs(x) < pw / 2 + 2.5) continue;      // não fechar o caminho reto
            spots.push({ x, z });
        }

        // 3) espalhadas pelas 8 células de fora (mata mais densa ao longe)
        let tries = 0;
        for (let n = 0; n < scatterCount && tries < scatterCount * 10; tries++) {
            const x = (r() - 0.5) * 3 * cell.w, z = (r() - 0.5) * 3 * cell.d;
            const inCenter = Math.abs(x) < cell.w / 2 && Math.abs(z) < cell.d / 2;
            if (inCenter) continue;
            if (z > 0 && Math.abs(x) < pw / 2 + 3) continue;        // corredor do caminho reto
            spots.push({ x, z });
            n++;
        }

        // Materiais: o MESMO tronco (casca) para todas; duas copas (folhaA / folhaB)
        const tx = this.castle.cfg.texture;
        const lam = (nome, o) => aplicarTextura(new THREE.MeshLambertMaterial(), nome, o);
        const bark = lam('casca', tx.bark);
        const leaf = [lam('folhaA', tx.leafA), lam('folhaB', tx.leafB)];

        // 4 modelos = {pinheiro, carvalho} x {copa A, copa B}; cada ponto sorteia um deles
        // (4 InstancedMesh: o custo é só de alguns draw calls a mais)
        const pineGeo = createPineGeometry(), oakGeo = createOakGeometry();
        const models = [
            { geo: pineGeo, mats: [bark, leaf[0]], spots: [] }, { geo: pineGeo, mats: [bark, leaf[1]], spots: [] },
            { geo: oakGeo,  mats: [bark, leaf[0]], spots: [] }, { geo: oakGeo,  mats: [bark, leaf[1]], spots: [] },
        ];
        for (const p of spots) models[Math.floor(r() * models.length)].spots.push(p);
        for (const m of models) this.plant(m.geo, m.mats, m.spots, [0.9, 1.5]);
    }

    /** Cria um InstancedMesh com todas as árvores de um tipo + colisão do tronco. */
    plant(geometry, materials, spots, [sMin, sMax]) {
        if (!spots.length) return;
        const r = this.rand;
        // material em lista: [tronco, copa] (grupos 0 e 1 da geometria)
        const mesh = new THREE.InstancedMesh(geometry, materials, spots.length);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.frustumCulled = false;   // as instâncias cobrem o mundo todo

        const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3();
        const tint = new THREE.Color();
        const up = new THREE.Vector3(0, 1, 0);

        spots.forEach((p, i) => {
            const k = sMin + r() * (sMax - sMin);
            q.setFromAxisAngle(up, r() * Math.PI * 2);
            m.compose(new THREE.Vector3(p.x, 0, p.z), q, s.set(k, k * (0.9 + r() * 0.3), k));
            mesh.setMatrixAt(i, m);
            mesh.setColorAt(i, tint.setScalar(0.8 + r() * 0.3));    // variação de tom

            // tronco: cilindro estático (as flechas e o jogador batem nele)
            const rad = 0.38 * k, hh = 1.6 * k;
            const half = new Ammo.btVector3(rad, hh, rad);
            const dummy = new THREE.Object3D();
            dummy.position.set(p.x, hh, p.z);
            createRigidBody(dummy, new Ammo.btCylinderShape(half), 0);
            Ammo.destroy(half);
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        this.scene.add(mesh);
    }
}

import * as THREE from 'three';
import { CSG } from '../libs/other/CSGMesh.js';   // <- ajuste o caminho se a sua pasta for outra
import { createRigidBody, physicsWorld } from './Fisica.js';
import { metricUV } from './Texturas.js';   // UVs em metros (a CSG não preserva UVs úteis)

/* =====================================================================
 *  CSG: SETEIRAS E TORRE CIRCULAR  (usa a CSGMesh do curso)
 *
 *  - createSlitGeometry()   -> molde da seteira (retângulo + semicírculo no topo)
 *  - cutSlits(mesh, slits)  -> fura seteiras em qualquer muro (malha fechada)
 *  - createWallWithSlits()  -> muro pronto com seteiras
 *  - createTower()          -> torre circular SEM teto, com abertura lateral de
 *                              20-40% da circunferência (+ seteiras opcionais)
 *  - createStaticMeshBody() -> corpo rígido estático (Fisica.js) que respeita os
 *                              buracos (uma caixa simples NÃO respeitaria)
 *
 *  Origem das peças: centro da BASE (y = 0 no chão).
 *  Dica: o CSG por BSP é lento com muitos polígonos. Crie as peças UMA vez
 *  no carregamento (não a cada frame) e evite `segments` muito altos.
 * ===================================================================== */

function defaultMaterial() {
    return new THREE.MeshLambertMaterial({ color: 0x8a8a8a });
}

// ======================================================================
//  AUXILIARES DE CSG
// ======================================================================

/**
 * Geometria -> objeto CSG, já com posição/rotação aplicadas.
 * (CSG.fromMesh usa mesh.matrix, por isso o updateMatrix().)
 * A geometria é descartada depois (o CSG copia os polígonos).
 */
function toCSG(geometry, { x = 0, y = 0, z = 0, rotY = 0 } = {}, dispose = true) {
    const m = new THREE.Mesh(geometry);
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    m.updateMatrix();
    const csg = CSG.fromMesh(m);
    if (dispose) geometry.dispose();
    return csg;
}

/** Objeto CSG -> geometria no espaço local (matriz identidade). */
function csgToGeometry(csg) {
    return CSG.toMesh(csg, new THREE.Matrix4()).geometry;
}

// ======================================================================
//  MOLDES DE CORTE
// ======================================================================

/**
 * Seteira: retângulo na parte de baixo + semicírculo na parte de cima.
 * O molde fica no plano XY, com a base em y = 0, e atravessa o eixo Z (centrado).
 * @param {number} width  largura da seteira
 * @param {number} height altura total (retângulo + semicírculo)
 * @param {number} depth  profundidade do corte (maior que a espessura do muro)
 */
export function createSlitGeometry(width, height, depth) {
    height = Math.max(height, width);        // precisa caber o semicírculo
    const r = width / 2;

    const shape = new THREE.Shape();
    shape.moveTo(-r, 0);
    shape.lineTo(r, 0);
    shape.lineTo(r, height - r);
    shape.absarc(0, height - r, r, 0, Math.PI, false); // semicírculo no topo
    // (o contorno fecha sozinho de (-r, height - r) até (-r, 0))

    const geo = new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: false,
        curveSegments: 10,
    });
    geo.translate(0, 0, -depth / 2);
    return geo;
}

/**
 * Fatia (pizza) vertical usada para abrir a torre.
 * Ângulos em graus a partir de +Z, girando para +X.
 */
function createPieGeometry(radius, centerDeg, spanRad, y0, y1, steps = 24) {
    const c = THREE.MathUtils.degToRad(centerDeg);
    const pts = [new THREE.Vector2(0, 0)];
    for (let i = 0; i <= steps; i++) {
        const a = c - spanRad / 2 + (spanRad * i) / steps;
        pts.push(new THREE.Vector2(Math.sin(a) * radius, -Math.cos(a) * radius)); // (x, -z): vira z após rotateX
    }
    const geo = new THREE.ExtrudeGeometry(new THREE.Shape(pts), {
        depth: y1 - y0,
        bevelEnabled: false,
    });
    geo.rotateX(-Math.PI / 2);   // extrusão (Z) passa a ser a altura (Y)
    geo.translate(0, y0, 0);
    return geo;
}

// ======================================================================
//  FÍSICA
// ======================================================================

/** Corpo rígido ESTÁTICO (massa 0) com a malha triangular exata -> respeita seteiras e aberturas. */
export function createStaticMeshBody(mesh) {
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    const idx = geo.index;
    const triCount = (idx ? idx.count : pos.count) / 3;

    const triMesh = new Ammo.btTriangleMesh(true, true);
    const a = new Ammo.btVector3(0, 0, 0);
    const b = new Ammo.btVector3(0, 0, 0);
    const c = new Ammo.btVector3(0, 0, 0);
    const fill = (i, v) => {
        const k = idx ? idx.getX(i) : i;
        v.setValue(pos.getX(k), pos.getY(k), pos.getZ(k));
    };
    for (let t = 0; t < triCount; t++) {
        fill(t * 3, a);
        fill(t * 3 + 1, b);
        fill(t * 3 + 2, c);
        triMesh.addTriangle(a, b, c, true);
    }
    Ammo.destroy(a);
    Ammo.destroy(b);
    Ammo.destroy(c);

    const shape = new Ammo.btBvhTriangleMeshShape(triMesh, true, true);
    if (mesh.scale.x !== 1 || mesh.scale.y !== 1 || mesh.scale.z !== 1) {
        const s = new Ammo.btVector3(mesh.scale.x, mesh.scale.y, mesh.scale.z);
        shape.setLocalScaling(s);
        Ammo.destroy(s);
    }
    shape.__triMesh = triMesh; // mantém a referência viva

    // createRigidBody lê position/quaternion do mesh: defina-os ANTES de chamar
    return createRigidBody(mesh, shape, 0);
}

/** Remove o corpo físico de uma malha (use antes de substituir um muro antigo). */
export function removeStaticBody(mesh) {
    const body = mesh.userData.physicsBody;
    if (body) {
        physicsWorld.removeRigidBody(body);
        mesh.userData.physicsBody = null;
    }
}

// ======================================================================
//  SETEIRAS EM MUROS
// ======================================================================

/**
 * Distribui seteiras ao longo de um muro (caixa).
 * @param {Object} o
 * @param {number} o.length       comprimento do muro
 * @param {number} o.height       altura do muro
 * @param {number} o.count        quantidade de seteiras
 * @param {number} [o.y]          altura da base da seteira (padrão: metade do muro)
 * @param {number} [o.width]      largura da seteira
 * @param {number} [o.slitHeight] altura total da seteira
 * @param {number} [o.margin]     folga nas pontas do muro
 * @param {string} [o.axis]       'x' = muro ao longo de X (padrão) | 'z' = ao longo de Z
 * @param {boolean}[o.centered]   true se o muro tem a origem no CENTRO (BoxGeometry padrão)
 */
export function slitsAlongWall({
    length, height, count,
    y = null, width = 0.35, slitHeight = 1.6, margin = 1.5,
    axis = 'x', centered = false,
}) {
    const slits = [];
    const span = length - 2 * margin;
    const baseY = (y ?? height * 0.5) - (centered ? height / 2 : 0);
    for (let i = 0; i < count; i++) {
        const t = -length / 2 + margin + (i + 0.5) * (span / count);
        slits.push(
            axis === 'x'
                ? { x: t, y: baseY, z: 0, width, height: slitHeight, rotY: 0 }
                : { x: 0, y: baseY, z: t, width, height: slitHeight, rotY: Math.PI / 2 }
        );
    }
    return slits;
}

/**
 * Fura seteiras em um muro e devolve uma NOVA malha (a original não é alterada).
 * Cada seteira: { x, y, z = 0, width, height, depth?, rotY = 0 } em coordenadas locais da malha.
 *   y = altura da BASE da seteira.
 */
export function cutSlits(mesh, slits) {
    mesh.geometry.computeBoundingBox();
    const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
    const defaultDepth = Math.min(size.x, size.y, size.z) * 3; // maior que a espessura

    // Junta todos os moldes (não se sobrepõem) e subtrai de uma vez: bem mais rápido
    let cutAll = null;
    for (const sl of slits) {
        const cutter = toCSG(
            createSlitGeometry(sl.width, sl.height, sl.depth ?? defaultDepth),
            { x: sl.x ?? 0, y: sl.y ?? 0, z: sl.z ?? 0, rotY: sl.rotY ?? 0 }
        );
        cutAll = cutAll ? cutAll.union(cutter) : cutter;
    }

    // trabalha no espaço local do muro (matriz identidade)
    let csg = toCSG(mesh.geometry, {}, false);
    if (cutAll) csg = csg.subtract(cutAll);

    const out = new THREE.Mesh(metricUV(csgToGeometry(csg)), mesh.material);
    out.position.copy(mesh.position);
    out.quaternion.copy(mesh.quaternion);
    out.scale.copy(mesh.scale);
    out.castShadow = true;
    out.receiveShadow = true;
    return out;
}

/**
 * Muro reto com seteiras (ao longo de X; espessura em Z). Origem no centro da base.
 */
export function createWallWithSlits({
    length = 10, height = 6, thickness = 1,
    slitCount = 3, slitWidth = 0.35, slitHeight = 1.6, slitY = null, slitMargin = 1.5,
    material = defaultMaterial(),
    position = new THREE.Vector3(),
    rotationY = 0,
    physics = true,
} = {}) {
    const geo = new THREE.BoxGeometry(length, height, thickness);
    geo.translate(0, height / 2, 0);                  // origem na base
    const base = new THREE.Mesh(geo, material);

    const wall = cutSlits(base, slitsAlongWall({
        length, height, count: slitCount, y: slitY,
        width: slitWidth, slitHeight, margin: slitMargin,
    }));
    geo.dispose();

    wall.position.copy(position);
    wall.rotation.y = rotationY;
    if (physics) createStaticMeshBody(wall);
    return wall;
}

// ======================================================================
//  TORRE CIRCULAR
// ======================================================================

const towerGeoCache = new Map();

/** Monta (uma vez) a geometria da torre oca: tubo - fatia de abertura - seteiras. */
function buildTowerGeometry({ radius, height, thickness, segments, percent, openingDirection, openingHeight, slits, slitWidth, slitHeight, slitY }) {
    const span = Math.PI * 2 * percent;

    // 1) cilindro externo - cilindro interno (mais alto) = tubo aberto em cima e embaixo
    const outer = toCSG(new THREE.CylinderGeometry(radius, radius, height, segments), { y: height / 2 });
    const inner = toCSG(
        new THREE.CylinderGeometry(radius - thickness, radius - thickness, height + 2, segments),
        { y: height / 2 }
    );
    let csg = outer.subtract(inner);

    // 2) abertura lateral (fatia vertical de 20-40% da circunferência)
    const y1 = Number.isFinite(openingHeight) ? openingHeight : height + 1;
    csg = csg.subtract(toCSG(createPieGeometry(radius * 1.6, openingDirection, span, -1, y1)));

    // 3) seteiras (opcionais) distribuídas na parede que sobrou
    if (slits > 0) {
        const c = THREE.MathUtils.degToRad(openingDirection);
        const remaining = Math.PI * 2 - span;
        const startY = Math.min(slitY ?? height * 0.5, height - slitHeight - 0.5);
        const rMid = radius - thickness / 2;
        let cutAll = null;
        for (let i = 0; i < slits; i++) {
            const a = c + span / 2 + (i + 0.5) * (remaining / slits);
            const cutter = toCSG(
                createSlitGeometry(slitWidth, slitHeight, thickness * 3),
                { x: Math.sin(a) * rMid, y: startY, z: Math.cos(a) * rMid, rotY: a } // eixo Z local aponta para fora
            );
            cutAll = cutAll ? cutAll.union(cutter) : cutter;
        }
        csg = csg.subtract(cutAll);
    }
    return metricUV(csgToGeometry(csg), { cylindrical: true });   // torre: UV por arco (sem esticar nas curvas)
}

/**
 * Torre circular oca, sem teto, com uma abertura lateral larga.
 * @param {Object} o
 * @param {number} o.radius            raio externo
 * @param {number} o.height            altura
 * @param {number} o.thickness         espessura da parede
 * @param {number} o.segments          lados do cilindro (menos = CSG mais rápido)
 * @param {number} o.openingPercent    fatia da circunferência aberta (0.2 a 0.4 = 20% a 40%)
 * @param {number} o.openingDirection  para onde a abertura aponta, em graus (0 = +Z, 90 = +X)
 * @param {number} o.openingHeight     altura da abertura (padrão: Infinity = de cima a baixo);
 *                                     valor menor deixa parede acima da abertura
 * @param {number} o.slits             nº de seteiras distribuídas na parede que sobrou
 * @param {number} o.slitWidth
 * @param {number} o.slitHeight
 * @param {number} o.slitY             altura da base das seteiras
 * @param {THREE.Material} o.material
 * @param {THREE.Vector3}  o.position  centro da base da torre
 * @param {number} o.rotationY
 * @param {boolean} o.physics          cria corpo estático no Fisica.js (padrão true)
 * @returns {THREE.Mesh}
 */
export function createTower({
    radius = 4,
    height = 14,
    thickness = 0.8,
    segments = 32,
    openingPercent = 0.3,
    openingDirection = 0,
    openingHeight = Infinity,
    slits = 0,
    slitWidth = 0.35,
    slitHeight = 1.6,
    slitY = null,
    material = defaultMaterial(),
    position = new THREE.Vector3(),
    rotationY = 0,
    physics = true,
} = {}) {
    const percent = THREE.MathUtils.clamp(openingPercent, 0.05, 0.8);

    // Torres iguais (só mudam posição/rotação) reaproveitam a MESMA geometria
    const params = { radius, height, thickness, segments, percent, openingDirection, openingHeight, slits, slitWidth, slitHeight, slitY };
    const key = JSON.stringify(params);
    let geometry = towerGeoCache.get(key);
    if (!geometry) {
        geometry = buildTowerGeometry(params);
        towerGeoCache.set(key, geometry);
    }

    const tower = new THREE.Mesh(geometry, material);
    tower.castShadow = true;
    tower.receiveShadow = true;
    tower.position.copy(position);
    tower.rotation.y = rotationY;
    tower.userData.tower = { radius, height, thickness, openingPercent: percent, openingDirection };

    if (physics) createStaticMeshBody(tower);
    return tower;
}

// ======================================================================
//  PÓRTICO (FACHADA COM ARCO)
// ======================================================================

/**
 * Fachada de entrada: bloco de pedra com um arco (retângulo + semicírculo no topo)
 * vazado por CSG. Origem no centro da base; espessura em Z.
 * @param {number} o.width      largura da passagem (vão)
 * @param {number} o.height     altura da fachada
 * @param {number} o.thickness  espessura
 * @param {number} o.archHeight altura total do arco (do chão ao topo do semicírculo)
 * @param {number} o.overlap    quanto o bloco entra nas torres vizinhas (cada lado)
 */
export function createArchFacade({
    width = 5, height = 8, thickness = 1, archHeight = 6, overlap = 0.4,
    material = defaultMaterial(),
    position = new THREE.Vector3(),
    rotationY = 0,
    physics = true,
} = {}) {
    const geo = new THREE.BoxGeometry(width + 2 * overlap, height, thickness);
    geo.translate(0, height / 2, 0);
    const base = new THREE.Mesh(geo, material);

    // o molde começa abaixo do chão para não ter face coplanar com a base do bloco
    const facade = cutSlits(base, [{ x: 0, y: -0.5, z: 0, width, height: archHeight + 0.5, rotY: 0 }]);
    geo.dispose();

    facade.position.copy(position);
    facade.rotation.y = rotationY;
    if (physics) createStaticMeshBody(facade);
    return facade;
}

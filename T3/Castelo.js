import * as THREE from 'three';
import { createRigidBody } from './Fisica.js';
import { ArchedDoor } from './Portas.js';
import { Ambiente } from './Ambiente.js';
import { aplicarTextura, metricUV, uvMundo } from './Texturas.js';
import { createTower, cutSlits, slitsAlongWall, createArchFacade, createStaticMeshBody } from './CSG.js';

// O enunciado pede MeshLambertMaterial em todos os objetos (exceto as chaves)
const lambert = (color) => new THREE.MeshLambertMaterial({ color });

/* ==========================================================================
 *  CONFIGURAÇÃO  (tudo que antes era número "solto" no código está aqui)
 *  Para alterar o castelo, passe só o que quiser mudar:
 *     new Castle(scene, { config: { width: 100 }, interior: meuInterior })
 * ========================================================================== */
const DEFAULTS = {
    width: 80,   // distância entre os centros das torres de canto (eixo X)
    depth: 70,   // idem (eixo Z)

    wall: {
        innerHeight: 8,      // altura do muro interno = nível da laje de caminhada
        parapetHeight: 3.4,  // quanto o muro externo passa acima da laje (parapeito)
        outerThickness: 1.0,
        innerThickness: 0.6,
        gap: 6,              // distância entre muro externo e interno (corredor)
        projection: 2        // quanto as torres de muro saem para fora da muralha
    },
    merlon: { width: 1.3, height: 1.5, thickness: 0.7, spacing: 1.1, physics: true },
    // Seteiras (CSG) nas muralhas externas: duas fiadas (abaixo e acima da laje de ronda)
    slits: { enabled: true, width: 0.4, height: 1.8, spacing: 5.5, margin: 1.8, rows: [3.2, 9.0] },
    // Torres de canto: base maciça até a laje + parte superior oca (CSG) com abertura
    // de 20-40% da circunferência voltada para os caminhos de ronda, sem teto.
    cornerTower: { radius: 5, extraHeight: 4, wallThickness: 0.9, openingPercent: 0.25, slits: 3 },
    sideTower:   { length: 9, extraHeight: 3 },
    gatehouse:   { towerLength: 9, passageWidth: 5, passageHeight: 6.6, extraHeight: 4 },
    tower: {
        wallThickness: 0.9, doorWidth: 3.2, groundDoorHeight: 4.5, upperDoorHeight: 3, roofThickness: 0.4,
        // Seteiras (CSG) na face externa das torres quadradas (guarita e torres de muro): duas fiadas
        slits: { enabled: true, width: 0.4, height: 1.8, spacing: 2.5, margin: 1.5, rows: [3.2, 10] }
    },
    // Texturas (conjuntos em texturas/). tile = lado do ladrilho em metros (maior = padrão maior);
    // tint multiplica a cor (0xffffff = original); normalScale = força do relevo.
    texture: {
        wall:   { tile: 4,   normalScale: 1.2 },                    // parede: muros, torres e pórtico
        brick:  { tile: 2.5, normalScale: 1.0 },                    // tijolos: casas, escadas e ponte
        floor:  { tile: 3,   normalScale: 1.0 },                    // piso: terreno do castelo (ilha e pátio)
        path:   { tile: 4,   normalScale: 1.0, sobrepor: true },    // caminho: fora do castelo e na ponte
        ground: { tile: 8,   normalScale: 0.8 },                    // chão de fora (grama com pedras)
        roof:   { tile: 2.5, normalScale: 1.0 },                    // telhado das casas
        rock:   { tile: 3,   normalScale: 1.0 },                    // portão em ruínas da ponte
        wood:   { tile: 3.2, normalScale: 1.0, sobrepor: true },   // sobrepor: igual ao caminho, então ganha pela altura (portão aberto não some)                    // portas e portão principal
        bark:   { tile: 1,   normalScale: 1.0 },                    // tronco das árvores
        leafA:  { tile: 3 },                                        // copa das árvores (modelo A)
        leafB:  { tile: 3, emissive: 0.5 }                          // copa das árvores (modelo B, emissiva)
    },
    // Contorno em L (opcional): recorte { x, z } no canto fundo-leste. null = contorno retangular.
    notch: null,
    // Muro em L do pátio (desligado). O "L" do castelo é o degrau no muro lateral (jog abaixo).
    lWall: null,
    // Degrau no muro externo de um lado (vista de cima: o muro entra, anda e volta, formando um L/U).
    // run = lado; a = trecho [de, até] ao longo do muro (coordenada local do lado); depth = quanto entra (m).
    // Fica entre a torre quadrada do meio do lado leste e a torre de canto do fundo.
    jog: { run: 'east', a: [-24, -15], depth: 3 },
    // Sem escadas nos muros laterais (oeste/leste): só na frente
    stairs: { enabled: true, skipSides: ['back', 'west', 'east', 'n1', 'n2'], steps: 10, tread: 0.8, width: 2.4, minRunLength: 10, rampSink: 0.4, rampThickness: 0.8 },
    terrain: { islandMargin: 10, moatWidth: 24, moatDepth: 2.5, waterLevel: -0.8 },
    // Ambiente externo: a célula central (castelo + fosso + caminho + borda) é o centro de uma matriz 3x3
    outside: { pathWidth: 6, cellBorder: 8, treeSpacing: 4.5, scatterCount: 260 },
    bridge: { width: 4.5, octagonRadius: 6.2, panelHeight: 2.6, railHeight: 0.9 },
    colors: {
        outerWall: 'rgb(160, 150, 140)',
        innerWall: 'rgb(180, 170, 150)',
        tower:     'rgb(120, 120, 130)',
        slab:      'rgb(100, 98, 100)',
        island:    'rgb(120, 110, 95)',
        grass:     'rgb(70, 110, 60)',
        moatBed:   'rgb(50, 45, 40)',
        wood:      'rgb(110, 60, 25)',
        iron:      'rgb(40, 40, 45)',
        sand:      'rgb(205, 175, 125)',
        water:     0x2e6f8e
    }
};

const EPS = 1e-3;
const SLAB_GROW = 0.01;   // quanto as lajes crescem (altura e larguras), em metros

function mergeDeep(base, extra) {
    const out = Array.isArray(base) ? [...base] : { ...base };
    for (const k of Object.keys(extra || {})) {
        out[k] = (extra[k] && typeof extra[k] === 'object' && !Array.isArray(extra[k]) && base[k])
            ? mergeDeep(base[k], extra[k])
            : extra[k];
    }
    return out;
}

/** Remove de [lo,hi] os intervalos bloqueados e devolve os trechos livres. */
function subtractIntervals([lo, hi], blocks, minLen = 0.3) {
    const out = [];
    let cur = lo;
    for (const [b0, b1] of [...blocks].sort((a, b) => a[0] - b[0])) {
        if (b1 <= cur || b0 >= hi) continue;
        if (b0 - cur > minLen) out.push([cur, b0]);
        cur = Math.max(cur, b1);
    }
    if (hi - cur > minLen) out.push([cur, hi]);
    return out;
}

export class Castle {
    /**
     * @param {THREE.Scene} scene
     * @param {{config?: object, interior?: object}} options
     *   interior: objeto opcional (feito em outro arquivo) com os métodos
     *   build(layout, castle) e update(playerPos).
     */
    constructor(scene, options = {}) {
        this.scene = scene;
        this.cfg = mergeDeep(DEFAULTS, options.config);
        this.interior = options.interior ?? null;
        this.slidingDoors = [];
        this.colliders = [];        // malhas que bloqueiam flechas (raycast da Arma)
        this.doors = [];            // portas ArchedDoor (portão principal)
        this.geoCache = new Map();
        this.wallGeoCache = new Map();

        this.createMaterials();
        this.layout = this.computeLayout();

        this.buildTerrain();
        this.buildBridge();
        this.buildCornerTowers();
        this.buildSides();
        this.buildGatehouse();
        this.buildLWall();
        new Ambiente(this).build();      // planos 3x3, caminho externo e árvores

        // O interior é responsável pelo pátio, salas, portões deslizantes etc.
        this.interior?.build?.(this.layout, this);
    }

    /* ======================================================================
     *  MATERIAIS E PRIMITIVAS
     * ====================================================================== */
    createMaterials() {
        const c = this.cfg.colors;
        this.mat = {
            outer:  lambert(c.outerWall),
            inner:  lambert(c.innerWall),
            tower:  lambert(c.tower),
            slab:   lambert(c.slab),
            island: lambert(c.island),
            grass:  lambert(c.grass),
            bed:    lambert(c.moatBed),
            wood:   lambert(c.wood),
            sand:   lambert(c.sand),
            iron:   lambert(c.iron)
        };
        // Texturas: cor + normal map. As UVs das geometrias estão em metros (metricUV), então `tile`
        // é o lado do ladrilho em metros e o padrão tem o mesmo tamanho em qualquer peça.
        const tx = this.cfg.texture;
        const novo = (nome, o) => aplicarTextura(lambert(0xffffff), nome, o);
        for (const m of [this.mat.outer, this.mat.inner, this.mat.tower, this.mat.slab]) aplicarTextura(m, 'parede', tx.wall);   // slab = laje (teste)
        aplicarTextura(this.mat.wood, 'madeira', tx.wood);          // portas e portão
        this.mat.brick  = novo('tijolos', tx.brick);                // casas, escadas e ponte
        this.mat.path   = novo('caminho', tx.path);                 // caminhos (fora e na ponte)
        this.mat.roof   = novo('telhado', tx.roof);                 // telhado das casas
        this.mat.rock   = novo('rocha', tx.rock);                   // portão em ruínas
        // Terreno do castelo (a ilha: pátio e faixa até o fosso) = piso de lajotas.
        // Só depois do fosso (terra firme + as 8 células) é grama com pedras.
        this.mat.island = novo('piso', tx.floor);
        this.mat.grass  = novo('chao', tx.ground);
        this.mat.water = new THREE.MeshLambertMaterial({
            color: c.water, transparent: true, opacity: 0.78
        });
    }

    getBoxGeometry(w, h, d) {
        const key = `${w.toFixed(3)}|${h.toFixed(3)}|${d.toFixed(3)}`;
        if (!this.geoCache.has(key)) this.geoCache.set(key, metricUV(new THREE.BoxGeometry(w, h, d)));
        return this.geoCache.get(key);
    }

    /** Caixa com física. Rotações de 0/90° são normalizadas (sem rotacionar o corpo). */
    createBox(w, h, d, x, y, z, { mat = this.mat.outer, rotY = 0, mass = 0, physics = true, worldUV = false } = {}) {
        // Lajes (mat.slab): +0.01 em altura e nas duas larguras. Assim elas entram nas peças vizinhas
        // (muros, torres) em vez de ficarem com faces coplanares, que brigam no z-buffer (flicker).
        if (mat === this.mat.slab) { w += SLAB_GROW; h += SLAB_GROW; d += SLAB_GROW; }

        const ang = ((rotY % Math.PI) + Math.PI) % Math.PI;
        let sw = w, sd = d, ry = ang;
        if (Math.abs(ang - Math.PI / 2) < EPS) { sw = d; sd = w; ry = 0; }
        else if (ang < EPS || Math.PI - ang < EPS) ry = 0;

        // worldUV: geometria própria com UVs em coordenadas de mundo (padrão contínuo entre peças vizinhas)
        const geo = worldUV ? uvMundo(this.getBoxGeometry(sw, h, sd).clone(), x, z) : this.getBoxGeometry(sw, h, sd);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(x, y, z);
        mesh.rotation.y = ry;
        mesh.castShadow = mesh.receiveShadow = true;
        this.scene.add(mesh);

        if (physics) {
            const shape = new Ammo.btBoxShape(new Ammo.btVector3(sw / 2, h / 2, sd / 2));
            createRigidBody(mesh, shape, mass);
            this.colliders.push(mesh);
        }
        return mesh;
    }

    createCylinder(radius, height, x, y, z, { mat = this.mat.tower, segments = 24, physics = true } = {}) {
        const mesh = new THREE.Mesh(metricUV(new THREE.CylinderGeometry(radius, radius, height, segments), { cylindrical: true }), mat);
        mesh.position.set(x, y, z);
        mesh.castShadow = mesh.receiveShadow = true;
        this.scene.add(mesh);
        if (physics) {
            const shape = new Ammo.btCylinderShape(new Ammo.btVector3(radius, height / 2, radius));
            createRigidBody(mesh, shape, 0);
            this.colliders.push(mesh);
        }
        return mesh;
    }

    /* ======================================================================
     *  LAYOUT E SISTEMA DE COORDENADAS POR LADO
     *  Cada lado (back/front/west/east) tem um referencial local:
     *    a = posição ao longo do muro, p = distância à muralha (p>0 = fora)
     * ====================================================================== */
    computeLayout() {
        const { width, depth, wall, terrain, notch } = this.cfg;
        const hw = width / 2, hd = depth / 2;
        const hi = wall.innerHeight;
        const ho = hi + wall.parapetHeight;
        const towerDepth = wall.projection + wall.gap + wall.innerThickness / 2;
        const inset = wall.gap + wall.innerThickness / 2;

        const xi = hw + terrain.islandMargin, zi = hd + terrain.islandMargin;
        const xo = xi + terrain.moatWidth,   zo = zi + terrain.moatWidth;

        let frames, runs, corners;
        const N = { back: [0, -1], front: [0, 1], west: [-1, 0], east: [1, 0] };
        const cornerAt = (x, z, n1, n2) => ({
            x, z, facing: Math.atan2(-(N[n1][0] + N[n2][0]), -(N[n1][1] + N[n2][1]))   // diagonal para dentro
        });
        let xn = hw, zn = -hd;

        if (!notch) {
            // contorno retangular: 4 torres de canto alinhadas
            frames = {
                front: this.makeFrame('front', hd), west: this.makeFrame('west', hw),
                back: this.makeFrame('back', hd),   east: this.makeFrame('east', hw)
            };
            runs = [
                { name: 'front', frame: frames.front, aLo: -hw, aHi: hw, loEnd: 'convex', hiEnd: 'convex', gate: true },
                { name: 'west',  frame: frames.west,  aLo: -hd, aHi: hd, loEnd: 'convex', hiEnd: 'convex', mid: 0 },
                { name: 'back',  frame: frames.back,  aLo: -hw, aHi: hw, loEnd: 'convex', hiEnd: 'convex', mid: 0 },
                { name: 'east',  frame: frames.east,  aLo: -hd, aHi: hd, loEnd: 'convex', hiEnd: 'convex', mid: 0 }
            ];
            corners = [
                cornerAt(-hw, -hd, 'back', 'west'), cornerAt(hw, -hd, 'back', 'east'),
                cornerAt(hw, hd, 'east', 'front'),  cornerAt(-hw, hd, 'front', 'west')
            ];
        } else {
            // Contorno em L: (-hw,-hd) -> (xn,-hd) -> (xn,zn) -> (hw,zn) -> (hw,hd) -> (-hw,hd)
            xn = hw - notch.x; zn = -hd + notch.z;
            frames = {
                front: this.makeFrame('front', hd),
                west:  this.makeFrame('west', hw),
                back:  this.makeFrame('back', hd),
                n2:    this.makeFrame('east', hw - notch.x),
                n1:    this.makeFrame('back', hd - notch.z),
                east:  this.makeFrame('east', hw)
            };
            runs = [
                { name: 'front', frame: frames.front, aLo: -hw, aHi: hw, loEnd: 'convex', hiEnd: 'convex', gate: true },
                { name: 'west',  frame: frames.west,  aLo: -hd, aHi: hd, loEnd: 'convex', hiEnd: 'convex', mid: 0 },
                { name: 'back',  frame: frames.back,  aLo: -hw, aHi: xn, loEnd: 'convex', hiEnd: 'convex', mid: (-hw + xn) / 2 },
                { name: 'n2',    frame: frames.n2,    aLo: -hd, aHi: zn, loEnd: 'convex', hiEnd: 'reentrant-ext' },
                { name: 'n1',    frame: frames.n1,    aLo: xn,  aHi: hw, loEnd: 'reentrant', hiEnd: 'convex' },
                { name: 'east',  frame: frames.east,  aLo: zn,  aHi: hd, loEnd: 'convex', hiEnd: 'convex', mid: (zn + hd) / 2 }
            ];
            corners = [
                cornerAt(-hw, -hd, 'back', 'west'), cornerAt(xn, -hd, 'back', 'east'),
                cornerAt(xn, zn, 'east', 'back'),   cornerAt(hw, zn, 'back', 'east'),
                cornerAt(hw, hd, 'east', 'front'),  cornerAt(-hw, hd, 'front', 'west')
            ];
        }
        for (const k of Object.keys(frames)) frames[k].name = k;

        return {
            hw, hd, hi, ho, towerDepth, xn, zn,
            courtyard: { minX: -(hw - inset), maxX: hw - inset, minZ: -(hd - inset), maxZ: hd - inset },
            gate: { x: 0, z: hd, width: this.cfg.gatehouse.passageWidth, height: this.cfg.gatehouse.passageHeight },
            moat: { xi, zi, xo, zo },
            // célula central da matriz 3x3 (castelo + fosso + caminho externo + borda de grama)
            cell: {
                w: 2 * (xo + this.cfg.outside.pathWidth + this.cfg.outside.cellBorder),
                d: 2 * (zo + this.cfg.outside.pathWidth + this.cfg.outside.cellBorder)
            },
            frames, runs, corners
        };
    }

    /** Referencial de um trecho de muro: a = ao longo, p = para fora; `extent` = distância do plano da muralha à origem. */
    makeFrame(side, extent) {
        const normals = { back: [0, -1], front: [0, 1], west: [-1, 0], east: [1, 0] };
        const [nx, nz] = normals[side];
        const tx = -nz, tz = nx;
        return {
            side, nx, nz, tx, tz, extent,
            rotY: nx !== 0 ? Math.PI / 2 : 0,
            toWorld: (a, p) => ({
                x: tx * a + nx * (p + extent),
                z: tz * a + nz * (p + extent)
            })
        };
    }

    localBox(frame, a, p, y, wT, h, dN, mat = this.mat.tower) {
        const { x, z } = frame.toWorld(a, p);
        return this.createBox(wT, h, dN, x, y, z, { rotY: frame.rotY, mat });
    }

    /* ======================================================================
     *  AMEIAS
     * ====================================================================== */
    /** Fileira de ameias ao longo de um segmento centrado em (cx,cz) com orientação rotY. */
    merlonsAlong(cx, cz, rotY, len, y, { perp = 0, skipHalf = 0, mat = this.mat.outer, height } = {}) {
        const m = this.cfg.merlon;
        const h = height ?? m.height;
        const n = Math.floor((len + m.spacing) / (m.width + m.spacing));
        if (n < 1) return;
        const total = n * m.width + (n - 1) * m.spacing;
        const ex = Math.cos(rotY), ez = -Math.sin(rotY);
        const px = Math.sin(rotY), pz = Math.cos(rotY);
        for (let k = 0; k < n; k++) {
            const s = -total / 2 + m.width / 2 + k * (m.width + m.spacing);
            if (skipHalf && Math.abs(s) <= skipHalf) continue;
            this.createBox(m.width, h, m.thickness,
                cx + ex * s + px * perp, y + h / 2, cz + ez * s + pz * perp,
                { rotY, mat, physics: m.physics });
        }
    }

    merlonsRing(cx, cz, radius, y, mat = this.mat.tower, skip = null) {
        const m = this.cfg.merlon;
        const n = Math.floor((2 * Math.PI * radius) / (m.width + m.spacing));
        for (let k = 0; k < n; k++) {
            const th = (k / n) * Math.PI * 2;
            if (skip) {
                // pula as ameias dentro do arco aberto da torre
                const d = Math.atan2(Math.sin(th - skip.center), Math.cos(th - skip.center));
                if (Math.abs(d) < skip.half + 0.05) continue;
            }
            this.createBox(m.width, m.height, m.thickness,
                cx + Math.sin(th) * radius, y + m.height / 2, cz + Math.cos(th) * radius,
                { rotY: th, mat, physics: m.physics });
        }
    }

    /** Ameias no perímetro de uma laje retangular, em coordenadas locais do frame. */
    merlonsRect(frame, a0, a1, p0, p1, y, mat = this.mat.tower) {
        const mt = this.cfg.merlon.thickness;
        const am = (a0 + a1) / 2, pm = (p0 + p1) / 2;
        const edge = (a, p, len, rot) => {
            const w = frame.toWorld(a, p);
            this.merlonsAlong(w.x, w.z, rot, len, y, { mat });
        };
        edge(am, p1 - mt / 2, a1 - a0, frame.rotY);
        edge(am, p0 + mt / 2, a1 - a0, frame.rotY);
        edge(a1 - mt / 2, pm, p1 - p0 - 2 * mt, frame.rotY + Math.PI / 2);
        edge(a0 + mt / 2, pm, p1 - p0 - 2 * mt, frame.rotY + Math.PI / 2);
    }

    /* ======================================================================
     *  TERRENO, FOSSO E ÁGUA
     * ====================================================================== */
    buildTerrain() {
        const { terrain: t } = this.cfg;
        const { xi, zi, xo, zo } = this.layout.moat;
        const Lx = this.layout.cell.w / 2, Lz = this.layout.cell.d / 2, bed = t.moatDepth;

        // Leito do fosso
        this.createBox(2 * Lx, 1, 2 * Lz, 0, -bed - 0.5, 0, { mat: this.mat.bed });
        // Ilha do castelo (topo em y = 0)
        this.createBox(2 * xi, bed, 2 * zi, 0, -bed / 2, 0, { mat: this.mat.island, worldUV: true });
        // Terra firme ao redor do fosso
        const northSouth = Lz - zo, eastWest = Lx - xo;
        this.createBox(2 * Lx, bed, northSouth, 0, -bed / 2, -(zo + Lz) / 2, { mat: this.mat.grass, worldUV: true });
        this.createBox(2 * Lx, bed, northSouth, 0, -bed / 2,  (zo + Lz) / 2, { mat: this.mat.grass, worldUV: true });
        this.createBox(eastWest, bed, 2 * zo, -(xo + Lx) / 2, -bed / 2, 0, { mat: this.mat.grass, worldUV: true });
        this.createBox(eastWest, bed, 2 * zo,  (xo + Lx) / 2, -bed / 2, 0, { mat: this.mat.grass, worldUV: true });

        // Água (só visual)
        const water = new THREE.Mesh(
            new THREE.PlaneGeometry(2 * (xo + 0.3), 2 * (zo + 0.3)), this.mat.water);
        water.rotation.x = -Math.PI / 2;
        water.position.y = t.waterLevel;
        water.userData.noCast = true;
        this.scene.add(water);
        this.water = water;
    }

    /* ======================================================================
     *  PONTE COM PLATAFORMA OCTOGONAL (estilo Bodiam)
     * ====================================================================== */
    buildBridge() {
        const { bridge: b, terrain: t, wall } = this.cfg;
        const { zi, zo } = this.layout.moat;
        const { hd } = this.layout;
        const len = zo - zi, zm = (zi + zo) / 2;
        const r = b.octagonRadius, apothem = r * Math.cos(Math.PI / 8);

        // Alturas diferentes evitam Z-fighting: pedra (topo y=0) < piso de tijolo (0.02) < faixa de caminho (0.05)
        const GRASS_TOP = 0.02, SAND_TOP = 0.05;
        const sandWidth = 2.4;

        // Trecho de piso: tijolo na largura toda + faixa de caminho no meio (UVs de mundo: o padrão
        // do caminho continua igual na ponte, no trecho do portão e no caminho de fora)
        const deck = (l, zc) => {
            this.createBox(b.width, GRASS_TOP, l, 0, GRASS_TOP / 2, zc, { mat: this.mat.brick, physics: false });
            this.createBox(sandWidth, SAND_TOP - GRASS_TOP, l, 0, (GRASS_TOP + SAND_TOP) / 2, zc,
                { mat: this.mat.path, physics: false, worldUV: true });
        };

        // Passadiço reto em DOIS trechos, um de cada lado da plataforma octogonal (antes era uma peça só
        // atravessando a plataforma: o topo dela e o da peça ficavam coplanares e brigavam = flicker).
        // Corpo de tijolo (com física) até a face reta do octógono; piso até a borda do topo da plataforma.
        const topEdge = apothem * 0.96;                       // borda do topo da plataforma (r * 0.96)
        const nearBody = [zi - 0.2, zm - apothem], farBody = [zm + apothem, zo + 0.2];
        for (const [z0, z1] of [nearBody, farBody]) {
            this.createBox(b.width, t.moatDepth, z1 - z0, 0, -t.moatDepth / 2, (z0 + z1) / 2, { mat: this.mat.brick });
        }
        deck((zm - topEdge) - (zi - 0.2), ((zi - 0.2) + (zm - topEdge)) / 2);   // lado do castelo
        deck(zo - (zm + topEdge), ((zm + topEdge) + zo) / 2);                   // lado de fora (termina em zo)

        // Caminho do portão até a ponte (é onde o portão levadiço deita)
        const gateZ = hd + wall.projection;
        const pathLen = (zi - 0.2) - gateZ;
        if (pathLen > 0.1) deck(pathLen, (gateZ + zi - 0.2) / 2);

        // Plataforma octogonal no meio da ponte (SEM muros): pilar até o leito + piso + faixa de caminho
        const oct = new THREE.Mesh(metricUV(new THREE.CylinderGeometry(r, r, t.moatDepth, 8), { cylindrical: true }), this.mat.brick);
        oct.rotation.y = Math.PI / 8;
        oct.position.set(0, -t.moatDepth / 2, zm);
        oct.castShadow = oct.receiveShadow = true;
        this.scene.add(oct);
        createRigidBody(oct, new Ammo.btCylinderShape(new Ammo.btVector3(r, t.moatDepth / 2, r)), 0);
        this.colliders.push(oct);

        const grassTop = new THREE.Mesh(metricUV(new THREE.CylinderGeometry(r * 0.96, r * 0.96, GRASS_TOP, 8), { cylindrical: true }), this.mat.brick);
        grassTop.rotation.y = Math.PI / 8;
        grassTop.position.set(0, GRASS_TOP / 2, zm);
        grassTop.receiveShadow = true;
        this.scene.add(grassTop);
        this.createBox(sandWidth, SAND_TOP - GRASS_TOP, 2 * apothem * 0.96, 0, (GRASS_TOP + SAND_TOP) / 2, zm,
            { mat: this.mat.path, physics: false, worldUV: true });

        // Muretas laterais nos trechos retos (impedem cair no fosso)
        const rail = (sx, z0, z1) => {
            if (z1 - z0 < 0.5) return;
            this.createBox(0.3, b.railHeight, z1 - z0, sx * (b.width / 2 - 0.15),
                b.railHeight / 2, (z0 + z1) / 2, { mat: this.mat.brick });
        };
        const nearEnd = zm - apothem;      // fim do trecho reto do lado do castelo
        const farStart = zm + apothem;     // início do trecho reto do lado de fora

        // Parede quebrada: lado DIREITO (+x, de quem vem de fora), entre a plataforma e o castelo
        const wallLen = 3.6;                       // largura do portão em ruínas
        if (nearEnd - zi - 1.2 >= wallLen) {
            const wc = (zi + nearEnd) / 2;
            const w0 = wc - wallLen / 2, w1 = wc + wallLen / 2;
            rail(-1, zi, nearEnd);
            rail(1, zi, w0);
            rail(1, w1, nearEnd);
            this.buildBrokenWall(wc, wallLen);
        } else {
            rail(-1, zi, nearEnd);
            rail(1, zi, nearEnd);
        }
        rail(-1, farStart, zo);
        rail(1, farStart, zo);
    }

    /**
     * Portão em ruínas na lateral direita da ponte: silhueta de portão (retângulo + topo
     * arredondado) com um arco vazado, lascado do lado de fora (o lado do castelo fica inteiro).
     * Desenhado como Shape (u = ao longo da ponte, v = altura) e extrudado.
     */
    buildBrokenWall(zc, len) {
        const { bridge: b } = this.cfg;
        const x = b.width / 2 - 0.3;                 // centro da parede (espessura 0.6)
        const T = 0.6;
        const R = len / 2;                           // raio do arredondado externo (1.8)
        const H = 3.4;                               // altura total do portão
        const cy = H - R;                            // centro do arco externo
        const hr = 1.0, hv = 1.4;                    // vão: meia largura e início do arco (topo = hv + hr)

        const sh = new THREE.Shape();
        sh.moveTo(-R, 0);
        sh.lineTo(-hr, 0);                           // base do pilar esquerdo
        sh.lineTo(-hr, hv);
        sh.absarc(0, hv, hr, Math.PI, 0, true);      // arco do vão (por cima)
        sh.lineTo(hr, 0);                            // base do pilar direito
        sh.lineTo(R, 0);
        // borda lascada (pilar direito e topo quebrados), subindo e voltando em direção ao centro
        for (const [u, v] of [[R, 0.8], [1.6, 1.1], [1.65, 1.6], [1.35, 1.85], [1.25, 2.3],
                              [1.0, 2.6], [0.75, 2.45], [0.55, 3.0], [0.1, 2.85], [-0.3, 3.2]]) sh.lineTo(u, v);
        sh.absarc(0, cy, R, Math.PI * 0.64, Math.PI, false);   // resto do arredondado externo (lado inteiro)
        sh.closePath();

        const geo = new THREE.ExtrudeGeometry(sh, { depth: T, bevelEnabled: false, curveSegments: 20 });
        geo.translate(0, 0, -T / 2);
        const ruin = new THREE.Mesh(geo, this.mat.rock);
        ruin.rotation.y = -Math.PI / 2;              // u -> +z (lado lascado para fora), espessura em x
        ruin.position.set(x, 0, zc);
        ruin.castShadow = ruin.receiveShadow = true;
        this.scene.add(ruin);
        this.colliders.push(ruin);

        // Colisão aproximada (invisível): pilares + mureta baixa sob o vão (não dá para cair por ali)
        const col = (h, u0, u1) => {
            const c = this.createBox(T, h, u1 - u0, x, h / 2, zc + (u0 + u1) / 2, { mat: this.mat.tower });
            c.visible = false;
        };
        col(H - 0.2, -R, -hr);       // pilar esquerdo (inteiro)
        col(2.2, hr, R);             // pilar direito (quebrado)
        col(b.railHeight, -hr, hr);  // sob o arco

        // Entulho caído sobre o passadiço (só visual, não atrapalha o jogador)
        const rubble = [[-0.8, 1.9, 0.45, 0.5], [-1.2, 1.4, 0.35, 1.1], [-0.6, 2.3, 0.3, 0.2], [-1.1, 0.4, 0.3, 0.9]];
        for (const [dx, dz, size, rot] of rubble) {
            this.createBox(size, size * 0.8, size * 1.1, x + dx, size * 0.4 + 0.02, zc + dz,
                { mat: this.mat.rock, rotY: rot, physics: false });
        }
    }

    /* ======================================================================
     *  TORRES CILÍNDRICAS DE CANTO (corpo sólido + cornija + ameias)
     * ====================================================================== */
    buildCornerTowers() {
        const { hi, ho, corners } = this.layout;
        const { radius: R, extraHeight, wallThickness, openingPercent, slits } = this.cfg.cornerTower;
        const H = ho + extraHeight;
        const half = Math.PI * openingPercent;

        for (const { x, z, facing } of corners) {
            // Base maciça até a laje do caminho de ronda (o piso da torre continua a laje)
            this.createCylinder(R, hi, x, hi / 2, z, { segments: 32 });

            // Parte superior oca e SEM teto, aberta por CSG (fatia de 20-40% da circunferência)
            // voltada para o interior: é por ali que os caminhos de ronda entram na torre.
            const upper = createTower({
                radius: R, height: H - hi, thickness: wallThickness, segments: 32,
                openingPercent, openingDirection: 0, slits,
                slitWidth: 0.4, slitHeight: 2,
                material: this.mat.tower,
                position: new THREE.Vector3(x, hi, z), rotationY: facing
            });
            this.scene.add(upper);
            this.colliders.push(upper);

            // Ameias no topo da parede (menos no trecho aberto)
            this.merlonsRing(x, z, R - wallThickness / 2, H, this.mat.tower, { center: facing, half });
        }
    }

    /* ======================================================================
     *  MURALHAS DUPLAS + TORRES QUADRADAS (back, west, east; front tem a guarita)
     * ====================================================================== */
    buildSides() {
        const { wall, cornerTower, sideTower, gatehouse, stairs } = this.cfg;
        const { ho, runs } = this.layout;
        const R = cornerTower.radius;
        const innerShrink = wall.gap - wall.innerThickness / 2;   // pontas em canto externo
        const innerGrow = wall.gap + wall.innerThickness / 2;     // pontas em canto interno do L

        for (const run of runs) {
            const f = run.frame;

            // Torres de muro (a guarita ocupa um bloco contínuo no front)
            let blocks = [];
            if (run.gate) {
                const half = gatehouse.passageWidth / 2 + gatehouse.towerLength;
                blocks = [[-half, half]];
            } else if (run.mid !== undefined) {
                const c = run.mid, hl = sideTower.length / 2;
                blocks = [[c - hl, c + hl]];
                this.buildRectTower(f, {
                    a: c, lenA: sideTower.length, height: ho + sideTower.extraHeight,
                    faces: { out: 'solid', in: 'ground', tp: 'both', tm: 'both' }
                });
            }

            // intervalos (em a) do muro externo, do muro interno e da laje de caminhada
            const outerLo = run.aLo + R - 0.6, outerHi = run.aHi - R + 0.6;
            const innerLo = run.loEnd === 'convex' ? run.aLo + innerShrink
                : run.loEnd === 'reentrant' ? run.aLo - innerShrink : run.aLo - innerGrow;
            const innerHi = run.hiEnd === 'convex' ? run.aHi - innerShrink
                : run.hiEnd === 'reentrant' ? run.aHi + innerShrink : run.aHi + innerGrow;
            const slabLo = run.loEnd === 'convex' ? run.aLo + R * 0.5 - 0.6
                : run.loEnd === 'reentrant' ? run.aLo : run.aLo - wall.gap;
            const slabHi = run.hiEnd === 'convex' ? run.aHi - R * 0.5 + 0.6
                : run.hiEnd === 'reentrant' ? run.aHi : run.aHi + innerGrow;

            // degrau: o muro externo reto e a laje larga param nele (buildJog refaz os dois)
            const jog = this.cfg.jog && this.cfg.jog.run === run.name ? this.cfg.jog : null;
            const ot = wall.outerThickness;
            const outerBlocks = jog ? [...blocks, [jog.a[0] - ot / 2, jog.a[1] + ot / 2]] : blocks;
            const slabBlocks  = jog ? [...blocks, [jog.a[0] - 0.5, jog.a[1] + 0.5]] : blocks;

            const outerSegs = subtractIntervals([outerLo, outerHi], outerBlocks);
            const innerSegs = subtractIntervals([innerLo, innerHi], blocks);
            const slabSegs  = subtractIntervals([slabLo, slabHi], slabBlocks);
            const stairsOn = stairs.enabled && !stairs.skipSides.includes(run.name);

            for (const [s0, s1] of outerSegs) this.buildOuterWall(f, (s0 + s1) / 2, s1 - s0);
            for (const [s0, s1] of innerSegs) this.buildInnerWall(f, (s0 + s1) / 2, s1 - s0, outerSegs, stairsOn);
            for (const [s0, s1] of slabSegs) {
                this.buildSlab(f, (s0 + s1) / 2, s1 - s0);
                if (stairsOn && s1 - s0 >= stairs.minRunLength) this.buildStairs(f, (s0 + s1) / 2);
            }
            if (jog) this.buildJog(f, jog);
        }
    }

    /**
     * Degrau no muro externo: duas paredes perpendiculares (entrada e saída) e um trecho recuado
     * `depth` metros para dentro, com seteiras e ameias. A laje do caminho de ronda fica mais
     * estreita nesse trecho (acompanha o muro recuado), mantendo o corredor passável.
     */
    buildJog(f, { a: [j0, j1], depth: D }) {
        const { wall } = this.cfg;
        const { ho, hi } = this.layout;
        const t = wall.outerThickness;
        const mat = this.mat.outer;
        const mid = (j0 + j1) / 2;

        // trecho recuado (p = -D), com seteiras por CSG
        this.buildSlitPanel(f, {
            a: mid, p: -D, y0: 0, len: j1 - j0 + t, h: ho, thick: t,
            rows: this.cfg.slits.rows, slits: { ...this.cfg.slits, spacing: 4, margin: 1.5 }, mat
        });
        const wb = f.toWorld(mid, -D);
        this.merlonsAlong(wb.x, wb.z, f.rotY, j1 - j0 - t - 0.2, ho, { mat });

        // paredes perpendiculares: da face externa (p = +t/2) até a face de trás do trecho recuado
        const pc = -D / 2, len = D + t;
        for (const aj of [j0, j1]) {
            this.localBox(f, aj, pc, ho / 2, t, ho, len, mat);
            const w = f.toWorld(aj, pc);
            this.merlonsAlong(w.x, w.z, f.rotY + Math.PI / 2, len - t - 0.2, ho, { mat });
        }

        // laje do corredor no trecho do degrau: vai do muro interno até a face interna do trecho recuado
        const slabT = 0.3;
        const pOut = -D - t / 2;                              // face interna do trecho recuado
        const pIn = -(wall.gap + wall.innerThickness / 2);    // face do muro interno
        this.localBox(f, mid, (pIn + pOut) / 2, hi - slabT / 2 - 0.01, j1 - j0 + 1, slabT, pOut - pIn, this.mat.slab);
    }

    buildOuterWall(f, a, len) {
        const { wall, merlon, slits } = this.cfg;
        const { ho } = this.layout;

        if (slits.enabled) this.buildSlitWall(f, a, len);
        else this.localBox(f, a, 0, ho / 2, len, ho, wall.outerThickness, this.mat.outer);

        const w = f.toWorld(a, wall.outerThickness / 2 - merlon.thickness / 2);
        this.merlonsAlong(w.x, w.z, f.rotY, len - 0.2, ho, { mat: this.mat.outer });
    }

    /** Muralha externa com seteiras (retângulo + arco no topo) feitas por CSG. */
    buildSlitWall(f, a, len) {
        const { wall, slits } = this.cfg;
        const { ho } = this.layout;

        // Segmentos de mesmo comprimento reaproveitam a geometria (CSG é caro)
        const key = len.toFixed(2);
        let geo = this.wallGeoCache.get(key);
        if (!geo) {
            const baseGeo = new THREE.BoxGeometry(len, ho, wall.outerThickness);
            baseGeo.translate(0, ho / 2, 0);                         // origem na base
            const count = Math.max(1, Math.floor((len - 2 * slits.margin) / slits.spacing));
            const specs = [];
            slits.rows.forEach((rowY, i) => {
                specs.push(...slitsAlongWall({
                    length: len, height: ho, count: i % 2 ? Math.max(1, count - 1) : count, // fiadas alternadas
                    y: rowY, width: slits.width, slitHeight: slits.height, margin: slits.margin
                }));
            });
            geo = cutSlits(new THREE.Mesh(baseGeo), specs).geometry;
            baseGeo.dispose();
            this.wallGeoCache.set(key, geo);
        }

        const wallMesh = new THREE.Mesh(geo, this.mat.outer);
        const { x, z } = f.toWorld(a, 0);
        wallMesh.position.set(x, 0, z);
        wallMesh.rotation.y = f.rotY;
        wallMesh.castShadow = wallMesh.receiveShadow = true;
        this.scene.add(wallMesh);
        createStaticMeshBody(wallMesh);   // malha exata: flechas passam pelas seteiras
        this.colliders.push(wallMesh);
    }

    buildInnerWall(f, a, len, outerSegs, stairsOn = false) {
        const { wall, merlon, stairs } = this.cfg;
        const { hi } = this.layout;
        const slabT = 0.3;
        const p = -wall.gap;
        this.localBox(f, a, p, (hi - slabT) / 2, len, hi - slabT, wall.innerThickness, this.mat.inner);

        // Parapeito baixo e só decorativo no lado do pátio (sem corte onde há escada)
        const pm = -(wall.gap + wall.innerThickness / 2) + merlon.thickness / 2;
        const w = f.toWorld(a, pm);
        const stairSeg = stairsOn && outerSegs.some(([s0, s1]) =>
            s1 - s0 >= stairs.minRunLength && Math.abs((s0 + s1) / 2 - a) < len / 2 + 1);
        this.merlonsAlong(w.x, w.z, f.rotY, len - 0.2, hi, {
            mat: this.mat.inner, height: 0.9, skipHalf: stairSeg ? stairs.width / 2 + 0.4 : 0
        });
    }

    buildSlab(f, a, len) {
        const { wall } = this.cfg;
        const { hi } = this.layout;
        const slabT = 0.3;
        const width = wall.gap + wall.innerThickness / 2;
        this.localBox(f, a, -width / 2, hi - slabT / 2-0.01, len, slabT, width, this.mat.slab);
    }

    /** Escada: degraus só visuais + rampa única invisível que começa abaixo do chão. */
    buildStairs(f, a) {
        const { wall, stairs } = this.cfg;
        const { hi } = this.layout;
        const pFace = -(wall.gap + wall.innerThickness / 2);
        const rise  = hi / stairs.steps;

        // Visual (sem física): a ponta de cada degrau toca a superfície da rampa
        for (let i = 0; i < stairs.steps - 1; i++) {
            const top = hi - (i + 1) * rise;
            this.localBox(f, a, pFace - stairs.tread * (i + 0.5), top / 2,
                stairs.width, top, stairs.tread, this.mat.brick, false);
        }

        // Rampa (física): do ponto (chão - rampSink) até a laje (hi), em linha reta
        const run    = stairs.tread * stairs.steps;
        const slope  = hi / run;
        const theta  = Math.atan(slope);
        const runR   = run + stairs.rampSink / slope;   // comprimento horizontal total
        const totalH = hi + stairs.rampSink;
        const len    = Math.hypot(runR, totalH);
        const th     = stairs.rampThickness;

        // Centro: ponto médio da superfície, recuado meia espessura pela normal
        const pc = (pFace - runR / 2) + (th / 2) * Math.sin(theta);
        const yc = (hi - stairs.rampSink) / 2 - (th / 2) * Math.cos(theta);

        const { x, z } = f.toWorld(a, pc);
        const ramp = new THREE.Mesh(new THREE.BoxGeometry(stairs.width, th, len), this.mat.inner);
        ramp.rotation.order = 'YXZ';
        ramp.rotation.set(-theta, Math.atan2(f.nx, f.nz), 0);
        ramp.position.set(x, yc, z);
        ramp.visible = false;
        this.scene.add(ramp);

        const shape = new Ammo.btBoxShape(new Ammo.btVector3(stairs.width / 2, th / 2, len / 2));
        createRigidBody(ramp, shape, 0);
    }

    /* ======================================================================
     *  TORRE QUADRADA OCA (faces com portas, piso na altura da laje, telhado ameado)
     *  faces: 'solid' | 'ground' | 'upper' | 'both'   (out, in, tp, tm)
     * ====================================================================== */
    buildRectTower(f, { a, lenA, height, faces, roof = true, doorP = {} }) {
        const { wall, tower } = this.cfg;
        const { hi, towerDepth } = this.layout;
        const tt = tower.wallThickness;
        const pMax = wall.projection;
        const pMin = pMax - towerDepth;
        const pc = (pMin + pMax) / 2;
        const corridorP = (-wall.outerThickness / 2 - wall.gap + wall.innerThickness / 2) / 2;

        const openings = {
            solid:  [],
            ground: [[0, tower.groundDoorHeight]],
            upper:  [[hi, hi + tower.upperDoorHeight]],
            both:   [[0, tower.groundDoorHeight], [hi, hi + tower.upperDoorHeight]]
        };
        const face = (kind, axis, fixed, lo, hiC, doorCenter) => this.buildFace(f, {
            axis, fixed, lo, hi: hiC, doorCenter, openings: openings[kind], height, thick: tt,
            slits: tower.slits.enabled && kind === 'solid' && axis === 't' && fixed > pc   // face externa
        });

        face(faces.out, 't', pMax - tt / 2, a - lenA / 2, a + lenA / 2, a);
        face(faces.in,  't', pMin + tt / 2, a - lenA / 2, a + lenA / 2, a);
        face(faces.tp,  'n', a + lenA / 2 - tt / 2, pMin + tt, pMax - tt, doorP.tp ?? corridorP);
        face(faces.tm,  'n', a - lenA / 2 + tt / 2, pMin + tt, pMax - tt, doorP.tm ?? corridorP);

        // Piso interno na altura da laje (continua o caminho de ronda)
        const floorT = 0.3;
        this.localBox(f, a, pc, hi - floorT / 2, lenA - 2 * tt, floorT, towerDepth - 2 * tt, this.mat.slab);

        if (roof) {
            const rt = tower.roofThickness;
            this.localBox(f, a, pc, height - rt / 2, lenA, rt, towerDepth, this.mat.slab);
            this.merlonsRect(f, a - lenA / 2, a + lenA / 2, pMin, pMax, height);
        }
    }

    /** Painel retangular de parede com seteiras (CSG), em coordenadas locais do frame.
     *  rows = alturas das bases das seteiras, relativas à base do painel (y0). */
    buildSlitPanel(f, { a, p, y0, len, h, thick, rows, slits, mat = this.mat.tower }) {
        const key = `panel|${len.toFixed(2)}|${h.toFixed(2)}|${thick.toFixed(2)}|${rows.join(',')}|${slits.margin}|${slits.spacing}`;
        let geo = this.wallGeoCache.get(key);
        if (!geo) {
            const baseGeo = new THREE.BoxGeometry(len, h, thick);
            baseGeo.translate(0, h / 2, 0);                          // origem na base
            const count = Math.max(1, Math.floor((len - 2 * slits.margin) / slits.spacing));
            const specs = [];
            rows.forEach((rowY, i) => {
                specs.push(...slitsAlongWall({
                    length: len, height: h, count: i % 2 ? Math.max(1, count - 1) : count,
                    y: rowY, width: slits.width, slitHeight: slits.height, margin: slits.margin
                }));
            });
            geo = cutSlits(new THREE.Mesh(baseGeo), specs).geometry;
            baseGeo.dispose();
            this.wallGeoCache.set(key, geo);
        }
        const mesh = new THREE.Mesh(geo, mat);
        const { x, z } = f.toWorld(a, p);
        mesh.position.set(x, y0, z);
        mesh.rotation.y = f.rotY;
        mesh.castShadow = mesh.receiveShadow = true;
        this.scene.add(mesh);
        createStaticMeshBody(mesh);        // malha exata: flechas passam pelas seteiras
        this.colliders.push(mesh);
        return mesh;
    }

    buildFace(f, { axis, fixed, lo, hi, doorCenter, openings, height, thick, slits = false }) {
        const seg = (s0, s1, y0, y1) => {
            const len = s1 - s0, h = y1 - y0;
            if (len < 0.05 || h < 0.05) return;
            const c = (s0 + s1) / 2, yc = (y0 + y1) / 2;
            if (axis === 't') this.localBox(f, c, fixed, yc, len, h, thick, this.mat.tower);
            else              this.localBox(f, fixed, c, yc, thick, h, len, this.mat.tower);
        };
        if (!openings.length) {
            if (slits) {
                this.buildSlitPanel(f, {
                    a: (lo + hi) / 2, p: fixed, y0: 0, len: hi - lo, h: height, thick,
                    rows: this.cfg.tower.slits.rows, slits: this.cfg.tower.slits
                });
            } else seg(lo, hi, 0, height);
            return;
        }

        const dw = this.cfg.tower.doorWidth;
        const d0 = doorCenter - dw / 2, d1 = doorCenter + dw / 2;
        seg(lo, d0, 0, height);   // umbral esquerdo
        seg(d1, hi, 0, height);   // umbral direito
        let y = 0;
        for (const [o0, o1] of openings) { seg(d0, d1, y, o0); y = o1; }
        seg(d0, d1, y, height);   // verga
    }

    /* ======================================================================
     *  GUARITA (GATEHOUSE): duas torres LIGADAS por um bloco sobre a passagem
     * ====================================================================== */
    buildGatehouse() {
        const { gatehouse: g, tower, wall } = this.cfg;
        const { hi, ho, towerDepth } = this.layout;
        const f = this.layout.frames.front;
        const H = ho + g.extraHeight;
        const tt = tower.wallThickness;
        const pMax = wall.projection, pMin = pMax - towerDepth, pc = (pMin + pMax) / 2;
        const aTower = g.passageWidth / 2 + g.towerLength / 2;

        // Torres: lado da passagem só tem porta superior; lado do muro tem as duas
        this.buildRectTower(f, {
            a: -aTower, lenA: g.towerLength, height: H, roof: false,
            faces: { out: 'solid', in: 'ground', tp: 'upper', tm: 'both' }, doorP: { tp: pc }
        });
        this.buildRectTower(f, {
            a: aTower, lenA: g.towerLength, height: H, roof: false,
            faces: { out: 'solid', in: 'ground', tp: 'both', tm: 'upper' }, doorP: { tm: pc }
        });

        // Sala sobre a passagem: piso (teto da passagem) + fachada frontal
        this.localBox(f, 0, pc, (g.passageHeight + hi) / 2, g.passageWidth, hi - g.passageHeight, towerDepth, this.mat.tower);
        this.buildSlitPanel(f, {
            a: 0, p: pMax - tt / 2, y0: hi, len: g.passageWidth, h: H - hi, thick: tt,
            rows: [1.6], slits: { ...tower.slits, margin: 1.2, spacing: 3 }
        });

        // Telhado único cobrindo as duas torres e a ligação, com ameias contínuas
        const totalLen = g.passageWidth + 2 * g.towerLength;
        const rt = tower.roofThickness;
        this.localBox(f, 0, pc, H - rt / 2, totalLen, rt, towerDepth, this.mat.slab);
        this.merlonsRect(f, -totalLen / 2, totalLen / 2, pMin, pMax, H);

        // Pórtico: fachada com arco (retângulo + semicírculo) vazado por CSG, na frente da passagem
        const archPos = f.toWorld(0, pMax - tt / 2 + 0.05);   // +0.05 evita Z-fighting com as torres
        const arch = createArchFacade({
            width: g.passageWidth, height: hi, thickness: tt + 0.1,
            archHeight: g.passageHeight - 0.6,
            material: this.mat.tower,
            position: new THREE.Vector3(archPos.x, 0, archPos.z), rotationY: f.rotY
        });
        this.scene.add(arch);
        this.colliders.push(arch);

        this.buildPortico(f);
        this.buildPortcullis(f, pMax - tt - 0.3, g.passageWidth, g.passageHeight);

        // Portão levadiço: abre por aproximação, tomba para fora e deita sobre o caminho da ponte
        const gp = f.toWorld(0, pMax + 0.12);                 // levemente à frente do pórtico (sem Z-fighting)
        const gate = new ArchedDoor({
            scene: this.scene, mode: 'drawbridge',
            width: g.passageWidth - 0.05, height: g.passageHeight - 0.62, thickness: 0.2,
            position: new THREE.Vector3(gp.x, -0.12, gp.z),   // -0.12: deitado, o topo fica acima do caminho (0.05)
            rotationY: f.rotY,
            material: this.mat.wood, bandMaterial: this.mat.iron,
            openDistance: 18, closeDistance: 21, openTime: 1.6,   // abre de longe: termina antes de o jogador chegar
        });
        this.doors.push(gate);
        this.colliders.push(gate.panel);      // a folha da porta também para flechas

        // Gancho opcional para o portão deslizante do interior
        this.interior?.createMainGate?.(0, 0, this.layout.hd - towerDepth / 2, g.passageWidth, g.passageHeight - 1.5);
    }

    /* ======================================================================
     *  PÓRTICO ELABORADO: moldura do arco com aduelas e fecho, brasão, cornija,
     *  contrafortes escalonados e matacão (balcão com mísulas e ameias).
     *  Tudo em coordenadas locais do frame da frente (a = lateral, p = para fora).
     * ====================================================================== */
    buildPortico(f) {
        const { gatehouse: g, tower, wall } = this.cfg;
        const { hi } = this.layout;
        const pMax = wall.projection;
        const r = g.passageWidth / 2;
        const archTop = g.passageHeight - 0.6;       // topo do arco da fachada (createArchFacade)
        const hb = archTop - r;                      // centro do semicírculo
        const stone = this.mat.tower, dark = this.mat.slab;
        const rot = f.rotY;

        const put = (mesh, a, p, y) => {
            const w = f.toWorld(a, p);
            mesh.position.set(w.x, y, w.z);
            mesh.rotation.y = rot;
            mesh.castShadow = mesh.receiveShadow = true;
            this.scene.add(mesh);
            return mesh;
        };
        const deco = (w, h, d, a, p, y, mat = stone, physics = false) => {
            const w3 = f.toWorld(a, p);
            return this.createBox(w, h, d, w3.x, y, w3.z, { mat, rotY: rot, physics });
        };

        // 1) Moldura do arco (U extrudado: pernas + semicírculo), ligeiramente maior que o vão
        const ri = r + 0.05, ro = r + 0.85;
        const ring = new THREE.Shape();
        ring.moveTo(-ro, 0);
        ring.lineTo(-ri, 0);
        ring.lineTo(-ri, hb);
        ring.absarc(0, hb, ri, Math.PI, 0, true);
        ring.lineTo(ri, 0);
        ring.lineTo(ro, 0);
        ring.lineTo(ro, hb);
        ring.absarc(0, hb, ro, 0, Math.PI, false);
        ring.closePath();
        const ringGeo = new THREE.ExtrudeGeometry(ring, { depth: 0.42, bevelEnabled: false, curveSegments: 32 });
        const ringMesh = put(new THREE.Mesh(ringGeo, stone), 0, pMax - 0.02, 0);
        this.colliders.push(ringMesh);

        // 2) Aduelas (pedras radiais) alternando duas cores + pedra-chave no topo
        const rm = (ri + ro) / 2;
        [25, 50, 75, 105, 130, 155].forEach((deg, i) => {
            const th = THREE.MathUtils.degToRad(deg);
            const blk = new THREE.Mesh(new THREE.BoxGeometry(ro - ri + 0.1, 0.5, 0.3), i % 2 ? stone : dark);
            put(blk, rm * Math.cos(th), pMax + 0.43, hb + rm * Math.sin(th));
            blk.rotation.order = 'YXZ';
            blk.rotation.set(0, rot, th);
        });
        deco(0.6, 0.85, 0.65, 0, pMax + 0.225, hb + rm, dark);

        // 3) Brasão (escudo + cruz) acima do arco
        const s = 0.8;
        const sh = new THREE.Shape();
        sh.moveTo(-0.4 * s, 0.5 * s);
        sh.lineTo(0.4 * s, 0.5 * s);
        sh.lineTo(0.4 * s, -0.1 * s);
        sh.quadraticCurveTo(0.4 * s, -0.55 * s, 0, -0.7 * s);
        sh.quadraticCurveTo(-0.4 * s, -0.55 * s, -0.4 * s, -0.1 * s);
        sh.closePath();
        const shield = put(new THREE.Mesh(
            new THREE.ExtrudeGeometry(sh, { depth: 0.15, bevelEnabled: false, curveSegments: 12 }),
            lambert(0x8b1a1a)), 0, pMax + 0.08, 7.5);
        const gold = lambert(0xd4a017);
        deco(0.4, 0.08, 0.06, 0, pMax + 0.25, 7.55, gold);
        deco(0.08, 0.6, 0.06, 0, pMax + 0.25, 7.5, gold);

        // 4) Cornija projetada sobre a fachada em arco
        deco(6.6, 0.35, 1.3, 0, pMax + 0.05, hi + 0.175, dark);

        // 5) Contrafortes escalonados nas duas laterais (base larga, corpo mais estreito, capitel)
        for (const sg of [-1, 1]) {
            const a = sg * 4.25;
            deco(1.1, 5.0, 0.6, a, pMax + 0.25, 2.5, stone, true);
            deco(0.8, 2.6, 0.4, a, pMax + 0.2, 6.3, stone);
            deco(1.2, 0.25, 0.8, a, pMax + 0.3, 7.725, dark);
        }

        // 6) Matacão: balcão projetado com mísulas e ameias, acima da seteira da guarita
        for (const a of [-2.4, -1.2, 0, 1.2, 2.4]) deco(0.4, 0.6, 1.0, a, pMax + 0.5, 12.1, dark);
        deco(6.0, 0.6, 1.3, 0, pMax + 0.45, 12.7, stone);
        const mw = f.toWorld(0, pMax + 0.75);
        this.merlonsAlong(mw.x, mw.z, rot, 5.8, 13.0, { mat: stone });
    }

    /* ======================================================================
     *  MURO EM L (canto fundo-leste)
     *  Um braço (ao longo de z) entra no MEIO do muro de fundo e o outro (ao longo de x)
     *  entra no MEIO do muro leste. Sem torres nas junções: a torre cilíndrica do canto
     *  fica onde sempre esteve, alinhada com as outras três. Seteiras por CSG, ameias no
     *  topo e um vão de passagem no braço horizontal.
     * ====================================================================== */
    buildLWall() {
        const c = this.cfg.lWall;
        if (!c) return;
        const { hw, hd } = this.layout;
        const { wall } = this.cfg;
        const xIn = hw - wall.gap, zIn = -(hd - wall.gap);      // eixo dos muros internos de fundo e leste
        const t = c.thickness, H = c.height, mat = this.mat.inner;
        const slits = { width: 0.4, height: 1.6, spacing: 4, margin: 1.0 };

        const piece = (axis, from, to) => {
            const len = to - from, mid = (from + to) / 2;
            const f = axis === 'z'
                ? { rotY: Math.PI / 2, toWorld: (a, p) => ({ x: c.x + p, z: a }) }
                : { rotY: 0,           toWorld: (a, p) => ({ x: a, z: c.z + p }) };
            this.buildSlitPanel(f, { a: mid, p: 0, y0: 0, len, h: H, thick: t, rows: [2.8], slits, mat });
            const w = f.toWorld(mid, 0);
            this.merlonsAlong(w.x, w.z, f.rotY, len - 0.2, H, { mat });
        };

        piece('z', zIn, c.z + t / 2);                 // braço que entra no meio do muro de fundo
        piece('x', c.x - t / 2, c.door[0]);           // braço que entra no meio do muro leste,
        piece('x', c.door[1], xIn);                   // com um vão de passagem entre as duas partes
    }

    /** Grade (portcullis) levantada, só visual, pendurada sob o arco. */
    buildPortcullis(f, p, width, topY) {
        const barH = 2.2, barT = 0.12;
        const bars = Math.round(width / 0.45);
        for (let i = 0; i <= bars; i++) {
            const a = -width / 2 + (i * width) / bars;
            const w = f.toWorld(a, p);
            this.createBox(barT, barH, barT, w.x, topY - barH / 2, w.z, { mat: this.mat.iron, physics: false, rotY: f.rotY });
        }
        for (let j = 0; j < 4; j++) {
            const w = f.toWorld(0, p);
            this.createBox(width, barT, barT, w.x, topY - 0.3 - j * 0.55, w.z, { mat: this.mat.iron, physics: false, rotY: f.rotY });
        }
    }

    /* ======================================================================
     *  LOOP
     * ====================================================================== */
    update(playerPos) {
        this.interior?.update?.(playerPos);
        for (const d of this.doors) d.update(playerPos);
        if (this.water) {
            this.water.position.y = this.cfg.terrain.waterLevel + Math.sin(performance.now() * 0.0015) * 0.03;
        }
    }
}
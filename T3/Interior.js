import * as THREE from 'three';
import { ArchedDoor } from './Portas.js';
import { createKeyMesh, KEY_RADIUS, TOTAL_KEYS } from './Chaves.js';
import { createStaticMeshBody } from './CSG.js';
import { createRigidBody } from './Fisica.js';
import { tocar } from './Sons.js';
import { metricUV, aplicarTextura } from './Texturas.js';

/* =====================================================================
 *  INTERIOR DO CASTELO
 *  - 4 pedestais em volta de uma escotilha circular no chão do pátio
 *  - chegar perto de um pedestal carregando uma chave a coloca sobre ele
 *    (esfera Phong emissiva + luz pontual)
 *  - com as 4 chaves colocadas, a escotilha abre (duas metades deslizam) e
 *    o portal surge: disco com redemoinho, coluna de luz e luz pontual
 *  - duas casas (uma de cada lado do pátio), cada uma com porta de dobradiça
 *    que abre para DENTRO por aproximação (ArchedDoor, Portas.js)
 *
 *  Usado pelo Castle: new Castle(scene, { interior })
 *    -> chama build(layout, castle) uma vez e update(playerPos) todo frame.
 *  Todos os objetos usam MeshLambertMaterial; só as chaves usam Phong.
 * ===================================================================== */

const PEDESTAL_COLORS = [0xffb02e, 0x3da5ff, 0x3dff7a, 0xb35cff];
const HATCH_RADIUS = 3.8;
const PEDESTAL_RING = 6.5;       // distância dos pedestais ao centro da escotilha
const PEDESTAL_H = 1.2;
const PLACE_DISTANCE = 2.6;      // quão perto o jogador precisa chegar do pedestal
const OPEN_TIME = 2.6;           // duração da abertura (s)

const lambert = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, ...extra });

export class Interior {
    /**
     * @param {Object} o
     * @param {KeySystem} o.keys             sistema de chaves (Chaves.js)
     * @param {THREE.Vector3} o.hatchCenter  centro da escotilha (no chão, y = 0)
     * @param {Array}  o.houses              casas {x, z, w, d, h, door:'east'|'west'}
     * @param {Function} o.onPortalOpen      chamado quando o portal termina de abrir
     */
    constructor({
        keys,
        hatchCenter = new THREE.Vector3(0, 0, -2),
        houses = [
            { x: -19, z: -14, w: 12, d: 10, h: 6, door: 'east' },   // oeste: porta voltada para o centro
            { x:  19, z: -14, w: 12, d: 10, h: 6, door: 'west' },   // leste: porta voltada para o centro
        ],
        hall = null,                 // compatibilidade: uma casa só
        onPortalOpen = null,
    } = {}) {
        this.keys = keys;
        this.hatchCenter = hatchCenter;
        this.houses = hall ? [hall] : houses;
        this.hall = this.houses[0];   // Main.js usa interior.hall (casa do inimigo)
        this.doors = [];
        this.onPortalOpen = onPortalOpen;

        this.pedestals = [];
        this.filled = 0;
        this.opening = false;
        this.open = 0;                 // 0 = fechada, 1 = aberta
        this.last = performance.now();
    }

    build(layout, castle) {
        this.castle = castle;
        this.scene = castle.scene;
        this.buildHatch();
        this.buildPedestals();
        for (const h of this.houses) this.buildHouse(h);
    }

    // ------------------------------------------------------------------
    //  ESCOTILHA + PORTAL
    // ------------------------------------------------------------------
    buildHatch() {
        const c = this.hatchCenter;
        const R = HATCH_RADIUS;
        const group = new THREE.Group();
        group.position.set(c.x, 0, c.z);
        this.scene.add(group);
        this.hatch = group;

        // Aros decorativos no chão (alturas diferentes: sem Z-fighting)
        const ringMat = lambert(0x5a4a3a);
        const ring = new THREE.Mesh(new THREE.RingGeometry(R + 0.15, R + 0.9, 64), ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.04;
        ring.receiveShadow = true;
        group.add(ring);

        const ring2 = new THREE.Mesh(new THREE.RingGeometry(R + 1.3, R + 1.55, 64), lambert(0x6e5b47));
        ring2.rotation.x = -Math.PI / 2;
        ring2.position.y = 0.05;
        ring2.receiveShadow = true;
        group.add(ring2);

        // Disco do portal (emissivo, com redemoinho) escondido sob as tampas
        this.swirlPivot = new THREE.Object3D();
        const glow = new THREE.Mesh(
            new THREE.CircleGeometry(R - 0.05, 64),
            new THREE.MeshLambertMaterial({
                color: 0x112244,
                emissive: 0xffffff,
                emissiveMap: this.createSwirlTexture(),
                emissiveIntensity: 1.2,
            })
        );
        glow.rotation.x = -Math.PI / 2;
        glow.position.y = 0.02;
        glow.userData.noCast = true;
        this.swirlPivot.add(glow);
        this.swirlPivot.visible = false;
        group.add(this.swirlPivot);

        // Coluna de luz do portal (cresce ao abrir)
        const beamGeo = new THREE.CylinderGeometry(R * 0.9, R * 0.9, 9, 48, 1, true);
        beamGeo.translate(0, 4.5, 0);
        this.beam = new THREE.Mesh(beamGeo, new THREE.MeshLambertMaterial({
            color: 0x66aaff, emissive: 0x66aaff, emissiveIntensity: 1,
            transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false,
        }));
        this.beam.position.y = 0.05;
        this.beam.scale.y = 0.001;
        this.beam.visible = false;
        this.beam.userData.noShadow = true;
        group.add(this.beam);

        this.portalLight = new THREE.PointLight(0x55aaff, 0, 30, 2);
        this.portalLight.position.set(0, 2, 0);
        group.add(this.portalLight);

        // Tampas: duas metades de disco (fechadas formam o disco inteiro)
        const half = (flip) => {
            const shape = new THREE.Shape();
            shape.absarc(0, 0, R, flip ? Math.PI : 0, flip ? Math.PI * 2 : Math.PI, false);
            const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.12, bevelEnabled: false, curveSegments: 48 });
            geo.rotateX(-Math.PI / 2);                       // extrusão vira altura
            const mesh = new THREE.Mesh(geo, lambert(0x6b6b78));
            mesh.position.y = 0.07;
            mesh.castShadow = mesh.receiveShadow = true;
            group.add(mesh);
            return mesh;
        };
        this.plateA = half(false);     // desliza para -Z
        this.plateB = half(true);      // desliza para +Z
    }

    /** Redemoinho azul desenhado em canvas (usado como emissiveMap). */
    createSwirlTexture() {
        const size = 512;
        const cv = document.createElement('canvas');
        cv.width = cv.height = size;
        const g = cv.getContext('2d');
        g.fillStyle = '#0a1a55';
        g.fillRect(0, 0, size, size);

        const grad = g.createRadialGradient(size / 2, size / 2, 10, size / 2, size / 2, size / 2);
        grad.addColorStop(0, 'rgba(255,255,255,1)');
        grad.addColorStop(0.35, 'rgba(120,180,255,0.9)');
        grad.addColorStop(1, 'rgba(20,60,200,0.4)');
        g.fillStyle = grad;
        g.fillRect(0, 0, size, size);

        g.lineCap = 'round';
        for (let arm = 0; arm < 4; arm++) {
            g.beginPath();
            for (let t = 0; t < 1; t += 0.01) {
                const ang = arm * Math.PI / 2 + t * 5.5;
                const rad = t * size * 0.47;
                const x = size / 2 + Math.cos(ang) * rad;
                const y = size / 2 + Math.sin(ang) * rad;
                t === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
            }
            g.strokeStyle = 'rgba(220,240,255,0.85)';
            g.lineWidth = 10;
            g.stroke();
        }
        const tex = new THREE.CanvasTexture(cv);
        tex.colorSpace = THREE.SRGBColorSpace;
        return tex;
    }

    // ------------------------------------------------------------------
    //  PEDESTAIS
    // ------------------------------------------------------------------
    buildPedestals() {
        const c = this.hatchCenter;
        const { mat } = this.castle;

        for (let i = 0; i < TOTAL_KEYS; i++) {
            const ang = Math.PI / 4 + (i * Math.PI) / 2;
            const x = c.x + Math.sin(ang) * PEDESTAL_RING;
            const z = c.z + Math.cos(ang) * PEDESTAL_RING;

            // Pedestal de ROCHA (textura diferente da pedra do castelo), girado para a face frontal (+Z)
            // olhar para a escotilha. Frente e trás (+Z / -Z) levam a textura da cor da chave deste
            // pedestal; as outras faces ficam com a rocha natural. Ordem dos materiais do Box:
            // +x, -x, +y, -y, +z, -z.
            const faceMat = aplicarTextura(new THREE.MeshLambertMaterial(), 'rocha',
                { tile: 3, normalScale: 1, tint: PEDESTAL_COLORS[i] });
            faceMat.emissive.set(PEDESTAL_COLORS[i]);
            faceMat.emissiveIntensity = 0.3;                      // brilho suave na cor da chave
            const rock = mat.rock;
            const box = (w, h, d, y, mats) => {
                const g = this.castle.getBoxGeometry(w, h, d);
                // garante 1 grupo por face (a geometria é a do metricUV, não indexada): material por face
                if (g.groups.length === 0) for (let k = 0; k < 6; k++) g.addGroup(k * 6, 6, k);
                const m = new THREE.Mesh(g, mats);
                m.position.set(x, y, z);
                m.rotation.y = ang + Math.PI;
                m.castShadow = m.receiveShadow = true;
                this.scene.add(m);
                createRigidBody(m, new Ammo.btBoxShape(new Ammo.btVector3(w / 2, h / 2, d / 2)), 0);
                this.castle.colliders.push(m);
            };
            box(1.2, PEDESTAL_H, 1.2, PEDESTAL_H / 2, [rock, rock, rock, rock, faceMat, faceMat]);
            box(1.5, 0.15, 1.5, PEDESTAL_H + 0.075, [rock, rock, rock, rock, rock, rock]);   // tampo

            // runa colorida na face voltada para a escotilha (identifica o pedestal)
            const rune = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5),
                new THREE.MeshLambertMaterial({ color: 0x000000, emissive: PEDESTAL_COLORS[i], emissiveIntensity: 0.9 }));
            rune.position.set(x - Math.sin(ang) * 0.61, PEDESTAL_H / 2, z - Math.cos(ang) * 0.61);
            rune.rotation.y = ang + Math.PI;
            rune.userData.noShadow = true;
            this.scene.add(rune);

            const pos = new THREE.Vector3(x, PEDESTAL_H + 0.15 + KEY_RADIUS + 0.03, z);

            // PRÉ-CRIA a luz e a chave de cada pedestal (apagadas/escondidas). Criar uma PointLight
            // durante o jogo muda o número de luzes da cena e o three recompila TODOS os shaders
            // (engasgo de ~meio segundo ao colocar a chave). Assim tudo já está compilado no loading.
            const light = new THREE.PointLight(PEDESTAL_COLORS[i], 0, 10, 2);
            light.position.copy(pos).add(new THREE.Vector3(0, 0.6, 0));
            this.scene.add(light);
            const key = createKeyMesh(PEDESTAL_COLORS[i]);
            key.position.set(pos.x, -500, pos.z);          // estacionada longe, fora da vista (mas compilada)
            this.scene.add(key);

            this.pedestals.push({
                color: PEDESTAL_COLORS[i],
                pos,
                filled: false,
                key: null,
                keyMesh: key,
                light,
            });
        }
    }

    placeKey(p) {
        // só ativa o que foi pré-criado no build (sem criar objetos/luzes durante o jogo)
        const key = p.keyMesh;
        key.position.copy(p.pos);
        p.light.intensity = 14;                    // luz pontual da cor da chave

        p.filled = true;
        p.key = key;
        this.filled++;
        tocar('chavePedestal', { pos: p.pos });     // som: chave colocada no pedestal
    }

    // ------------------------------------------------------------------
    //  CASAS (porta voltada para o centro do pátio, abre para DENTRO)
    // ------------------------------------------------------------------
    buildHouse({ x, z, w, d, h, door = 'east' }) {
        const { mat } = this.castle;
        const t = 0.8, doorW = 3.4, doorH = 4.4;
        const dir = door === 'east' ? 1 : -1;               // +1: porta na parede leste
        const box = (bw, bh, bd, bx, by, bz, m) => this.castle.createBox(bw, bh, bd, bx, by, bz, { mat: m });

        box(w, h, t, x, h / 2, z - d / 2 + t / 2, mat.brick);                    // fundo
        box(w, h, t, x, h / 2, z + d / 2 - t / 2, mat.brick);                    // frente
        box(t, h, d - 2 * t, x - dir * (w / 2 - t / 2), h / 2, z, mat.brick);    // parede oposta à porta

        // parede da porta: dois umbrais + verga com arco
        const ex = x + dir * (w / 2 - t / 2);
        const side = (d - 2 * t) / 2 - doorW / 2;
        box(t, h, side, ex, h / 2, z - doorW / 2 - side / 2, mat.brick);
        box(t, h, side, ex, h / 2, z + doorW / 2 + side / 2, mat.brick);

        // verga: bloco com arco (retângulo + semicírculo) vazado, casando com a porta
        const r = doorW / 2, yb = doorH - r;
        const shape = new THREE.Shape();
        shape.moveTo(-r, yb);
        shape.absarc(0, yb, r, Math.PI, 0, true);           // sobe pelo arco até o outro lado
        shape.lineTo(r, h);
        shape.lineTo(-r, h);
        shape.closePath();
        const geo = new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false, curveSegments: 24 });
        geo.translate(0, 0, -t / 2);
        const lintel = new THREE.Mesh(geo, mat.brick);
        lintel.rotation.y = Math.PI / 2;                    // eixo da porta -> eixo Z do mundo
        lintel.position.set(ex, 0, z);
        lintel.castShadow = lintel.receiveShadow = true;
        this.scene.add(lintel);
        this.castle.colliders.push(lintel);

        // colisão da verga (invisível): bloco acima do início do arco
        const col = this.castle.createBox(t, h - yb, doorW, ex, yb + (h - yb) / 2, z, { mat: mat.brick });
        col.visible = false;

        // laje do teto (forro)
        box(w + 0.8, 0.5, d + 0.8, x, h + 0.25, z, mat.brick);

        // telhado de duas águas (cumeeira ao longo de X): prisma triangular com telhas.
        // Colisão = malha exata (createStaticMeshBody).
        const rD = d + 1.6, rH = 2.6, rL = w + 1.6;           // largura (z), altura e comprimento (x), com beiral
        const rs = new THREE.Shape();
        rs.moveTo(-rD / 2, 0); rs.lineTo(rD / 2, 0); rs.lineTo(0, rH); rs.closePath();
        let rg = new THREE.ExtrudeGeometry(rs, { depth: rL, bevelEnabled: false });
        rg.translate(0, 0, -rL / 2);
        rg.rotateY(-Math.PI / 2);                               // largura do triângulo -> eixo Z; extrusão -> eixo X
        rg = metricUV(rg);                                      // UVs em metros (fiadas de telhas na horizontal)
        const roof = new THREE.Mesh(rg, mat.roof);
        roof.position.set(x, h + 0.5, z);
        roof.castShadow = roof.receiveShadow = true;
        this.scene.add(roof);
        createStaticMeshBody(roof);
        this.castle.colliders.push(roof);

        // porta: dobradiça vertical, na face INTERNA da parede, abrindo para dentro da casa
        const xIn = ex - dir * t / 2;
        const houseDoor = new ArchedDoor({
            scene: this.scene, mode: 'hinge',
            width: doorW - 0.04, height: doorH - 0.02, thickness: 0.2,
            position: new THREE.Vector3(xIn, 0, z),
            rotationY: -dir * Math.PI / 2,                  // +Z local aponta para o interior da casa
            material: mat.wood, bandMaterial: mat.iron,
            openDistance: 5, closeDistance: 7, openTime: 1.2, openAngle: 1.9, hingeSide: 1,
        });
        this.doors.push(houseDoor);
        this.castle.colliders.push(houseDoor.panel);
    }

    /** Portal totalmente aberto e jogador sobre o disco? (fim de jogo: vitória) */
    playerInPortal(pos) {
        if (this.open < 1) return false;
        const dx = pos.x - this.hatchCenter.x, dz = pos.z - this.hatchCenter.z;
        const r = HATCH_RADIUS - 1.0;
        return dx * dx + dz * dz <= r * r;
    }

    // ------------------------------------------------------------------
    //  LOOP
    // ------------------------------------------------------------------
    update(playerPos) {
        const now = performance.now();
        const dt = Math.min((now - this.last) / 1000, 0.1);
        this.last = now;
        const t = now / 1000;

        for (const d of this.doors) d.update(playerPos);

        // colocar chaves nos pedestais ao chegar perto
        if (this.keys) {
            for (const p of this.pedestals) {
                if (p.filled) continue;
                const dx = playerPos.x - p.pos.x, dz = playerPos.z - p.pos.z;
                if (dx * dx + dz * dz <= PLACE_DISTANCE * PLACE_DISTANCE && this.keys.takeKey()) {
                    this.placeKey(p);
                }
            }
        }
        for (const p of this.pedestals) {
            if (p.key) p.key.material.emissiveIntensity = 1.2 + 0.4 * Math.sin(t * 3);
        }

        if (this.filled >= TOTAL_KEYS && !this.opening) {
            this.opening = true;
            tocar('portal');                        // som: portal abrindo
            this.swirlPivot.visible = true;
            this.beam.visible = true;
        }

        if (this.opening && this.open < 1) {
            this.open = Math.min(1, this.open + dt / OPEN_TIME);
            if (this.open >= 1 && this.onPortalOpen) this.onPortalOpen();
        }

        if (this.opening) {
            const e = this.open * this.open * (3 - 2 * this.open);      // smoothstep
            const slide = e * (HATCH_RADIUS + 0.5);
            this.plateA.position.z = -slide;
            this.plateB.position.z = slide;

            this.swirlPivot.rotation.y += dt * 1.2;
            this.beam.scale.y = Math.max(e, 0.001);
            this.beam.material.opacity = 0.12 + 0.12 * Math.sin(t * 3) + 0.1 * e;
            this.portalLight.intensity = (50 + 12 * Math.sin(t * 4)) * e;
        }
    }
}

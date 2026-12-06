import * as THREE from 'three';
import { aplicarTextura } from './Texturas.js';

/* =====================================================================
 *  ESCUDO (REDONDO)
 *  - Botão direito do mouse: mantido = escudo erguido; soltou = guarda.
 *  - Aparece no MEIO da tela, mas só a METADE DE CIMA: o centro do disco fica na borda de baixo
 *    da tela, então ele cobre só a parte baixa e a mira (centro da tela) continua livre.
 *  - O que o jogador vê é a face INTERNA: madeira (a mesma textura das portas), aro e duas
 *    cintas de ferro. O umbo (cúpula de ferro) fica na face externa.
 *  - Transição animada: sobe de baixo da tela enquanto a besta desce
 *    (Arma.lowered = escudo.progress, ligado no Main.js).
 *  - MeshLambertMaterial em tudo.
 *  Precisa das texturas carregadas (carregarTexturas) antes de criar o escudo.
 * ===================================================================== */

const smooth = (t) => t * t * (3 - 2 * t);

export class Escudo {
    /**
     * @param {THREE.Camera} camera
     * @param {THREE.Scene} scene
     * @param {Object} o
     * @param {number} o.radius    raio do escudo (m)
     * @param {number} o.distance  distância à frente da câmera (m)
     * @param {number} o.offsetY   altura do CENTRO do disco em relação ao centro da tela (m).
     *                             -0.46 = na borda de baixo (com FOV 75 a 0.6 m): só a metade de cima aparece.
     * @param {number} o.time      duração da transição (s)
     */
    constructor(camera, scene, { radius = 0.40, distance = 0.6, offsetY = -0.46, time = 0.25 } = {}) {
        this.camera = camera;
        this.scene = scene;
        this.radius = radius;
        this.distance = distance;
        this.offsetY = offsetY;
        this.time = time;

        this.target = 0;   // 1 = erguido, 0 = guardado
        this.t = 0;        // progresso linear 0..1

        this.group = this.build();
        this.group.visible = false;
        scene.add(this.group);

        this._q = new THREE.Quaternion();
        this._tilt = new THREE.Quaternion();
        this._euler = new THREE.Euler();
        this._dir = new THREE.Vector3();
        this._up = new THREE.Vector3();
        this._pos = new THREE.Vector3();
    }

    /** Progresso suavizado 0..1 (0 = guardado, 1 = totalmente erguido). */
    get progress() { return smooth(this.t); }

    /** Erguido ou ainda em transição: a besta não deve atirar. */
    get busy() { return this.target === 1 || this.t > 0.02; }

    raise() { this.target = 1; }
    lower() { this.target = 0; }

    /** Guarda na hora (troca de câmera, perda de foco...). */
    reset() {
        this.target = 0;
        this.t = 0;
        this.group.visible = false;
    }

    build() {
        const R = this.radius;
        const group = new THREE.Group();
        const lambert = (c) => new THREE.MeshLambertMaterial({ color: c });

        // disco de madeira (as UVs do Extrude estão em metros: a textura da porta fica na mesma escala)
        const shape = new THREE.Shape();
        shape.absarc(0, 0, R, 0, Math.PI * 2, false);
        const geo = new THREE.ExtrudeGeometry(shape, {
            depth: 0.03, curveSegments: 48,
            bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 1,
        });
        const wood = aplicarTextura(new THREE.MeshLambertMaterial(), 'madeira', { tile: 2.2, normalScale: 1 });
        const edge = lambert(0x4a2c12);
        const disc = new THREE.Mesh(geo, [wood, edge]);      // [tampas, laterais]
        group.add(disc);

        // aro de ferro
        const iron = lambert(0x3a3a42);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(R, 0.02, 8, 64), iron);
        rim.position.z = 0.015;
        group.add(rim);

        // lado do jogador (+Z): cinta vertical + duas cintas horizontais (uma delas cruza o centro) + rebites
        const zf = 0.03 + 0.008 + 0.006;
        const strap = (w, h, x, y) => {
            const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.012), iron);
            m.position.set(x, y, zf);
            group.add(m);
        };
        strap(0.06, 2 * R * 0.98, 0, 0);                                   // vertical
        for (const y of [0, 0.2]) {
            const chord = 2 * Math.sqrt(Math.max(R * R - y * y, 0)) - 0.03;
            strap(chord, 0.06, 0, y);                                      // horizontais (acompanham a curva)
            for (const sx of [-1, 1]) {
                const rivet = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 6), lambert(0x9a9aa5));
                rivet.position.set(sx * (chord / 2 - 0.035), y, zf + 0.008);
                group.add(rivet);
            }
        }

        // umbo (cúpula de ferro) na face EXTERNA (-Z): é o que o inimigo vê
        const boss = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), lambert(0x6b6b78));
        boss.scale.z = 0.5;
        boss.position.z = -0.03;
        group.add(boss);

        group.traverse((o) => { o.frustumCulled = false; });
        return group;
    }

    update(delta) {
        const diff = this.target - this.t;
        this.t += Math.sign(diff) * Math.min(Math.abs(diff), delta / this.time);

        const e = this.progress;
        this.group.visible = e > 0.001;
        if (!this.group.visible) return;

        const hide = 1 - e;
        this.camera.getWorldPosition(this._pos);
        this.camera.getWorldDirection(this._dir);
        this.camera.getWorldQuaternion(this._q);
        this._up.set(0, 1, 0).applyQuaternion(this._q);

        // centro da tela (sem deslocamento lateral); o centro do disco fica na borda de baixo.
        // Na transição ele vem de baixo da tela, com o topo inclinado para longe.
        this.group.position.copy(this._pos)
            .addScaledVector(this._dir, this.distance)
            .addScaledVector(this._up, this.offsetY - hide * 0.9);
        this._tilt.setFromEuler(this._euler.set(0.12 - hide * 0.6, 0, 0));
        this.group.quaternion.copy(this._q).multiply(this._tilt);
    }
}

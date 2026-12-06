import * as THREE from 'three';
import { createRigidBody } from './Fisica.js';
import { tocar } from './Sons.js';

/* =====================================================================
 *  PORTAS COM TOPO ARREDONDADO (retângulo + semicírculo)
 *
 *  - mode 'hinge'      : porta de dobradiça vertical; abre PARA FORA
 *  - mode 'drawbridge' : portão levadiço; tomba PARA FORA e fica deitado
 *                        no chão (em cima do caminho/ponte)
 *  - Abre quando o jogador chega perto (openDistance) e fecha quando se
 *    afasta (closeDistance). A colisão é um corpo CINEMÁTICO do Fisica.js que
 *    acompanha a folha em todo o movimento: fechada bloqueia a passagem e
 *    aberta continua sólida (a folha aberta não é atravessada; o portão
 *    levadiço deitado vira piso).
 *
 *  Referencial: `position` = ponto no chão, no centro da abertura, na face
 *  EXTERNA da parede; `rotationY` faz o +Z local apontar para FORA:
 *  (sin(rotationY), 0, cos(rotationY)).
 *  Material: MeshLambertMaterial (passado pelo chamador).
 * ===================================================================== */

const smooth = (t) => t * t * (3 - 2 * t);

export class ArchedDoor {
    /**
     * @param {Object} o
     * @param {THREE.Scene} o.scene
     * @param {'hinge'|'drawbridge'} o.mode
     * @param {number} o.width        largura da folha
     * @param {number} o.height       altura total (retângulo + semicírculo)
     * @param {number} o.thickness
     * @param {THREE.Vector3} o.position
     * @param {number} o.rotationY
     * @param {THREE.Material} o.material      madeira
     * @param {THREE.Material} [o.bandMaterial] faixas de ferro
     * @param {number} o.openDistance   distância do jogador para abrir
     * @param {number} o.closeDistance  distância do jogador para fechar (> openDistance)
     * @param {number} o.openTime       segundos para abrir/fechar
     * @param {number} o.openAngle      ângulo final (rad)
     * @param {1|-1}   o.hingeSide      lado da dobradiça (só mode 'hinge')
     */
    constructor({
        scene, mode = 'hinge',
        width = 3.4, height = 4.4, thickness = 0.2,
        position = new THREE.Vector3(), rotationY = 0,
        material, bandMaterial = null,
        openDistance = 6, closeDistance = 8, openTime = 1.2,
        openAngle = mode === 'drawbridge' ? Math.PI / 2 : 1.9,
        hingeSide = 1,
    }) {
        this.mode = mode;
        this.width = width;
        this.height = height;
        this.thickness = thickness;
        this.openDistance = openDistance;
        this.closeDistance = closeDistance;
        this.openTime = openTime;
        this.openAngle = openAngle;
        this.side = hingeSide >= 0 ? 1 : -1;

        this.progress = 0;     // 0 fechada, 1 aberta
        this.target = 0;
        this.last = performance.now();

        const r = width / 2;
        const hinged = mode === 'hinge';
        this.hinged = hinged;

        // Folha com topo arredondado, extrudada para trás (z de -thickness a 0)
        const shape = new THREE.Shape();
        shape.moveTo(-r, 0);
        shape.lineTo(r, 0);
        shape.lineTo(r, height - r);
        shape.absarc(0, height - r, r, 0, Math.PI, false);
        const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 24 });
        geo.translate(0, 0, -thickness);
        if (hinged) geo.translate(-this.side * r, 0, 0);   // borda da dobradiça no eixo

        this.panel = new THREE.Mesh(geo, material);
        this.panel.castShadow = this.panel.receiveShadow = true;

        // faixas de ferro (acompanham o arredondado do topo)
        const xOff = hinged ? -this.side * r : 0;
        if (bandMaterial) {
            for (const f of [0.15, 0.5, 0.82]) {
                const y = height * f;
                const w = y <= height - r ? width : 2 * Math.sqrt(Math.max(r * r - (y - (height - r)) ** 2, 0));
                const band = new THREE.Mesh(new THREE.BoxGeometry(Math.max(w - 0.04, 0.1), 0.16, thickness + 0.05), bandMaterial);
                band.position.set(xOff, y, -thickness / 2);
                band.castShadow = true;
                this.panel.add(band);
            }
        }

        this.root = new THREE.Group();
        this.root.position.copy(position);
        this.root.rotation.y = rotationY;

        this.pivot = new THREE.Group();
        if (hinged) this.pivot.position.x = this.side * r;
        this.pivot.add(this.panel);
        this.root.add(this.pivot);
        scene.add(this.root);

        this.createBody();
    }

    /** Corpo cinemático do Fisica.js: nasce na posição FECHADA e acompanha a folha. */
    createBody() {
        // proxy = centro da folha, filho do pivô (gira junto com ela)
        this.proxy = new THREE.Object3D();
        this.proxy.position.set(this.hinged ? -this.side * this.width / 2 : 0, this.height / 2, -this.thickness / 2);
        this.pivot.add(this.proxy);
        this.root.updateMatrixWorld(true);

        const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scl = new THREE.Vector3();
        this.proxy.matrixWorld.decompose(pos, quat, scl);
        const dummy = new THREE.Object3D();
        dummy.position.copy(pos);
        dummy.quaternion.copy(quat);

        // portão levadiço deitado precisa ser fino (vira piso); portas ficam mais grossas (anti-tunelamento)
        const thick = this.mode === 'drawbridge' ? this.thickness : Math.max(this.thickness, 0.3);
        const half = new Ammo.btVector3(this.width / 2, this.height / 2, thick / 2);
        this.body = createRigidBody(dummy, new Ammo.btBoxShape(half), 0);
        Ammo.destroy(half);

        // CF_KINEMATIC_OBJECT (2) + nunca "dormir" (4): move sem ser dinâmico e empurra o jogador
        this.body.setCollisionFlags(this.body.getCollisionFlags() | 2);
        this.body.setActivationState(4);

        // objetos reutilizados a cada frame (sem alocar/vazar memória do Ammo)
        this._btTr = new Ammo.btTransform();
        this._btPos = new Ammo.btVector3(0, 0, 0);
        this._btRot = new Ammo.btQuaternion(0, 0, 0, 1);
        this._pos = new THREE.Vector3();
        this._quat = new THREE.Quaternion();
        this._scl = new THREE.Vector3();
    }

    /** Leva o corpo físico para onde a folha está agora. */
    syncBody() {
        this.root.updateMatrixWorld(true);
        this.proxy.matrixWorld.decompose(this._pos, this._quat, this._scl);

        this._btPos.setValue(this._pos.x, this._pos.y, this._pos.z);
        this._btRot.setValue(this._quat.x, this._quat.y, this._quat.z, this._quat.w);
        this._btTr.setIdentity();
        this._btTr.setOrigin(this._btPos);
        this._btTr.setRotation(this._btRot);

        this.body.getMotionState().setWorldTransform(this._btTr);
        this.body.setWorldTransform(this._btTr);
    }

    /** Chame todo frame com a posição do jogador. */
    update(playerPos) {
        const now = performance.now();
        const dt = Math.min((now - this.last) / 1000, 0.1);
        this.last = now;

        const dist = Math.hypot(playerPos.x - this.root.position.x, playerPos.z - this.root.position.z);
        const alvoAntes = this.target;
        if (dist < this.openDistance) this.target = 1;
        else if (dist > this.closeDistance) this.target = 0;
        if (this.target !== alvoAntes) {            // som: porta abrindo/fechando (3D, na posição da porta)
            tocar(this.mode === 'drawbridge' ? 'portao' : 'porta', { pos: this.root.position, volume: this.target ? 1 : 0.7 });
        }

        const diff = this.target - this.progress;
        this.progress += Math.sign(diff) * Math.min(Math.abs(diff), dt / this.openTime);

        const angle = smooth(this.progress) * this.openAngle;
        if (this.mode === 'drawbridge') this.pivot.rotation.x = angle;          // topo vai para fora e tomba
        else this.pivot.rotation.y = this.side * angle;                          // folha gira para fora

        // a colisão acompanha a folha enquanto ela se move (e fica onde ela parar)
        if (Math.abs(diff) > 1e-6) this.syncBody();
    }
}

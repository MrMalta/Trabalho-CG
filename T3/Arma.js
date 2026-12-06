import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { convertToLambert } from './Materiais.js';
import { physicsWorld } from './Fisica.js';

/* =====================================================================
 *  ARMA (BESTA) - versão sem Ammo
 *  - a besta (GLTF) flutua junto à câmera: COM flecha / SEM flecha
 *  - a flecha é movida na mão e a colisão é por Raycaster
 *  - o raycast só enxerga o que estiver em `collidableObjects`
 *    (muros E inimigos precisam estar nessa lista)
 * ===================================================================== */

// Nomes dos nós no GLTF
const NODE_WITH_ARROW = 'strut2_low4';
const NODE_WITHOUT_ARROW = 'body_low3';
const NODE_ARROW = 'strut2_low4_lambert7_0';

// Frente e topo de cada peça no espaço do arquivo (validados contra o scene.gltf)
const FRAME_WITH_ARROW = { front: [-0.973, -0.003, 0.231], up: [-0.087, 0.931, -0.354] };
const FRAME_WITHOUT_ARROW = { front: [0.995, 0.049, 0.085], up: [-0.077, 0.931, 0.357] };

const CROSSBOW_MODEL_LENGTH = 882;
const ARROW_MODEL_LENGTH = 222;

const FORWARD = new THREE.Vector3(0, 0, -1);

function frameToQuaternion({ front, up }) {
    const F = new THREE.Vector3(...front).normalize();
    const U = new THREE.Vector3(...up);
    U.addScaledVector(F, -U.dot(F)).normalize();
    const R = new THREE.Vector3().crossVectors(F, U);
    const basis = new THREE.Matrix4().makeBasis(R, U, F.clone().negate());
    return new THREE.Quaternion().setFromRotationMatrix(basis).invert();
}

export class Arma {
    /**
     * @param {THREE.Camera} camera
     * @param {THREE.Scene} scene
     * @param {Array<THREE.Object3D>} collidableObjects - muros e inimigos que a flecha pode acertar.
     * @param {Object} options
     * @param {string}   options.modelUrl     - caminho do GLTF (padrão 'models/besta/scene.gltf')
     * @param {number}   options.weaponLength - comprimento da besta na tela
     * @param {number}   options.arrowLength  - comprimento da flecha
     * @param {number}   options.reloadTime   - segundos até a flecha voltar na besta
     * @param {number}   options.spawnDistance- distância à frente da câmera onde a flecha nasce
     * @param {number}   options.gravity      - gravidade da flecha (0 = voo reto)
     * @param {number}   options.maxRange     - alcance máximo
     * @param {Array}    options.extraTargets - alvos testados sem recursão (use enemyHitboxes)
     * @param {Function} options.onHit        - (objetoAcertado, flecha, ponto) => void
     */
    constructor(camera, scene, collidableObjects = [], options = {}) {
        this.camera = camera.isCamera ? camera : (camera.getObject ? camera.getObject() : camera);
        this.scene = scene;
        this.collidableObjects = collidableObjects;
        this.extraTargets = options.extraTargets ?? [];   // lista viva (ex.: enemyHitboxes)

        this.modelUrl = options.modelUrl ?? 'models/besta/scene.gltf';
        this.weaponLength = options.weaponLength ?? 0.75;
        this.arrowLength = options.arrowLength ?? 0.9;
        this.reloadTime = options.reloadTime ?? 0.7;
        this.spawnDistance = options.spawnDistance ?? 1.0;
        this.gravity = options.gravity ?? 0;
        this.maxRange = options.maxRange ?? 50;
        this.onHit = options.onHit ?? null;
        this.ignoreBodies = options.ignoreBodies ?? [];     // corpos do Ammo que a flecha ignora (ex.: jogador)
        this.useWorldRay = options.useWorldRay ?? true;     // estruturas = rayTest do Ammo

        this.bullets = [];
        this.raycaster = new THREE.Raycaster();

        this.ready = false;
        this.reloading = false;
        this.reloadTimer = 0;
        this.recoil = 0;
        this.lowered = 0;      // 0 = besta na mão, 1 = abaixada para fora da tela (escudo erguido)

        this.modelLoaded = null;
        this.modelEmpty = null;
        this.arrowTemplate = null;
        this.arrowOffset = new THREE.Vector3(0, 0.03, 0);   // posição da flecha sobre a besta (local)

        this.mesh = new THREE.Group();
        this.scene.add(this.mesh);

        this.loading = this.loadModels();
    }

    get isReloading() {
        return this.reloading;
    }

    // ------------------------------------------------------------------
    //  CARREGAMENTO DOS MODELOS
    // ------------------------------------------------------------------
    async loadModels() {
        try {
            const gltf = await new GLTFLoader().loadAsync(this.modelUrl);
            convertToLambert(gltf.scene);
            gltf.scene.updateMatrixWorld(true);

            const withNode = gltf.scene.getObjectByName(NODE_WITH_ARROW);
            const withoutNode = gltf.scene.getObjectByName(NODE_WITHOUT_ARROW);
            const arrowNode = gltf.scene.getObjectByName(NODE_ARROW);
            if (!withNode || !withoutNode || !arrowNode) {
                const nomes = [];
                gltf.scene.traverse((o) => nomes.push(o.name));
                throw new Error('Nós não encontrados. Nós do GLTF: ' + nomes.join(', '));
            }

            const crossbowScale = this.weaponLength / CROSSBOW_MODEL_LENGTH;
            const arrowScale = this.arrowLength / ARROW_MODEL_LENGTH;

            this.modelLoaded = this.buildPiece(withNode, FRAME_WITH_ARROW, crossbowScale, true);
            this.modelEmpty = this.buildPiece(withoutNode, FRAME_WITHOUT_ARROW, crossbowScale, true);
            this.arrowTemplate = this.buildPiece(arrowNode, FRAME_WITH_ARROW, arrowScale, false);

            // Posição da flecha SOBRE a besta (no espaço local do grupo da arma).
            // O holder ainda está na origem, então o Box3 já vem em coordenadas locais.
            const arrowBox = new THREE.Box3();
            this.modelLoaded.traverse((o) => {
                if (o.isMesh && o.name === NODE_ARROW) arrowBox.union(new THREE.Box3().setFromObject(o, true));
            });
            this.arrowOffset = arrowBox.isEmpty()
                ? new THREE.Vector3(0, 0.03, 0)
                : arrowBox.getCenter(new THREE.Vector3());

            this.modelEmpty.visible = false;
            this.mesh.add(this.modelLoaded, this.modelEmpty);
            this.mesh.traverse((o) => { o.frustumCulled = false; });

            this.ready = true;
        } catch (err) {
            console.error('Arma: falha ao carregar a besta:', err);
            console.error('URL tentada:', this.modelUrl);
        }
    }

    buildPiece(sourceNode, frame, scale, ignoreArrowForCenter) {
        const clone = sourceNode.clone(true);
        sourceNode.matrixWorld.decompose(clone.position, clone.quaternion, clone.scale);

        const wrapper = new THREE.Group();
        wrapper.quaternion.copy(frameToQuaternion(frame));
        wrapper.scale.setScalar(scale);
        wrapper.add(clone);

        const holder = new THREE.Group();
        holder.add(wrapper);
        holder.updateMatrixWorld(true);

        const box = new THREE.Box3();
        holder.traverse((o) => {
            if (!o.isMesh) return;
            if (ignoreArrowForCenter && o.name === NODE_ARROW) return;
            box.union(new THREE.Box3().setFromObject(o, true));
        });
        wrapper.position.copy(box.getCenter(new THREE.Vector3())).negate();

        return holder;
    }

    setLoadedState(hasArrow) {
        if (!this.modelLoaded) return;
        this.modelLoaded.visible = hasArrow;
        this.modelEmpty.visible = !hasArrow;
    }

    setVisible(visible) {
        if (this.mesh) this.mesh.visible = visible;
    }

    // ------------------------------------------------------------------
    //  TIRO
    // ------------------------------------------------------------------
    /** O corpo do Ammo está na lista de ignorados (ex.: o jogador)? */
    isIgnoredBody(obj) {
        if (!this.ignoreBodies.length) return false;
        const ptr = Ammo.getPointer(obj);
        return this.ignoreBodies.some((b) => Ammo.getPointer(b) === ptr);
    }

    /** rayTest do Ammo (mundo físico: muros, torres, ponte, portas fechadas...). */
    castWorld(origin, dir, dist) {
        if (!this.useWorldRay || !physicsWorld) return null;
        const o = origin.clone();
        let travelled = 0;

        for (let k = 0; k < 4 && travelled < dist - 1e-4; k++) {
            const remaining = dist - travelled;
            const from = new Ammo.btVector3(o.x, o.y, o.z);
            const to = new Ammo.btVector3(o.x + dir.x * remaining, o.y + dir.y * remaining, o.z + dir.z * remaining);
            const cb = new Ammo.ClosestRayResultCallback(from, to);
            physicsWorld.rayTest(from, to, cb);

            let result = null, ignored = false, hitDist = 0;
            if (cb.hasHit()) {
                const p = cb.get_m_hitPointWorld();
                const point = new THREE.Vector3(p.x(), p.y(), p.z());
                hitDist = point.distanceTo(o);
                if (this.isIgnoredBody(cb.get_m_collisionObject())) ignored = true;
                else result = { distance: travelled + hitDist, point, object: null };
            }
            Ammo.destroy(cb); Ammo.destroy(from); Ammo.destroy(to);

            if (result) return result;
            if (!ignored) return null;
            // acertou um corpo ignorado (jogador): continua o raio logo depois dele
            const step = hitDist + 0.02;
            o.addScaledVector(dir, step);
            travelled += step;
        }
        return null;
    }

    /**
     * Raio de `origin` na direção `dir` por `dist` metros.
     * Retorna o acerto mais próximo (mundo físico, malhas de collidableObjects ou inimigos).
     * Em malhas do Three, colisores invisíveis (caixas auxiliares) são ignorados.
     */
    castSegment(origin, dir, dist) {
        let best = this.castWorld(origin, dir, dist);

        this.raycaster.set(origin, dir);
        this.raycaster.near = 0;
        this.raycaster.far = dist;

        if (this.collidableObjects.length > 0) {
            const h = this.raycaster.intersectObjects(this.collidableObjects, true).find((x) => x.object.visible);
            if (h && (!best || h.distance < best.distance)) best = h;
        }
        if (this.extraTargets.length > 0) {
            const h2 = this.raycaster.intersectObjects(this.extraTargets, false)[0];
            if (h2 && (!best || h2.distance < best.distance)) best = h2;
        }
        return best;
    }

    shoot(bulletSpeed = 80) {
        if (!this.ready || this.reloading) return false;
        if (typeof bulletSpeed !== 'number') bulletSpeed = 80; // protege contra shoot(evento)

        const camPos = new THREE.Vector3();
        this.camera.getWorldPosition(camPos);
        const camDir = new THREE.Vector3();
        this.camera.getWorldDirection(camDir);

        // A flecha sai de onde ela está SOBRE a besta (e não de um ponto qualquer à frente da câmera)
        this.mesh.updateMatrixWorld(true);
        const spawnPos = this.mesh.localToWorld(this.arrowOffset.clone());

        // Mira: ponto que a mira central está apontando; a flecha vai da besta até ele
        const aim = this.castSegment(camPos, camDir, this.maxRange);
        const target = aim ? aim.point.clone() : camPos.clone().addScaledVector(camDir, this.maxRange);
        const direction = target.sub(spawnPos);
        if (direction.lengthSq() < 0.25 || direction.dot(camDir) <= 0) direction.copy(camDir);
        direction.normalize();

        // Câmera -> ponto de saída: encostado na parede a flecha nasceria do outro lado
        const toSpawn = spawnPos.clone().sub(camPos);
        const spawnDist = toSpawn.length();
        const pre = spawnDist > 1e-4 ? this.castSegment(camPos, toSpawn.divideScalar(spawnDist), spawnDist) : null;
        if (pre) {
            if (this.onHit) this.onHit(pre.object, { startPos: camPos }, pre.point);
        } else {
            const arrowMesh = this.arrowTemplate.clone();
            arrowMesh.position.copy(spawnPos);
            arrowMesh.quaternion.setFromUnitVectors(FORWARD, direction);
            arrowMesh.traverse((o) => { o.frustumCulled = false; });
            this.scene.add(arrowMesh);

            this.bullets.push({
                mesh: arrowMesh,
                startPos: spawnPos.clone(),
                velocity: direction.clone().multiplyScalar(bulletSpeed),
            });
        }

        this.setLoadedState(false);
        this.reloading = true;
        this.reloadTimer = this.reloadTime;
        this.recoil = 1;

        return true;
    }

    // ------------------------------------------------------------------
    //  UPDATE
    // ------------------------------------------------------------------
    update(delta) {
        // --- Recarga ---
        if (this.reloading) {
            this.reloadTimer -= delta;
            if (this.reloadTimer <= 0) {
                this.reloading = false;
                this.setLoadedState(true);
            }
        }
        this.recoil = Math.max(0, this.recoil - delta / (this.reloadTime * 0.5));

        // --- Besta flutuante junto à câmera ---
        if (this.mesh && this.camera) {
            const camPos = new THREE.Vector3();
            this.camera.getWorldPosition(camPos);
            const camDir = new THREE.Vector3();
            this.camera.getWorldDirection(camDir);
            const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
            const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);

            this.mesh.position.copy(camPos
                .addScaledVector(camDir, 0.55 - 0.08 * this.recoil)
                .addScaledVector(camRight, 0.22)
                .addScaledVector(camUp, -0.2 - 0.9 * this.lowered));
            this.mesh.quaternion.copy(this.camera.quaternion);
            if (this.lowered > 0) {   // desce inclinando a ponta para baixo (troca besta -> escudo)
                this.mesh.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.6 * this.lowered, 0, 0)));
            }
        }

        // --- Flechas em voo ---
        for (let i = this.bullets.length - 1; i >= 0; i--) {
            const b = this.bullets[i];

            if (this.gravity !== 0) b.velocity.y += this.gravity * delta;

            const speed = b.velocity.length();
            const moveDistance = speed * delta;
            if (moveDistance < 1e-6) continue;
            const dir = b.velocity.clone().divideScalar(speed);

            // Colisão: raio só do trecho percorrido neste frame
            const hit = this.castSegment(b.mesh.position, dir, moveDistance);
            if (hit) {
                if (this.onHit) this.onHit(hit.object, b, hit.point);
                this.removeBullet(i);
                continue;
            }

            // Move e alinha a ponta com a trajetória
            b.mesh.position.addScaledVector(dir, moveDistance);
            b.mesh.quaternion.setFromUnitVectors(FORWARD, dir);

            // Alcance máximo ou caiu demais
            if (b.mesh.position.distanceTo(b.startPos) >= this.maxRange || b.mesh.position.y < -50) {
                this.removeBullet(i);
            }
        }
    }

    /**
     * Remove a flecha da cena. Geometria e material são compartilhados
     * com o modelo da besta, então NÃO são descartados aqui.
     */
    removeBullet(index) {
        const b = this.bullets[index];
        this.scene.remove(b.mesh);
        this.bullets.splice(index, 1);
    }
}

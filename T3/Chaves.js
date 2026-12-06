import * as THREE from 'three';
import { createRigidBody, physicsWorld, rigidBodies } from './Fisica.js';

/* =====================================================================
 *  CHAVES
 *  - Soltas pelos inimigos ao morrer (esfera com emissão de luz, PhongMaterial)
 *  - Coletadas por aproximação
 *  - HUD mostra quantas o jogador carrega e quantas já estão nos pedestais
 *  - Tecla K (ligada no Main): entrega todas as chaves; K de novo devolve
 *    exatamente as que o jogador tinha antes
 * ===================================================================== */

export const TOTAL_KEYS = 4;
export const KEY_RADIUS = 0.3;

/** Esfera Phong com emissive (as chaves são o único objeto que NÃO usa Lambert). */
export function createKeyMesh(color = 0xffcc33) {
    const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(KEY_RADIUS, 24, 24),
        new THREE.MeshPhongMaterial({
            color,
            emissive: color,
            emissiveIntensity: 1.2,
            specular: 0xffffff,
            shininess: 120,
        })
    );
    mesh.userData.noCast = true;   // brilho próprio: não projeta sombra
    return mesh;
}

export class KeySystem {
    constructor(scene, { pickupRadius = 2.2 } = {}) {
        this.scene = scene;
        this.pickupRadius = pickupRadius;
        this.drops = [];        // chaves no chão
        this.real = 0;          // chaves realmente coletadas
        this.placed = 0;        // chaves já colocadas nos pedestais
        this.cheat = false;     // modo K

        this.createHud();
        this.updateHud();
    }

    /** Quantas chaves o jogador está carregando agora. */
    get carried() {
        return this.cheat ? Math.max(TOTAL_KEYS - this.placed, 0) : this.real;
    }

    /** Solta uma chave na posição dada (cai com a física do Fisica.js). */
    drop(position) {
        const mesh = createKeyMesh();
        mesh.position.copy(position);
        this.scene.add(mesh);

        const body = createRigidBody(mesh, new Ammo.btSphereShape(KEY_RADIUS), 0.5);
        body.setRestitution(0.3);
        body.setFriction(0.8);
        body.setDamping(0.6, 0.8);

        this.drops.push({ mesh, body });
    }

    update(delta, playerPos, elapsed = 0) {
        for (let i = this.drops.length - 1; i >= 0; i--) {
            const d = this.drops[i];
            d.mesh.material.emissiveIntensity = 1.1 + 0.4 * Math.sin(elapsed * 4 + i);

            if (playerPos.distanceTo(d.mesh.position) <= this.pickupRadius) {
                this.collect(i);
            }
        }
    }

    collect(index) {
        const d = this.drops[index];
        physicsWorld.removeRigidBody(d.body);
        const k = rigidBodies.indexOf(d.mesh);
        if (k !== -1) rigidBodies.splice(k, 1);
        this.scene.remove(d.mesh);
        d.mesh.geometry.dispose();
        d.mesh.material.dispose();
        this.drops.splice(index, 1);

        this.real++;
        this.updateHud();
    }

    /** Usada pelo pedestal: gasta uma chave do jogador. Retorna true se havia. */
    takeKey() {
        if (this.carried <= 0) return false;
        if (!this.cheat) this.real--;
        this.placed++;
        this.updateHud();
        return true;
    }

    /** Tecla K: todas as chaves <-> estado anterior. */
    toggleCheat() {
        this.cheat = !this.cheat;
        this.updateHud();
    }

    // ------------------------------- HUD -------------------------------
    createHud() {
        const el = document.createElement('div');
        el.id = 'keys-hud';
        Object.assign(el.style, {
            position: 'absolute', top: '12px', left: '12px', zIndex: 10,
            padding: '8px 12px', borderRadius: '8px',
            background: 'rgba(0,0,0,0.55)', color: '#fff',
            font: '600 13px/1.4 system-ui, sans-serif', pointerEvents: 'none',
        });
        document.body.appendChild(el);
        this.hud = el;
    }

    updateHud() {
        let dots = '';
        for (let i = 0; i < TOTAL_KEYS; i++) {
            const on = i < this.carried;
            dots += `<span style="display:inline-block;width:14px;height:14px;margin-right:5px;border-radius:50%;
                background:${on ? '#ffcc33' : 'transparent'};border:2px solid #ffcc33;
                box-shadow:${on ? '0 0 8px #ffcc33' : 'none'}"></span>`;
        }
        this.hud.innerHTML =
            `<div>CHAVES${this.cheat ? ' (modo K)' : ''}</div><div style="margin:4px 0">${dots}</div>` +
            `<div style="font-weight:400;opacity:.8">Pedestais: ${this.placed}/${TOTAL_KEYS}</div>`;
    }
}

import * as THREE from 'three';
import { PointerLockControls } from '../build/jsm/controls/PointerLockControls.js';
import { OrbitControls } from '../build/jsm/controls/OrbitControls.js';
import { createRigidBody, physicsWorld } from './Fisica.js';

const WALK_SPEED = 8.0;
const RUN_SPEED = 14.0;        // Shift
const JUMP_SPEED = 7.5;
const BASE_FOV = 75;
const RUN_FOV = 82;
const TPV_DISTANCE = 14;       // câmera orbital: distância inicial atrás do jogador
const TPV_HEIGHT = 7;          // câmera orbital: altura inicial acima do jogador

export class Player {
    constructor(scene, domElement) {
        this.scene = scene;
        this.domElement = domElement;
        this.crosshair = document.getElementById('crosshair');

        this.isFPS = true;
        this.moveForward = false;
        this.moveBackward = false;
        this.moveLeft = false;
        this.moveRight = false;
        this.running = false;
        this.speed = WALK_SPEED;

        this.initPlayerPhysics();
        this.initSingleCamera();
        this.initControls();
    }

    initPlayerPhysics() {
        const radius = 0.5;
        const height = 1.8;

        const geo = new THREE.CapsuleGeometry(radius, height - radius * 2, 8, 16);
        const mat = new THREE.MeshLambertMaterial({ color: 'rgb(7, 7, 227)' });
        this.playerMesh = new THREE.Mesh(geo, mat);
        this.playerMesh.position.set(0, 2.0, 67);
        this.playerMesh.visible = false;   // a cápsula é só o corpo físico: nunca é desenhada
        this.scene.add(this.playerMesh);

        const shape = new Ammo.btCapsuleShape(radius, height - radius * 2);
        this.playerBody = createRigidBody(this.playerMesh, shape, 7);

        this.playerBody.setAngularFactor(new Ammo.btVector3(0, 0, 0));
        this.playerBody.setActivationState(4);
        this.playerBody.setFriction(0.1);   // não "gruda" nas paredes ao pular
    }

    initSingleCamera() {
        this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
        this.camera.position.set(0, 0.6, 0);
        this.playerMesh.add(this.camera);

        this.controlsFPS = new PointerLockControls(this.camera, this.domElement);
        this.controlsTPV = new OrbitControls(this.camera, this.domElement);
        this.controlsTPV.enableDamping = true;
        this.controlsTPV.enabled = false;
    }

    initControls() {
        this.domElement.addEventListener('click', () => {
            if (this.isFPS && !this.controlsFPS.isLocked) {
                this.controlsFPS.lock();
            }
        });

        window.addEventListener('keydown', (e) => {
            switch (e.code) {
                case 'KeyW': case 'ArrowUp': this.moveForward = true; break;
                case 'KeyS': case 'ArrowDown': this.moveBackward = true; break;
                case 'KeyA': case 'ArrowLeft': this.moveLeft = true; break;
                case 'KeyD': case 'ArrowRight': this.moveRight = true; break;
                case 'ShiftLeft': case 'ShiftRight': this.running = true; break;
                case 'Space':
                    e.preventDefault();               // evita rolar a página
                    if (!e.repeat) this.jump();
                    break;
            }
        });

        // perder o foco da janela não pode deixar teclas "presas"
        window.addEventListener('blur', () => {
            this.moveForward = this.moveBackward = this.moveLeft = this.moveRight = false;
            this.running = false;
        });

        window.addEventListener('keyup', (e) => {
            switch (e.code) {
                case 'KeyW': case 'ArrowUp': this.moveForward = false; break;
                case 'KeyS': case 'ArrowDown': this.moveBackward = false; break;
                case 'KeyA': case 'ArrowLeft': this.moveLeft = false; break;
                case 'KeyD': case 'ArrowRight': this.moveRight = false; break;
                case 'ShiftLeft': case 'ShiftRight': this.running = false; break;
            }
        });
    }

    /** Há contato com algo por baixo do jogador? (evita pulo duplo no ar) */
    isGrounded() {
        try {
            const dispatcher = physicsWorld.getDispatcher();
            const me = Ammo.getPointer(this.playerBody);
            const n = dispatcher.getNumManifolds();
            for (let i = 0; i < n; i++) {
                const m = dispatcher.getManifoldByIndexInternal(i);
                const nc = m.getNumContacts();
                if (nc === 0) continue;
                const b0 = Ammo.getPointer(m.getBody0());
                const b1 = Ammo.getPointer(m.getBody1());
                if (b0 !== me && b1 !== me) continue;
                const sign = b0 === me ? 1 : -1;   // normalWorldOnB aponta de B para A
                for (let j = 0; j < nc; j++) {
                    const cp = m.getContactPoint(j);
                    if (cp.getDistance() <= 0.05 && cp.get_m_normalWorldOnB().y() * sign > 0.6) return true;
                }
            }
            return false;
        } catch (err) {
            // plano B caso a build do Ammo não exponha os contatos
            return Math.abs(this.playerBody.getLinearVelocity().y()) < 0.1;
        }
    }

    jump() {
        if (!this.playerBody || !this.isFPS || !this.isGrounded()) return;
        const vel = this.playerBody.getLinearVelocity();
        const v = new Ammo.btVector3(vel.x(), JUMP_SPEED, vel.z());
        this.playerBody.setLinearVelocity(v);
        Ammo.destroy(v);
    }

    toggleCamera() {
        this.isFPS = !this.isFPS;

        if (this.isFPS) {
            this.controlsTPV.enabled = false;
            this.playerMesh.add(this.camera);
            this.camera.position.set(0, 0.6, 0);
            this.camera.rotation.set(0, 0, 0);

            if (this.crosshair) this.crosshair.style.display = 'block';
            this.controlsFPS.lock();
        } else {
            // direção para onde o jogador olha (lida ANTES de tirar a câmera do jogador)
            const back = new THREE.Vector3();
            this.camera.getWorldDirection(back);
            back.y = 0;
            if (back.lengthSq() < 1e-6) back.set(0, 0, -1);
            back.normalize();

            this.controlsFPS.unlock();
            this.scene.add(this.camera);

            // a câmera começa atrás do jogador, mais alta e afastada
            const playerPos = this.playerMesh.position.clone();
            this.camera.position.set(
                playerPos.x - back.x * TPV_DISTANCE,
                playerPos.y + TPV_HEIGHT,
                playerPos.z - back.z * TPV_DISTANCE
            );

            this.controlsTPV.target.copy(playerPos);
            this.controlsTPV.enabled = true;
            this.controlsTPV.update();

            if (this.crosshair) this.crosshair.style.display = 'none';
        }
    }

    update(deltaTime) {
        if (!this.playerBody) return;

        if (!this.isFPS) {
            const currentVel = this.playerBody.getLinearVelocity();
            const stopVel = new Ammo.btVector3(0, currentVel.y(), 0);
            this.playerBody.setLinearVelocity(stopVel);
            Ammo.destroy(stopVel);

            this.controlsTPV.update();
            return;
        }

        const moveVector = new THREE.Vector3();
        if (this.moveForward) moveVector.z -= 1;
        if (this.moveBackward) moveVector.z += 1;
        if (this.moveLeft) moveVector.x -= 1;
        if (this.moveRight) moveVector.x += 1;

        if (moveVector.lengthSq() > 0) {
            moveVector.normalize();
        }

        // Shift: acelera/desacelera suavemente e abre um pouco o campo de visão
        const target = this.running && moveVector.lengthSq() > 0 ? RUN_SPEED : WALK_SPEED;
        this.speed += (target - this.speed) * Math.min(1, deltaTime * 10);
        const speed = this.speed;

        const targetFov = target === RUN_SPEED ? RUN_FOV : BASE_FOV;
        if (Math.abs(this.camera.fov - targetFov) > 0.05) {
            this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, deltaTime * 8);
            this.camera.updateProjectionMatrix();
        }
        const cameraDirection = new THREE.Vector3();
        this.camera.getWorldDirection(cameraDirection);
        cameraDirection.y = 0;
        cameraDirection.normalize();

        const sideDirection = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), cameraDirection).negate();

        const velocity = new THREE.Vector3()
            .addScaledVector(cameraDirection, -moveVector.z * speed)
            .addScaledVector(sideDirection, moveVector.x * speed);

        const currentVel = this.playerBody.getLinearVelocity();
        const newVel = new Ammo.btVector3(velocity.x, currentVel.y(), velocity.z);
        this.playerBody.setLinearVelocity(newVel);
        Ammo.destroy(newVel);
    }
}
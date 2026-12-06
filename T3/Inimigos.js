import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { toLambert } from './Materiais.js';
import { physicsWorld } from './Fisica.js';
import { tocar } from './Sons.js';

/* =====================================================================
 *  INIMIGOS
 *  - 2 modelos importados (morcego e caveira/fantasma), 2 instâncias de cada
 *  - voam (sem gravidade) e patrulham em um eixo (x ou z); não atacam
 *  - luz pontual fixa e colorida (fácil de identificar)
 *  - barra de vida; pisca ao ser atingido; knockback simples (sem Ammo)
 *  - ao morrer: fade de opacidade e solta uma chave (callback onDeath)
 *  - ATIRAM no player: quando ele está perto, viram (animação suave) na direção dele e,
 *    já virados, disparam projéteis lentos (bem mais lentos que a flecha do player = 80 m/s)
 *    com brilho próprio (emissive). Projétil do morcego = onda sonar; da caveira = chama espectral.
 *  - SÓ ficam visíveis (e atingíveis) à noite: setEnemiesNight(bool)
 *  - materiais convertidos para MeshLambertMaterial
 *
 *  Cada GLTF deve ficar em sua própria pasta (os dois usam "scene.bin"):
 *     models/morcego/scene.gltf   models/caveira/scene.gltf
 * ===================================================================== */

// Vida: o morcego morre com 3 disparos e a caveira com 5 (dano da flecha = 20, ver Main.js)
export const ENEMY_TYPES = {
    morcego: {
        url: 'models/morcego/scene.gltf',
        size: 1.6,
        maxHealth: 60,
        mass: 1,
        speed: 4,
        patrolRange: 8,
        hoverAmplitude: 0.6,
        hoverFrequency: 2.5,
        flashColor: 0xff2a2a,
        lightColor: 0xff3366,     // luz fixa do inimigo (rosa/vermelha)
        lightIntensity: 16,
        lightDistance: 14,
        yawOffset: Math.PI,       // modelo olha para trás: gira 180°
        // ataque
        aggroRange: 32,           // a partir daqui vira para o player
        shootRange: 24,           // só atira se estiver mais perto que isto
        cooldown: 2.6,            // s entre disparos
        projectile: 'sonar',      // onda sonar (eco do morcego)
        projectileSpeed: 15,      // m/s
    },
    caveira: {
        url: 'models/fantasma/scene.gltf',
        size: 3,
        maxHealth: 100,
        mass: 3,
        speed: 2,
        patrolRange: 6,
        hoverAmplitude: 0.3,
        hoverFrequency: 1.2,
        flashColor: 0xffa000,
        lightColor: 0x44ff99,     // luz fixa do inimigo (verde)
        lightIntensity: 16,
        lightDistance: 14,
        yawOffset: 0,
        // ataque
        aggroRange: 32,
        shootRange: 26,
        cooldown: 3.4,
        projectile: 'chama',      // chama espectral (fantasma)
        projectileSpeed: 11,
    },
};

const FLASH_DURATION = 0.35;   // tempo total piscando (s)
const FLASH_BLINK = 0.06;      // intervalo liga/desliga do pisca (s)
const FLASH_LIGHT = 80;        // intensidade da luz durante o pisca
const STUN_TIME = 0.3;         // tempo sem controle após knockback (s)
const FADE_TIME = 0.9;         // duração do fade de opacidade ao morrer (s)
const BAR_WIDTH = 1.4;
const BAR_HEIGHT = 0.14;

// ------------------------------- ESTADO --------------------------------
export const enemies = [];     // vivos
/** Esferas invisíveis (só dos inimigos ATIVOS) para o raycast das flechas.
 *  Passe esta lista em `extraTargets` da Arma. NUNCA faça raycast nas malhas
 *  com skin do modelo: é o que causa a trava ao mirar no inimigo. */
export const enemyHitboxes = [];
const dying = [];              // em fade-out

let scene = null;
let camera = null;
let onEnemyDeath = null;
let nightMode = false;
const loader = new GLTFLoader();
const modelCache = {};

const _q = new THREE.Quaternion();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _v = new THREE.Vector3();

// ------------------------ ATAQUE (projéteis dos inimigos) ------------------------
const SHOT_RADIUS = 0.3;       // raio de colisão do projétil
const PLAYER_HIT_RADIUS = 0.5; // raio da cápsula do player
const SHOT_MAX_LIFE = 6;       // s
const AIM_TOLERANCE = 0.25;    // rad: erro máximo de mira para poder atirar
const shots = [];              // projéteis em voo
let getPlayerPos = null;       // () => THREE.Vector3 (centro da cápsula do player)
let onPlayerHit = null;        // (shot) => void
let ignoreBodyPtr = null;      // corpo do player no Ammo (o raio do mundo o ignora)
const shotAssets = {};

export function initEnemies(threeScene, threeCamera, { onDeath, getPlayerPos: gp, onPlayerHit: oh, ignoreBody } = {}) {
    scene = threeScene;
    camera = threeCamera;
    onEnemyDeath = onDeath || null;
    getPlayerPos = gp || null;
    onPlayerHit = oh || null;
    ignoreBodyPtr = ignoreBody ? Ammo.getPointer(ignoreBody) : null;
}

function loadModel(type) {
    if (!modelCache[type]) modelCache[type] = loader.loadAsync(ENEMY_TYPES[type].url);
    return modelCache[type];
}

/**
 * @param {string} type 'morcego' | 'caveira'
 * @param {THREE.Vector3} position ponto central da patrulha
 * @param {{axis?: 'x'|'z', range?: number}} options eixo e alcance da patrulha
 */
export async function spawnEnemy(type, position = new THREE.Vector3(0, 5, 0), { axis = 'x', range } = {}) {
    const cfg = ENEMY_TYPES[type];
    const gltf = await loadModel(type);

    // --- modelo (clone próprio; materiais Lambert próprios, prontos para o fade) ---
    const model = SkeletonUtils.clone(gltf.scene);
    const materials = [];
    model.traverse((o) => {
        if (!o.isMesh) return;
        o.frustumCulled = false;
        const own = (m) => {
            const mat = toLambert(m).clone();
            mat.transparent = true;                     // permite o fade sem recompilar shader
            materials.push({
                mat,
                emissive: mat.emissive.clone(),
                emissiveIntensity: mat.emissiveIntensity ?? 1,
            });
            return mat;
        };
        o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material);
    });

    // --- normaliza tamanho e centraliza ---
    model.updateMatrixWorld(true);
    _box.setFromObject(model);
    _box.getSize(_size);
    _box.getCenter(_center);
    const scale = cfg.size / Math.max(_size.x, _size.y, _size.z);

    const pivot = new THREE.Group();
    model.position.sub(_center);
    pivot.add(model);
    pivot.scale.setScalar(scale);

    const visual = new THREE.Group();
    visual.add(pivot);

    // --- raiz (movida diretamente, sem física) ---
    const root = new THREE.Group();
    root.position.copy(position);
    root.add(visual);

    // luz pontual fixa (baixa intensidade, colorida) - também usada no pisca
    const light = new THREE.PointLight(cfg.lightColor, cfg.lightIntensity, cfg.lightDistance, 2);
    light.position.set(0, 0, cfg.size * 0.4);
    root.add(light);

    const bar = createHealthBar();
    bar.group.position.set(0, cfg.size * 0.7 + 0.3, 0);
    root.add(bar.group);

    // hitbox simples (esfera de poucos triângulos) para o raycast
    const hitbox = new THREE.Mesh(
        new THREE.SphereGeometry(cfg.size * 0.5, 8, 6),
        new THREE.MeshBasicMaterial()
    );
    hitbox.visible = false;          // não é desenhada, mas o Raycaster a enxerga
    root.add(hitbox);

    // Nasce ESCONDIDO e sem luz; applyActive() liga tudo se for noite.
    visual.visible = false;
    bar.group.visible = false;
    light.intensity = 0;

    scene.add(root);

    let mixer = null;
    if (gltf.animations && gltf.animations.length) {
        mixer = new THREE.AnimationMixer(model);
        mixer.clipAction(gltf.animations[0]).play();
    }

    const enemy = {
        type, cfg, root, visual, mixer, materials, light, bar, hitbox,
        health: cfg.maxHealth,
        maxHealth: cfg.maxHealth,
        dead: false,
        active: false,               // começa desligado; applyActive liga à noite
        knock: new THREE.Vector3(),  // velocidade de knockback (decai sozinha)
        axis: axis === 'z' ? 'z' : 'x',
        range: range ?? cfg.patrolRange,
        origin: position.clone(),
        dir: 1,
        phase: Math.random() * Math.PI * 2,
        yaw: 0,
        flashTimer: 0,
        flashing: false,
        stunTimer: 0,
        shootTimer: 1 + Math.random() * cfg.cooldown,   // primeiro disparo em 1..(1+cooldown) s
    };
    enemy.yaw = targetYawOf(enemy);
    root.userData.enemy = enemy;
    enemies.push(enemy);

    applyActive(enemy, nightMode);   // noite: aparece e entra na física; dia: continua escondido
    return enemy;
}

// ----------------------------- DIA / NOITE ------------------------------
/** Inimigos só aparecem (e podem ser atingidos) à noite. */
export function setEnemiesNight(isNight) {
    nightMode = isNight;
    if (!isNight) clearEnemyShots();   // de dia os inimigos somem: os projéteis também
    for (const e of enemies) applyActive(e, isNight);
}

function applyActive(e, active) {
    if (e.active === active) return;
    e.active = active;
    // Esconde só o visual (a luz fica no grafo com intensidade 0: evita recompilar shaders)
    e.visual.visible = active;
    e.bar.group.visible = active;
    e.light.intensity = active ? e.cfg.lightIntensity : 0;
    if (active) {
        if (!enemyHitboxes.includes(e.hitbox)) enemyHitboxes.push(e.hitbox);
    } else {
        removeHitbox(e);
    }
}

function removeHitbox(e) {
    const k = enemyHitboxes.indexOf(e.hitbox);
    if (k !== -1) enemyHitboxes.splice(k, 1);
}

// ------------------------------ BARRA DE VIDA ---------------------------
function createHealthBar() {
    const group = new THREE.Group();

    const bg = new THREE.Mesh(
        new THREE.PlaneGeometry(BAR_WIDTH + 0.08, BAR_HEIGHT + 0.08),
        new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.7, depthTest: false })
    );
    bg.renderOrder = 998;

    const fillGeo = new THREE.PlaneGeometry(BAR_WIDTH, BAR_HEIGHT);
    fillGeo.translate(BAR_WIDTH / 2, 0, 0);
    const fill = new THREE.Mesh(
        fillGeo,
        new THREE.MeshBasicMaterial({ color: 0x33ff55, depthTest: false })
    );
    fill.position.set(-BAR_WIDTH / 2, 0, 0.001);
    fill.renderOrder = 999;

    group.add(bg, fill);
    return { group, fill, bg };
}

function updateHealthBar(enemy) {
    const ratio = Math.max(enemy.health / enemy.maxHealth, 0);
    enemy.bar.fill.scale.x = Math.max(ratio, 0.0001);
    enemy.bar.fill.material.color.setHSL(ratio * 0.33, 1, 0.5);

    if (camera) {
        enemy.root.getWorldQuaternion(_q).invert();
        enemy.bar.group.quaternion.copy(_q).multiply(camera.quaternion);
    }
}

// ---------------------------------- DANO --------------------------------
export function damageEnemy(enemy, amount, fromPosition = null) {
    if (!enemy || enemy.dead || !enemy.active) return;

    enemy.health = Math.max(enemy.health - amount, 0);
    enemy.flashTimer = FLASH_DURATION;
    if (enemy.health > 0) tocar('inimigoHit', { pos: enemy.root.position });   // som: inimigo atingido

    if (fromPosition && enemy.health > 0) {
        const dir = new THREE.Vector3().subVectors(enemy.root.position, fromPosition).normalize();
        enemy.knock.set(dir.x * 6, 2, dir.z * 6);
        enemy.stunTimer = STUN_TIME;
    }

    if (enemy.health <= 0) killEnemy(enemy);
}

/** Morte: solta a chave e some com fade de opacidade. */
function killEnemy(enemy) {
    enemy.dead = true;
    tocar('inimigoMorre', { pos: enemy.root.position });   // som: inimigo morreu
    removeHitbox(enemy);
    const j = enemies.indexOf(enemy);
    if (j !== -1) enemies.splice(j, 1);

    enemy.bar.group.visible = false;
    setFlash(enemy, false);
    enemy.fade = 0;
    dying.push(enemy);

    if (onEnemyDeath) onEnemyDeath(enemy);   // Main solta a chave nesta posição
}

function disposeEnemy(enemy) {
    scene.remove(enemy.root);
    enemy.root.traverse((o) => {
        if (o.isMesh) {
            o.geometry?.dispose();
            (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
        }
    });
}

/** Remoção imediata (sem fade). */
export function removeEnemy(enemy) {
    removeHitbox(enemy);
    const j = enemies.indexOf(enemy);
    if (j !== -1) enemies.splice(j, 1);
    disposeEnemy(enemy);
}

/** Acha o inimigo dono de um objeto do Three (ex.: o `hit.object` do raycast da flecha). */
export function getEnemyFromObject(obj) {
    let o = obj;
    while (o && !o.userData.enemy) o = o.parent;
    return o?.userData.enemy || null;
}

/** Compatibilidade com o nome antigo. */
export const getEnemyByBody = (obj) => getEnemyFromObject(obj);

export function hitEnemyByRay(raycaster, damage) {
    const hits = raycaster.intersectObjects(enemyHitboxes, false);
    if (!hits.length) return null;

    let o = hits[0].object;
    while (o && !o.userData.enemy) o = o.parent;
    const enemy = o?.userData.enemy;
    if (enemy) damageEnemy(enemy, damage, raycaster.ray.origin);
    return enemy || null;
}

export function damageEnemiesInSphere(center, radius, damage) {
    let count = 0;
    for (const e of [...enemies]) {
        if (!e.active) continue;
        const r = radius + e.cfg.size * 0.4;
        if (e.root.position.distanceTo(center) <= r) {
            damageEnemy(e, damage, center);
            count++;
        }
    }
    return count;
}

// --------------------------------- UPDATE -------------------------------
function targetYawOf(e) {
    const base = e.axis === 'x'
        ? (e.dir > 0 ? Math.PI / 2 : -Math.PI / 2)
        : (e.dir > 0 ? 0 : Math.PI);
    return base + e.cfg.yawOffset;
}

/** Chame a cada frame. elapsed = clock.elapsedTime. */
export function updateEnemies(dt, elapsed = performance.now() / 1000) {
    updateShots(dt, elapsed);

    // --- fade-out dos que morreram ---
    for (let i = dying.length - 1; i >= 0; i--) {
        const e = dying[i];
        e.fade += dt / FADE_TIME;
        const k = Math.max(1 - e.fade, 0);
        for (const m of e.materials) m.mat.opacity = k;
        e.light.intensity = e.cfg.lightIntensity * k;
        e.mixer?.update(dt);
        if (e.fade >= 1) {
            disposeEnemy(e);
            dying.splice(i, 1);
        }
    }

    // --- vivos ---
    for (const e of [...enemies]) {
        if (e.dead || !e.active) continue;
        const cfg = e.cfg;
        const p = e.root.position;
        const ax = e.axis;
        const other = ax === 'x' ? 'z' : 'x';

        // patrulha de um lado para o outro (flutuando) - movimento direto na posição
        if (e.stunTimer > 0) {
            e.stunTimer -= dt;
            p.addScaledVector(e.knock, dt);
            e.knock.multiplyScalar(Math.exp(-dt * 4));
        } else {
            if (p[ax] > e.origin[ax] + e.range) e.dir = -1;
            if (p[ax] < e.origin[ax] - e.range) e.dir = 1;

            const hoverY = e.origin.y + Math.sin(elapsed * cfg.hoverFrequency + e.phase) * cfg.hoverAmplitude;
            p[ax] += e.dir * cfg.speed * dt;
            p[other] += (e.origin[other] - p[other]) * Math.min(dt * 2, 1);
            p.y += (hoverY - p.y) * Math.min(dt * 4, 1);
        }

        // Perto do player: vira (com animação) na direção dele; senão, na direção do voo
        const pp = getPlayerPos ? getPlayerPos() : null;
        let aggro = false, dist = Infinity, yawToPlayer = 0;
        if (pp) {
            _v.subVectors(pp, p);
            dist = _v.length();
            yawToPlayer = Math.atan2(_v.x, _v.z) + cfg.yawOffset;
            aggro = dist <= cfg.aggroRange;
        }
        const goalYaw = aggro ? yawToPlayer : targetYawOf(e);
        e.yaw += shortestAngle(e.yaw, goalYaw) * Math.min(dt * (aggro ? 6 : 8), 1);

        // Só atira perto E já virado para o player
        e.shootTimer -= dt;
        if (aggro && dist <= cfg.shootRange && e.shootTimer <= 0 && e.stunTimer <= 0
            && Math.abs(shortestAngle(e.yaw, yawToPlayer)) < AIM_TOLERANCE) {
            fireShot(e, pp);
            e.shootTimer = cfg.cooldown * (0.8 + Math.random() * 0.4);
        }
        e.visual.rotation.y = e.yaw;
        if (!e.mixer) e.visual.rotation.z = Math.sin(elapsed * 2 + e.phase) * 0.12;
        e.mixer?.update(dt);

        // pisca ao ser atingido
        if (e.flashTimer > 0) {
            e.flashTimer -= dt;
            e.flashing = true;
            const on = e.flashTimer > 0 && Math.floor(e.flashTimer / FLASH_BLINK) % 2 === 0;
            setFlash(e, on);
        } else if (e.flashing) {
            e.flashing = false;
            setFlash(e, false);
        }

        updateHealthBar(e);
    }
}

function setFlash(e, on) {
    if (on) {
        e.light.color.setHex(e.cfg.flashColor);
        e.light.intensity = FLASH_LIGHT;
    } else {
        e.light.color.setHex(e.cfg.lightColor);
        e.light.intensity = e.active || e.dead ? e.cfg.lightIntensity : 0;
    }
    for (const m of e.materials) {
        if (on) {
            m.mat.emissive.setHex(e.cfg.flashColor);
            m.mat.emissiveIntensity = 1.2;
        } else {
            m.mat.emissive.copy(m.emissive);
            m.mat.emissiveIntensity = m.emissiveIntensity;
        }
    }
}

function shortestAngle(from, to) {
    let d = (to - from) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
}

// ============================ PROJÉTEIS DOS INIMIGOS ============================
/** Materiais Lambert com `emissive` (brilho próprio), compartilhados por tipo. */
function getShotAssets(kind) {
    if (shotAssets[kind]) return shotAssets[kind];
    let a;
    if (kind === 'sonar') {
        // onda sonar do morcego: anéis concêntricos + núcleo
        const mat = new THREE.MeshLambertMaterial({ color: 0x40000f, emissive: 0xff3366, emissiveIntensity: 2.2 });
        a = {
            mat,
            outer: new THREE.TorusGeometry(0.32, 0.055, 8, 24),
            inner: new THREE.TorusGeometry(0.18, 0.045, 8, 20),
            core: new THREE.SphereGeometry(0.09, 10, 8),
        };
    } else {
        // chama espectral da caveira: bola verde com cauda de fogo
        const body = new THREE.MeshLambertMaterial({ color: 0x0b3a22, emissive: 0x44ff99, emissiveIntensity: 2.2 });
        const tail = new THREE.MeshLambertMaterial({ color: 0x1d5c3a, emissive: 0xaaffd4, emissiveIntensity: 1.6, transparent: true, opacity: 0.8 });
        const tail1 = new THREE.ConeGeometry(0.2, 0.9, 8); tail1.rotateX(-Math.PI / 2); tail1.translate(0, 0, -0.55);
        const tail2 = new THREE.ConeGeometry(0.11, 0.7, 6); tail2.rotateX(-Math.PI / 2); tail2.translate(0, 0, -0.95);
        a = { body, tail, ball: new THREE.SphereGeometry(0.26, 12, 10), tail1, tail2 };
    }
    shotAssets[kind] = a;
    return a;
}

function createShotMesh(kind) {
    const a = getShotAssets(kind);
    const g = new THREE.Group();
    if (kind === 'sonar') {
        const outer = new THREE.Mesh(a.outer, a.mat);
        const inner = new THREE.Mesh(a.inner, a.mat);
        const core = new THREE.Mesh(a.core, a.mat);
        inner.position.z = -0.25;                       // anel menor logo atrás: parece um pulso
        g.add(outer, inner, core);
        g.userData.spin = inner;
    } else {
        g.add(new THREE.Mesh(a.ball, a.body), new THREE.Mesh(a.tail1, a.tail), new THREE.Mesh(a.tail2, a.tail));
    }
    g.userData.noShadow = true;                         // brilho próprio: sem sombra
    g.traverse((o) => { o.frustumCulled = false; });
    return g;
}

function fireShot(e, target) {
    const cfg = e.cfg;
    const origin = e.root.position.clone();
    const aim = target.clone();
    aim.y += 0.3;
    const dir = aim.sub(origin).normalize();
    origin.addScaledVector(dir, cfg.size * 0.5);        // sai da frente do inimigo

    const mesh = createShotMesh(cfg.projectile);
    mesh.position.copy(origin);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);   // +Z local = sentido do voo
    scene.add(mesh);
    tocar('inimigoTiro', { pos: origin });                 // som: inimigo atirou
    shots.push({ mesh, dir, speed: cfg.projectileSpeed, life: 0, kind: cfg.projectile, enemy: e });
}

/** Raio do mundo físico (muros, portas, árvores...) ignorando o corpo do player. Retorna a distância ou null. */
function worldRayDistance(origin, dir, dist) {
    if (!physicsWorld) return null;
    const o = origin.clone();
    let travelled = 0;
    for (let k = 0; k < 3 && travelled < dist - 1e-4; k++) {
        const remaining = dist - travelled;
        const from = new Ammo.btVector3(o.x, o.y, o.z);
        const to = new Ammo.btVector3(o.x + dir.x * remaining, o.y + dir.y * remaining, o.z + dir.z * remaining);
        const cb = new Ammo.ClosestRayResultCallback(from, to);
        physicsWorld.rayTest(from, to, cb);

        let result = null, skip = false, hitDist = 0;
        if (cb.hasHit()) {
            const hp = cb.get_m_hitPointWorld();
            hitDist = Math.hypot(hp.x() - o.x, hp.y() - o.y, hp.z() - o.z);
            if (ignoreBodyPtr !== null && Ammo.getPointer(cb.get_m_collisionObject()) === ignoreBodyPtr) skip = true;
            else result = travelled + hitDist;
        }
        Ammo.destroy(cb); Ammo.destroy(from); Ammo.destroy(to);

        if (result !== null) return result;
        if (!skip) return null;
        const step = hitDist + 0.02;                     // atravessou o player: segue o raio
        o.addScaledVector(dir, step);
        travelled += step;
    }
    return null;
}

function removeShot(i) {
    scene.remove(shots[i].mesh);
    shots.splice(i, 1);
}

export function clearEnemyShots() {
    for (let i = shots.length - 1; i >= 0; i--) removeShot(i);
}

function updateShots(dt, elapsed) {
    const pp = getPlayerPos ? getPlayerPos() : null;

    for (let i = shots.length - 1; i >= 0; i--) {
        const sh = shots[i];
        sh.life += dt;
        const step = sh.speed * dt;
        const pos = sh.mesh.position;

        // parede/porta/árvore no caminho deste frame?
        const wallDist = worldRayDistance(pos, sh.dir, step + SHOT_RADIUS);

        pos.addScaledVector(sh.dir, step);
        if (sh.kind === 'sonar' && sh.mesh.userData.spin) sh.mesh.userData.spin.rotation.z = elapsed * 10;
        else sh.mesh.scale.setScalar(1 + 0.12 * Math.sin(elapsed * 18 + i));   // chama tremula

        // acertou o player? (ponto vs. eixo vertical da cápsula)
        if (pp) {
            const dx = pos.x - pp.x, dz = pos.z - pp.z;
            const dy = pos.y - THREE.MathUtils.clamp(pos.y, pp.y - 0.4, pp.y + 0.9);
            const r = PLAYER_HIT_RADIUS + SHOT_RADIUS;
            if (dx * dx + dz * dz + dy * dy <= r * r) {
                removeShot(i);
                if (onPlayerHit) onPlayerHit(sh);
                continue;
            }
        }
        if (wallDist !== null || sh.life > SHOT_MAX_LIFE) removeShot(i);
    }
}

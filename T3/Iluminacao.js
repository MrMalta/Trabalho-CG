import * as THREE from 'three';

/* =====================================================================
 *  ILUMINAÇÃO + SOMBRAS
 *  - Tecla H alterna entre 10h (luz do sol) e 18h (luz da lua)
 *  - O horário define a direção/cor/intensidade da luz, e portanto a
 *    direção e o tamanho das sombras
 *  - Liga as sombras em TODAS as malhas da cena automaticamente
 *    (inclusive o que for adicionado depois: inimigos, flechas, castelo)
 *  - A luz e a área de sombra seguem o jogador
 *
 *  Use no lugar do initDefaultBasicLight (senão a cena fica com luz duplicada).
 * ===================================================================== */

// Cada horário é um "preset". Para criar outro horário, é só adicionar aqui.
export const PRESETS = {
    10: {
        nome: 'Dia (sol)',
        night: false,
        color: 0xfff1d6,          // cor da luz principal
        intensity: 2.4,
        ambientColor: 0xbfd8ff,   // luz ambiente (preenchimento)
        ambientIntensity: 0.7,
        background: 0x87ceeb,     // céu
        azimuth: 130,             // direção horizontal da luz (graus)
        elevation: 55,            // altura da luz no céu (graus): menor = sombra mais longa
    },
    18: {
        nome: 'Noite (lua)',
        night: true,
        color: 0x9db8ff,
        intensity: 0.9,
        ambientColor: 0x1b2a5a,
        ambientIntensity: 0.35,
        background: 0x0b1030,
        azimuth: 250,
        elevation: 38,
    },
};

const HOURS = Object.keys(PRESETS).map(Number).sort((a, b) => a - b);

const _tmpColor = new THREE.Color();
const _dir = new THREE.Vector3();

export class Iluminacao {
    /**
     * @param {THREE.Scene} scene
     * @param {THREE.WebGLRenderer} renderer
     * @param {Object} options
     * @param {number}   options.startHour       - 10 ou 18 (padrão 10).
     * @param {string}   options.hotkey          - tecla para alternar (padrão 'h').
     * @param {number}   options.shadowRange     - metade do lado da área com sombra ao redor do jogador.
     * @param {number}   options.shadowMapSize   - resolução do mapa de sombra (padrão 2048).
     * @param {number}   options.transitionSpeed - velocidade da transição entre horários.
     * @param {Function} options.onChange        - (hora, preset) => void.
     */
    constructor(scene, renderer, options = {}) {
        this.scene = scene;
        this.hour = options.startHour ?? 10;
        this.shadowRange = options.shadowRange ?? 40;
        this.transitionSpeed = options.transitionSpeed ?? 3;
        this.onChange = options.onChange ?? null;
        this.excluded = new Set();   // objetos (e filhos) que não projetam/recebem sombra
        this.scanTimer = 0;

        // --- renderer ---
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;

        // --- luzes ---
        this.ambient = new THREE.AmbientLight(0xffffff, 0.5);

        this.light = new THREE.DirectionalLight(0xffffff, 1);
        this.light.castShadow = true;
        const size = options.shadowMapSize ?? 2048;
        this.light.shadow.mapSize.set(size, size);
        this.light.shadow.normalBias = 0.04;   // reduz "acne" sem apagar sombras finas
        this.setShadowRange(this.shadowRange);

        scene.add(this.ambient, this.light, this.light.target);

        // --- estado atual (interpolado até o preset do horário) ---
        this.state = {
            color: new THREE.Color(),
            ambientColor: new THREE.Color(),
            background: new THREE.Color(),
            intensity: 0,
            ambientIntensity: 0,
            azimuth: 0,
            elevation: 0,
        };
        this.snapToPreset();
        scene.background = this.state.background; // Color mutado no lugar -> atualiza o céu

        // --- sombras automáticas em tudo que entrar na cena ---
        this.refreshShadows();
        scene.addEventListener('childadded', (e) => this.applyShadows(e.child));

        // --- tecla de alternância ---
        const hotkey = (options.hotkey ?? 'h').toLowerCase();
        window.addEventListener('keydown', (e) => {
            if (e.repeat || e.key.toLowerCase() !== hotkey) return;
            const tag = e.target?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA') return;
            this.toggle();
        });
    }

    /**
     * Muda o tamanho da área coberta pelo mapa de sombra (metade do lado, em metros).
     * Câmera em 1ª pessoa: área pequena (sombra nítida). Câmera superior: área grande,
     * para o castelo inteiro receber/projetar sombras.
     */
    setShadowRange(range) {
        this.shadowRange = range;
        const cam = this.light.shadow.camera;
        cam.left = -range; cam.right = range; cam.top = range; cam.bottom = -range;
        // A luz fica a 3*range do alvo (ver applyState): só o trecho que contém a cena entra no mapa.
        cam.near = range * 1.2;
        cam.far = range * 4.8;
        cam.updateProjectionMatrix();
        // O bias é uma fração da profundidade near..far. Um valor fixo virava 0,2-0,4 m com
        // câmeras grandes e apagava as sombras pequenas (degraus). Aqui ele vale ~6 cm no mundo.
        this.light.shadow.bias = -0.06 / (cam.far - cam.near);
    }

    get isNight() {
        return PRESETS[this.hour].night;
    }

    /** Alterna para o próximo horário (10h <-> 18h). */
    toggle() {
        const next = HOURS[(HOURS.indexOf(this.hour) + 1) % HOURS.length];
        this.setHour(next);
    }

    setHour(hour) {
        if (!PRESETS[hour]) {
            console.warn(`Iluminacao: horário ${hour} não existe. Disponíveis: ${HOURS.join(', ')}`);
            return;
        }
        this.hour = hour;
        if (this.onChange) this.onChange(hour, PRESETS[hour]);
    }

    /** Vai direto para o preset atual, sem transição. */
    snapToPreset() {
        const p = PRESETS[this.hour];
        const s = this.state;
        s.color.set(p.color);
        s.ambientColor.set(p.ambientColor);
        s.background.set(p.background);
        s.intensity = p.intensity;
        s.ambientIntensity = p.ambientIntensity;
        s.azimuth = p.azimuth;
        s.elevation = p.elevation;
        this.applyState(new THREE.Vector3());
    }

    /**
     * Chame todo frame.
     * @param {number} delta - tempo do frame
     * @param {THREE.Vector3} target - posição do jogador (a sombra segue ele)
     */
    update(delta, target = new THREE.Vector3()) {
        const p = PRESETS[this.hour];
        const s = this.state;
        const k = 1 - Math.exp(-delta * this.transitionSpeed); // transição suave

        s.color.lerp(_tmpColor.set(p.color), k);
        s.ambientColor.lerp(_tmpColor.set(p.ambientColor), k);
        s.background.lerp(_tmpColor.set(p.background), k);
        s.intensity += (p.intensity - s.intensity) * k;
        s.ambientIntensity += (p.ambientIntensity - s.ambientIntensity) * k;
        s.azimuth += (p.azimuth - s.azimuth) * k;
        s.elevation += (p.elevation - s.elevation) * k;

        this.applyState(target);

        // reaplica sombras de vez em quando (pega objetos aninhados adicionados depois)
        this.scanTimer += delta;
        if (this.scanTimer > 0.5) {
            this.scanTimer = 0;
            this.refreshShadows();
        }
    }

    applyState(target) {
        const s = this.state;
        this.light.color.copy(s.color);
        this.light.intensity = s.intensity;
        this.ambient.color.copy(s.ambientColor);
        this.ambient.intensity = s.ambientIntensity;

        // direção (do alvo em direção à luz) a partir de azimute/elevação
        const az = THREE.MathUtils.degToRad(s.azimuth);
        const el = THREE.MathUtils.degToRad(s.elevation);
        _dir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));

        this.light.target.position.copy(target);
        this.light.position.copy(target).addScaledVector(_dir, this.shadowRange * 3);
        this.light.target.updateMatrixWorld();
    }

    // ------------------------------------------------------------------
    //  SOMBRAS AUTOMÁTICAS
    // ------------------------------------------------------------------
    /** Impede que um objeto (e seus filhos) projete/receba sombra. Ex.: a arma na mão. */
    excludeFromShadows(object) {
        this.excluded.add(object);
        object.traverse((o) => {
            if (o.isMesh) {
                o.castShadow = false;
                o.receiveShadow = false;
            }
        });
    }

    /** Liga castShadow/receiveShadow em todas as malhas de `root` (padrão: a cena toda). */
    refreshShadows(root = this.scene) {
        this.applyShadows(root);
    }

    applyShadows(obj) {
        if (this.excluded.has(obj) || obj.userData?.noShadow) return;

        if (obj.isMesh && !this.isDepthless(obj)) {
            obj.castShadow = !obj.userData.noCast;   // noCast: só recebe (ex.: água)
            obj.receiveShadow = true;
        }
        for (const child of obj.children) this.applyShadows(child);
    }

    // barras de vida e similares (depthTest desligado) não entram nas sombras
    isDepthless(mesh) {
        const m = mesh.material;
        return Array.isArray(m) ? m.some((x) => x.depthTest === false) : m?.depthTest === false;
    }
}

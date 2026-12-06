import * as THREE from 'three';
import { initRenderer, onWindowResize } from "../libs/util/util.js";
import { initPhysics, updatePhysics } from './Fisica.js';
import { Player } from './Player.js';
import { Arma } from './Arma.js';
import { Escudo } from './Escudo.js';
import { Castle } from './Castelo.js';
import { Iluminacao } from './Iluminacao.js';
import { KeySystem } from './Chaves.js';
import { Interior } from './Interior.js';
import { Carregamento } from './Carregamento.js';
import { Vida, mostrarFim } from './Vida.js';
import { carregarTexturas } from './Texturas.js';
import {
    initEnemies, spawnEnemy, updateEnemies, getEnemyFromObject, damageEnemy, setEnemiesNight, enemyHitboxes
} from './Inimigos.js';
import { DayNightSky } from './DayNightSky.js';
import { Agua } from './Agua.js';
import { instalarTochas } from './Tocha.js';
import { configurarSons, iniciarAudio, tocar } from './Sons.js';
let scene, renderer, clock;
let player, arma, escudo, castle, luz, keys, interior, vida, sky, agua, tochas;
let state = 'playing';   // 'playing' | 'dead' | 'won'
let timeHud;
const loading = new Carregamento();   // tela de loading (HTML no T2.html)

// Dano da flecha: morcego (60 de vida) morre com 3 disparos; caveira (100) com 5.
const ARROW_DAMAGE = 20;
const SHADOW_RANGE_FPS = 55;    // área de sombra ao redor do jogador (1ª pessoa)
const SHADOW_RANGE_TPV = 130;   // câmera superior: cobre o castelo inteiro (80x70 + fosso)
// Dano ao player (em % do HP máximo)
const HIT_DAMAGE = 10;       // projétil direto
const HIT_DAMAGE_SHIELD = 1; // projétil com o escudo erguido
const MAX_DELTA = 0.05; // evita saltos de física quando a aba perde o foco

async function init() {
    loading.setPhase('Preparando o mundo...', 0.05, 0.1);
    scene = new THREE.Scene();
    renderer = initRenderer();
    clock = new THREE.Clock();

    createHud();

    // H alterna 10h (sol) / 18h (lua). Os inimigos só aparecem à noite.
    luz = new Iluminacao(scene, renderer, {
        shadowRange: SHADOW_RANGE_FPS,
        shadowMapSize: 4096,
        onChange: (hora, preset) => {
            setEnemiesNight(preset.night);
            updateTimeHud(hora, preset);
            sky?.setTarget(preset.night ? 1 : 0);
            tochas?.setNoite(preset.night);
        },
    });
    updateTimeHud(luz.hour, { nome: luz.isNight ? 'Noite (lua)' : 'Dia (sol)', night: luz.isNight });

    vida = new Vida({ onDeath: () => endGame('dead') });
    keys = new KeySystem(scene);
    interior = new Interior({ keys });

    player = new Player(scene, renderer.domElement);
    configurarSons(player.camera);               // câmera = ouvido dos sons 3D (tecla Q: música)

    // Texturas ANTES do castelo (os materiais do castelo as usam)
    loading.setPhase('Carregando texturas...', 0.1, 0.25);
    const [, skyCriado] = await Promise.all([
        carregarTexturas({ maxAnisotropy: renderer.capabilities.getMaxAnisotropy() }),
        DayNightSky.createFotos('texturas/ceu_dia.jpg', 'texturas/ceu_noite.jpg'),
    ]);
    sky = skyCriado;
    scene.add(sky.mesh);
    sky.setInstant(luz.isNight ? 1 : 0);

    // O castelo é a parte mais pesada (CSG, síncrono): repinta a tela ANTES de começar
    loading.setPhase('Construindo o castelo...', 0.25, 0.6);
    await Carregamento.paint();
    castle = new Castle(scene, { interior });   // constrói o castelo e chama interior.build()
    tochas = instalarTochas(castle, interior);   // tochas com fogo (shader) + luz pontual
    tochas.setNoite(luz.isNight);
    loading.set(0.6);

    // Inimigos: ao morrer soltam uma chave na posição onde estavam
    initEnemies(scene, player.camera, {
        onDeath: (enemy) => keys.drop(enemy.root.position),
        getPlayerPos: () => player.playerMesh.position,   // inimigos viram e atiram nele
        ignoreBody: player.playerBody,                    // o raio do projétil não confunde o player com parede
        onPlayerHit: () => {
            if (state !== 'playing') return;
            const shielded = escudo.target === 1 && escudo.progress > 0.5;   // escudo erguido
            vida.hit(shielded ? HIT_DAMAGE_SHIELD : HIT_DAMAGE, shielded);
            tocar(shielded ? 'escudo' : 'playerHit');          // som: player atingido
        },
    });
    setEnemiesNight(luz.isNight);
    loading.setPhase('Carregando inimigos...', 0.6, 0.85);
    await Carregamento.paint();
    await spawnEnemies();

    arma = new Arma(player.camera, scene, [/* muros do castelo, se quiser que bloqueiem */], {
        modelUrl: 'models/besta/scene.gltf',
        reloadTime: 0.7,
        extraTargets: enemyHitboxes,          // lista viva dos hitboxes ativos
        onHit: (objeto, flecha) => {
            const inimigo = getEnemyFromObject(objeto);
            if (inimigo) damageEnemy(inimigo, ARROW_DAMAGE, flecha.startPos);
        },
    });

    const { xo, zo } = castle.layout.moat;
    agua = new Agua(scene, {
        largura: 2 * (xo + 0.3),
        comprimento: 2 * (zo + 0.3),
        y: castle.cfg.terrain.waterLevel,
        segmentos: 128,
    });
    castle.water.visible = false; 
    loading.setPhase('Carregando a besta...', 0.85, 0.93);
    await arma.loading;                // espera o modelo GLTF da besta
    luz.excludeFromShadows(arma.mesh); // a besta na mão não projeta sombra

    escudo = new Escudo(player.camera, scene);
    luz.excludeFromShadows(escudo.group);

    window.addEventListener('resize', () => onWindowResize(player.camera, renderer));

    // Botão esquerdo atira; botão direito (mantido) ergue o escudo e abaixa a besta.
    // Só com o ponteiro capturado, para o clique que captura não atirar.
    window.addEventListener('mousedown', (e) => {
        e.preventDefault();
        if (state !== 'playing' || !player.isFPS || !player.controlsFPS.isLocked) return;
        if (e.button === 0) {
            if (!escudo.busy && arma.shoot()) tocar('flecha');   // sem atirar com o escudo erguido; som do disparo
        } else if (e.button === 2) {
            escudo.raise();
        }
    });
    window.addEventListener('mouseup', (e) => {
        if (e.button === 2) escudo.lower();          // soltou: o escudo some e a besta volta
    });
    window.addEventListener('blur', () => escudo.lower());
    document.addEventListener('pointerlockchange', () => {
        if (!player.controlsFPS.isLocked) escudo.lower();
    });
    window.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('keydown', (e) => {
        if (state !== 'playing') return;
        const k = e.key.toLowerCase();
        if (k === 'c') {
            player.toggleCamera();
            arma.setVisible(player.isFPS);
            escudo.reset();
            luz.setShadowRange(player.isFPS ? SHADOW_RANGE_FPS : SHADOW_RANGE_TPV);
        } else if (k === 'k') {
            keys.toggleCheat();          // todas as chaves <-> estado anterior
        } else if (k === 'g') {
            vida.toggleInvincible();     // invencibilidade (debug) <-> HP anterior
        }
        // H (dia/noite) é tratada dentro da Iluminacao
    });

    // Compila os shaders agora (evita o travamento no primeiro frame do jogo)
    loading.setPhase('Preparando gráficos...', 0.93, 1);
    await Carregamento.paint();
    try {
        if (renderer.compileAsync) await renderer.compileAsync(scene, player.camera);
        else renderer.compile(scene, player.camera);
    } catch (err) { console.warn('Pré-compilação de shaders falhou:', err); }
}

/** 4 inimigos (2 morcegos + 2 caveiras): muro, edifício interno, pátio e outro muro. */
function spawnEnemies() {
    const { hw, hd, hi } = castle.layout;
    const hall = interior.hall;
    const corridor = 3.1;                 // distância do centro do caminho de ronda à muralha externa

    return Promise.all([
        // 1) caminho de ronda do muro norte (parte caminhável do muro)
        spawnEnemy('morcego', new THREE.Vector3(15, hi + 1.8, -(hd - corridor)), { axis: 'x', range: 8 }),
        // 2) dentro do edifício interno
        spawnEnemy('caveira', new THREE.Vector3(hall.x, 2.8, hall.z), { axis: 'x', range: 3.5 }),
        // 3) pátio
        spawnEnemy('morcego', new THREE.Vector3(14, 4, 14), { axis: 'z', range: 8 }),
        // 4) caminho de ronda do muro oeste
        spawnEnemy('caveira', new THREE.Vector3(-(hw - corridor), hi + 2.2, 16), { axis: 'z', range: 8 }),
    ]).catch((err) => console.error('Erro ao carregar inimigos:', err));
}

// ------------------------------- HUD ----------------------------------
function createHud() {
    timeHud = document.createElement('div');
    Object.assign(timeHud.style, {
        position: 'absolute', top: '12px', right: '12px', zIndex: 10,
        padding: '8px 12px', borderRadius: '8px', background: 'rgba(0,0,0,0.55)',
        color: '#fff', font: '600 13px/1.4 system-ui, sans-serif', pointerEvents: 'none', textAlign: 'right',
    });
    document.body.appendChild(timeHud);

    const help = document.createElement('div');
    Object.assign(help.style, {
        position: 'absolute', bottom: '12px', left: '12px', zIndex: 10,
        padding: '6px 10px', borderRadius: '8px', background: 'rgba(0,0,0,0.45)',
        color: '#ddd', font: '12px/1.5 system-ui, sans-serif', pointerEvents: 'none',
    });
    help.innerHTML = 'WASD mover &nbsp;|&nbsp; Shift correr &nbsp;|&nbsp; Espaço pular &nbsp;|&nbsp; Botão esquerdo atirar &nbsp;|&nbsp; Botão direito escudo<br>' +
        'H dia/noite &nbsp;|&nbsp; K todas as chaves &nbsp;|&nbsp; G invencível &nbsp;|&nbsp; C câmera &nbsp;|&nbsp; Q música';
    document.body.appendChild(help);
}

function updateTimeHud(hora, preset) {
    timeHud.innerHTML = `${String(hora).padStart(2, '0')}:00 &mdash; ${preset.nome}` +
        (preset.night ? '' : '<br><span style="font-weight:400;opacity:.8">inimigos só aparecem à noite</span>');
}

/** Fim de jogo: congela a simulação, solta o mouse e mostra a tela com a opção de reiniciar. */
function endGame(result) {
    if (state !== 'playing') return;
    state = result;
    escudo.reset();
    player.controlsFPS.unlock();
    tocar(result === 'dead' ? 'derrota' : 'vitoria');
    if (result === 'dead') {
        mostrarFim({ titulo: 'VOCÊ MORREU', texto: 'Os espectros do castelo foram mais fortes desta vez.', cor: '#c0392b' });
    } else {
        mostrarFim({ titulo: 'FIM DE JOGO', texto: 'Você atravessou o portal e escapou do castelo. Parabéns!', cor: '#7fd6ff' });
    }
}

function animate() {
    requestAnimationFrame(animate);

    if (state !== 'playing') {          // fim de jogo: só desenha a cena parada
        renderer.render(scene, player.camera);
        return;
    }

    const deltaTime = Math.min(clock.getDelta(), MAX_DELTA);

    updateEnemies(deltaTime, clock.elapsedTime); // define as velocidades ANTES da física
    updatePhysics(deltaTime);

    player.update(deltaTime);
    escudo.update(deltaTime);
    arma.lowered = escudo.progress;              // besta desce enquanto o escudo sobe
    arma.update(deltaTime);                      // DEPOIS da física (flecha acompanha o arco)
    castle.update(player.playerMesh.position);   // também atualiza o interior (pedestais/portal)
    keys.update(deltaTime, player.playerMesh.position, clock.elapsedTime);
    sky.seguirLuz(luz.light);
    sky.update(player.camera, deltaTime);
    agua.update(deltaTime, sky);
    tochas.update(deltaTime, clock.elapsedTime, player.playerMesh.position);
    luz.update(deltaTime, player.playerMesh.position); // sombra segue o jogador

    // entrou no portal aberto: fim de jogo (vitória)
    if (interior.playerInPortal(player.playerMesh.position)) endGame('won');

    renderer.render(scene, player.camera);
}

loading.setPhase('Iniciando a física...', 0, 0.05);
Ammo().then(async function (AmmoLib) {
    window.Ammo = AmmoLib;
    initPhysics();
    try {
        await init();
    } catch (err) {
        loading.error(err);
        return;
    }
    // O jogo só começa no clique em JOGAR (que também captura o mouse)
    loading.ready(() => {
        iniciarAudio();                  // o clique em JOGAR libera o áudio e liga a música
        clock.start();
        player.controlsFPS.lock();
        animate();
    });
}).catch((err) => loading.error(err));

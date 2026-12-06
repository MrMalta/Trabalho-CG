import * as THREE from 'three';

/* =====================================================================
 *  SONS  (Web Audio API; os sons são SINTETIZADOS por código, sem arquivos)
 *
 *  Uso:
 *    configurarSons(camera);   // 1x, no início (a câmera é o "ouvido" dos sons 3D)
 *    iniciarAudio();           // DENTRO do clique em JOGAR (navegadores só liberam áudio após um clique)
 *    tocar('flecha');          // efeito simples
 *    tocar('inimigoTiro', { pos: vector3 });   // efeito 3D: volume e lado (esq/dir) pela posição
 *    Tecla Q: liga/desliga a música de fundo (começa ligada).
 *
 *  Sons mapeados (enunciado):
 *    Player   : playerHit (levou dano), escudo (dano com escudo), flecha (disparo), chavePegar
 *    Inimigos : inimigoHit, inimigoTiro, inimigoMorre
 *    Sistema  : musica, porta, portao (levadiço), portal (abre), chavePedestal
 *    Extra    : vitoria, derrota
 *
 *  Quer usar arquivos de som de verdade? Preencha ARQUIVOS (nome -> caminho). Se o arquivo
 *  existir ele toca no lugar do som sintetizado; se não carregar, o sintetizado continua valendo.
 *  A chave 'musica' também aceita um arquivo (toca em loop).
 *    export const ARQUIVOS = { flecha: 'sons/flecha.mp3', musica: 'sons/musica.mp3' };
 * ===================================================================== */

export const ARQUIVOS = {
    // flecha: 'sons/flecha.mp3',
    // musica: 'sons/musica.mp3',
};

const VOL_MUSICA = 0.45;
const VOL_EFEITOS = 0.9;

let ctx = null;
let master = null, sfxBus = null, musicaBus = null, reverbIn = null;
let noiseBuf = null;
let camera = null;
let musicaLigada = true;
let iniciado = false;
const buffers = {};                       // sons carregados de arquivo
const _ultimo = {};                       // quando cada efeito tocou pela última vez
const _cam = new THREE.Vector3(), _loc = new THREE.Vector3();   // reaproveitados
let musicaTimer = null, musicaFonte = null;

// ------------------------------- configuração -------------------------------
export function configurarSons(cam) {
    camera = cam;
    if (configurarSons._ok) return;
    configurarSons._ok = true;
    window.addEventListener('keydown', (e) => {
        if (e.repeat || e.key.toLowerCase() !== 'q') return;
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        alternarMusica();
    });
}

/** Cria o contexto de áudio. Chamar dentro de um clique/tecla do usuário. */
export function iniciarAudio() {
    if (iniciado) { ctx?.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    iniciado = true;
    ctx = new AC({ latencyHint: 'playback' });   // buffer maior: o som não falha se um frame demorar
    ctx.resume();

    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);

    sfxBus = ctx.createGain();
    sfxBus.gain.value = VOL_EFEITOS;
    sfxBus.connect(master);

    musicaBus = ctx.createGain();
    musicaBus.gain.value = musicaLigada ? VOL_MUSICA : 0;
    musicaBus.connect(master);

    // reverb simples: ruído que decai (resposta de uma sala grande de pedra)
    const conv = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 1.3);          // curto + mono: a convolução custa muito menos
    const ir = ctx.createBuffer(1, len, ctx.sampleRate);
    const irData = ir.getChannelData(0);
    for (let i = 0; i < len; i++) irData[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    conv.buffer = ir;
    reverbIn = ctx.createGain();
    reverbIn.gain.value = 0.5;
    reverbIn.connect(conv);
    conv.connect(master);

    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    carregarArquivos().finally(iniciarMusica);   // arquivos opcionais; a música começa de qualquer jeito
}

async function carregarArquivos() {
    await Promise.all(Object.entries(ARQUIVOS).map(async ([nome, url]) => {
        try {
            const resp = await fetch(url);
            buffers[nome] = await ctx.decodeAudioData(await resp.arrayBuffer());
        } catch (err) {
            console.warn(`Sons: não carregou "${url}" (usando o som sintetizado).`, err);
        }
    }));
}

export function musicaAtiva() { return musicaLigada; }

export function alternarMusica() {
    musicaLigada = !musicaLigada;
    if (musicaBus) musicaBus.gain.setTargetAtTime(musicaLigada ? VOL_MUSICA : 0, ctx.currentTime, 0.25);
    if (ctx) {
        if (musicaLigada) iniciarMusica();                   // volta a gerar
        else pararMusica();                                  // para de criar notas (não só silencia)
    }
    return musicaLigada;
}

function pararMusica() {
    if (musicaTimer) { clearInterval(musicaTimer); musicaTimer = null; }
}

// ------------------------------- blocos de síntese -------------------------------
/** Oscilador com envelope: frequência f0 -> f1 em `dur` segundos. */
function osc(tipo, f0, f1, t0, dur, vol, dest, attack = 0.005) {
    const o = ctx.createOscillator();
    o.type = tipo;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(f1, 1), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(dest);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
}

/** Ruído filtrado com envelope (sopro, batida, ferro...). */
function ruido(t0, dur, vol, dest, { tipo = 'lowpass', f0 = 1000, f1 = f0, q = 1, attack = 0.004 } = {}) {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = tipo;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(Math.max(f1, 20), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f).connect(g).connect(dest);
    s.start(t0, Math.random() * 0.5);
    s.stop(t0 + dur + 0.05);
}

// ------------------------------- efeitos -------------------------------
// Cada função recebe (t0, saida, rate). `rate` varia o tom (cada disparo soa um pouco diferente).
const EFEITOS = {
    // PLAYER
    flecha(t, d, r) {                                   // corda da besta + sopro da flecha
        osc('triangle', 720 * r, 150 * r, t, 0.18, 0.45, d);
        osc('sine', 110, 55, t, 0.14, 0.4, d);
        ruido(t, 0.09, 0.35, d, { tipo: 'highpass', f0: 2500 });
        ruido(t + 0.03, 0.22, 0.12, d, { tipo: 'bandpass', f0: 1800 * r, f1: 500, q: 2 });
    },
    playerHit(t, d, r) {                                // pancada surda
        osc('sine', 150 * r, 45, t, 0.3, 0.9, d);
        ruido(t, 0.25, 0.5, d, { tipo: 'lowpass', f0: 900, f1: 120 });
        osc('sawtooth', 90, 40, t, 0.2, 0.2, d);
    },
    escudo(t, d, r) {                                   // "clang" de metal/madeira reforçada
        for (const [f, v] of [[420, 0.4], [631, 0.3], [1043, 0.2], [1620, 0.12]]) osc('square', f * r, f * r * 0.98, t, 0.28, v * 0.5, d);
        ruido(t, 0.06, 0.4, d, { tipo: 'highpass', f0: 3000 });
        osc('sine', 120, 70, t, 0.15, 0.5, d);
    },
    chavePegar(t, d) {                                  // dois "plim" subindo
        osc('sine', 880, 880, t, 0.35, 0.35, d);
        osc('sine', 1318.5, 1318.5, t + 0.09, 0.5, 0.35, d);
        osc('triangle', 1760, 1760, t + 0.09, 0.3, 0.1, d);
    },

    // INIMIGOS
    inimigoTiro(t, d, r) {                              // "zap" arcano que sobe e some
        osc('sawtooth', 260 * r, 900 * r, t, 0.28, 0.25, d);
        osc('sine', 520 * r, 1500 * r, t, 0.22, 0.2, d);
        ruido(t, 0.3, 0.15, d, { tipo: 'bandpass', f0: 500, f1: 2500, q: 3 });
    },
    inimigoHit(t, d, r) {                               // pancada seca + chiado
        osc('sine', 260 * r, 90, t, 0.16, 0.6, d);
        ruido(t, 0.14, 0.45, d, { tipo: 'bandpass', f0: 900, f1: 400, q: 1.5 });
        osc('square', 180 * r, 120, t, 0.08, 0.15, d);
    },
    inimigoMorre(t, d, r) {                             // grito descendo + desfazendo
        osc('sawtooth', 420 * r, 55, t, 0.7, 0.35, d, 0.02);
        osc('square', 210 * r, 40, t, 0.7, 0.2, d, 0.02);
        ruido(t + 0.05, 0.7, 0.3, d, { tipo: 'lowpass', f0: 3000, f1: 150 });
    },

    // SISTEMA
    porta(t, d, r) {                                    // rangido de madeira + batida no fim
        const o = ctx.createOscillator(), lfo = ctx.createOscillator(), lg = ctx.createGain();
        o.type = 'sawtooth';
        o.frequency.setValueAtTime(62 * r, t);
        o.frequency.linearRampToValueAtTime(95 * r, t + 1.0);
        lfo.frequency.value = 17;
        lg.gain.value = 9;
        lfo.connect(lg).connect(o.frequency);
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass'; f.Q.value = 6;
        f.frequency.setValueAtTime(300, t);
        f.frequency.linearRampToValueAtTime(700, t + 1.0);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.5, t + 0.15);
        g.gain.setValueAtTime(0.5, t + 0.8);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.15);
        o.connect(f).connect(g).connect(d);
        o.start(t); lfo.start(t); o.stop(t + 1.2); lfo.stop(t + 1.2);
        osc('sine', 85, 40, t + 1.0, 0.25, 0.5, d);          // batida
    },
    portao(t, d) {                                      // correntes (cliques) + rumor + batida
        for (let i = 0; i < 11; i++) ruido(t + i * 0.11, 0.04, 0.3, d, { tipo: 'bandpass', f0: 2200 + (i % 3) * 500, q: 4 });
        ruido(t, 1.3, 0.35, d, { tipo: 'lowpass', f0: 260, f1: 140 });
        osc('sine', 60, 35, t + 1.15, 0.45, 0.8, d);          // o portão cai no chão
        ruido(t + 1.15, 0.3, 0.4, d, { tipo: 'lowpass', f0: 500, f1: 100 });
    },
    portal(t, d) {                                      // pedra deslizando + acorde que cresce
        ruido(t, 3.2, 0.5, d, { tipo: 'lowpass', f0: 350, f1: 180, attack: 0.3 });
        for (const f of [110, 165, 220, 330]) {
            const o = ctx.createOscillator(), g = ctx.createGain();
            o.type = 'sine'; o.frequency.value = f;
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(0.18, t + 2.4);
            g.gain.exponentialRampToValueAtTime(0.0001, t + 4.2);
            o.connect(g).connect(d);
            if (reverbIn) g.connect(reverbIn);
            o.start(t); o.stop(t + 4.3);
        }
        osc('triangle', 440, 1320, t + 1.5, 2.2, 0.12, d, 1.0);   // brilho subindo
    },
    chavePedestal(t, d) {                               // pedra + acorde claro
        osc('sine', 95, 50, t, 0.25, 0.7, d);
        ruido(t, 0.15, 0.3, d, { tipo: 'lowpass', f0: 600, f1: 150 });
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => osc('sine', f, f, t + 0.12 + i * 0.07, 0.9, 0.22, d));
    },
    vitoria(t, d) {
        [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => {
            osc('triangle', f, f, t + i * 0.16, 0.9, 0.3, d);
            osc('sine', f / 2, f / 2, t + i * 0.16, 0.9, 0.2, d);
        });
    },
    derrota(t, d) {
        [329.63, 293.66, 261.63, 196].forEach((f, i) => osc('sawtooth', f, f * 0.97, t + i * 0.35, 1.0, 0.18, d, 0.03));
        osc('sine', 55, 40, t + 1.0, 1.6, 0.5, d);
    },
};

// ------------------------------- tocar -------------------------------
/**
 * @param {string} nome  chave de EFEITOS
 * @param {Object} o
 * @param {THREE.Vector3} o.pos  se informado, o som é 3D: mais baixo com a distância e
 *                               vindo do lado certo (esquerda/direita da câmera)
 * @param {number} o.volume      multiplicador (padrão 1)
 */
export function tocar(nome, { pos = null, volume = 1 } = {}) {
    if (!ctx || ctx.state !== 'running') return;
    const agora = performance.now();
    if (agora - (_ultimo[nome] ?? 0) < 70) return;              // mesmo som no mesmo instante: ignora
    _ultimo[nome] = agora;
    let ganho = volume, pan = 0;
    if (pos && camera) {
        camera.getWorldPosition(_cam);
        const dist = _cam.distanceTo(pos);
        if (dist > 70) return;                                  // longe demais: nem toca
        ganho *= 1 / (1 + (dist * dist) / 120);
        if (ganho < 0.02) return;
        _loc.copy(pos);
        camera.worldToLocal(_loc);                              // posição da fonte no referencial da câmera
        pan = Math.max(-1, Math.min(1, _loc.x / Math.max(dist, 1)));
    }

    const entrada = ctx.createGain();
    entrada.gain.value = ganho;
    let saida = entrada;
    if (ctx.createStereoPanner && pan !== 0) {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        entrada.connect(p).connect(sfxBus);
    } else {
        entrada.connect(sfxBus);
    }

    const rate = 0.93 + Math.random() * 0.14;                   // variação de tom
    if (buffers[nome]) {
        const s = ctx.createBufferSource();
        s.buffer = buffers[nome];
        s.playbackRate.value = rate;
        s.connect(saida);
        s.start();
        return;
    }
    const fn = EFEITOS[nome];
    if (fn) fn(ctx.currentTime + 0.005, saida, rate);
    else console.warn(`Sons: efeito "${nome}" não existe.`);
}

// ------------------------------- música de fundo -------------------------------
// Gerada por código: pad grave (Lá menor: Am - F - G - Em) + sinos esparsos na escala pentatônica,
// tudo com reverb. Se ARQUIVOS.musica existir, toca o arquivo em loop no lugar.
function iniciarMusica() {
    if (!musicaLigada || musicaTimer || musicaFonte) return;
    if (buffers.musica) {
        musicaFonte = ctx.createBufferSource();
        musicaFonte.buffer = buffers.musica;
        musicaFonte.loop = true;
        musicaFonte.connect(musicaBus);
        musicaFonte.start();
        return;
    }

    const acordes = [
        [110.0, 164.81, 220.0, 261.63],     // Am
        [87.31, 130.81, 174.61, 220.0],     // F
        [98.0, 146.83, 196.0, 246.94],      // G
        [82.41, 123.47, 164.81, 196.0],     // Em
    ];
    const sinos = [440, 523.25, 587.33, 659.25, 783.99, 880, 1046.5];   // Lá menor pentatônica+
    let iAcorde = 0;
    let proxAcorde = ctx.currentTime + 0.1;
    let proxSino = ctx.currentTime + 3;

    const pad = (freqs, t, dur) => {
        for (const f of freqs) {
            for (const det of [0]) {                      // 1 oscilador por nota (antes eram 2)
                const o = ctx.createOscillator();
                o.type = 'sawtooth';
                o.frequency.value = f;
                o.detune.value = det;
                const lp = ctx.createBiquadFilter();
                lp.type = 'lowpass';
                lp.frequency.setValueAtTime(260, t);
                lp.frequency.linearRampToValueAtTime(620, t + dur * 0.5);
                lp.frequency.linearRampToValueAtTime(260, t + dur);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t);
                g.gain.linearRampToValueAtTime(0.05, t + 3);
                g.gain.setValueAtTime(0.05, t + dur - 3.5);
                g.gain.linearRampToValueAtTime(0.0001, t + dur);
                o.connect(lp).connect(g);
                g.connect(musicaBus);
                g.connect(reverbIn);
                o.start(t);
                o.stop(t + dur + 0.1);
            }
        }
    };
    const sino = (t) => {
        const f = sinos[Math.floor(Math.random() * sinos.length)] * (Math.random() < 0.3 ? 0.5 : 1);
        for (const [mult, vol] of [[1, 0.07], [2.01, 0.025]]) {
            const o = ctx.createOscillator();
            o.type = 'sine';
            o.frequency.value = f * mult;
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
            g.gain.exponentialRampToValueAtTime(0.0001, t + 4);
            o.connect(g);
            g.connect(musicaBus);
            g.connect(reverbIn);
            o.start(t);
            o.stop(t + 4.1);
        }
    };

    const tick = () => {
        const agora = ctx.currentTime;
        while (proxAcorde < agora + 2) {                 // agenda com 2 s de folga
            pad(acordes[iAcorde++ % acordes.length].slice(0, 3), proxAcorde, 10);   // 3 notas por acorde
            proxAcorde += 8;                             // acordes se sobrepõem 2 s
        }
        while (proxSino < agora + 2) {
            sino(proxSino);
            proxSino += 2.5 + Math.random() * 4.5;
        }
    };
    tick();
    musicaTimer = setInterval(tick, 500);
}

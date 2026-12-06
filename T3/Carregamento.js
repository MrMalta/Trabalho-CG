import * as THREE from 'three';

/* =====================================================================
 *  TELA DE LOADING
 *  - O HTML/CSS da tela fica no T2.html (aparece antes dos módulos carregarem).
 *  - O progresso é dividido em FASES (setPhase): cada fase ocupa uma faixa da
 *    barra. Dentro de uma fase com arquivos (GLTF, texturas...), a barra anda
 *    de verdade: o DefaultLoadingManager do three conta tudo que for carregado
 *    sem `manager` próprio (GLTFLoader, TextureLoader...).
 *  - Fases pesadas e síncronas (CSG do castelo) não têm progresso interno: a
 *    barra tem uma listra animada para mostrar que está trabalhando.
 *  - No fim aparece o botão "Jogar": o clique também captura o mouse.
 * ===================================================================== */

export class Carregamento {
    constructor() {
        this.root = document.getElementById('loading');
        this.bar = document.getElementById('loading-bar');
        this.pct = document.getElementById('loading-pct');
        this.msg = document.getElementById('loading-msg');
        this.btn = document.getElementById('loading-btn');

        this.value = 0;          // 0..1, nunca diminui
        this.from = 0;
        this.to = 0;

        // arquivos carregados na fase atual movem a barra dentro da faixa dela
        THREE.DefaultLoadingManager.onProgress = (url, loaded, total) => {
            if (total > 0) this.setSub(loaded / total);
        };
    }

    /** Começa uma fase: texto e faixa [from, to] da barra. */
    setPhase(text, from, to) {
        this.from = from;
        this.to = to;
        if (this.msg) this.msg.textContent = text;
        this.set(from);
    }

    /** Progresso (0..1) dentro da fase atual. */
    setSub(f) {
        this.set(this.from + (this.to - this.from) * Math.min(Math.max(f, 0), 1));
    }

    set(v) {
        this.value = Math.max(this.value, Math.min(v, 1));
        const p = Math.round(this.value * 100);
        if (this.bar) this.bar.style.width = `${p}%`;
        if (this.pct) this.pct.textContent = `${p}%`;
    }

    /** Dá um frame ao navegador para repintar a tela antes de um trabalho pesado. */
    static paint() {
        return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    }

    /** Terminou: mostra o botão. `onStart` roda DENTRO do clique (necessário para capturar o mouse). */
    ready(onStart) {
        this.set(1);
        if (this.msg) this.msg.textContent = 'Tudo pronto!';
        this.root.classList.add('done');

        let started = false;
        const start = () => {
            if (started) return;
            started = true;
            window.removeEventListener('keydown', onKey);
            this.root.classList.add('hidden');                // fade-out
            setTimeout(() => { this.root.style.display = 'none'; }, 600);
            onStart();
        };
        const onKey = (e) => { if (e.code === 'Enter' || e.code === 'Space') { e.preventDefault(); start(); } };
        this.btn.addEventListener('click', start);
        window.addEventListener('keydown', onKey);
        this.btn.focus();
    }

    error(err) {
        console.error(err);
        this.root.classList.add('failed');
        if (this.msg) this.msg.textContent = 'Erro ao carregar: ' + (err?.message ?? err) +
            ' (veja o console; confira se os modelos estão em models/...)';
    }
}

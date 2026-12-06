/* =====================================================================
 *  VIDA DO PLAYER (HP) + TELAS DE FIM DE JOGO
 *  - Barra de HP (não é número) no centro da parte de baixo da tela.
 *  - Tomou um projétil: perde 10% do HP; com o escudo erguido, 1%.
 *  - Flash na tela ao ser atingido (vermelho; azul se o escudo absorveu).
 *  - Tecla G (ligada no Main): invencibilidade para debug. A barra mostra
 *    cheia e dourada; apertando G de novo, volta ao HP que tinha antes.
 *  - mostrarFim(): tela de morte / vitória com botão de reiniciar.
 * ===================================================================== */

export class Vida {
    /**
     * @param {Object} o
     * @param {number} o.max        HP máximo
     * @param {Function} o.onDeath  chamado uma vez quando o HP chega a zero
     */
    constructor({ max = 100, onDeath = null } = {}) {
        this.max = max;
        this.hp = max;
        this.invincible = false;
        this.dead = false;
        this.onDeath = onDeath;
        this.createHud();
        this.update();
    }

    /** HP mostrado: no modo G a barra fica cheia, mas o HP real é preservado. */
    get shown() { return this.invincible ? this.max : this.hp; }

    /** Perde `percent`% do HP máximo. `shielded` só muda a cor do flash. */
    hit(percent, shielded = false) {
        if (this.dead || this.invincible) return;
        this.hp = Math.max(0, this.hp - (percent / 100) * this.max);
        this.flash(shielded);
        this.update();
        if (this.hp <= 0) {
            this.dead = true;
            if (this.onDeath) this.onDeath();
        }
    }

    toggleInvincible() {
        if (this.dead) return;
        this.invincible = !this.invincible;
        this.update();
    }

    // ------------------------------- HUD -------------------------------
    createHud() {
        const wrap = document.createElement('div');
        Object.assign(wrap.style, {
            position: 'absolute', bottom: '22px', left: '50%', transform: 'translateX(-50%)',
            zIndex: 10, width: 'min(340px, 60vw)', pointerEvents: 'none',
            font: '700 12px system-ui, sans-serif', letterSpacing: '2px', color: '#fff', textAlign: 'center',
        });
        this.label = document.createElement('div');
        this.label.style.marginBottom = '4px';
        this.label.style.textShadow = '0 1px 3px #000';

        const track = document.createElement('div');
        Object.assign(track.style, {
            height: '18px', borderRadius: '9px', overflow: 'hidden',
            background: 'rgba(0,0,0,0.6)', border: '2px solid rgba(255,255,255,0.7)',
        });
        this.fill = document.createElement('div');
        Object.assign(this.fill.style, { height: '100%', width: '100%', transition: 'width .25s ease, background .25s' });
        track.appendChild(this.fill);
        wrap.append(this.label, track);
        this.track = track;
        document.body.appendChild(wrap);

        // flash de dano (tela inteira)
        this.flashEl = document.createElement('div');
        Object.assign(this.flashEl.style, {
            position: 'fixed', inset: '0', zIndex: 9, pointerEvents: 'none', opacity: '0',
            transition: 'opacity .35s ease-out',
        });
        document.body.appendChild(this.flashEl);
    }

    update() {
        const ratio = this.shown / this.max;
        this.fill.style.width = `${ratio * 100}%`;
        if (this.invincible) {
            this.fill.style.background = 'linear-gradient(#ffe27a, #d9a441)';
            this.track.style.boxShadow = '0 0 12px #ffd24a';
            this.label.textContent = 'VIDA  ·  INVENCÍVEL (G)';
        } else {
            // verde -> amarelo -> vermelho conforme a vida cai
            const hue = Math.round(ratio * 120);
            this.fill.style.background = `linear-gradient(hsl(${hue},85%,55%), hsl(${hue},85%,38%))`;
            this.track.style.boxShadow = 'none';
            this.label.textContent = 'VIDA';
        }
    }

    flash(shielded) {
        const c = shielded ? '60,140,255' : '220,0,0';
        this.flashEl.style.background = `radial-gradient(ellipse at center, rgba(${c},0) 45%, rgba(${c},${shielded ? 0.35 : 0.65}) 100%)`;
        this.flashEl.style.transition = 'none';
        this.flashEl.style.opacity = '1';
        void this.flashEl.offsetWidth;                  // reinicia a transição
        this.flashEl.style.transition = 'opacity .35s ease-out';
        this.flashEl.style.opacity = '0';
    }
}

/**
 * Tela de fim de jogo (morte ou vitória) com botão de reiniciar.
 * Reiniciar = recarregar a página (volta à tela de loading e ao estado inicial).
 */
export function mostrarFim({ titulo, texto, cor = '#c0392b' }) {
    const el = document.createElement('div');
    Object.assign(el.style, {
        position: 'fixed', inset: '0', zIndex: 90, display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', textAlign: 'center',
        background: 'rgba(0,0,0,0.8)', color: '#f2ede0', fontFamily: "Georgia, 'Times New Roman', serif",
        opacity: '0', transition: 'opacity .8s ease',
    });
    el.innerHTML = `
        <h1 style="margin:0 0 10px;font-size:clamp(34px,7vw,72px);letter-spacing:6px;font-weight:normal;color:${cor}">${titulo}</h1>
        <p style="margin:0 0 34px;font:16px system-ui,sans-serif;color:#c9c3b3;max-width:520px">${texto}</p>`;
    const btn = document.createElement('button');
    btn.textContent = 'REINICIAR';
    Object.assign(btn.style, {
        padding: '12px 44px', font: "600 18px Georgia, serif", letterSpacing: '3px',
        color: '#1a1a1a', background: '#d9a441', border: '0', borderRadius: '6px', cursor: 'pointer',
    });
    const restart = () => location.reload();
    btn.addEventListener('click', restart);
    window.addEventListener('keydown', (e) => { if (e.code === 'Enter') restart(); });
    el.appendChild(btn);
    document.body.appendChild(el);
    requestAnimationFrame(() => { el.style.opacity = '1'; });
    btn.focus();
}

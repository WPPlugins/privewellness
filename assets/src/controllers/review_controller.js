import { Controller } from '@hotwired/stimulus';

// Customer-facing review form, shown on the owner's own site. For bookings made
// through the owner's widget the review-request e-mail links here (instead of
// privewellness.nl), so the guest stays on the owner's domain end-to-end — like
// the "Beheer je boeking" view. It loads the review by its one-time token and
// submits the four category ratings, all proxied to the PriveWellness platform.

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MONTHS_NL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

export default class extends Controller {
    static values = { token: String, baseUrl: String, accent: String };

    connect() {
        if (this.hasAccentValue && this.accentValue) {
            this.element.style.setProperty('--pw-accent', this.accentValue);
            this.element.style.setProperty('--pw-accent-soft', `color-mix(in srgb, ${this.accentValue} 10%, #fff)`);
        }
        this.element.innerHTML = '<div class="pw-wiz-loading"><span class="pw-spinner"></span></div>';
        this.load();
    }

    async load() {
        try {
            const res = await fetch(`${this.baseUrlValue}widget/review/${encodeURIComponent(this.tokenValue)}`, {
                headers: { Accept: 'application/json' },
            });
            if (!res.ok) throw new Error('not ok');
            this.review = await res.json();
        } catch (e) {
            this.element.innerHTML = '<div class="pw-wiz-error">We konden deze review niet laden. Mogelijk is de link verlopen.</div>';
            return;
        }
        if (this.review.submitted) { this.renderThanks(true); return; }
        this.render();
    }

    render() {
        const r = this.review;
        const visit = this.fullDate(r.checkIn);
        const max = r.max || 10;
        const scale = (key) => Array.from({ length: max }, (_, i) => i + 1).map((n) =>
            `<label class="pw-rv-num"><input type="radio" name="${esc(key)}" value="${n}"><span>${n}</span></label>`).join('');
        const rows = (r.categories || []).map((c) => `
            <div class="pw-rv-cat">
                <span class="pw-rv-label">${esc(c.label)}</span>
                <div class="pw-rv-scale" role="radiogroup" aria-label="${esc(c.label)}">${scale(c.key)}</div>
            </div>`).join('');

        this.element.innerHTML = `
            <div class="pw-rv-card">
                ${this.header(r)}
                <h1 class="pw-bm-title">Beoordeel je bezoek</h1>
                <p class="pw-rv-sub">${esc(r.companyName || '')}${r.unitName ? ' — ' + esc(r.unitName) : ''}${visit ? ' · ' + esc(visit) : ''}</p>
                <form class="pw-rv-form" data-action="review#submit">
                    <div class="pw-rv-rows">${rows}</div>
                    <label class="pw-rv-row pw-rv-text">
                        <span class="pw-rv-label">Vertel over je ervaring (optioneel)</span>
                        <textarea class="pw-rv-textarea" maxlength="${r.reviewMaxLength || 500}" rows="4"></textarea>
                    </label>
                    <p class="pw-bm-msg" hidden></p>
                    <button type="submit" class="pw-wiz-pay">Verstuur review</button>
                </form>
            </div>`;
    }

    // Logo + featured image header, shared by the form and the thank-you screen.
    header(r) {
        return `${r.logoUrl ? `<div class="pw-bm-logo"><img src="${esc(r.logoUrl)}" alt="${esc(r.companyName || '')}"></div>` : ''}`
            + `${r.imageUrl ? `<div class="pw-bm-hero"><img src="${esc(r.imageUrl)}" alt="${esc(r.unitName || '')}" loading="lazy"></div>` : ''}`;
    }

    async submit(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const btn = form.querySelector('button[type=submit]');
        const body = new URLSearchParams();
        let missing = false;
        (this.review.categories || []).forEach((c) => {
            const checked = form.querySelector(`input[name="${c.key}"]:checked`);
            if (!checked) { missing = true; return; }
            body.set(c.key, checked.value);
        });
        if (missing) { this.message('Geef voor elk onderdeel een cijfer.'); return; }
        const text = form.querySelector('.pw-rv-textarea');
        if (text) body.set('review', text.value);

        btn.disabled = true;
        btn.textContent = 'Bezig…';
        try {
            const res = await fetch(`${this.baseUrlValue}widget/review/${encodeURIComponent(this.tokenValue)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                body: body.toString(),
            });
            const data = await res.json();
            if (res.ok && data.ok) { this.renderThanks(false); return; }
            this.message(data.error === 'already_submitted' ? 'Deze review is al ingediend.' : 'Versturen lukte niet. Probeer het opnieuw.');
        } catch (e) {
            this.message('Er ging iets mis. Probeer het opnieuw.');
        }
        btn.disabled = false;
        btn.textContent = 'Verstuur review';
    }

    renderThanks(already) {
        const r = this.review || {};
        this.element.innerHTML = `
            <div class="pw-rv-card">
                ${this.header(r)}
                <div class="pw-rv-thanks">
                    <h1 class="pw-bm-title">${already ? 'Je hebt deze review al ingediend' : 'Bedankt voor je review!'}</h1>
                    <p>${already ? 'Bedankt voor je feedback.' : 'We hebben je beoordeling ontvangen. Zodra deze is goedgekeurd verschijnt ze op de pagina.'}</p>
                    ${r.unitUrl ? `<a class="pw-wiz-pay pw-rv-link-btn" href="${esc(r.unitUrl)}">${esc(r.unitButtonLabel || 'Bekijk de pagina')}</a>` : ''}
                </div>
            </div>`;
    }

    fullDate(iso) {
        const [y, mo, d] = (iso || '').slice(0, 10).split('-').map(Number);
        if (!y) return '';
        return `${d} ${MONTHS_NL[mo - 1]} ${y}`;
    }

    message(text) {
        const el = this.element.querySelector('.pw-bm-msg');
        if (!el) return;
        el.textContent = text;
        el.hidden = false;
    }
}

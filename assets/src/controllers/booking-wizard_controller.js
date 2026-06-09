import { Controller } from '@hotwired/stimulus';

// Embedded multi-step booking wizard for the [privewellness_unit_calendar] shortcode.
// Steps: date (the calendar) -> time & guests -> your details -> payment
// (incl. giftcard/voucher) -> Stripe -> back on this page -> result.
//
// It drives the same backend the website uses, via the plugin's same-origin
// proxy routes (booking/new, card/redeem, booking/payment-overview), plus the
// JSON widget/timeslots endpoint for slot data. The booking + payment logic
// stays server-side; this only renders the UI and posts the same fields.

const STEPS = [
    { key: 'date', label: 'Datum' },
    { key: 'slot', label: 'Tijd & gasten' },
    { key: 'details', label: 'Gegevens' },
    { key: 'payment', label: 'Betaling' },
];

const MONTHS_NL = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const DAYS_NL = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];

function euro(cents) {
    return '€ ' + (cents / 100).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export default class extends Controller {
    static targets = ['steps', 'summary', 'back', 'date', 'slot', 'details', 'payment', 'result', 'unitName', 'units', 'head'];
    static values = {
        uuid: String,
        baseUrl: String,
        accent: String,
        demoCard: String,     // demo only: example gift card number to show
        demoPincode: String,  // demo only: example gift card pincode to show
    };

    initialize() {
        this.step = 'date';
        this.history = [];
        this._slideDir = 'fwd';   // 'fwd' | 'back' — drives the slide-in direction
        this._stepAnim = false;   // animate the step indicator only on real step changes
        this.state = {
            dateIso: null,          // YYYY-MM-DD (padded)
            dateDisplay: null,      // YYYY-M-D (what the booking endpoints expect)
            ctx: null,              // widget/timeslots payload
            slot: null,             // {id, label, priceCents}
            duration: null,         // chosen duration (minutes) for flexible units
            extraGuests: 0,
            extraChildren: 0,
            customer: { firstName: '', lastName: '', emailAddress: '', phoneNumber: '' },
            reference: null,
        };
    }

    connect() {
        // Accent comes via a data-value (not an inline `--pw-accent` style, which
        // WordPress' wptexturize would mangle into an en-dash + smart quotes).
        if (this.hasAccentValue && this.accentValue) {
            this.element.style.setProperty('--pw-accent', this.accentValue);
        }

        // Listen for the calendar's date pick here rather than via a declarative
        // data-action: the action's `event->controller#method` syntax contains a
        // `>` that WordPress' wptexturize mistakes for the tag end, corrupting the
        // markup. Wiring it in JS keeps that `>` out of the server-rendered HTML.
        this._onDate = (e) => this.onDateSelected(e);
        this.element.addEventListener('unit-calendar:dateSelected', this._onDate);

        // Whether a unit picker is available (no fixed uuid) — drives the
        // "change unit" pencil in the header.
        this._hasPicker = !this.uuidValue;

        // No unit chosen (shortcode without uuid): show the unit picker first.
        // The step bar/summary header is hidden until a unit is picked.
        if (!this.uuidValue) {
            if (this.hasHeadTarget) this.headTarget.hidden = true;
            this.showOnly('units');
            this.renderUnitPicker();
            return;
        }

        // Single unit: show its name in the header.
        this.loadUnitName();

        // Returning from Stripe: the plugin's booking/view route bounced us back
        // here with ?pw_ref & pw_status. Show the result immediately.
        const params = new URLSearchParams(window.location.search);
        const ref = params.get('pw_ref');
        const status = params.get('pw_status');
        if (ref) {
            this.state.reference = ref;
            this.showResult(status || 'pending');
            return;
        }
        this.goStep('date', false);
    }

    async loadUnitName() {
        if (!this.hasUnitNameTarget) return;
        try {
            const units = await (await fetch(`${this.baseUrlValue}widget/units`, { headers: { Accept: 'application/json' } })).json();
            const u = (units || []).find((x) => x.uuid === this.uuidValue);
            if (u) this.setUnitHeader(u.name, u.thumbnail);
        } catch (e) { /* name is non-essential */ }
    }

    // Unit-name header with a small thumbnail (placeholder when no image) and,
    // when a picker is available, a pencil to switch units.
    setUnitHeader(name, thumbnail) {
        if (!this.hasUnitNameTarget) return;
        const thumb = thumbnail
            ? `<span class="pw-wiz-unitname-thumb" style="background-image:url('${esc(thumbnail)}')"></span>`
            : '<span class="pw-wiz-unitname-thumb is-empty"></span>';
        const edit = this._hasPicker
            ? '<button type="button" class="pw-wiz-unitname-edit" data-action="booking-wizard#changeUnit" title="Andere ruimte kiezen" aria-label="Andere ruimte kiezen"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34a.9959.9959 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"></path></svg></button>'
            : '';
        this.unitNameTarget.innerHTML = `${thumb}<span class="pw-wiz-unitname-text">${esc(name || '')}</span>${edit}`;
    }

    // Pencil → back to the unit picker, resetting the in-progress booking.
    changeUnit() {
        this.uuidValue = '';
        this.state.dateIso = null;
        this.state.dateDisplay = null;
        this.state.ctx = null;
        this.state.slot = null;
        this.state.duration = null;
        this.state.extraGuests = 0;
        this.state.extraChildren = 0;
        this.history = [];
        this.step = 'units';
        if (this.hasUnitNameTarget) this.unitNameTarget.innerHTML = '';
        if (this.hasHeadTarget) this.headTarget.hidden = true;
        this._slideDir = 'back';
        this.showOnly('units');
        this.renderUnitPicker();
    }

    async renderUnitPicker() {
        if (!this.hasUnitsTarget) return;
        this.unitsTarget.innerHTML = '<div class="pw-wiz-loading"><span class="pw-spinner"></span></div>';
        let units = [];
        try {
            units = await (await fetch(`${this.baseUrlValue}widget/units`, { headers: { Accept: 'application/json' } })).json();
        } catch (e) { /* handled below */ }
        if (!Array.isArray(units) || units.length === 0) {
            this.unitsTarget.innerHTML = '<p class="pw-wiz-error">Geen ruimtes beschikbaar.</p>';
            return;
        }
        const cards = units.map((u) => {
            const thumb = u.thumbnail
                ? `<span class="pw-wiz-unit-thumb" style="background-image:url('${esc(u.thumbnail)}')"></span>`
                : '<span class="pw-wiz-unit-thumb pw-wiz-unit-thumb-empty"></span>';
            return `<button type="button" class="pw-wiz-unit-card" data-action="booking-wizard#chooseUnit" data-unit-uuid="${esc(u.uuid)}" data-unit-name="${esc(u.name)}" data-unit-thumb="${esc(u.thumbnail || '')}">${thumb}<span class="pw-wiz-unit-name">${esc(u.name)}</span></button>`;
        }).join('');
        this.unitsTarget.innerHTML = `<h3 class="pw-wiz-title">Kies een ruimte</h3><div class="pw-wiz-unit-grid">${cards}</div>`;
    }

    // Bind the chosen unit to the calendar and start the wizard — no reload.
    chooseUnit(event) {
        const { unitUuid, unitName, unitThumb } = event.currentTarget.dataset;
        this.uuidValue = unitUuid;
        this.setUnitHeader(unitName, unitThumb);

        // Point the (already-rendered) calendar at this unit and (re)build it.
        const calEl = this.element.querySelector('[data-controller="unit-calendar"]');
        if (calEl) {
            calEl.setAttribute('data-unit-calendar-unit-uuid-value', unitUuid);
            const cal = this.application.getControllerForElementAndIdentifier(calEl, 'unit-calendar');
            if (cal) cal.initCalendar();
        }

        if (this.hasHeadTarget) this.headTarget.hidden = false;
        this.history = [];
        this.goStep('date', false);
    }

    disconnect() {
        if (this._onDate) this.element.removeEventListener('unit-calendar:dateSelected', this._onDate);
    }

    // --- step navigation / chrome ---------------------------------------

    showOnly(step) {
        // Fixed height during the booking flow so screens don't jump; the unit
        // picker keeps its natural height (it's the entry screen).
        this.element.classList.toggle('is-flow', step !== 'units');

        const dir = this._slideDir === 'back' ? 'is-anim-back' : 'is-anim-fwd';
        ['units', 'date', 'slot', 'details', 'payment', 'result'].forEach((s) => {
            const cap = s.charAt(0).toUpperCase() + s.slice(1);
            if (!this[`has${cap}Target`]) return;
            const el = this[`${s}Target`];
            const active = s === step;
            el.hidden = !active;
            el.classList.remove('is-anim-fwd', 'is-anim-back');
            if (active) {
                void el.offsetWidth; // force reflow so the animation restarts every time
                el.classList.add(dir);
            }
        });
    }

    goStep(step, pushHistory = true) {
        if (pushHistory && this.step && this.step !== step) {
            this.history.push(this.step);
        }
        this.step = step;
        this._slideDir = 'fwd';
        this._stepAnim = true;
        this.showOnly(step);
        this.renderChrome();
    }

    back() {
        const prev = this.history.pop();
        if (prev) {
            this.step = prev;
            this._slideDir = 'back';
            this._stepAnim = true;
            this.showOnly(prev);
            this.renderChrome();
        }
    }

    // Click a completed step in the indicator to jump back to it (e.g. "Datum"
    // returns to the calendar). Forward/unvisited steps are not navigable.
    stepClicked(event) {
        const key = event.currentTarget.dataset.stepKey;
        const targetIdx = STEPS.findIndex((s) => s.key === key);
        const currentIdx = STEPS.findIndex((s) => s.key === this.step);
        if (targetIdx === -1 || currentIdx === -1 || targetIdx >= currentIdx) return;

        this.step = key;
        this.history = STEPS.slice(0, targetIdx).map((s) => s.key);
        this._slideDir = 'back';
        this._stepAnim = true;
        this.showOnly(key);
        this.renderChrome();
    }

    renderChrome() {
        // step indicator — dots interleaved with connectors. On a real step
        // change (this._stepAnim) the newly-active dot pops and the connector
        // that was just crossed fills; other renders (guest +/-) stay static.
        const activeIdx = STEPS.findIndex((s) => s.key === this.step);
        const idx = activeIdx === -1 ? STEPS.length : activeIdx; // result => all done
        const anim = this._stepAnim;
        const parts = [];
        STEPS.forEach((s, i) => {
            const cls = ['pw-wiz-step'];
            if (i < idx) cls.push('is-done');
            if (i === idx) cls.push('is-active');
            // Completed steps are clickable to jump back to (disabled on the result).
            const clickable = i < idx && this.step !== 'result';
            if (clickable) cls.push('is-clickable');
            // Explicit `click->` because a <div> has no Stimulus default event.
            // Safe here: the step bar is rendered client-side, so WordPress'
            // wptexturize never sees this `>`.
            const attrs = clickable ? ` data-action="click->booking-wizard#stepClicked" data-step-key="${s.key}"` : '';
            const pop = anim && i === idx ? ' pw-wiz-step-no--pop' : '';
            parts.push(`<div class="${cls.join(' ')}"${attrs}><span class="pw-wiz-step-no${pop}">${i < idx ? '✓' : i + 1}</span><span class="pw-wiz-step-label">${esc(s.label)}</span></div>`);
            if (i < STEPS.length - 1) {
                const sep = ['pw-wiz-step-sep'];
                if (i < idx) sep.push(anim && i === idx - 1 ? 'is-filling' : 'is-filled');
                parts.push(`<span class="${sep.join(' ')}"></span>`);
            }
        });
        this.stepsTarget.innerHTML = parts.join('');
        this._stepAnim = false;

        // back button: hidden on first step and on the result
        this.backTarget.hidden = this.history.length === 0 || this.step === 'result';

        // running summary
        const bits = [];
        if (this.state.dateIso) bits.push(this.formatDate(this.state.dateIso));
        if (this.state.slot) bits.push(esc(this.state.slot.label));
        const guests = 2 + this.state.extraGuests + this.state.extraChildren;
        if (this.state.slot) bits.push(guests + ' ' + (guests === 1 ? 'gast' : 'gasten'));
        this.summaryTarget.innerHTML = bits.length
            ? `<span class="pw-wiz-sum-text">${bits.join(' · ')}</span>` +
              (this.state.slot ? `<span class="pw-wiz-sum-price">${euro(this.totalCents())}</span>` : '')
            : '';
    }

    formatDate(iso) {
        const d = new Date(`${iso}T00:00:00`);
        return `${DAYS_NL[d.getDay()]} ${d.getDate()} ${MONTHS_NL[d.getMonth()]} ${d.getFullYear()}`;
    }

    totalCents() {
        if (!this.state.slot) return 0;
        const c = this.state.ctx || {};
        return this.state.slot.priceCents
            + this.state.extraGuests * (c.extraGuestPriceCents || 0)
            + this.state.extraChildren * (c.extraGuestChildrenPriceCents || 0);
    }

    // --- step 1: date ----------------------------------------------------

    async onDateSelected(event) {
        this.state.dateIso = event.detail.iso;
        this.state.dateDisplay = event.detail.display;
        this.state.slot = null;
        this.state.duration = null;
        this.state.extraGuests = 0;
        this.state.extraChildren = 0;
        this.slotTarget.innerHTML = '<div class="pw-wiz-loading"><span class="pw-spinner"></span></div>';
        this.goStep('slot');
        try {
            const res = await fetch(`${this.baseUrlValue}widget/timeslots/${this.uuidValue}/${this.state.dateIso}`, { headers: { Accept: 'application/json' } });
            this.state.ctx = await res.json();
        } catch (e) {
            this.slotTarget.innerHTML = '<p class="pw-wiz-error">Kon de tijden niet laden. Probeer het opnieuw.</p>';
            return;
        }
        this.preselectCheapest();
        this.renderSlotSlide();
    }

    // Pre-select the cheapest available option for the chosen date, so the
    // guest sees the best price straight away — a discounted voordeeltijd
    // (check-in time) or the cheapest fixed slot — instead of having to hunt
    // for it. Mirrors the state that pickSlot()/pickDuration() would set.
    preselectCheapest() {
        const ctx = this.state.ctx || {};

        if (ctx.type === 'flexible_timeslots') {
            let best = null;
            (ctx.durations || []).forEach((d) => {
                (d.checkInTimes || []).forEach((t) => {
                    if (best === null || t.priceCents < best.priceCents) {
                        best = {
                            minutes: d.minutes,
                            id: `${d.minutes}-${t.time}`,
                            label: `${t.time} · ${d.label}`,
                            priceCents: t.priceCents,
                        };
                    }
                });
            });
            if (best) {
                this.state.duration = best.minutes;
                this.state.slot = { id: best.id, label: best.label, priceCents: best.priceCents };
            }
            return;
        }

        let best = null;
        (ctx.slots || []).forEach((s) => {
            if (best === null || s.priceCents < best.priceCents) {
                best = { id: String(s.id), label: s.label, priceCents: s.priceCents };
            }
        });
        if (best) {
            this.state.slot = { id: best.id, label: best.label, priceCents: best.priceCents };
        }
    }

    // --- step 2: timeslot + guests --------------------------------------

    renderSlotSlide() {
        const ctx = this.state.ctx || {};
        const isFlexible = ctx.type === 'flexible_timeslots';
        let html = '<h3 class="pw-wiz-title">Kies een tijd</h3>';

        const hasOptions = isFlexible ? (ctx.durations || []).length > 0 : (ctx.slots || []).length > 0;
        if (!hasOptions) {
            html += '<p class="pw-wiz-error">Geen beschikbare tijden op deze dag. Kies een andere datum.</p>';
            this.slotTarget.innerHTML = html;
            return;
        }

        html += isFlexible ? this.renderFlexibleOptions(ctx) : this.renderFixedOptions(ctx);

        // Extra-guest steppers are locked until a timeslot is chosen.
        const maxExtra = ctx.maxExtraGuests || 0;
        const locked = !this.state.slot;
        if (maxExtra > 0) {
            html += this.stepper('Extra volwassenen', 'extraGuests', this.state.extraGuests, maxExtra, locked);
            html += this.stepper('Kinderen', 'extraChildren', this.state.extraChildren, maxExtra, locked);
        }

        html += `<button type="button" class="pw-wiz-next" data-action="booking-wizard#toDetails"${this.state.slot ? '' : ' disabled'}>Volgende</button>`;
        this.slotTarget.innerHTML = html;
    }

    // Fixed units: a flat list of check-in/check-out slots.
    renderFixedOptions(ctx) {
        let html = '<div class="pw-wiz-slots">';
        (ctx.slots || []).forEach((s) => { html += this.slotButton(s); });
        return html + '</div>';
    }

    // Flexible units: pick a duration first, then a check-in time for it.
    // A dropdown (not chips) so it stays compact with many durations.
    renderFlexibleOptions(ctx) {
        const durations = ctx.durations || [];
        const options = durations.map((d) =>
            `<option value="${d.minutes}"${this.state.duration === d.minutes ? ' selected' : ''}>${esc(d.label)}</option>`
        ).join('');
        let html = `<label class="pw-wiz-select">
            <span class="pw-wiz-select-label">Duur</span>
            <select class="pw-wiz-select-input" data-action="change->booking-wizard#pickDuration">
                <option value="" disabled${this.state.duration ? '' : ' selected'}>Kies een duur…</option>
                ${options}
            </select>
        </label>`;

        const chosen = durations.find((d) => d.minutes === this.state.duration);
        if (!chosen) {
            return html + '<p class="pw-wiz-hint">Kies eerst een duur.</p>';
        }
        html += `<h4 class="pw-wiz-subtitle">Kies een check-in tijd (${esc(chosen.label)})</h4><div class="pw-wiz-slots pw-wiz-slots--grid">`;
        (chosen.checkInTimes || []).forEach((t) => {
            html += this.slotButton({
                id: `${chosen.minutes}-${t.time}`,
                label: t.time,
                sublabel: chosen.label,
                priceCents: t.priceCents,
                originalPriceCents: t.originalPriceCents,
            });
        });
        return html + '</div>';
    }

    // One selectable time button (shared by fixed slots and flexible check-in
    // times). Shows the voordeeltijd discount: struck-through original + price.
    slotButton(s) {
        const sel = this.state.slot && this.state.slot.id === String(s.id) ? ' is-selected' : '';
        const priceHtml = s.originalPriceCents
            ? `<span class="pw-wiz-slot-price is-discounted"><span class="pw-wiz-slot-was">${euro(s.originalPriceCents)}</span>${euro(s.priceCents)}</span>`
            : `<span class="pw-wiz-slot-price">${euro(s.priceCents)}</span>`;
        const summaryLabel = s.sublabel ? `${s.label} · ${s.sublabel}` : s.label;
        const timeHtml = s.sublabel
            ? `${esc(s.label)} <span class="pw-wiz-slot-sub">· ${esc(s.sublabel)}</span>`
            : esc(s.label);
        return `<button type="button" class="pw-wiz-slot${sel}" data-action="booking-wizard#pickSlot" data-slot-id="${esc(String(s.id))}" data-slot-label="${esc(summaryLabel)}" data-slot-price="${s.priceCents}">
            <span class="pw-wiz-slot-time">${timeHtml}</span>
            ${priceHtml}
        </button>`;
    }

    pickDuration(event) {
        const minutes = parseInt(event.currentTarget.value, 10);
        this.state.duration = Number.isNaN(minutes) ? null : minutes;
        this.state.slot = null; // switching duration clears the chosen time
        this.renderSlotSlide();
        this.renderChrome();
    }

    stepper(label, key, value, max, locked = false) {
        return `<div class="pw-wiz-stepper${locked ? ' is-locked' : ''}">
            <span class="pw-wiz-stepper-label">${esc(label)}</span>
            <span class="pw-wiz-stepper-ctrl">
                <button type="button" data-action="booking-wizard#guestMinus" data-key="${key}" ${locked || value <= 0 ? 'disabled' : ''}>−</button>
                <span class="pw-wiz-stepper-val" data-guest-val="${key}">${value}</span>
                <button type="button" data-action="booking-wizard#guestPlus" data-key="${key}" data-max="${max}" ${locked || value >= max ? 'disabled' : ''}>+</button>
            </span>
        </div>`;
    }

    pickSlot(event) {
        const el = event.currentTarget;
        this.state.slot = {
            id: el.dataset.slotId,
            label: el.dataset.slotLabel,
            priceCents: parseInt(el.dataset.slotPrice, 10),
        };
        this.renderSlotSlide();
        this.renderChrome();
    }

    guestPlus(event) {
        const key = event.currentTarget.dataset.key;
        const max = parseInt(event.currentTarget.dataset.max, 10);
        if (this.state[key] < max) this.state[key]++;
        this.renderSlotSlide();
        this.renderChrome();
    }

    guestMinus(event) {
        const key = event.currentTarget.dataset.key;
        if (this.state[key] > 0) this.state[key]--;
        this.renderSlotSlide();
        this.renderChrome();
    }

    // --- step 3: customer details ---------------------------------------

    toDetails() {
        if (!this.state.slot) return;
        this.renderDetailsSlide();
        this.goStep('details');
    }

    renderDetailsSlide() {
        const c = this.state.customer;
        this.detailsTarget.innerHTML = `
            <h3 class="pw-wiz-title">Je gegevens</h3>
            <div class="pw-wiz-fields">
                <label>Voornaam<input type="text" data-field="firstName" value="${esc(c.firstName)}" minlength="2" required></label>
                <label>Achternaam<input type="text" data-field="lastName" value="${esc(c.lastName)}" minlength="2" required></label>
                <label>E-mailadres<input type="email" data-field="emailAddress" value="${esc(c.emailAddress)}" required></label>
                <label>Telefoonnummer<input type="text" data-field="phoneNumber" value="${esc(c.phoneNumber)}" required></label>
            </div>
            <p class="pw-wiz-error" data-booking-wizard-target-error hidden></p>
            <button type="button" class="pw-wiz-next" data-action="booking-wizard#createBooking">Naar betaling</button>`;
        this.detailsTarget.querySelectorAll('input[data-field]').forEach((inp) => {
            inp.addEventListener('input', () => { this.state.customer[inp.dataset.field] = inp.value; });
        });
    }

    async createBooking(event) {
        const c = this.state.customer;
        const errEl = this.detailsTarget.querySelector('.pw-wiz-error');
        if (c.firstName.trim().length < 2 || c.lastName.trim().length < 2 || !c.emailAddress.includes('@') || c.phoneNumber.trim().length < 4) {
            errEl.textContent = 'Vul je naam, e-mailadres en telefoonnummer in.';
            errEl.hidden = false;
            return;
        }
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Bezig…';

        const body = new URLSearchParams();
        body.set('create_booking_form[timeSlot]', this.state.slot.id);
        body.set('create_booking_form[extraGuests]', this.state.extraGuests);
        if ((this.state.ctx.maxExtraGuests || 0) > 0) body.set('create_booking_form[extraGuestsChildren]', this.state.extraChildren);
        body.set('create_booking_form[firstName]', c.firstName);
        body.set('create_booking_form[lastName]', c.lastName);
        body.set('create_booking_form[emailAddress]', c.emailAddress);
        body.set('create_booking_form[phoneNumber]', c.phoneNumber);

        let data = {};
        try {
            const res = await fetch(`${this.baseUrlValue}booking/new/${this.uuidValue}/${this.state.dateDisplay}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                body: body.toString(),
            });
            data = await res.json();
        } catch (e) {
            errEl.textContent = 'Er ging iets mis. Probeer het opnieuw.';
            errEl.hidden = false;
            btn.disabled = false; btn.textContent = 'Naar betaling';
            return;
        }

        if (!data.reference) {
            // Validation error from the server — surface it.
            const errors = Array.isArray(data.errors) ? data.errors.join(' ') : '';
            errEl.textContent = errors || 'Controleer je gegevens en probeer opnieuw.';
            errEl.hidden = false;
            btn.disabled = false; btn.textContent = 'Naar betaling';
            return;
        }
        this.state.reference = data.reference;
        this.renderPaymentSlide();
        this.goStep('payment');
    }

    // --- step 4: payment + giftcard/voucher -----------------------------

    renderPaymentSlide() {
        // Demo only: show (and pre-fill) an example gift card so it can be tried.
        const isDemo = this.hasDemoCardValue && !!this.demoCardValue;
        const demoHint = isDemo
            ? `<p class="pw-wiz-card-demo">Voorbeeldbon (demo): <strong>${esc(this.demoCardValue)}</strong> &middot; pincode <strong>${esc(this.demoPincodeValue)}</strong></p>`
            : '';
        const numVal = isDemo ? ` value="${esc(this.demoCardValue)}"` : '';
        const pinVal = isDemo ? ` value="${esc(this.demoPincodeValue)}"` : '';

        this.paymentTarget.innerHTML = `
            <h3 class="pw-wiz-title">Betaling</h3>
            <div class="pw-wiz-total-row"><span>Totaal</span><strong>${euro(this.totalCents())}</strong></div>

            <details class="pw-wiz-card">
                <summary>Cadeaubon inwisselen</summary>
                <div class="pw-wiz-card-body">
                    ${demoHint}
                    <input type="text" data-card="number" placeholder="XXXX-XXXX-XXXX-XXXX" maxlength="19" autocomplete="off"${numVal}>
                    <input type="text" data-card="pincode" placeholder="bijv. G9820" maxlength="5" autocomplete="off"${pinVal}>
                    <button type="button" data-action="booking-wizard#applyCard">Inwisselen</button>
                    <p class="pw-wiz-card-msg" data-card="msg"></p>
                </div>
            </details>

            <button type="button" class="pw-wiz-pay" data-action="booking-wizard#pay">
                Betalen met iDEAL
            </button>`;
    }

    async applyCard() {
        const number = this.paymentTarget.querySelector('[data-card="number"]').value.trim();
        const pincode = this.paymentTarget.querySelector('[data-card="pincode"]').value.trim();
        const msg = this.paymentTarget.querySelector('[data-card="msg"]');
        if (!number) { msg.textContent = 'Vul een bonnummer in.'; return; }
        msg.textContent = 'Controleren…';

        const body = new URLSearchParams();
        body.set('redeem_card_form[cardNumber]', number);
        body.set('redeem_card_form[pincode]', pincode);
        try {
            const res = await fetch(`${this.baseUrlValue}card/redeem/${this.state.reference}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                body: body.toString(),
            });
            const data = await res.json();
            if (data.applied) {
                msg.textContent = 'Bon toegepast.';
                this.cardApplied = { number, pincode };
            } else {
                msg.textContent = 'Bon ongeldig of onjuiste pincode.';
            }
        } catch (e) {
            msg.textContent = 'Kon de bon niet controleren.';
        }
    }

    async pay(event) {
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Bezig…';

        // Leave a breadcrumb so the plugin's booking/view route can send the
        // browser back to THIS page after Stripe (see Proxy::booking_view()).
        document.cookie = `pw_return_url=${encodeURIComponent(window.location.href.split('#')[0])}; path=/; max-age=3600; samesite=lax`;

        const body = new URLSearchParams();
        body.set('create_payment_booking[paymentAmountType]', 'full');
        body.set('create_payment_booking[paymentMethod]', 'ideal');
        body.set('create_payment_booking[pay]', '');
        if (this.cardApplied) {
            body.set('create_payment_booking[cardNumber]', this.cardApplied.number);
            body.set('create_payment_booking[pincode]', this.cardApplied.pincode);
        }

        let data = {};
        try {
            const res = await fetch(`${this.baseUrlValue}booking/payment-overview/${this.state.reference}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                body: body.toString(),
            });
            data = await res.json();
        } catch (e) {
            btn.disabled = false; btn.textContent = 'Betalen met iDEAL';
            return;
        }
        if (data.redirectUrl) {
            window.location.href = data.redirectUrl;
        } else if (data.paid) {
            // A card (or the demo) covered the full amount — already paid.
            this.showResult('success');
        } else {
            // Server-side error starting the payment.
            btn.disabled = false; btn.textContent = 'Betalen met iDEAL';
        }
    }

    // --- result ----------------------------------------------------------

    showResult(status) {
        const ok = status === 'success';
        const pending = status === 'pending';

        // Booking summary (date / time / guests / total) — shown when we still
        // have the chosen booking in state (i.e. not after a page reload).
        let details = '';
        if (ok && this.state.slot) {
            const guests = 2 + this.state.extraGuests + this.state.extraChildren;
            const rows = [];
            if (this.hasUnitNameTarget && this.unitNameTarget.textContent.trim()) {
                rows.push(['Ruimte', this.unitNameTarget.textContent.trim()]);
            }
            if (this.state.dateIso) rows.push(['Datum', this.formatDate(this.state.dateIso)]);
            rows.push(['Tijd', this.state.slot.label]);
            rows.push(['Gasten', String(guests)]);
            rows.push(['Totaal', euro(this.totalCents())]);
            details = '<div class="pw-wiz-result-details">' + rows.map(
                ([k, v]) => `<div><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`
            ).join('') + '</div>';
        }

        this.resultTarget.innerHTML = `
            <div class="pw-wiz-result pw-wiz-result-${ok ? 'ok' : pending ? 'pending' : 'fail'}">
                <div class="pw-wiz-result-icon">${ok ? '✓' : pending ? '…' : '✕'}</div>
                <h3>${ok ? 'Bedankt voor je boeking!' : pending ? 'Betaling in behandeling' : 'Betaling niet gelukt'}</h3>
                <p>${ok
                    ? 'Je boeking is bevestigd. Je ontvangt een bevestiging per e-mail.'
                    : pending
                        ? 'Je betaling wordt verwerkt. Je ontvangt een bevestiging zodra deze rond is.'
                        : 'Er is geen betaling ontvangen. Je kunt het opnieuw proberen.'}</p>
                ${details}
                ${this.state.reference ? `<p class="pw-wiz-result-ref">Boekingsreferentie: <strong>${esc(this.state.reference)}</strong></p>` : ''}
            </div>`;
        this.goStep('result', false);
    }
}

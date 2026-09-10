import { Controller } from '@hotwired/stimulus';

// Embedded multi-step booking wizard for the [privewellness_unit_calendar] shortcode.
// Steps: date (the calendar) -> time & guests -> your details -> payment
// (incl. giftcard/voucher) -> Stripe -> back on this page -> result.
//
// It drives the same backend the website uses, via the plugin's same-origin
// proxy routes (booking/new, card/redeem, booking/payment-overview), plus the
// JSON widget/timeslots endpoint for slot data. The booking + payment logic
// stays server-side; this only renders the UI and posts the same fields.

// The "Arrangement & extra's" step (key 'options') is inserted only when the unit
// has arrangementen/extra's enabled — see steps().
const STEP_DATE = { key: 'date', label: 'Datum' };
const STEP_SLOT = { key: 'slot', label: 'Tijd & gasten' };
const STEP_OPTIONS = { key: 'options', label: 'Arrangement' };
const STEP_DETAILS = { key: 'details', label: 'Gegevens' };
const STEP_PAYMENT = { key: 'payment', label: 'Betaling' };
// Mobile only: guests get their own collapsible step (matches the native app).
const STEP_GASTEN = { key: 'gasten', label: 'Gasten' };

// Below this host width the wizard switches to the single-column mobile layout
// (date collapses to a summary; the rest stack as a form with dropdowns).
const MOBILE_MAX = 760;

const MONTHS_NL = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const DAYS_NL = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];

function euro(cents) {
    return '€ ' + (cents / 100).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export default class extends Controller {
    static targets = ['steps', 'summary', 'back', 'date', 'slot', 'options', 'details', 'payment', 'result', 'unitName', 'units', 'head'];
    static values = {
        uuid: String,
        baseUrl: String,
        accent: String,
        demoCard: String,     // demo only: example gift card number to show
        demoPincode: String,  // demo only: example gift card pincode to show
        // When set, the wizard creates the booking and redirects to
        // `${redirectBase}${reference}` (our own payment page) instead of showing
        // the inline payment step. Used by the first-party unit-page widget.
        redirectBase: String,
        // When the unit is known up-front to offer arrangementen/extra's, show the
        // Arrangement step from the start so it doesn't pop into the indicator once
        // the date's data loads.
        optionsHint: Boolean,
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
            arrangementId: null,    // chosen arrangement (default = cheapest)
            extras: {},             // { extraId: quantity }
            customer: { firstName: '', lastName: '', emailAddress: '', phoneNumber: '' },
            reference: null,
            paymentMethods: null,   // [{id,label,iconUrl,transactionCostCents}] from the platform
            paymentMethod: null,    // selected method id (defaults to the first)
        };
    }

    connect() {
        // Accent comes via a data-value (not an inline `--pw-accent` style, which
        // WordPress' wptexturize would mangle into an en-dash + smart quotes).
        if (this.hasAccentValue && this.accentValue) {
            this.element.style.setProperty('--pw-accent', this.accentValue);
        }

        // A shared "Volgende" button pinned in the nav next to Terug (so it's
        // sticky at the bottom of the card). Its label/action/disabled are set per
        // step in renderChrome(); the slides no longer render their own next button.
        if (this.hasBackTarget) {
            this._nextBtn = document.createElement('button');
            this._nextBtn.type = 'button';
            this._nextBtn.className = 'pw-wiz-nav-next';
            this._nextBtn.hidden = true;
            this._nextBtn.addEventListener('click', () => this.navNext());
            this.backTarget.parentElement.appendChild(this._nextBtn);
        }

        // Listen for the calendar's date pick here rather than via a declarative
        // data-action: the action's `event->controller#method` syntax contains a
        // `>` that WordPress' wptexturize mistakes for the tag end, corrupting the
        // markup. Wiring it in JS keeps that `>` out of the server-rendered HTML.
        this._onDate = (e) => this.onDateSelected(e);
        this.element.addEventListener('unit-calendar:dateSelected', this._onDate);

        // Mobile single-column layout: a dedicated container for the stacked form
        // (date summary + dropdowns + Gasten + options + contact) plus a sticky
        // total/pay bar. Both are hidden on desktop (CSS) and only populated when
        // the host is narrow — see renderMobile(). The date calendar stays in its
        // own slide so the unit-calendar controller is never torn down.
        if (this.hasDateTarget) {
            const slides = this.dateTarget.closest('.pw-wiz-slides');
            this._mobileEl = document.createElement('div');
            this._mobileEl.className = 'pw-wiz-mobile';
            this._mobileEl.hidden = true;
            if (slides && slides.parentElement) slides.parentElement.insertBefore(this._mobileEl, slides.nextSibling);

            this._mobileBar = document.createElement('div');
            this._mobileBar.className = 'pw-wiz-mobar';
            this._mobileBar.hidden = true;
            this.element.appendChild(this._mobileBar);

            // Mobile modal header. On mobile the whole widget expands to a
            // full-screen overlay once the customer picks a date (see
            // _applyModalState), so the booking form is roomy and independent of
            // the owner's page layout. This sticky header carries the unit name
            // and a ✕ that returns to the inline calendar. Hidden on desktop.
            this._modalHead = document.createElement('div');
            this._modalHead.className = 'pw-wiz-modal-head';
            this._modalHead.hidden = true;
            this._modalTitle = document.createElement('span');
            this._modalTitle.className = 'pw-wiz-modal-title';
            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'pw-wiz-modal-close';
            closeBtn.setAttribute('aria-label', 'Sluiten');
            closeBtn.textContent = '✕';
            closeBtn.addEventListener('click', () => this.closeModal());
            this._modalHead.appendChild(this._modalTitle);
            this._modalHead.appendChild(closeBtn);
            this.element.insertBefore(this._modalHead, this.element.firstChild);

            // Re-render on a breakpoint cross (offcanvas opens, window resizes).
            this._lastMobile = this._mobile();
            this._ro = new ResizeObserver(() => {
                const m = this._mobile();
                if (m !== this._lastMobile) { this._lastMobile = m; this._repaint(); }
            });
            this._ro.observe(this._host());
        }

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
            this.state.voucherRestored = parseInt(params.get('pw_voucher_restored') || '0', 10) || 0;
            this.state.giftCardRestored = parseInt(params.get('pw_giftcard_restored') || '0', 10) || 0;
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
            if (u) {
                this.setUnitHeader(u.name, u.thumbnail);
                // Knowing up-front whether this unit offers arrangementen/extra's
                // lets the step rail include "Arrangement" from the start.
                this._unitHasOptions = !!u.hasOptions;
                this.renderChrome();
            }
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
        this._unitHasOptions = false;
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
            return `<button type="button" class="pw-wiz-unit-card" data-action="booking-wizard#chooseUnit" data-unit-uuid="${esc(u.uuid)}" data-unit-name="${esc(u.name)}" data-unit-thumb="${esc(u.thumbnail || '')}" data-unit-has-options="${u.hasOptions ? '1' : ''}">${thumb}<span class="pw-wiz-unit-name">${esc(u.name)}</span></button>`;
        }).join('');
        this.unitsTarget.innerHTML = `<h3 class="pw-wiz-title">Kies een ruimte</h3><div class="pw-wiz-unit-grid">${cards}</div>`;
    }

    // Bind the chosen unit to the calendar and start the wizard — no reload.
    chooseUnit(event) {
        const { unitUuid, unitName, unitThumb, unitHasOptions } = event.currentTarget.dataset;
        this.uuidValue = unitUuid;
        this._unitHasOptions = unitHasOptions === '1';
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
        if (this._ddOutside) document.removeEventListener('click', this._ddOutside);
        if (this._ro) this._ro.disconnect();
    }

    // True once a date is chosen on mobile and we're in the stacked-form phase
    // (i.e. not editing the date, not on the unit picker / payment / result).
    _mobileForm() {
        return this._mobile()
            && !!this.state.dateIso
            && !this._mobileEditDate
            && ['slot', 'gasten', 'options', 'details'].includes(this.step);
    }

    // Re-render after a layout (breakpoint) switch: rebuild whichever view the
    // new layout needs for the current step.
    _repaint() {
        this.element.classList.toggle('pw-is-mobile', this._mobile());
        this.showOnly(this.step);
        this.renderChrome();
        if (this.step === 'slot' || this.step === 'gasten' || this.step === 'options') this.renderSlotSlide();
        if (this.step === 'details') this.renderDetailsSlide();
    }

    // --- step navigation / chrome ---------------------------------------

    // The active step list — the Arrangement step only exists when the unit's
    // company has arrangementen/extra's and at least one is offered.
    steps() {
        const list = [STEP_DATE, STEP_SLOT];
        if (this._hasOptions()) list.push(STEP_OPTIONS);
        list.push(STEP_DETAILS);
        // Redirect mode hands off to our own payment page, so there's no inline
        // Betaling step.
        if (!this._redirectMode()) list.push(STEP_PAYMENT);
        return list;
    }

    _redirectMode() {
        return this.hasRedirectBaseValue && !!this.redirectBaseValue;
    }

    _hasOptions() {
        if (this.hasOptionsHintValue && this.optionsHintValue) return true;
        // Known up-front from widget/units (hasOptions), so the Arrangement step
        // shows from step 1 instead of popping in once a date's data loads.
        if (this._unitHasOptions) return true;
        const c = this.state.ctx || {};
        return !!c.enabled && (((c.arrangements || []).length > 0) || ((c.extras || []).length > 0));
    }

    _host() {
        const root = this.element.getRootNode();
        return (root && root.host) || this.element;
    }

    // Narrow host (the mobile sheet) → single-column accordion layout. A hidden
    // host (offsetWidth 0, e.g. the offcanvas before it opens) counts as mobile.
    _mobile() {
        const w = this._host().offsetWidth;
        return w === 0 ? true : w < MOBILE_MAX;
    }

    // Mobile only: once the customer leaves the inline calendar (picks a date),
    // the widget becomes a full-screen overlay so the booking flow is roomy and
    // independent of the owner's page. Changing the date shows the calendar inside
    // the overlay; the ✕ returns to the inline calendar. Desktop never opens it.
    _modalOpen() {
        if (!this._mobile()) return false;
        // Only a genuinely small *viewport* gets the full-screen overlay — a
        // narrow embed on a real desktop stays inline (single-column), unchanged.
        if (typeof window !== 'undefined' && window.innerWidth > MOBILE_MAX) return false;
        if (this.step === 'units') return false;
        // step==='date' only happens at the start or after a close (a real pick
        // immediately advances to 'slot'); editing the date keeps a flow step +
        // _mobileEditDate, so the calendar still shows inside the open overlay.
        if (this.step === 'date' && !this._mobileEditDate) return false;
        return true;
    }

    _applyModalState() {
        const open = this._modalOpen();
        this.element.classList.toggle('pw-wiz--modal', open);

        // Elevate the shadow HOST to a fixed full-screen backdrop, and let the
        // widget itself (.pw-wiz) be a NORMAL, non-fixed scroller inside it. iOS
        // resets a position:fixed *scroll container* to the top when an input is
        // focused ("tap name → jumps up"); a normal scroller doesn't, and the
        // fixed host still covers the page + locks background scroll.
        const root = this.element.getRootNode();
        const host = root && root.host ? root.host : null;
        if (host) {
            if (open && !this._hostElevated) {
                this._hostElevated = true;
                this._prevHostStyle = host.getAttribute('style');
                Object.assign(host.style, {
                    position: 'fixed', top: '0', left: '0', right: '0', bottom: '0',
                    zIndex: '2147483000', background: '#fff', overflow: 'hidden',
                    margin: '0', maxWidth: 'none', width: 'auto',
                });
            } else if (!open && this._hostElevated) {
                this._hostElevated = false;
                if (this._prevHostStyle == null) host.removeAttribute('style');
                else host.setAttribute('style', this._prevHostStyle);
            }
        }

        if (this._modalHead) {
            this._modalHead.hidden = !open;
            if (open && this._modalTitle) {
                this._modalTitle.textContent = this.hasUnitNameTarget ? this.unitNameTarget.textContent.trim() : '';
            }
        }
    }

    closeModal() {
        this._mobileEditDate = false;
        this.step = 'date';
        this.history = [];
        // Return to the inline calendar, not the half-filled form: the mobile
        // layout keys the shown slide off state.dateIso, so clear the selection.
        this.state.dateIso = null;
        this.state.slot = null;
        this.showOnly('date');
        this.renderChrome();
    }

    showOnly(step) {
        // Fixed height during the booking flow so screens don't jump; the unit
        // picker keeps its natural height (it's the entry screen).
        this.element.classList.toggle('is-flow', step !== 'units');
        this.element.classList.toggle('pw-is-mobile', this._mobile());
        this._applyModalState();

        if (this._mobile()) { this.showOnlyMobile(step); return; }

        const dir = this._slideDir === 'back' ? 'is-anim-back' : 'is-anim-fwd';
        ['units', 'date', 'slot', 'options', 'details', 'payment', 'result'].forEach((s) => {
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

    // === Mobile single-column layout ===================================
    // Date collapses to a summary; the rest stack as a form with dropdowns and a
    // sticky total/pay bar. Reuses the same state as the desktop rail.

    showOnlyMobile(step) {
        // A full slide shows only for: unit picker, payment, result, or the date
        // calendar while picking/editing the date. Otherwise the stacked form.
        let slide = null;
        if (step === 'units') slide = 'units';
        else if (step === 'payment') slide = 'payment';
        else if (step === 'result') slide = 'result';
        else if (!this.state.dateIso || this._mobileEditDate) slide = 'date';

        ['units', 'date', 'slot', 'options', 'details', 'payment', 'result'].forEach((s) => {
            const cap = s.charAt(0).toUpperCase() + s.slice(1);
            if (this[`has${cap}Target`]) this[`${s}Target`].hidden = s !== slide;
        });

        const form = slide === null;
        if (this._mobileEl) this._mobileEl.hidden = !form;
        if (this._mobileBar) this._mobileBar.hidden = !form;
        if (form) this.renderMobile();
    }

    renderMobile() {
        if (!this._mobileEl || !this._mobile() || this._mobileEl.hidden) return;
        this._mobileEl.innerHTML = this.mobileFormHtml();
        // Contact inputs update state without a re-render (no data-action: the `->`
        // gets mangled by WordPress' wptexturize).
        this._mobileEl.querySelectorAll('input[data-field]').forEach((inp) => {
            inp.addEventListener('input', () => {
                this.state.customer[inp.dataset.field] = inp.value;
                // Re-evaluate the pay button's enabled state as fields fill in.
                // Only the bar is re-rendered, so the input keeps focus.
                this.renderMobileBar();
            });
        });
        this.renderMobileBar();
    }

    mobileFormHtml() {
        const s = this.state;
        const pencil = '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34a.9959.9959 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"></path></svg>';
        let n = 1; // ① Datum (rendered as a done summary below)
        const head = (title) => `<div class="pw-wiz-mhead"><span class="pw-wiz-mno">${++n}</span><span class="pw-wiz-mtitle">${esc(title)}</span></div>`;

        // ① Datum — collapsed summary + pencil
        let html = `<div class="pw-wiz-mstep pw-wiz-mstep-done">
            <div class="pw-wiz-mhead"><span class="pw-wiz-mno pw-wiz-mno-done">&#10003;</span><span class="pw-wiz-mtitle">Datum</span></div>
            <div class="pw-wiz-msummary"><span>${esc(this.formatDate(s.dateIso))}</span>
            <button type="button" class="pw-wiz-medit" data-action="booking-wizard#editDate" aria-label="Wijzig datum">${pencil}</button></div>
        </div>`;

        // ② Tijdslot
        html += `<div class="pw-wiz-mstep">${head('Kies een tijdslot')}${this._mobileSlotSection()}</div>`;

        // ③ Gasten
        const guests = this._mobileGuestsSection();
        if (guests) html += `<div class="pw-wiz-mstep">${head('Gasten')}${guests}</div>`;

        // ④ Arrangement & extra's
        if (this._hasOptions()) {
            html += `<div class="pw-wiz-mstep">${head("Arrangement & extra's")}${this.optionsInnerHtml()}</div>`;
        }

        // ⑤ Contactgegevens
        const c = s.customer;
        html += `<div class="pw-wiz-mstep">${head('Contactgegevens')}
            <div class="pw-wiz-fields">
                <label>Voornaam<input type="text" data-field="firstName" value="${esc(c.firstName)}" minlength="2" required></label>
                <label>Achternaam<input type="text" data-field="lastName" value="${esc(c.lastName)}" minlength="2" required></label>
                <label>E-mailadres<input type="email" data-field="emailAddress" value="${esc(c.emailAddress)}" required></label>
                <label>Telefoonnummer<input type="text" data-field="phoneNumber" value="${esc(c.phoneNumber)}" required></label>
            </div>
            <p class="pw-wiz-error" hidden></p>
        </div>`;

        return html;
    }

    // Price tag for a dropdown option/value, showing the voordeel discount
    // (struck-through original + green) when there is one.
    _priceTag(cents, orig) {
        return orig
            ? `<span class="pw-wiz-slot-price is-discounted"><span class="pw-wiz-slot-was">${euro(orig)}</span>${euro(cents)}</span>`
            : `<span class="pw-wiz-slot-price">${euro(cents)}</span>`;
    }

    // Selected-slot text for a dropdown toggle: time + (discounted) price.
    _slotToggleText(slot) {
        return `${esc(slot.label)} ${this._priceTag(slot.priceCents, slot.originalPriceCents)}`;
    }

    _mobileSlotSection() {
        const ctx = this.state.ctx || {};
        const opt = (action, time, cents, orig, attrs) =>
            `<button type="button" class="pw-wiz-dd-opt${attrs.sel || ''}" data-action="booking-wizard#${action}"${attrs.data}><span class="pw-wiz-dd-opt-label">${time}</span>${this._priceTag(cents, orig)}</button>`;

        if (ctx.type === 'flexible_timeslots') {
            let html = '';
            // Voordeeltijden (discounted fixed windows): a dropdown above the
            // duration. Picking one clears the duration and vice versa.
            const voordeel = ctx.slots || [];
            const voordeelActive = this.state.slot && !this.state.slot.flexSlotId;
            if (voordeel.length) {
                const opts = voordeel.map((sl) => {
                    const sel = voordeelActive && this.state.slot.id === String(sl.id) ? ' is-active' : '';
                    const sub = sl.sublabel ? ` <span class="pw-wiz-dd-opt-sub">· ${esc(sl.sublabel)}</span>` : '';
                    return opt('mobilePickSlot', `${esc(sl.label)}${sub}`, sl.priceCents, sl.originalPriceCents, { sel, data: ` data-slot-id="${esc(String(sl.id))}" data-slot-price="${sl.priceCents}" data-orig="${sl.originalPriceCents || ''}" data-label="${esc(sl.label)}"` });
                }).join('');
                html += this.mobileDd('voordeel', 'Voordeeltijd', voordeelActive ? this._slotToggleText(this.state.slot) : 'Geen voordeeltijd', opts);
                html += '<div class="pw-wiz-mor">of kies een duur</div>';
            }
            const durations = ctx.durations || [];
            const chosenDur = durations.find((d) => d.minutes === this.state.duration);
            // "From" price for a duration = its cheapest check-in (discount-aware).
            const durPrice = (d) => {
                let min = null, minOrig = null;
                (d.checkInTimes || []).forEach((t) => { if (min === null || t.priceCents < min) { min = t.priceCents; minOrig = t.originalPriceCents; } });
                return min === null ? '' : this._priceTag(min, minOrig);
            };
            const durOpts = durations.map((d) =>
                `<button type="button" class="pw-wiz-dd-opt${this.state.duration === d.minutes ? ' is-active' : ''}" data-action="booking-wizard#mobilePickDuration" data-minutes="${d.minutes}"><span class="pw-wiz-dd-opt-label">${esc(d.label)}</span>${durPrice(d)}</button>`).join('');
            html += this.mobileDd('dur', 'Duur', chosenDur ? `${esc(chosenDur.label)} ${durPrice(chosenDur)}` : 'Kies een duur…', durOpts);
            if (chosenDur) {
                const checkinActive = this.state.slot && this.state.slot.flexSlotId;
                const tOpts = (chosenDur.checkInTimes || []).map((t) => {
                    const id = `${chosenDur.minutes}-${t.time}`;
                    const sel = checkinActive && this.state.slot.id === id ? ' is-active' : '';
                    return opt('mobilePickCheckin', esc(t.time), t.priceCents, t.originalPriceCents, { sel, data: ` data-slot-id="${id}" data-flex-slot-id="${t.slotId}" data-check-in-time="${esc(t.time)}" data-slot-price="${t.priceCents}" data-orig="${t.originalPriceCents || ''}" data-label="${esc(t.time + ' · ' + chosenDur.label)}"` });
                }).join('');
                html += this.mobileDd('checkin', 'Inchecktijd', checkinActive ? this._slotToggleText(this.state.slot) : 'Kies een tijd…', tOpts);
            }
            return html;
        }
        const slots = ctx.slots || [];
        const durations = this._slotDurations(slots);
        const active = this._validDurationFilter(durations);
        const shown = active ? slots.filter((s) => s.durationMinutes === active) : slots;
        const opts = shown.map((sl) => {
            const sel = this.state.slot && this.state.slot.id === String(sl.id) ? ' is-active' : '';
            const dur = sl.durationMinutes ? this._durHuman(sl.durationMinutes) : '';
            const time = dur ? `${esc(sl.label)} <span class="pw-wiz-dd-opt-sub">· ${esc(dur)}</span>` : esc(sl.label);
            const dataLabel = esc(sl.label + (dur ? ' · ' + dur : ''));
            return opt('mobilePickSlot', time, sl.priceCents, sl.originalPriceCents, { sel, data: ` data-slot-id="${esc(String(sl.id))}" data-slot-price="${sl.priceCents}" data-orig="${sl.originalPriceCents || ''}" data-label="${dataLabel}"` });
        }).join('');
        let html = '';
        if (durations.length > 1) {
            html += this._durationFilterHtml(durations, active, 'mobilePickDurationFilter');
        }
        html += this.mobileDd('slot', 'Tijdslot', this.state.slot ? this._slotToggleText(this.state.slot) : 'Kies een tijd…', opts);
        return html;
    }

    _mobileGuestsSection() {
        const ctx = this.state.ctx || {};
        const maxExtra = ctx.maxExtraGuests || 0;
        if (maxExtra <= 0) return '';
        const locked = !this.state.slot;
        const adultPrice = ctx.extraGuestPriceCents || 0;
        const childPrice = ctx.extraGuestChildrenPriceCents || 0;
        // Cumulative surcharge for n extra guests, shown as "+ € x".
        const sur = (cents) => cents > 0 ? ` <span class="pw-wiz-slot-price">+ ${euro(cents)}</span>` : '';
        const adults = [];
        const kids = [];
        for (let i = 0; i <= maxExtra; i++) {
            adults.push(`<button type="button" class="pw-wiz-dd-opt${this.state.extraGuests === i ? ' is-active' : ''}" data-action="booking-wizard#mobilePickGuest" data-guest="adult" data-val="${i}"><span class="pw-wiz-dd-opt-label">${2 + i} volwassenen</span>${sur(i * adultPrice)}</button>`);
            kids.push(`<button type="button" class="pw-wiz-dd-opt${this.state.extraChildren === i ? ' is-active' : ''}" data-action="booking-wizard#mobilePickGuest" data-guest="child" data-val="${i}"><span class="pw-wiz-dd-opt-label">${i} ${i === 1 ? 'kind' : 'kinderen'}</span>${sur(i * childPrice)}</button>`);
        }
        const adultVal = `${2 + this.state.extraGuests} volwassenen${sur(this.state.extraGuests * adultPrice)}`;
        const childVal = `${this.state.extraChildren} ${this.state.extraChildren === 1 ? 'kind' : 'kinderen'}${sur(this.state.extraChildren * childPrice)}`;
        return this.mobileDd('adults', 'Volwassenen', adultVal, adults.join(''), locked)
            + this.mobileDd('children', 'Kinderen (< 15 jaar)', childVal, kids.join(''), locked);
    }

    mobileDd(id, label, valueText, optionsHtml, disabled = false) {
        const open = this._openDd === id;
        return `<div class="pw-wiz-field${disabled ? ' is-disabled' : ''}">
            <span class="pw-wiz-select-label">${esc(label)}</span>
            <div class="pw-wiz-dd${open ? ' is-open' : ''}">
                <button type="button" class="pw-wiz-dd-toggle" data-action="booking-wizard#mobileDdToggle" data-dd-id="${id}"${disabled ? ' disabled' : ''}>
                    <span>${valueText}</span><span class="pw-wiz-dd-caret" aria-hidden="true"></span>
                </button>
                <div class="pw-wiz-dd-menu" role="listbox">${optionsHtml}</div>
            </div>
        </div>`;
    }

    // Every required field must be filled before "Betaal nu" enables: a date, a
    // timeslot, and valid contact details (same checks as createBooking).
    _bookingReady() {
        const c = this.state.customer || {};
        return !!this.state.dateIso
            && !!this.state.slot
            && (c.firstName || '').trim().length >= 2
            && (c.lastName || '').trim().length >= 2
            && (c.emailAddress || '').includes('@')
            && (c.phoneNumber || '').trim().length >= 4;
    }

    renderMobileBar() {
        if (!this._mobileBar || this._mobileBar.hidden) return;
        const label = this._redirectMode() ? 'Naar betaling' : 'Betaal nu';
        const ready = this._bookingReady();
        this._mobileBar.innerHTML = `<div class="pw-wiz-mobar-total"><span>Totaal</span><strong>${euro(this.totalCents())}</strong></div>
            <button type="button" class="pw-wiz-mobar-pay" data-action="booking-wizard#mobilePay"${ready ? '' : ' disabled'}>${label}</button>`;
    }

    editDate() {
        this._mobileEditDate = true;
        this._closeDd();
        this.showOnly('date');
    }

    // Close any open mobile dropdown AND detach its document outside-click
    // listener. Leaving the listener attached (as the pick handlers used to)
    // meant the NEXT tap anywhere — e.g. on the first-name input — fired it and
    // re-rendered the form mid-tap, which on iOS scrolled the modal to the top
    // ("first tap after using a dropdown jumps, second works").
    _closeDd() {
        this._openDd = null;
        if (this._ddOutside) {
            document.removeEventListener('click', this._ddOutside);
            this._ddOutside = null;
        }
    }

    mobileDdToggle(event) {
        event.stopPropagation();
        const id = event.currentTarget.dataset.ddId;
        const willOpen = this._openDd !== id;
        this._closeDd(); // detach any previously-registered outside listener
        this._openDd = willOpen ? id : null;
        this.renderMobile();
        if (this._openDd) {
            this._ddOutside = (e) => {
                const path = e.composedPath ? e.composedPath() : [];
                if (!path.some((el) => el.classList && el.classList.contains('pw-wiz-dd'))) {
                    this._closeDd();
                    this.renderMobile();
                }
            };
            setTimeout(() => document.addEventListener('click', this._ddOutside), 0);
        }
    }

    mobilePickSlot(event) {
        const el = event.currentTarget;
        this.state.slot = { id: el.dataset.slotId, label: el.dataset.label, priceCents: parseInt(el.dataset.slotPrice, 10), originalPriceCents: el.dataset.orig ? parseInt(el.dataset.orig, 10) : null };
        this.state.duration = null; // a voordeeltijd/fixed pick clears any duration
        this._closeDd();
        this.renderMobile();
    }

    mobilePickDuration(event) {
        this.state.duration = parseInt(event.currentTarget.dataset.minutes, 10);
        this.state.slot = null;
        this._closeDd();
        this.renderMobile();
    }

    mobilePickCheckin(event) {
        const el = event.currentTarget;
        this.state.slot = { id: el.dataset.slotId, label: el.dataset.label, priceCents: parseInt(el.dataset.slotPrice, 10), originalPriceCents: el.dataset.orig ? parseInt(el.dataset.orig, 10) : null, flexSlotId: el.dataset.flexSlotId, checkInTime: el.dataset.checkInTime };
        this._closeDd();
        this.renderMobile();
    }

    mobilePickGuest(event) {
        const el = event.currentTarget;
        const val = parseInt(el.dataset.val, 10);
        if (el.dataset.guest === 'adult') this.state.extraGuests = val; else this.state.extraChildren = val;
        this._closeDd();
        this.renderMobile();
    }

    mobilePay(event) {
        if (!this.state.slot) return;
        this.createBooking(event);
    }

    // Keep the widget in view when the step changes. On a long host page (e.g. an
    // owner's Elementor site) a step change would otherwise leave the viewport
    // scrolled elsewhere — especially on iOS — so the customer loses the wizard.
    // The controller lives inside the widget's shadow root; scroll its light-DOM
    // host.
    scrollWidgetIntoView() {
        if (!this._mobile()) return;
        const host = this.element.getRootNode()?.host;
        if (host && typeof host.scrollIntoView === 'function') {
            host.scrollIntoView({ block: 'start' });
        }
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
        this.scrollWidgetIntoView();
    }

    back() {
        const prev = this.history.pop();
        if (prev) {
            this.step = prev;
            this._slideDir = 'back';
            this._stepAnim = true;
            this.showOnly(prev);
            this.renderChrome();
            this.scrollWidgetIntoView();
        }
    }

    // Click a completed step in the indicator to jump back to it (e.g. "Datum"
    // returns to the calendar). Forward/unvisited steps are not navigable.
    stepClicked(event) {
        const key = event.currentTarget.dataset.stepKey;
        const steps = this.steps();
        const targetIdx = steps.findIndex((s) => s.key === key);
        const currentIdx = steps.findIndex((s) => s.key === this.step);
        if (targetIdx === -1 || currentIdx === -1 || targetIdx >= currentIdx) return;

        this.step = key;
        this.history = steps.slice(0, targetIdx).map((s) => s.key);
        this._slideDir = 'back';
        this._stepAnim = true;
        this.showOnly(key);
        this.renderChrome();
        this.scrollWidgetIntoView();
    }

    renderChrome() {
        // Mobile has no step rail / nav buttons — just the sticky total/pay bar.
        // Its visibility is owned by showOnlyMobile (shown only for the stacked
        // form steps inside the modal — never on the inline calendar, the unit
        // picker, or the payment/result slides). Just (re)render its contents.
        if (this._mobile()) {
            this.renderMobileBar();
            return;
        }
        // step indicator — dots interleaved with connectors. On a real step
        // change (this._stepAnim) the newly-active dot pops and the connector
        // that was just crossed fills; other renders (guest +/-) stay static.
        const steps = this.steps();
        const activeIdx = steps.findIndex((s) => s.key === this.step);
        const idx = activeIdx === -1 ? steps.length : activeIdx; // result => all done
        const anim = this._stepAnim;
        const parts = [];
        steps.forEach((s, i) => {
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
            if (i < steps.length - 1) {
                const sep = ['pw-wiz-step-sep'];
                if (i < idx) sep.push(anim && i === idx - 1 ? 'is-filling' : 'is-filled');
                parts.push(`<span class="${sep.join(' ')}"></span>`);
            }
        });
        this.stepsTarget.innerHTML = parts.join('');
        this._stepAnim = false;

        // back button: hidden on first step and on the result
        this.backTarget.hidden = this.history.length === 0 || this.step === 'result';

        // shared "Volgende" button (pinned in the nav) — label/action per step.
        if (this._nextBtn) {
            const cfg = {
                slot: { label: 'Volgende', disabled: !this.state.slot, fn: 'slotNext' },
                options: { label: 'Volgende', disabled: false, fn: 'optionsNext' },
                details: { label: 'Naar betaling', disabled: false, fn: 'createBooking' },
            }[this.step];
            this._nextBtn.hidden = !cfg;
            if (cfg) {
                this._nextBtn.textContent = cfg.label;
                this._nextBtn.disabled = !!cfg.disabled;
                this._nextStepFn = cfg.fn;
            }
        }

        // running summary / price breakdown
        this.renderSummary();
    }

    navNext() {
        if (this._nextStepFn === 'createBooking') { this.createBooking({ currentTarget: this._nextBtn }); }
        else if (this._nextStepFn === 'slotNext') { this.slotNext(); }
        else if (this._nextStepFn === 'optionsNext') { this.optionsNext(); }
    }

    // Date · time · guests meta line, then a line-by-line price breakdown
    // (timeslot, extra guests, arrangement, extra's) and the total.
    renderSummary() {
        const s = this.state;
        if (!s.dateIso) { this.summaryTarget.innerHTML = ''; return; }
        const c = s.ctx || {};

        const meta = [this.formatDate(s.dateIso)];
        if (s.slot) meta.push(esc(s.slot.label));
        const guests = 2 + s.extraGuests + s.extraChildren;
        if (s.slot) meta.push(guests + ' ' + (guests === 1 ? 'gast' : 'gasten'));

        let html = `<div class="pw-wiz-sum-meta">${meta.join(' · ')}</div>`;
        if (s.slot) {
            html += `<div class="pw-wiz-sum-lines">${this._breakdownRowsHtml()}</div>`;
            html += `<div class="pw-wiz-sum-total"><span>Totaal</span><span>${euro(this.totalCents())}</span></div>`;
        }
        this.summaryTarget.innerHTML = html;
    }

    // Itemised cost rows (tijdslot, extra gasten, arrangement, extra's) — reused by
    // the side summary and the inline payment step.
    _breakdownRowsHtml() {
        const s = this.state;
        const c = s.ctx || {};
        if (!s.slot) return '';
        const row = (label, cents, plus) =>
            `<div class="pw-wiz-sum-row"><span>${esc(label)}</span><span>${plus && cents > 0 ? '+ ' : ''}${euro(cents)}</span></div>`;
        let lines = row('Tijdslot', s.slot.priceCents);
        if (s.extraGuests > 0) lines += row(`${s.extraGuests} extra volwassene${s.extraGuests > 1 ? 'n' : ''}`, s.extraGuests * (c.extraGuestPriceCents || 0));
        if (s.extraChildren > 0) lines += row(`${s.extraChildren} kind${s.extraChildren > 1 ? 'eren' : ''}`, s.extraChildren * (c.extraGuestChildrenPriceCents || 0));
        const arr = (c.arrangements || []).find((a) => a.id === s.arrangementId);
        if (arr && arr.surchargeCents > 0) lines += row(arr.name, arr.surchargeCents, true);
        (c.extras || []).forEach((e) => {
            const q = s.extras[e.id] || 0;
            if (q > 0) lines += row(`${e.name}${q > 1 ? ` × ${q}` : ''}`, e.priceCents * q);
        });
        return lines;
    }

    formatDate(iso) {
        const d = new Date(`${iso}T00:00:00`);
        return `${DAYS_NL[d.getDay()]} ${d.getDate()} ${MONTHS_NL[d.getMonth()]} ${d.getFullYear()}`;
    }

    totalCents() {
        if (!this.state.slot) return 0;
        const c = this.state.ctx || {};
        let total = this.state.slot.priceCents
            + this.state.extraGuests * (c.extraGuestPriceCents || 0)
            + this.state.extraChildren * (c.extraGuestChildrenPriceCents || 0);
        const arr = (c.arrangements || []).find((a) => a.id === this.state.arrangementId);
        if (arr) total += arr.surchargeCents;
        (c.extras || []).forEach((e) => { total += (this.state.extras[e.id] || 0) * e.priceCents; });
        return total;
    }

    // --- step 1: date ----------------------------------------------------

    async onDateSelected(event) {
        this._mobileEditDate = false; // a fresh pick leaves the date-edit mode
        this.state.dateIso = event.detail.iso;
        this.state.dateDisplay = event.detail.display;
        this.state.slot = null;
        this._editingSlot = false; // a new date re-collapses to the preselected slot
        this.state.duration = null;
        this.state.extraGuests = 0;
        this.state.extraChildren = 0;
        this.state.arrangementId = null;
        this.state.extras = {};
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
        // The options are known now — refresh the indicator so the Arrangement
        // step is in place rather than appearing on the next interaction.
        this.renderChrome();
    }

    // Pre-select the cheapest available option for the chosen date, so the
    // guest sees the best price straight away — a discounted voordeeltijd
    // (check-in time) or the cheapest fixed slot — instead of having to hunt
    // for it. Mirrors the state that pickSlot()/pickDuration() would set.
    preselectCheapest() {
        const ctx = this.state.ctx || {};

        // Default arrangement = the cheapest (first), pre-selected like the form.
        const firstArr = (ctx.arrangements || [])[0];
        this.state.arrangementId = firstArr ? firstArr.id : null;

        if (ctx.type === 'flexible_timeslots') {
            let best = null;
            // Voordeeltijd fixed slots book via the fixed-slot path (no flexSlotId).
            (ctx.slots || []).forEach((s) => {
                if (best === null || s.priceCents < best.priceCents) {
                    const label = s.sublabel ? `${s.label} · ${s.sublabel}` : s.label;
                    best = { id: String(s.id), label, priceCents: s.priceCents, originalPriceCents: s.originalPriceCents };
                }
            });
            (ctx.durations || []).forEach((d) => {
                (d.checkInTimes || []).forEach((t) => {
                    if (best === null || t.priceCents < best.priceCents) {
                        best = {
                            minutes: d.minutes,
                            id: `${d.minutes}-${t.time}`,
                            label: `${t.time} · ${d.label}`,
                            priceCents: t.priceCents,
                            originalPriceCents: t.originalPriceCents,
                            flexSlotId: t.slotId,
                            checkInTime: t.time,
                        };
                    }
                });
            });
            if (best) {
                this.state.duration = best.minutes || null;
                this.state.slot = { id: best.id, label: best.label, priceCents: best.priceCents, originalPriceCents: best.originalPriceCents, flexSlotId: best.flexSlotId, checkInTime: best.checkInTime };
            }
            return;
        }

        // Fixed units: do NOT preselect a slot. The guest picks a time first, and
        // only then does the list collapse to a summary (see renderSlotSlide). The
        // default arrangement above still applies.
    }

    // --- step 2: timeslot + guests --------------------------------------

    renderSlotSlide() {
        if (this._mobile()) { this.renderMobile(); return; }
        const ctx = this.state.ctx || {};
        const isFlexible = ctx.type === 'flexible_timeslots';
        let html = '<h3 class="pw-wiz-title">Kies een tijd</h3>';

        const hasOptions = isFlexible
            ? ((ctx.durations || []).length > 0 || (ctx.slots || []).length > 0)
            : (ctx.slots || []).length > 0;
        if (!hasOptions) {
            html += '<p class="pw-wiz-error">Geen beschikbare tijden op deze dag. Kies een andere datum.</p>';
            this.slotTarget.innerHTML = html;
            return;
        }

        // Once a fixed slot is chosen, collapse the slot list to a one-line summary
        // with a "Wijzig" button so the guest steppers below rise into view instead
        // of hiding under a long list. "Wijzig" (editSlot) re-expands the list.
        const collapsed = !isFlexible && this.state.slot && !this._editingSlot;
        html += collapsed
            ? this._slotChosenSummary()
            : (isFlexible ? this.renderFlexibleOptions(ctx) : this.renderFixedOptions(ctx));

        // Extra-guest steppers are locked until a timeslot is chosen. Wrap them in
        // a distinct, titled card so they stay noticeable below a long slot list,
        // and show the per-guest surcharge on each stepper.
        const maxExtra = ctx.maxExtraGuests || 0;
        const locked = !this.state.slot;
        if (maxExtra > 0) {
            const adultPrice = ctx.extraGuestPriceCents || 0;
            const childPrice = ctx.extraGuestChildrenPriceCents || 0;
            html += `<div class="pw-wiz-guests${locked ? ' is-locked' : ''}">`;
            html += '<h4 class="pw-wiz-subtitle pw-wiz-guests-title">Aantal gasten</h4>';
            html += '<p class="pw-wiz-guests-base">De prijs is voor 2 personen.</p>';
            html += this.stepper('Extra volwassenen', 'extraGuests', this.state.extraGuests, maxExtra, locked, adultPrice);
            html += this.stepper('Kinderen', 'extraChildren', this.state.extraChildren, maxExtra, locked, childPrice);
            html += '</div>';
        }

        this.slotTarget.innerHTML = html;
    }

    // Fixed units: a flat list of check-in/check-out slots.
    renderFixedOptions(ctx) {
        const slots = ctx.slots || [];
        const durations = this._slotDurations(slots);
        const active = this._validDurationFilter(durations);
        const shown = active ? slots.filter((s) => s.durationMinutes === active) : slots;

        let html = '';
        // Duration filter (e.g. 2u / 2,5u) when the day mixes durations; default
        // "Alle" shows everything.
        if (durations.length > 1) {
            html += this._durationFilterHtml(durations, active, 'pickDurationFilter');
        }
        html += '<div class="pw-wiz-slots">';
        // The duration reads next to the time (via the slot sublabel).
        shown.forEach((s) => {
            html += this.slotButton(s.durationMinutes ? { ...s, sublabel: this._durHuman(s.durationMinutes) } : s);
        });
        return html + '</div>';
    }

    // Distinct slot durations (minutes) present today, ascending.
    _slotDurations(slots) {
        return [...new Set((slots || []).map((s) => s.durationMinutes).filter(Boolean))].sort((a, b) => a - b);
    }

    // The active duration filter, cleared if it no longer matches this date.
    _validDurationFilter(durations) {
        if (this.state.durationFilter && !durations.includes(this.state.durationFilter)) {
            this.state.durationFilter = null;
        }
        return this.state.durationFilter || null;
    }

    _durationFilterHtml(durations, active, action) {
        const chip = (val, label) =>
            `<button type="button" class="pw-wiz-durchip${(active === val || (val === null && !active)) ? ' is-active' : ''}" data-action="booking-wizard#${action}" data-dur="${val === null ? '' : val}">${esc(label)}</button>`;
        const chips = [chip(null, 'Alle')].concat(durations.map((d) => chip(d, this._durShort(d))));
        return `<div class="pw-wiz-durfilters"><span class="pw-wiz-durfilters-label">Duur</span>${chips.join('')}</div>`;
    }

    _durHuman(min) {
        if (min % 60 === 0) return (min / 60) + ' uur';
        if (min % 30 === 0) return String(min / 60).replace('.', ',') + ' uur';
        const h = Math.floor(min / 60); const r = min % 60;
        return [h ? `${h} uur` : '', r ? `${r} min` : ''].filter(Boolean).join(' ');
    }

    _durShort(min) {
        if (min % 60 === 0) return (min / 60) + 'u';
        if (min % 30 === 0) return String(min / 60).replace('.', ',') + 'u';
        const h = Math.floor(min / 60); const r = min % 60;
        return `${h}u${r || ''}`;
    }

    pickDurationFilter(event) {
        const v = event.currentTarget.dataset.dur;
        this.state.durationFilter = v ? parseInt(v, 10) : null;
        this.renderSlotSlide();
    }

    mobilePickDurationFilter(event) {
        const v = event.currentTarget.dataset.dur;
        this.state.durationFilter = v ? parseInt(v, 10) : null;
        this._closeDd();
        this.renderMobile();
    }

    // Flexible units: pick a duration first, then a check-in time for it.
    // A dropdown (not chips) so it stays compact with many durations.
    renderFlexibleOptions(ctx) {
        let html = '';

        // Voordeeltijden: discounted fixed windows on this flexible day. They book
        // via the fixed-slot path; slotButton omits flexSlotId so createBooking
        // posts create_booking_form[timeSlot].
        const voordeel = ctx.slots || [];
        if (voordeel.length) {
            html += '<h4 class="pw-wiz-subtitle">Voordeeltijden</h4><div class="pw-wiz-slots pw-wiz-slots--grid">';
            voordeel.forEach((s) => { html += this.slotButton(s); });
            html += '</div>';
        }

        const durations = ctx.durations || [];
        if (!durations.length) {
            return html;
        }
        if (voordeel.length) {
            html += '<h4 class="pw-wiz-subtitle">Of kies een duur</h4>';
        }
        // Custom dropdown (not a native <select>) so it matches the widget styling.
        const chosenD = durations.find((d) => d.minutes === this.state.duration);
        const ddOptions = durations.map((d) =>
            `<button type="button" role="option" class="pw-wiz-dd-opt${this.state.duration === d.minutes ? ' is-active' : ''}" data-action="booking-wizard#pickDurationDd" data-minutes="${d.minutes}">${esc(d.label)}</button>`
        ).join('');
        html += `<div class="pw-wiz-field">
            <span class="pw-wiz-select-label">Duur</span>
            <div class="pw-wiz-dd${this._durationDdOpen ? ' is-open' : ''}">
                <button type="button" class="pw-wiz-dd-toggle" data-action="booking-wizard#toggleDurationDd" aria-haspopup="listbox" aria-expanded="${this._durationDdOpen ? 'true' : 'false'}">
                    <span>${chosenD ? esc(chosenD.label) : 'Kies een duur…'}</span>
                    <span class="pw-wiz-dd-caret" aria-hidden="true"></span>
                </button>
                <div class="pw-wiz-dd-menu" role="listbox">${ddOptions}</div>
            </div>
        </div>`;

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
                flexSlotId: t.slotId,
                checkInTime: t.time,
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
        // Flexible check-in times also carry the FlexibleTimeslot id + the raw
        // time so the booking POST can send create_booking_form[minutes]/[checkInTime].
        const flexAttrs = s.flexSlotId !== undefined && s.flexSlotId !== null
            ? ` data-flex-slot-id="${esc(String(s.flexSlotId))}" data-check-in-time="${esc(String(s.checkInTime))}"`
            : '';
        return `<button type="button" class="pw-wiz-slot${sel}" data-action="booking-wizard#pickSlot" data-slot-id="${esc(String(s.id))}" data-slot-label="${esc(summaryLabel)}" data-slot-price="${s.priceCents}"${flexAttrs}>
            <span class="pw-wiz-slot-time">${timeHtml}</span>
            ${priceHtml}
        </button>`;
    }

    toggleDurationDd(event) {
        event.stopPropagation();
        if (this._durationDdOpen) { this._closeDurationDd(); return; }
        this._durationDdOpen = true;
        this.renderSlotSlide();
        // Close on the next click outside the dropdown (composedPath pierces the
        // shadow DOM); deferred so the opening click doesn't immediately close it.
        this._ddOutside = (e) => {
            const path = e.composedPath ? e.composedPath() : [];
            if (!path.some((el) => el.classList && el.classList.contains('pw-wiz-dd'))) {
                this._closeDurationDd();
            }
        };
        setTimeout(() => document.addEventListener('click', this._ddOutside), 0);
    }

    _closeDurationDd() {
        this._durationDdOpen = false;
        if (this._ddOutside) {
            document.removeEventListener('click', this._ddOutside);
            this._ddOutside = null;
        }
        if (this.step === 'slot') this.renderSlotSlide();
    }

    pickDurationDd(event) {
        const minutes = parseInt(event.currentTarget.dataset.minutes, 10);
        this.state.duration = Number.isNaN(minutes) ? null : minutes;
        this.state.slot = null; // switching duration clears the chosen time
        this._closeDurationDd();
        this.renderChrome();
    }

    stepper(label, key, value, max, locked = false, priceCents = 0) {
        const sub = priceCents > 0
            ? `<span class="pw-wiz-stepper-sub">+ ${euro(priceCents)} p.p.</span>`
            : '';
        return `<div class="pw-wiz-stepper${locked ? ' is-locked' : ''}">
            <span class="pw-wiz-stepper-label">${esc(label)}${sub}</span>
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
            flexSlotId: el.dataset.flexSlotId,   // undefined for fixed slots
            checkInTime: el.dataset.checkInTime,
        };
        this._editingSlot = false; // collapse the list, surface the guest steppers
        this.renderSlotSlide();
        this.renderChrome();
    }

    // Collapsed view of the chosen slot (fixed units): the picked time + price and a
    // "Wijzig" button that re-expands the slot list, keeping the guest steppers in
    // view rather than below a long list.
    _slotChosenSummary() {
        const slot = this.state.slot;
        return `<div class="pw-wiz-slot-chosen">
            <div class="pw-wiz-slot-chosen-info">
                <span class="pw-wiz-slot-chosen-time">${esc(slot.label)}</span>
                ${this._priceTag(slot.priceCents, slot.originalPriceCents)}
            </div>
            <button type="button" class="pw-wiz-slot-edit" data-action="booking-wizard#editSlot">Wijzig</button>
        </div>`;
    }

    editSlot() {
        this._editingSlot = true;
        this.renderSlotSlide();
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

    // --- step 3: arrangement & extra's ----------------------------------

    // After the timeslot: go to the Arrangement step when the unit offers any,
    // otherwise straight to the details step.
    slotNext() {
        if (!this.state.slot) return;
        if (this._hasOptions()) {
            this.renderOptionsSlide();
            this.goStep('options');
        } else {
            this.renderDetailsSlide();
            this.goStep('details');
        }
    }

    renderOptionsSlide() {
        if (this._mobile()) { this.renderMobile(); return; }
        this.optionsTarget.innerHTML = this.optionsInnerHtml();
    }

    optionsInnerHtml() {
        const c = this.state.ctx || {};
        const arrangements = c.arrangements || [];
        const extras = c.extras || [];
        // On mobile the step header already says "Arrangement & extra's".
        let html = this._mobile() ? '' : '<h3 class="pw-wiz-title">Arrangement &amp; extra\'s</h3>';

        if (arrangements.length) {
            // The shared base (timeslot + extra guests) the arrangement surcharge
            // stacks on, so each card shows the resulting TOTAL (not the surcharge).
            const base = this.state.slot
                ? this.state.slot.priceCents
                    + this.state.extraGuests * (c.extraGuestPriceCents || 0)
                    + this.state.extraChildren * (c.extraGuestChildrenPriceCents || 0)
                : 0;
            html += '<div class="pw-wiz-slots pw-wiz-arrangements">';
            arrangements.forEach((a) => {
                const sel = this.state.arrangementId === a.id ? ' is-selected' : '';
                const price = `<span class="pw-wiz-slot-price">${euro(base + a.surchargeCents)}</span>`;
                const desc = a.description ? `<span class="pw-wiz-slot-sub">${esc(a.description)}</span>` : '';
                const thumb = a.imageUrl
                    ? `<span class="pw-wiz-arr-thumb" style="background-image:url('${esc(a.imageUrl)}')"></span>`
                    : '';
                html += `<button type="button" class="pw-wiz-slot${sel}" data-action="booking-wizard#pickArrangement" data-arr-id="${a.id}">
                    <span class="pw-wiz-arr-left">${thumb}<span class="pw-wiz-slot-time">${esc(a.name)}${desc ? ' ' + desc : ''}</span></span>
                    ${price}
                </button>`;
            });
            html += '</div>';
        }

        if (extras.length) {
            html += '<h4 class="pw-wiz-subtitle">Extra\'s</h4><div class="pw-wiz-extras">';
            extras.forEach((e) => {
                const qty = this.state.extras[e.id] || 0;
                const thumb = e.imageUrl
                    ? `<span class="pw-wiz-extra-thumb" style="background-image:url('${esc(e.imageUrl)}')"></span>`
                    : '<span class="pw-wiz-extra-thumb is-empty"></span>';
                let control;
                if (e.maxQuantity > 1) {
                    control = `<span class="pw-wiz-stepper-ctrl">
                        <button type="button" data-action="booking-wizard#extraMinus" data-extra-id="${e.id}" ${qty <= 0 ? 'disabled' : ''}>−</button>
                        <span class="pw-wiz-stepper-val">${qty}</span>
                        <button type="button" data-action="booking-wizard#extraPlus" data-extra-id="${e.id}" data-max="${e.maxQuantity}" ${qty >= e.maxQuantity ? 'disabled' : ''}>+</button>
                    </span>`;
                } else {
                    control = `<button type="button" class="pw-wiz-extra-toggle${qty > 0 ? ' is-on' : ''}" data-action="booking-wizard#toggleExtra" data-extra-id="${e.id}">${qty > 0 ? '✓ Toegevoegd' : 'Toevoegen'}</button>`;
                }
                html += `<div class="pw-wiz-extra${qty > 0 ? ' is-on' : ''}">
                    ${thumb}
                    <span class="pw-wiz-extra-info"><span class="pw-wiz-extra-name">${esc(e.name)}</span><span class="pw-wiz-extra-price">${euro(e.priceCents)}</span></span>
                    ${control}
                </div>`;
            });
            html += '</div>';
        }

        return html;
    }

    pickArrangement(event) {
        this.state.arrangementId = parseInt(event.currentTarget.dataset.arrId, 10);
        this.renderOptionsSlide();
        this.renderChrome();
    }

    toggleExtra(event) {
        const id = parseInt(event.currentTarget.dataset.extraId, 10);
        if (this.state.extras[id]) { delete this.state.extras[id]; } else { this.state.extras[id] = 1; }
        this.renderOptionsSlide();
        this.renderChrome();
    }

    extraPlus(event) {
        const id = parseInt(event.currentTarget.dataset.extraId, 10);
        const max = parseInt(event.currentTarget.dataset.max, 10);
        this.state.extras[id] = Math.min(max, (this.state.extras[id] || 0) + 1);
        this.renderOptionsSlide();
        this.renderChrome();
    }

    extraMinus(event) {
        const id = parseInt(event.currentTarget.dataset.extraId, 10);
        const next = (this.state.extras[id] || 0) - 1;
        if (next <= 0) { delete this.state.extras[id]; } else { this.state.extras[id] = next; }
        this.renderOptionsSlide();
        this.renderChrome();
    }

    optionsNext() {
        this.renderDetailsSlide();
        this.goStep('details');
    }

    // --- step 4: customer details ---------------------------------------

    toDetails() {
        if (!this.state.slot) return;
        this.renderDetailsSlide();
        this.goStep('details');
    }

    renderDetailsSlide() {
        if (this._mobile()) { this.renderMobile(); return; }
        const c = this.state.customer;
        this.detailsTarget.innerHTML = `
            <h3 class="pw-wiz-title">Je gegevens</h3>
            <div class="pw-wiz-fields">
                <label>Voornaam<input type="text" data-field="firstName" value="${esc(c.firstName)}" minlength="2" required></label>
                <label>Achternaam<input type="text" data-field="lastName" value="${esc(c.lastName)}" minlength="2" required></label>
                <label>E-mailadres<input type="email" data-field="emailAddress" value="${esc(c.emailAddress)}" required></label>
                <label>Telefoonnummer<input type="text" data-field="phoneNumber" value="${esc(c.phoneNumber)}" required></label>
            </div>
            <p class="pw-wiz-error" data-booking-wizard-target-error hidden></p>`;
        this.detailsTarget.querySelectorAll('input[data-field]').forEach((inp) => {
            inp.addEventListener('input', () => { this.state.customer[inp.dataset.field] = inp.value; });
        });
    }

    async createBooking(event) {
        const c = this.state.customer;
        // Error + button live in the mobile form on the stacked layout, the
        // details slide on the desktop rail.
        const host = this._mobile() && this._mobileEl ? this._mobileEl : this.detailsTarget;
        const errEl = host.querySelector('.pw-wiz-error');
        if (c.firstName.trim().length < 2 || c.lastName.trim().length < 2 || !c.emailAddress.includes('@') || c.phoneNumber.trim().length < 4) {
            if (errEl) { errEl.textContent = 'Vul je naam, e-mailadres en telefoonnummer in.'; errEl.hidden = false; }
            return;
        }
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Bezig…';

        const body = new URLSearchParams();
        // A chosen duration carries the FlexibleTimeslot id + check-in time; a fixed
        // slot (fixed unit, OR a voordeeltijd fixed slot on a flexible day) carries
        // only its slot id.
        if (this.state.slot.flexSlotId) {
            body.set('create_booking_form[minutes]', this.state.slot.flexSlotId);
            body.set('create_booking_form[checkInTime]', this.state.slot.checkInTime);
        } else {
            body.set('create_booking_form[timeSlot]', this.state.slot.id);
        }
        body.set('create_booking_form[extraGuests]', this.state.extraGuests);
        // Only when children were actually chosen — the form's children choices
        // start at 1, so posting 0 is an invalid choice.
        if (this.state.extraChildren > 0) body.set('create_booking_form[extraGuestsChildren]', this.state.extraChildren);
        if (this.state.arrangementId) body.set('create_booking_form[arrangement]', this.state.arrangementId);
        Object.entries(this.state.extras).forEach(([id, qty]) => {
            if (qty > 0) body.set(`create_booking_form[extras][${id}]`, qty);
        });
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

        // First-party unit page: hand off to our own payment-overview page.
        if (this._redirectMode()) {
            window.location.href = this.redirectBaseValue + data.reference;
            return;
        }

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

        const selected = this._selectedMethod();
        const feeCents = selected ? (selected.transactionCostCents || 0) : 0;
        const methods = this.state.paymentMethods || [];

        // Method picker, rendered from the platform's catalog so a new method
        // needs no widget change. Each carries its own transaction fee.
        const methodsHtml = methods.length
            ? `<div class="pw-wiz-methods">${methods.map((m) => `
                <button type="button"
                        class="pw-wiz-method${selected && m.id === selected.id ? ' is-selected' : ''}"
                        data-action="booking-wizard#selectMethod" data-method="${esc(m.id)}"
                        aria-pressed="${selected && m.id === selected.id ? 'true' : 'false'}">
                    ${m.iconUrl
                        ? `<img class="pw-wiz-method-logo" src="${esc(m.iconUrl)}" alt="${esc(m.label)}">`
                        : `<span>${esc(m.label)}</span>`}
                </button>`).join('')}</div>`
            : '';

        const feeRow = feeCents > 0
            ? `<div class="pw-wiz-sum-row"><span>Transactiekosten</span><span>+ ${euro(feeCents)}</span></div>`
            : '';

        this.paymentTarget.innerHTML = `
            <h3 class="pw-wiz-title">Betaling</h3>
            <div class="pw-wiz-sum-lines pw-wiz-pay-lines">${this._breakdownRowsHtml()}${feeRow}</div>
            <div class="pw-wiz-total-row"><span>Totaal</span><strong>${euro(this.totalCents() + feeCents)}</strong></div>

            ${methods.length ? '<div class="pw-wiz-method-heading">Betaalmethode</div>' : ''}
            ${methodsHtml}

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
                Betalen${selected ? ` met ${esc(selected.label)}` : ''}
            </button>`;

        // Lazy-load the methods the first time we reach this step, then re-render.
        if (this.state.paymentMethods === null) this._loadPaymentMethods();
    }

    // The selected method object, or the first available one as the default.
    _selectedMethod() {
        const methods = this.state.paymentMethods || [];
        if (!methods.length) return null;
        return methods.find((m) => m.id === this.state.paymentMethod) || methods[0];
    }

    async _loadPaymentMethods() {
        this.state.paymentMethods = [];   // mark as loading so we don't refetch
        try {
            const res = await fetch(`${this.baseUrlValue}widget/payment-methods`, {
                headers: { Accept: 'application/json' },
            });
            const data = await res.json();
            if (Array.isArray(data) && data.length) {
                this.state.paymentMethods = data;
                if (!this.state.paymentMethod) this.state.paymentMethod = data[0].id;
            }
        } catch (e) {
            // Leave it empty; pay() still works and the server applies the fee.
        }
        if (this.step === 'payment') this.renderPaymentSlide();
    }

    selectMethod(event) {
        this.state.paymentMethod = event.currentTarget.dataset.method;
        this.renderPaymentSlide();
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
        // Re-entrancy guard: this POST creates a Stripe PaymentIntent, so a
        // second invocation would open a duplicate. Disabling event.currentTarget
        // only covers the one button, but the payment step can show both the
        // sticky mobile pay-bar and the slide's pay button (or a fast double
        // tap), so guard on the controller instead. Cleared only on the error
        // paths below — the success paths navigate away, so it must stay set.
        if (this._paying) return;
        this._paying = true;

        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Bezig…';

        // Leave a breadcrumb so the plugin's booking/view route can send the
        // browser back to THIS page after Stripe (see Proxy::booking_view()).
        document.cookie = `pw_return_url=${encodeURIComponent(window.location.href.split('#')[0])}; path=/; max-age=3600; samesite=lax`;

        const body = new URLSearchParams();
        body.set('create_payment_booking[paymentAmountType]', 'full');
        body.set('create_payment_booking[paymentMethod]', (this._selectedMethod() || {}).id || 'ideal');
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
            this._paying = false;
            btn.disabled = false; this.renderPaymentSlide();
            return;
        }
        if (data.redirectUrl) {
            window.location.href = data.redirectUrl;
        } else if (data.paid) {
            // A card (or the demo) covered the full amount — already paid.
            this.showResult('success');
        } else {
            // Server-side error starting the payment — allow a genuine retry.
            this._paying = false;
            btn.disabled = false; this.renderPaymentSlide();
        }
    }

    // --- result ----------------------------------------------------------

    showResult(status) {
        const ok = status === 'success';
        const pending = status === 'pending';
        const unavailable = status === 'unavailable';

        // Slot-taken cancellation: tell the customer, and where any voucher /
        // gift-card credit went back.
        let restored = '';
        if (unavailable) {
            const parts = [];
            if (this.state.voucherRestored > 0) {
                parts.push(`Het gebruikte saldo van ${euro(this.state.voucherRestored)} is teruggezet op je voucher.`);
            }
            if (this.state.giftCardRestored > 0) {
                parts.push(`Het gebruikte saldo van ${euro(this.state.giftCardRestored)} is teruggezet op je cadeaubon.`);
            }
            restored = parts.length ? `<p>${esc(parts.join(' '))}</p>` : '';
        }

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
                <h3>${ok ? 'Bedankt voor je boeking!' : pending ? 'Betaling in behandeling' : unavailable ? 'Tijdslot niet meer beschikbaar' : 'Betaling niet gelukt'}</h3>
                <p>${ok
                    ? 'Je boeking is bevestigd. Je ontvangt een bevestiging per e-mail.'
                    : pending
                        ? 'Je betaling wordt verwerkt. Je ontvangt een bevestiging zodra deze rond is.'
                        : unavailable
                            ? 'Dit tijdslot is helaas niet meer beschikbaar. Je boeking is geannuleerd; kies een ander tijdslot.'
                            : 'Er is geen betaling ontvangen. Je kunt het opnieuw proberen.'}</p>
                ${restored}
                ${details}
                ${this.state.reference ? `<p class="pw-wiz-result-ref">Boekingsreferentie: <strong>${esc(this.state.reference)}</strong></p>` : ''}
            </div>`;
        this.goStep('result', false);
    }
}

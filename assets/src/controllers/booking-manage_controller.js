import { Controller } from '@hotwired/stimulus';

// Customer-facing "manage my booking" view, shown on the owner's own site (the
// "Beheer je boeking" link in the confirmation e-mail lands here). It loads the
// booking straight away and offers paying the remaining balance and cancelling —
// all proxied to the PriveWellness platform, like the booking wizard.

function euro(cents) {
    return '€ ' + (cents / 100).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const MONTHS_NL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const DAYS_FULL_NL = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];

const STATUS_LABEL = {
    paid: 'Betaald',
    partial_payment: 'Aanbetaling voldaan',
    pending_payment: 'Wacht op betaling',
    failed_payment: 'Betaling mislukt',
    canceled: 'Geannuleerd',
};

export default class extends Controller {
    static values = { reference: String, baseUrl: String, accent: String };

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
            const res = await fetch(`${this.baseUrlValue}widget/booking/${encodeURIComponent(this.referenceValue)}`, {
                headers: { Accept: 'application/json' },
            });
            if (!res.ok) throw new Error('not ok');
            this.booking = await res.json();
        } catch (e) {
            this.element.innerHTML = '<div class="pw-wiz-error">We konden je boeking niet laden. Probeer het later opnieuw.</div>';
            return;
        }
        if (this.booking.payable && this.booking.toPayCents > 0) {
            await this._loadPaymentMethods();
        }
        this.render();
    }

    _selectedMethod() {
        const methods = this.paymentMethods || [];
        if (!methods.length) return null;
        return methods.find((m) => m.id === this.selectedMethodId) || methods[0];
    }

    async _loadPaymentMethods() {
        try {
            const res = await fetch(`${this.baseUrlValue}widget/payment-methods`, {
                headers: { Accept: 'application/json' },
            });
            const data = await res.json();
            if (Array.isArray(data) && data.length) {
                this.paymentMethods = data;
                if (!this.selectedMethodId) this.selectedMethodId = data[0].id;
            }
        } catch (e) {
            // Fall back: pay() uses the default method and the server applies the fee.
        }
    }

    selectMethod(event) {
        this.selectedMethodId = event.currentTarget.dataset.method;
        this.render();
    }

    render() {
        const b = this.booking;
        const checkInLine = this.fullDateTime(b.checkInDate, b.checkInTime);
        const checkOutLine = this.fullDateTime(b.checkOutDate, b.checkOutTime);
        const bookedOn = this.fullDate(b.bookedOnDate);

        const statusKey = b.status || '';
        const statusLabel = STATUS_LABEL[statusKey] || statusKey;
        const statusClass = statusKey === 'paid' ? 'is-paid' : (statusKey === 'canceled' || statusKey === 'failed_payment' ? 'is-bad' : 'is-pending');

        // Betaling card — itemised, payments with dates, totaal betaald (mirrors
        // the platform booking-detail page exactly).
        const detailLines = (b.amountDetail || []).map((li) => this.row(esc(li.label), li.amountFormatted, li.isDiscount ? 'discount' : null)).join('');
        const paymentLines = (b.payments || []).map((p) =>
            `<div class="pw-bm-row pw-bm-payment"><span class="pw-bm-row-label">${esc(p.label)}`
            + `${p.iconUrl ? `<img class="pw-bm-pay-icon" src="${esc(p.iconUrl)}" alt="" width="34">` : ''}</span>`
            + `<span class="pw-bm-row-value">${esc(p.amountFormatted)}<small>${esc(p.dateFormatted)}</small></span></div>`).join('');

        // Payment method picker for the remainder — rendered from the platform
        // catalog (fetched in load()), so a new method needs no widget change.
        const methods = this.paymentMethods || [];
        const selected = this._selectedMethod();
        const feeCents = (b.payable && b.toPayCents > 0 && selected) ? (selected.transactionCostCents || 0) : 0;

        const methodPicker = (b.payable && b.toPayCents > 0 && methods.length)
            ? `<div class="pw-wiz-method-heading">Betaalmethode</div>
               <div class="pw-wiz-methods">${methods.map((m) => `
                 <button type="button" class="pw-wiz-method${selected && m.id === selected.id ? ' is-selected' : ''}"
                         data-action="booking-manage#selectMethod" data-method="${esc(m.id)}">
                   ${m.iconUrl
                       ? `<img class="pw-wiz-method-logo" src="${esc(m.iconUrl)}" alt="${esc(m.label)}">`
                       : `<span>${esc(m.label)}</span>`}
                 </button>`).join('')}</div>`
            : '';

        const actions = [];
        if (b.payable && b.toPayCents > 0) {
            actions.push(`<button type="button" class="pw-wiz-pay" data-action="booking-manage#pay">Betaal restbedrag (${euro(b.toPayCents + feeCents)})</button>`);
        }
        if (b.cancellable) {
            actions.push('<button type="button" class="pw-bm-cancel" data-action="booking-manage#cancel">Annuleer boeking</button>');
        }

        this.element.innerHTML = `
            ${b.logoUrl ? `<div class="pw-bm-logo"><img src="${esc(b.logoUrl)}" alt="${esc(b.companyName || '')}"></div>` : ''}
            <h1 class="pw-bm-title">${esc(b.statusTitle || 'Je boeking')}</h1>

            <div class="pw-bm-grid">
                <div class="pw-bm-col">
                    ${b.imageUrl ? `<div class="pw-bm-hero"><img src="${esc(b.imageUrl)}" alt="${esc(b.unitName || '')}" loading="lazy"></div>` : ''}

                    <div class="pw-bm-section">
                        <div class="pw-bm-section-head">
                            ${b.siteUrl
                                ? `<a class="pw-bm-section-title pw-bm-link" href="${esc(b.siteUrl)}" target="_blank" rel="noopener">${esc(b.companyName || '')}${b.companyName ? ' — ' : ''}${esc(b.unitName || '')} <span aria-hidden="true">↗</span></a>`
                                : `<h3 class="pw-bm-section-title">${esc(b.companyName || '')}${b.companyName ? ' — ' : ''}${esc(b.unitName || '')}</h3>`}
                            <span class="pw-bm-status ${statusClass}">${esc(statusLabel)}</span>
                        </div>
                        ${this.row('Referentie', esc(b.reference))}
                        ${bookedOn ? this.row('Geboekt op', esc(bookedOn)) : ''}
                        ${this.row('Inchecken', esc(checkInLine))}
                        ${this.row('Uitchecken', esc(checkOutLine))}
                        ${this.row('Gasten', String(b.guests))}
                    </div>

                    <div class="pw-bm-section">
                        <h3 class="pw-bm-section-title">Jouw gegevens</h3>
                        ${this.row('Naam', esc(b.customerName || ''))}
                        ${this.row('E-mail', esc(b.customerEmail || ''))}
                        ${b.customerPhone ? this.row('Telefoon', esc(b.customerPhone)) : ''}
                    </div>
                </div>

                <div class="pw-bm-col">
                    <div class="pw-bm-section">
                        <h3 class="pw-bm-section-title">Betaling</h3>
                        <div class="pw-bm-lines">${detailLines}</div>
                        ${this.row('Totaalprijs', b.totalFormatted, 'total')}
                        ${paymentLines ? `<div class="pw-bm-payments">${paymentLines}</div>` : ''}
                        ${(b.transactionCostsPaidCents || 0) > 0 ? this.row('Transactiekosten', b.transactionCostsPaidFormatted) : ''}
                        ${b.paidCents > 0 ? this.row('Totaal betaald', b.paidFormatted, 'paid') : ''}
                        ${b.toPayCents > 0 ? this.row('Nog te betalen', b.toPayFormatted, 'topay') : ''}
                        ${feeCents > 0 ? this.row('Transactiekosten', '+ ' + euro(feeCents)) : ''}
                    </div>

                    ${methodPicker}

                    <p class="pw-bm-msg" hidden></p>
                    ${actions.length ? `<div class="pw-bm-actions">${actions.join('')}</div>` : ''}
                </div>
            </div>`;
    }

    // Venue-local wall-clock formatting (no Date()/timezone shift on the time).
    fullDateTime(dateStr, timeStr) {
        const full = this.fullDate(dateStr);
        return full ? `${full} · ${timeStr || ''}` : (timeStr || '');
    }

    fullDate(dateStr) {
        const [y, mo, d] = (dateStr || '').split('-').map(Number);
        if (!y) return '';
        const wd = DAYS_FULL_NL[new Date(y, mo - 1, d).getDay()];
        return `${wd} ${d} ${MONTHS_NL[mo - 1]} ${y}`;
    }

    row(label, value, kind) {
        return `<div class="pw-bm-row${kind ? ' is-' + kind : ''}"><span class="pw-bm-row-label">${esc(label)}</span><span class="pw-bm-row-value">${value}</span></div>`;
    }

    async pay(event) {
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Bezig…';
        const body = new URLSearchParams();
        body.set('create_payment_booking[paymentAmountType]', 'full');
        body.set('create_payment_booking[paymentMethod]', (this._selectedMethod() || {}).id || 'ideal');
        body.set('create_payment_booking[pay]', '');
        try {
            const res = await fetch(`${this.baseUrlValue}booking/payment-overview/${encodeURIComponent(this.referenceValue)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                body: body.toString(),
            });
            const data = await res.json();
            if (data.canceled) {
                // The slot was taken while this booking sat unpaid; it's cancelled.
                this.message(data.message || 'Dit tijdslot is helaas niet meer beschikbaar. Je boeking is geannuleerd.');
                this.load();
                return;
            }
            if (data.redirectUrl) {
                window.location.href = data.redirectUrl;
                return;
            }
            if (data.paid) { this.load(); return; }
        } catch (e) { /* fall through */ }
        btn.disabled = false;
        btn.textContent = 'Betaal restbedrag';
        this.message('Betaling kon niet worden gestart. Probeer het opnieuw.');
    }

    // Open a confirm modal that spells out what the customer gets back (a voucher
    // worth the paid amount minus omboekkosten) — same breakdown as the platform.
    cancel() {
        const cp = this.booking.cancelPreview || {};
        const table = cp.hasVoucher ? `
            <div class="pw-bm-modal-table">
                ${this.row('Totaal betaald', esc(cp.paidFormatted || ''))}
                ${this.row('Omboekkosten', '− ' + esc(cp.rebookingCostsFormatted || ''))}
                ${this.row('Je ontvangt (voucher)', esc(cp.amountToReceiveFormatted || ''), 'receive')}
            </div>` : '';

        const modal = document.createElement('div');
        modal.className = 'pw-bm-modal';
        modal.innerHTML = `
            <div class="pw-bm-modal-box" role="dialog" aria-modal="true">
                <h3 class="pw-bm-modal-title">Boeking annuleren</h3>
                <p class="pw-bm-modal-intro">${esc(cp.intro || 'Weet je zeker dat je deze boeking wilt annuleren?')}</p>
                ${table}
                <p class="pw-bm-modal-msg" hidden></p>
                <div class="pw-bm-modal-actions">
                    <button type="button" class="pw-bm-cancel" data-action="booking-manage#confirmCancel">Bevestig annulering</button>
                    <button type="button" class="pw-bm-modal-close" data-action="booking-manage#closeCancelModal">Sluiten</button>
                </div>
            </div>`;
        modal.addEventListener('click', (e) => { if (e.target === modal) this.closeCancelModal(); });
        this._modal = modal;
        this.element.appendChild(modal);
    }

    closeCancelModal() {
        if (this._modal) { this._modal.remove(); this._modal = null; }
    }

    async confirmCancel(event) {
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Bezig…';
        try {
            const res = await fetch(`${this.baseUrlValue}widget/booking/${encodeURIComponent(this.referenceValue)}/cancel`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
                body: '',
            });
            const data = await res.json();
            if (res.ok && data.reference) {
                this.closeCancelModal();
                this.booking = data;
                this.render();
                this.message('Je boeking is geannuleerd. Je voucher ontvang je per e-mail.', true);
                return;
            }
            this.modalMessage(data.message || 'Annuleren is niet mogelijk voor deze boeking.');
        } catch (e) {
            this.modalMessage('Er ging iets mis. Probeer het opnieuw.');
        }
        btn.disabled = false;
        btn.textContent = 'Bevestig annulering';
    }

    modalMessage(text) {
        const el = this._modal && this._modal.querySelector('.pw-bm-modal-msg');
        if (el) { el.textContent = text; el.hidden = false; }
    }

    message(text, ok) {
        const el = this.element.querySelector('.pw-bm-msg');
        if (!el) return;
        el.textContent = text;
        el.hidden = false;
        el.classList.toggle('is-ok', !!ok);
    }
}

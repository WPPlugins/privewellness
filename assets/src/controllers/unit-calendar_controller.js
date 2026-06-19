import { Controller } from '@hotwired/stimulus';

// Lightweight inline month-calendar booking widget. Replaces the former
// Mobiscroll datepicker — no external calendar library, themable via the
// --pw-accent CSS variable, self-contained so it can run inside the
// WordPress plugin shortcode on a third-party site.
const MONTHS_NL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
const WEEKDAYS_NL = ['Ma', 'Di', 'Wo', 'Do', 'Vr', 'Za', 'Zo'];

function iso(year, month0, day) {
    return `${year}-${String(month0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export default class extends Controller {
    static targets = ['calendar'];
    static values = {
        unitUuid: String,
        baseUrl: String,
    };

    initialize() {
        this.currentSelectedDate = '';
        this.selectedIso = null;
        this.loading = false;
        // Per-day price labels keyed by ISO date, and the set of disabled dates.
        this.labels = {};
        this.invalid = new Set();
        this.earlyBooking = null; // {percentage, fromDate, text} or null
    }

    connect() {
        // Inside the wizard's unit-picker mode the calendar is rendered up-front
        // but has no unit yet; defer until a unit is chosen (the wizard calls
        // initCalendar() after setting the uuid value — see booking-wizard).
        if (this.unitUuidValue) this.initCalendar();
    }

    // Build the month view and load availability for the current unit. Safe to
    // call again when the unit changes (AJAX unit pick in the wizard).
    initCalendar() {
        const now = new Date();
        this.today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        this.viewYear = now.getFullYear();
        this.viewMonth = now.getMonth(); // 0-based
        this.selectedIso = null;

        this.render();
        this.fetchData(iso(this.viewYear, this.viewMonth, now.getDate()));
    }

    render() {
        const todayIso = iso(this.today.getFullYear(), this.today.getMonth(), this.today.getDate());
        const firstOfView = iso(this.viewYear, this.viewMonth, 1);
        const atCurrentMonth = firstOfView <= todayIso && new Date(this.viewYear, this.viewMonth + 1, 0) >= this.today;

        let startDay = new Date(this.viewYear, this.viewMonth, 1).getDay(); // 0=Sun
        startDay = startDay === 0 ? 6 : startDay - 1; // Monday-first
        const daysInMonth = new Date(this.viewYear, this.viewMonth + 1, 0).getDate();
        const prevDaysInMonth = new Date(this.viewYear, this.viewMonth, 0).getDate(); // last day of previous month
        const TOTAL_CELLS = 42; // always 6 week-rows → fixed height, no empty space

        let html = '';
        // Early-booking ("vroegboekkorting") tip above the calendar.
        if (this.earlyBooking && this.earlyBooking.text) {
            const tip = String(this.earlyBooking.text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
            html += `<div class="pw-cal-tip"><span class="pw-cal-tip-label">Tip:</span> <span class="pw-cal-tip-text">${tip}</span></div>`;
        }

        html += '<div class="pw-cal">';
        html += '<div class="pw-cal-header">';
        // Disable navigating into months entirely in the past.
        html += `<button type="button" class="pw-cal-nav" data-action="unit-calendar#prevMonth"${atCurrentMonth ? ' disabled' : ''} aria-label="Vorige maand">&larr;</button>`;
        html += `<div class="pw-cal-title">${MONTHS_NL[this.viewMonth]} ${this.viewYear}</div>`;
        html += '<button type="button" class="pw-cal-nav" data-action="unit-calendar#nextMonth" aria-label="Volgende maand">&rarr;</button>';
        html += '</div>';

        html += '<div class="pw-cal-weekdays">';
        WEEKDAYS_NL.forEach((d) => { html += `<div class="pw-cal-weekday">${d}</div>`; });
        html += '</div>';

        html += '<div class="pw-cal-grid">';
        // Trailing days of the previous month, shown faded; clicking jumps back
        // a month and selects that day — but only when the day isn't in the past.
        for (let i = startDay; i > 0; i--) {
            const dayNum = prevDaysInMonth - i + 1;
            const od = new Date(this.viewYear, this.viewMonth - 1, dayNum);
            const ods = iso(od.getFullYear(), od.getMonth(), od.getDate());
            html += this.outerCell(ods, dayNum, ods >= todayIso);
        }

        for (let d = 1; d <= daysInMonth; d++) {
            const dateStr = iso(this.viewYear, this.viewMonth, d);
            const isPast = dateStr < todayIso;
            const isInvalid = this.invalid.has(dateStr);
            const disabled = isPast || isInvalid;
            const label = this.labels[dateStr];

            const cls = ['pw-cal-day'];
            if (disabled) cls.push('pw-cal-disabled');
            if (dateStr === todayIso) cls.push('pw-cal-today');
            if (dateStr === this.selectedIso) cls.push('pw-cal-selected');
            if (label && label.cssClass) cls.push(label.cssClass);

            let inner = `<span class="pw-cal-num">${d}</span>`;
            if (this.loading && !disabled) {
                inner += '<span class="pw-cal-label"><span class="pw-spinner pw-spinner-sm"></span></span>';
            } else if (label && label.text) {
                inner += `<span class="pw-cal-label">${label.text}</span>`;
            }

            const attrs = disabled ? '' : ` data-date="${dateStr}" data-action="click->unit-calendar#dayClicked"`;
            html += `<div class="${cls.join(' ')}"${attrs}>${inner}</div>`;
        }

        // Leading days of the next month; clicking jumps forward a month and
        // selects that day (always in the future).
        const used = startDay + daysInMonth;
        for (let d = 1; d <= TOTAL_CELLS - used; d++) {
            const od = new Date(this.viewYear, this.viewMonth + 1, d);
            const ods = iso(od.getFullYear(), od.getMonth(), od.getDate());
            html += this.outerCell(ods, d, ods >= todayIso);
        }
        html += '</div></div>';

        this.calendarTarget.innerHTML = html;
    }

    // Adjacent-month cell. Only future days are interactive (pointer + hover +
    // click); past adjacent days render as static faded context.
    outerCell(dateStr, dayNum, navigable) {
        const cls = navigable ? 'pw-cal-day pw-cal-outer pw-cal-outer-nav' : 'pw-cal-day pw-cal-outer';
        const attrs = navigable ? ` data-date="${dateStr}" data-action="click->unit-calendar#outerClicked"` : '';
        return `<div class="${cls}"${attrs}><span class="pw-cal-num">${dayNum}</span></div>`;
    }

    prevMonth() {
        // Never navigate before the current month (matches the disabled nav
        // button; also guards clicks on past previous-month outer days).
        if (this.viewYear === this.today.getFullYear() && this.viewMonth === this.today.getMonth()) {
            return;
        }
        this.viewMonth--;
        if (this.viewMonth < 0) { this.viewMonth = 11; this.viewYear--; }
        this.afterMonthChange();
    }

    nextMonth() {
        this.viewMonth++;
        if (this.viewMonth > 11) { this.viewMonth = 0; this.viewYear++; }
        this.afterMonthChange();
    }

    afterMonthChange() {
        const todayIso = iso(this.today.getFullYear(), this.today.getMonth(), this.today.getDate());
        // Anchor the fetch on today when viewing the current month, else the 1st.
        const isCurrent = this.viewYear === this.today.getFullYear() && this.viewMonth === this.today.getMonth();
        const fetchDate = isCurrent ? todayIso : iso(this.viewYear, this.viewMonth, 1);
        this.render();
        this.fetchData(fetchDate);
    }

    dayClicked(event) {
        const dateStr = event.currentTarget.getAttribute('data-date');
        if (dateStr) this.selectDate(dateStr);
    }

    // Click on an adjacent-month day: jump to that month so its prices load. The
    // guest then picks a day in the new month — we don't auto-select (that would
    // skip straight to the next step without showing the month's prices).
    outerClicked(event) {
        const dateStr = event.currentTarget.getAttribute('data-date');
        if (!dateStr) return;

        const target = new Date(`${dateStr}T00:00:00`);
        const targetMonthStart = new Date(target.getFullYear(), target.getMonth(), 1);
        const currentMonthStart = new Date(this.today.getFullYear(), this.today.getMonth(), 1);
        if (targetMonthStart < currentMonthStart) return; // never jump before the current month

        this.viewYear = target.getFullYear();
        this.viewMonth = target.getMonth();
        this.afterMonthChange();
    }

    selectDate(dateStr) {
        this.selectedIso = dateStr;
        const [year, month, day] = dateStr.split('-').map(Number);
        this.currentSelectedDate = `${year}-${month}-${day}`;

        // The wizard drives the steps; just announce the chosen date to it.
        this.dispatch('dateSelected', { detail: { iso: dateStr, display: this.currentSelectedDate } });
        this.render();
    }

    async fetchData(date) {
        this.loading = true;
        this.render();

        try {
            const res = await fetch(`${this.baseUrlValue}unit/planning/${this.unitUuidValue}/${date}`);
            if (!res.ok) throw new Error('Network error');
            const data = await res.json();

            this.labels = {};
            (data.validDates || []).forEach((entry) => {
                if (entry && entry.date) this.labels[entry.date] = entry;
            });

            this.invalid = new Set((data.invalidDates || []).map((entry) => entry.date).filter(Boolean));
            this.earlyBooking = data.earlyBooking || null;
        } catch (e) {
            console.error(e);
        } finally {
            this.loading = false;
            this.render();
            this.applyPendingSelection();
        }
    }

    // After an adjacent-month jump, select the requested day if it turned out
    // to be bookable (not past, not invalid) once its availability loaded.
    applyPendingSelection() {
        const dateStr = this.pendingSelect;
        if (!dateStr) return;
        this.pendingSelect = null;

        const todayIso = iso(this.today.getFullYear(), this.today.getMonth(), this.today.getDate());
        if (dateStr >= todayIso && !this.invalid.has(dateStr)) {
            this.selectDate(dateStr);
        }
    }
}

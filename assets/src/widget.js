// Front-end bundle for the [privewellness_unit_calendar] shortcode. Enqueued only on pages
// that contain the shortcode (see Shortcode::render_calendar).
//
// The widget talks to the PriveWellness REST proxy entirely in JSON and renders
// everything client-side — no Turbo, so the bundle never touches the host
// theme's navigation.
import { Application } from '@hotwired/stimulus';
import UnitCalendarController from './controllers/unit-calendar_controller';
import BookingWizardController from './controllers/booking-wizard_controller';
import BookingManageController from './controllers/booking-manage_controller';
import ReviewController from './controllers/review_controller';

import './styles/pw-calendar.scss';
import './styles/pw-wizard.scss';

function registerAll(app) {
    app.register('unit-calendar', UnitCalendarController);
    app.register('booking-wizard', BookingWizardController);
    app.register('booking-manage', BookingManageController);
    app.register('review', ReviewController);
}

// Each shortcode renders a `<div data-pw-widget>` host containing the
// server-rendered widget. We attach a Shadow DOM, move the widget inside it,
// inject the widget stylesheet, and start a Stimulus application scoped to that
// shadow subtree. This isolates the widget from the host theme's CSS (and
// vice-versa) — theme rules can't cross the shadow boundary.
function mount(host) {
    // Guard on the shadow root, not just a data flag: after a Turbo navigation the
    // host is a fresh element (no shadow) that must be (re)mounted, while an
    // already-mounted host keeps its shadow and is skipped.
    if (host.shadowRoot || host.dataset.pwMounted) return;
    host.dataset.pwMounted = '1';

    let root = host;

    try {
        const shadow = host.attachShadow({ mode: 'open' });

        let link = null;
        const cssUrl = host.dataset.pwCssUrl;
        if (cssUrl) {
            link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = cssUrl;
            shadow.appendChild(link);
        }

        // Move the server-rendered widget into the shadow root. If it's wrapped
        // in a <template> (so a host-page Stimulus app can't claim the
        // controllers from the light DOM first), clone the template content;
        // otherwise move the live children.
        const mountEl = document.createElement('div');
        mountEl.className = 'pw-shadow-mount';
        mountEl.style.visibility = 'hidden'; // avoid a brief unstyled flash
        const tpl = host.querySelector('template');
        if (tpl) {
            mountEl.appendChild(tpl.content.cloneNode(true));
            tpl.remove();
        } else {
            while (host.firstElementChild) {
                mountEl.appendChild(host.firstElementChild);
            }
        }
        shadow.appendChild(mountEl);

        const reveal = () => { mountEl.style.visibility = ''; };
        if (link) {
            link.addEventListener('load', reveal);
            link.addEventListener('error', reveal);
            setTimeout(reveal, 1500); // safety net if load/error never fire
        } else {
            reveal();
        }

        root = mountEl;
    } catch (e) {
        // Browser without Shadow DOM support: fall back to the light DOM (the
        // head-enqueued widget.css still styles it; isolation is best-effort).
        root = host;
    }

    const app = new Application(root);
    registerAll(app);
    app.start();
}

function init() {
    const hosts = document.querySelectorAll('[data-pw-widget]');
    if (hosts.length) {
        hosts.forEach(mount);
    } else {
        // Back-compat: no host wrapper present (older markup) → observe document.
        registerAll(Application.start());
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

// The embedding site may use Turbo Drive (or Turbolinks), which swaps the <body>
// on navigation without re-running this deferred script — re-mount any fresh
// widget hosts after each visit. No-op where Turbo isn't present.
document.addEventListener('turbo:load', init);
document.addEventListener('turbo:render', init);

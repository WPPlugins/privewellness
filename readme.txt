=== PriveWellness.nl ===
Contributors: privewellness
Tags: booking, wellness, appointments, calendar, availability
Requires at least: 6.0
Tested up to: 7.0
Requires PHP: 7.4
Stable tag: 1.16.2
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

Connect your site to PriveWellness.nl: sync appointments, show availability in a booking calendar, or run your whole website on our theme.

== Description ==

The PriveWellness.nl plugin connects your WordPress site to the PriveWellness platform (https://privewellness.nl). Pick the parts you need:

* **Sync your appointments** — bookings made through PriveWellness.nl appear automatically in your own calendar, and the other way around.
* **Enrich your units** — show the live availability of your rooms in a booking calendar on your own site through a simple shortcode.
* **Power your website** — optionally use the full PriveWellness theme for a complete, ready-made website.

= Booking systems =

The plugin automatically detects the booking system that is active on your site. We keep adding support for more systems.

= How it works =

1. Install and activate the plugin.
2. Generate a pairing code on the settings page and share it with PriveWellness, who connect the site for you.
3. Choose the features you want to use: synchronisation, availability calendar and/or theme.

= Features =

* Two-way synchronisation of appointments
* Automatic detection of your booking system
* Availability calendar via a shortcode, with a configurable accent colour
* Optionally the full PriveWellness theme
* Simple, secure connection

== External services ==

This plugin connects to the PriveWellness platform (privewellness.nl). This connection is required to synchronise appointments and show availability.

What is sent, and when:

* On connecting: the URL of your WordPress site, in order to exchange an API key.
* When a booking is created: customer details (name, email, phone), date/time and staff ID are sent to the PriveWellness platform.
* When fetching staff: names, services and working hours are sent to the PriveWellness platform.

The availability calendar and booking interface shown by the [privewellness_unit_calendar] shortcode — including unit photos and live prices — are served by the PriveWellness platform. The browser only talks to your own site; your site forwards each request to the platform.

The connection is only made after you explicitly link the plugin to your PriveWellness account from the settings page.

Terms of service: https://privewellness.nl/voorwaarden
Privacy policy: https://privewellness.nl/privacybeleid

== Source code and build ==

The booking-calendar widget is the only part of this plugin that uses compiled assets. `assets/dist/widget.js` and `assets/dist/widget.css` are generated with webpack from the human-readable source that ships inside this plugin:

* Source: `assets/src/` — the widget entry point (`widget.js`), the Stimulus controllers and the SCSS stylesheets.
* Build configuration: `webpack.config.js` and `package.json`.

To rebuild the compiled assets from source:

1. `npm install`
2. `npm run build`

This regenerates `assets/dist/widget.js` and `assets/dist/widget.css`. Use `npm run dev` to rebuild on change during development. All third-party libraries (Stimulus, stimulus-use) are pulled in via npm as declared in `package.json`.

== Installation ==

1. Upload the `privewellness` plugin folder to `/wp-content/plugins/`, or install it via Plugins > Add New.
2. Activate the plugin through the Plugins menu in WordPress.
3. Open the PriveWellness.nl menu, copy the pairing code shown there, and share it with PriveWellness.
4. PriveWellness completes the connection from their side; the page updates to "Verbonden" automatically.

== Frequently Asked Questions ==

= Do I need a PriveWellness account? =

Yes. This plugin is a connector to the PriveWellness platform. Without an active account you cannot sync appointments or show availability. See https://privewellness.nl for more information.

= Which booking systems are supported? =

The plugin automatically detects the booking system that is active on your site. We keep adding new integrations.

= What happens when I remove the plugin? =

Deactivating keeps your settings. Permanently deleting the plugin automatically removes all PriveWellness options from your database.

== Screenshots ==

1. Settings page — connection status, detected booking system and the widget accent colour.
2. The booking-calendar widget on a page: pick a date in the availability calendar, with live prices and discounts.

== Changelog ==

= 1.16.2 =
* Fix (Booknetic): een aangepaste dag (special day) waarvan de tijden in Booknetic met seconden zijn opgeslagen, bijvoorbeeld 09:30:00, liet de synchronisatie met PriveWellness.nl mislukken. De tijden worden nu altijd als uren en minuten gelezen.

= 1.16.1 =
* Fix (Booknetic): een boeking via PriveWellness.nl kwam een uur te laat in Booknetic te staan (in de zomertijd twee uur), bijvoorbeeld 22:00–00:00 in plaats van 21:00–23:00. De tijd werd als UTC opgeslagen; hij wordt nu net als in Booknetic zelf omgerekend met de tijdzone van de site. Afspraken die al verkeerd staan, verschuif je één keer met de hand.
* Fix (Booknetic): een afspraak die je in Booknetic maakt of wijzigt, wordt nu meteen in de lokale tijd aan PriveWellness.nl doorgegeven.

= 1.16.0 =
* Nieuw (Booknetic): geblokkeerde tijd wordt nu ook naar PriveWellness.nl gesynchroniseerd — vrije dagen (holidays), aangepaste dagen (special days: gesloten dagen én afwijkende openingstijden met hun pauzes) en de buffer-/schoonmaaktijd rond afspraken. Voorheen telde alleen de afspraak zelf, waardoor een tijd bij PriveWellness vrij kon lijken terwijl Booknetic hem al bezet had.
* Verbeterd (Booknetic): een afspraak die al bezig is blijft geblokkeerd tot hij echt is afgelopen, in plaats van uit de synchronisatie te verdwijnen zodra hij begint.

= 1.15.1 =
* Fix: op een smalle plek op een breed scherm (bijvoorbeeld een smalle zijbalk) brak de widget in de mobiele weergave uit naar de volledige schermbreedte en liep hij over de pagina heen. De uitbraak geldt nu alleen nog op echt smalle schermen.

= 1.15.0 =
* Nieuw: klanten kunnen hun boeking zelf verzetten vanuit "Beheer je boeking" — kies een nieuwe datum en tijd in de kalender, betaal een eventueel prijsverschil plus de herboekingskosten om de wijziging te bevestigen. Een goedkoper tijdslot levert geen terugbetaling op; een aanbetaling blijft op het normale schema staan.

= 1.14.1 =
* Fix: handmatige blokkades zonder klant/betaling leverden een lege waarde op waardoor de synchronisatie voor die site faalde; nu correct afgehandeld.

= 1.14.0 =
* Sync: bezette Bookly/Booknetic-slots worden nu allemaal geblokkeerd op PriveWellness, ook handmatige blokkades zonder klant (voorheen synchroniseerden alleen 'goedgekeurde' klantboekingen, waardoor door de eigenaar geplaatste blokkades het tijdslot openlieten en dubbele boekingen mogelijk maakten).

= 1.13.0 =
* Notities die de eigenaar op PriveWellness bij een boeking plaatst, verschijnen nu ook in Bookly.

= 1.12.11 =
* Boekingswidget op mobiel: witte kaart heeft nu ronde hoeken en wat ruimte onderaan.

= 1.12.10 =
* Boekingswidget op mobiel: wat meer ruimte onder de "Powered by"-tekst op de pagina.

= 1.12.9 =
* Boekingswidget op mobiel: de "Betaal nu"-knop is pas actief als datum, tijdslot en alle contactgegevens zijn ingevuld.

= 1.12.8 =
* Boekingswidget op mobiel: de kalender gebruikt nu de volle breedte op de pagina in plaats van smal ingeklemd te staan.

= 1.12.7 =
* Boekingswidget op mobiel: op de pagina zelf is de "Betaal nu"-balk verborgen (die staat al in het schermvullende scherm) en heeft de kalender iets minder zijmarge.

= 1.12.6 =
* Boekingswidget op mobiel: na het kiezen van een tijdslot springt het invoerveld niet meer weg bij de eerste tik.

= 1.12.5 =
* Boekingswidget op iPhone: het invoerveld springt niet meer weg bij de eerste tik.

= 1.12.4 =
* Boekingswidget op mobiel: schermvullend scherm scrollt weer, en sluiten brengt je terug naar de kalender.

= 1.12.3 =
* Boekingswidget op iPhone: het invoerscherm springt niet meer naar boven bij het invullen van je gegevens.

= 1.12.2 =
* Boekingswidget op iPhone: het invoeren van je gegevens in het schermvullende scherm springt niet meer naar boven.

= 1.12.1 =
* Boekingswidget op mobiel: kleine correcties aan het schermvullende scherm — de titelbalk sluit nu netjes aan bovenaan, het invoeren van je gegevens springt niet meer naar boven, en op de betaalstap staat er nog maar één betaalknop.

= 1.12.0 =
* Boekingswidget op mobiel: na het kiezen van een datum opent het boekingsformulier schermvullend, onafhankelijk van de opmaak van je site. De datum wijzigen kan direct in dat scherm. Op desktop verandert er niets.

= 1.11.3 =
* Boekingswidget op mobiel: de widget blijft in beeld bij het wisselen van stap en de betaalstap toont nog maar één duidelijke betaalknop.

= 1.11.2 =
* Kleine opschoning in de code.

= 1.11.1 =
* Diverse verbeteringen aan de synchronisatie.

= 1.11.0 =
* Diverse verbeteringen aan de boekingswidget.

= 1.10.0 =
* Diverse verbeteringen aan de boekingswidget.

= 1.9.1 =
* Booknetic: bookings made on your own site no longer get stuck on "pending". The sync to PriveWellness now runs after the page has responded instead of blocking the booking/payment request, so it can never delay or interrupt Booknetic's approval (e.g. when WooCommerce confirms the payment). Also fixes newly-created Booknetic appointments not being sent to PriveWellness at all.

= 1.9.0 =
* Booking widget: after you pick a time, the time list collapses to a compact summary with a "Wijzig" button, so the guest-count selection right below it is immediately visible instead of hidden under a long list. The widget no longer auto-selects the first timeslot — you choose one first.

= 1.8.0 =
* Review requests for bookings made through your site now keep the guest on your own domain: the review link in the e-mail opens an on-site review page (four ratings — hygiene, hospitality, location, facilities — on a 1–10 scale) instead of sending the guest to privewellness.nl, matching the on-site "Beheer je boeking" view.

= 1.7.0 =
* Synced bookings now show the customer's chosen arrangement as the appointment's service — matched to your existing booking-system service by name (case-insensitive), including the default arrangement — instead of the generic placeholder service.
* The appointment note now starts with a clear "Boeking via PriveWellness.nl" line.
* Arrangementen show their image in the booking widget.

= 1.6.1 =
* Fix: reliably detect Booknetic across more editions and versions — including Booknetic Pro and split installs whose main file isn't booknetic/init.php — so the booking synchronisation connects correctly instead of falling back to a website-only connection.

= 1.6.0 =
* Fixed timeslots now show their duration next to the time (e.g. "12:00 - 14:00 · 2 uur"), including on the selected slot and in the booking summary.
* Added a duration filter (2u / 2,5u …) above the timeslots when a day offers slots of different lengths, so customers can quickly narrow to the duration they want.

= 1.5.0 =
* Your booking system now receives the full booking: the chosen arrangement, extra's, guest count and the amount paid (full or a deposit) — instead of an empty placeholder appointment.
* New on-site "Beheer je boeking" view: from the confirmation e-mail the customer lands on your own site to see their booking, pay the remaining balance, or cancel (with a clear overview of what they get back).
* Confirmation e-mails for bookings made through your site now use your own logo and name.
* The plugin's admin interface is now translatable, with a bundled Dutch (nl_NL) translation.

= 1.4.0 =
* Clearer guest selection: the "extra guests / children" controls now sit in their own titled "Aantal gasten" card so they stay visible below a long list of timeslots, and each shows the surcharge per extra guest.
* Added a small "Powered by PriveWellness.nl" footer to the widget.

= 1.3.2 =
* Fix: the widget now has a white background on mobile, so it no longer shows the theme's page background through it on a themed site.

= 1.3.1 =
* Fix: the wide (vertical step-rail) widget layout now also engages in the shortcode embed — it previously stayed in the narrow layout regardless of the available width.
* The "Arrangement & extra's" step now appears from the start for units that offer them, instead of popping in after a date is picked.

= 1.3.0 =
* Arrangementen & extra's in the booking widget: when a unit offers packages or add-ons, the widget shows an "Arrangement & extra's" step — pick a package and any extras, with prices and discounts shown throughout and an itemised cost breakdown before you pay.
* Redesigned, fully responsive booking widget: a clear vertical step layout on wider screens and a single-column accordion on mobile — the chosen date collapses to a summary, and timeslot, duration, check-in time and guests use compact dropdowns with a sticky total and pay button.
* Flexible-duration units: choose a duration and check-in time (with voordeeltijd and early-booking discounts) alongside the existing fixed timeslots.
* Smoother step navigation, plus calendar and page-transition fixes.

= 1.2.0 =
* New "Synchronisatie" page under the PriveWellness.nl menu: an audit log of all server-to-server traffic between your site and the PriveWellness platform — bookings received, availability requested, the pairing handshake, and bookings sent back — including rejected (invalid key or signature) attempts. Filter by status, and clear the log when you want. Old entries are pruned automatically.

= 1.1.0 =
* Security hardening: the sync endpoints (bookings, staff appointments, key validation) now require every request to carry a fresh HMAC signature from the PriveWellness platform, on top of the existing connection key. Signed requests expire after 5 minutes, so captured requests cannot be replayed.

= 1.0.0 =
* First public release.
* Two-way synchronisation of appointments with the PriveWellness platform.
* Generate a pairing code and let PriveWellness connect the site for you.
* Availability calendar via the [privewellness_unit_calendar] shortcode, with an embedded booking wizard: pick a unit, date, timeslot and guests, enter details and pay — all in one widget.
* Unit picker with thumbnails when no unit is specified, plus AJAX unit selection (no page reload).
* Discount-aware pricing: voordeeltijd and early-booking (vroegboekkorting) prices in the calendar and slot list.
* Mobile-friendly layout, isolated from the host theme via Shadow DOM (no FontAwesome dependency).
* Adapter architecture for extensibility to more booking systems.

== Upgrade Notice ==

= 1.16.2 =
Booknetic: fixes a failing sync on special days whose times are stored with seconds.

= 1.16.1 =
Booknetic: bookings from PriveWellness.nl were stored one hour late (two in summer time). Update now and move existing PriveWellness.nl appointments to the right time once.

= 1.8.0 =
Review requests for bookings made through your site now open an on-site review page on your own domain (four 1–10 ratings) instead of privewellness.nl. No action needed.

= 1.7.0 =
Synced appointments now reflect the chosen arrangement as the service (matched to your own service), with a clear "Boeking via PriveWellness.nl" note header. Recommended.

= 1.6.1 =
Fixes Booknetic detection for more editions/versions (incl. Booknetic Pro) so booking sync connects correctly. Recommended for Booknetic sites.

= 1.6.0 =
Fixed timeslots now show their duration, with a duration filter on days that mix slot lengths. No action needed.

= 1.5.0 =
Richer booking-system sync (arrangement, extra's, paid amount) and an on-site "Beheer je boeking" view. No action needed.

= 1.4.0 =
Clearer guest selection (a dedicated card with per-guest pricing) and a "Powered by PriveWellness.nl" footer. No action needed.

= 1.3.2 =
Gives the mobile widget a white background so it no longer shows the theme background through. No action needed.

= 1.3.1 =
Fixes the wide widget layout in the shortcode embed and shows the Arrangement step from the start. No action needed.

= 1.3.0 =
A redesigned, responsive booking widget with arrangementen & extra's and flexible-duration units. No action needed; reconnecting is not required.

= 1.2.0 =
Adds a synchronisation audit log under the PriveWellness.nl menu. No action needed; reconnecting is not required.

= 1.1.0 =
Sync endpoints now require signed requests from the PriveWellness platform. No action needed; reconnecting is not required.

= 1.0.0 =
First public release.

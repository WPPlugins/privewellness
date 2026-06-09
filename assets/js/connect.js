document.addEventListener('DOMContentLoaded', function () {
    // Confirm before disconnecting (replaces an inline onclick handler).
    var disconnectBtn = document.getElementById('privewellness-disconnect-btn');
    if (disconnectBtn) {
        disconnectBtn.addEventListener('click', function (e) {
            if (!window.confirm('Weet je het zeker? De koppeling wordt verbroken.')) {
                e.preventDefault();
            }
        });
    }

    // Concierge connect: the pairing code is rendered server-side. While it's
    // shown, spin and poll until PriveWellness has completed the connection from
    // their side, then reload to show the "Verbonden" page.
    if (document.getElementById('privewellness-pairing-code')) {
        startSpinner('privewellness-pairing-spinner');
        pollConnectionStatus();
    }

    function pollConnectionStatus() {
        setInterval(function () {
            var data = new FormData();
            data.append('action', 'privewellness_connection_status');
            data.append('_nonce', privewellnessConnect.ajax_nonce);

            fetch(privewellnessConnect.ajax_url, { method: 'POST', body: data, credentials: 'same-origin' })
                .then(function (r) { return r.json(); })
                .then(function (res) {
                    if (res.success && res.data && res.data.connected) {
                        // Connected from PriveWellness' side — reload to show the
                        // "Verbonden" page.
                        window.location.reload();
                    }
                })
                .catch(function () { /* keep polling */ });
        }, 5000);
    }

    function startSpinner(id) {
        if (!document.getElementById('pw-spinner-style')) {
            var style = document.createElement('style');
            style.id = 'pw-spinner-style';
            style.textContent = '@keyframes rotation { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }';
            document.head.appendChild(style);
        }
        var el = document.getElementById(id);
        if (el) { el.style.animation = 'rotation 1s infinite linear'; }
    }
});

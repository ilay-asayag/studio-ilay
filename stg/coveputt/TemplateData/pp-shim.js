// PlayPerfect page shim — bridges the Unity WebGL instance and the host.
// Unversioned + backward-compatible per webgl-build.md §8: add new methods
// only, never break existing ones.
//
// Two transport modes, selected at init time:
//
//   1. UniWebView mode (production). The bundle is the top-level navigation
//      inside UniWebView. The shim posts outbound JSON via uniwebview://
//      URLs that UniWebView's decidePolicyForNavigationAction intercepts.
//      Envelopes go through a pool of 3 persistent hidden iframes used round-robin
//      (queued, never coalesced); the lossy channels (pp.score, pp.haptic) reuse one
//      persistent hidden iframe each and may drop a message. Documented in
//      webgl-build.md §10.
//
//   2. Launcher mode (dev / QA / remote test harness). The bundle is loaded
//      inside an iframe by the PlayPerfect web launcher (or any other host
//      that owns the parent window). The shim posts outbound JSON via
//      window.parent.postMessage and listens for inbound envelopes the same
//      way. No UniWebView traffic. Auto-selected at init when
//      window.parent !== window — UniWebView always runs us as the top
//      frame, so the detection cannot misfire in production.
//
// Inbound (host -> game) is identical in the two modes: the host calls
// window.PlayPerfectShim.deliver(json), which SendMessages the receiver
// MonoBehaviour on the Unity instance.
//
// Outbound UniWebView channels: envelopes (pp.envelope), the score hot channel
// (pp.score) and, from game-sdk 0.21.0, haptics (pp.haptic). pp.haptic is
// best-effort and OFF until the host switches it on with setHaptics(1) — an app
// that predates it never does, so it receives no haptic traffic. The two lossy
// channels post through their own reused iframe, never through the envelope outbox.
(function () {
    var unityInstance = null;
    var pendingInbound = [];

    var inLauncher = false;
    try { inLauncher = (window.parent !== window); } catch (e) { inLauncher = false; }

    // ─── UniWebView transport (production) ────────────────────────────────

    function postViaIframe(url) {
        var f = document.createElement('iframe');
        f.style.display = 'none';
        document.body.appendChild(f);
        f.src = url;
        setTimeout(function () {
            if (f.parentNode) {
                f.parentNode.removeChild(f);
            }
        }, 0);
    }

    // One persistent hidden iframe per lossy channel: setting `src` on an existing frame costs
    // ~1 ms where appending a fresh iframe costs 9-14 ms. `&n=<seq>` keeps repeated identical
    // URLs navigating. Failures drop the message; a detached frame is recreated on the next send.
    function createLossyPoster() {
        var frame = null;
        var seq = 0;

        // Creates the frame without sending, so the first real send costs ~1 ms. No-op while body is null.
        function prepare() {
            try {
                if (frame && !frame.parentNode) {
                    frame = null;
                }
                if (!frame && document.body) {
                    var f = document.createElement('iframe');
                    f.style.display = 'none';
                    document.body.appendChild(f);
                    frame = f;
                }
            } catch (e) {
                frame = null;
            }
            return frame;
        }

        function post(url) {
            try {
                var f = prepare();
                if (f) {
                    f.src = url + '&n=' + (++seq);
                }
            } catch (e) {
                frame = null;
            }
        }

        post.prepare = prepare;
        return post;
    }

    var postScoreFrame = createLossyPoster();
    var postHapticFrame = createLossyPoster();

    // Event marks for the dev overlay (Tools~/pp-diag/pp-diag.js, not shipped in the template: window.ppDiag is absent
    // unless someone injects it); no-ops unless the overlay is present and on. diagStart() returns
    // the start time of a post to be timed (-1 when the overlay is off); the mark then carries its ms.
    function diagStart() {
        var d = window.ppDiag;
        return d && d.enabled ? performance.now() : -1;
    }

    function diagMark(letter, t0) {
        var d = window.ppDiag;
        if (d) d.mark(letter, t0 >= 0 ? performance.now() - t0 : undefined);
    }

    function diagEnvelope(text, t0) {
        var d = window.ppDiag;
        if (d && d.enabled) {
            d.mark('E', t0 >= 0 ? performance.now() - t0 : undefined);
            if (text.indexOf('score.settle') !== -1) d.mark('R');
        }
    }

    // Envelopes ride a pool of persistent hidden iframes used round-robin: a fresh iframe per envelope
    // stalled the page for 40-1150 ms on device. `&n=<seq>` keeps URLs unique; the host reads `j` up to
    // the next `&` and the JSON is URI-encoded, so it holds no raw `&`. A detached frame is recreated;
    // when that fails the caller falls back to postViaIframe.
    // iframe `src` changes are scheduled navigations, so two sets on one frame in the same task would
    // clobber; the 17 ms pacing keeps envelopes in separate tasks and the pool adds margin.
    var ENVELOPE_FRAMES = 3;

    function createEnvelopePoster() {
        var frames = [];
        var next = 0;
        var seq = 0;

        function frameAt(i) {
            var f = frames[i];
            if (f && !f.parentNode) {
                f = frames[i] = null;
            }
            if (!f && document.body) {
                try {
                    f = document.createElement('iframe');
                    f.style.display = 'none';
                    document.body.appendChild(f);
                    frames[i] = f;
                } catch (e) {
                    f = frames[i] = null;
                }
            }
            return f || null;
        }

        // Creates the frames without sending, off the hot path. No-op while body is null.
        function prepare() {
            for (var i = 0; i < ENVELOPE_FRAMES; i++) {
                frameAt(i);
            }
        }

        // Returns false when no frame could be used; the caller then sends through a fresh iframe.
        function post(url) {
            var i = next;
            next = (next + 1) % ENVELOPE_FRAMES;
            var f = frameAt(i);
            if (!f) {
                return false;
            }
            try {
                f.src = url + '&n=' + (++seq);
                return true;
            } catch (e) {
                frames[i] = null;
                return false;
            }
        }

        post.prepare = prepare;
        return post;
    }

    var postEnvelopeFrame = createEnvelopePoster();

    function postEnvelope(url) {
        if (!postEnvelopeFrame(url)) {
            postViaIframe(url);
        }
    }

    // Score and envelope iframes are made at init, off the hot path (UniWebView mode only).
    function prepareFrames() {
        postScoreFrame.prepare();
        postEnvelopeFrame.prepare();
    }

    if (!inLauncher) {
        if (document.body) {
            prepareFrames();
        } else {
            document.addEventListener('DOMContentLoaded', prepareFrames);
        }
    }

    // Envelopes go out at most one per ~frame (17 ms), round-robin over a small pool of persistent
    // hidden iframes (see createEnvelopePoster).
    //
    // They used to go through postViaTopFrame, i.e. window.top.location.href. There is
    // only ONE top-level navigation slot, so two envelopes produced in the same tick
    // clobber each other and only the last survives. That is not a rare race — it is
    // what every interesting moment looks like: ending a run reports the final score and
    // logs a line right after it, so score.final was silently replaced by the log
    // envelope and the session never ended. Exactly the same swallowed score.settle when
    // a run finished. Envelopes therefore never coalesce: the queue guarantees no two
    // share a tick, and no two consecutive ones share a frame.
    var outbox = [];
    var draining = false;

    // Captured BEFORE forwardConsole() wraps console.warn further down. The wrapped one
    // routes into hostLog, which enqueues — unusable from the queue's own failure path.
    var rawWarn = (window.console && console.warn) ? console.warn.bind(console) : null;

    // `draining` is cleared in exactly one place — when the queue runs dry — so ANY
    // escape from this function that skips the next tick latches it true forever, and
    // sendToHostUniWebView then only ever pushes. postViaIframe touches document.body,
    // which is null while the page is being torn down, so the throw is real: one failed
    // send would silently swallow every score.final and score.settle for the rest of the
    // session. try/finally keeps the pump turning; a bad envelope costs one envelope.
    function drainOutbox() {
        var url = outbox.shift();
        if (url === undefined) {
            draining = false;
            return;
        }

        var t0 = diagStart();
        try {
            postEnvelope(url);
            diagEnvelope(url, t0);
        } catch (e) {
            if (rawWarn) {
                rawWarn('[pp-shim] envelope dropped: ' + (e && e.message ? e.message : e));
            }
        } finally {
            setTimeout(drainOutbox, 17);
        }
    }

    function sendToHostUniWebView(json) {
        outbox.push('uniwebview://pp.envelope?j=' + encodeURIComponent(json));
        if (!draining) {
            draining = true;
            drainOutbox();
        }
    }

    function reportScoreUniWebView(scoreStr) {
        var t0 = diagStart();
        postScoreFrame('uniwebview://pp.score?s=' + encodeURIComponent(scoreStr));
        diagMark('S', t0);
    }

    // ─── Haptics (pp.haptic) ──────────────────────────────────────────────
    // Called by com.playperfect.haptics' PPHaptics.jslib with a preset name.
    // The host decides whether haptics reach it: setHaptics(1) is evaluated by
    // the app after game.ready (and again when the player's setting changes).
    // Until that has run every call is dropped, not queued — start-up cues are
    // not worth replaying late. Never sent in launcher mode.
    var hapticsOn = false;
    var HapticNameMaxLength = 32;

    function setHaptics(on) {
        hapticsOn = !!on;
        if (hapticsOn && !inLauncher) {
            postHapticFrame.prepare();
        }
    }

    function haptic(name) {
        if (!hapticsOn || inLauncher) {
            return;
        }
        if (typeof name !== 'string' || name.length === 0 || name.length > HapticNameMaxLength) {
            return;
        }
        var t0 = diagStart();
        postHapticFrame('uniwebview://pp.haptic?e=' + encodeURIComponent(name));
        diagMark('H', t0);
    }

    // ─── Launcher transport (dev / QA) ────────────────────────────────────

    function postToLauncher(message) {
        try {
            window.parent.postMessage(message, '*');
        } catch (e) {
            console.warn('[pp-shim] failed to postMessage to launcher:', e);
        }
    }

    function sendToHostLauncher(json) {
        var t0 = diagStart();
        postToLauncher({ source: 'pp-shim', type: 'envelope', payload: json });
        diagEnvelope(json, t0);
    }

    function reportScoreLauncher(scoreStr) {
        var t0 = diagStart();
        postToLauncher({ source: 'pp-shim', type: 'score', payload: scoreStr });
        diagMark('S', t0);
    }

    // ─── Common inbound + dispatch ────────────────────────────────────────

    function setUnityInstance(instance) {
        unityInstance = instance;
        var queued = pendingInbound;
        pendingInbound = [];
        for (var i = 0; i < queued.length; i++) {
            deliverToUnity(queued[i]);
        }
        if (inLauncher) {
            postToLauncher({ source: 'pp-shim', type: 'unity-instance-set' });
        }
    }

    function deliverToUnity(json) {
        if (!unityInstance) {
            pendingInbound.push(json);
            return;
        }
        // SendMessage(gameObjectName, methodName, value). PlayPerfectBridge is
        // created by WebViewGameBootstrap at BeforeSceneLoad time; the queue
        // covers the pre-instance window.
        unityInstance.SendMessage('PlayPerfectBridge', 'OnPlatformMessage', json);
    }

    // Outbound dispatch: pick the right transport once at init.
    var sendToHost = inLauncher ? sendToHostLauncher : sendToHostUniWebView;
    var reportScore = inLauncher ? reportScoreLauncher : reportScoreUniWebView;

    // ─── Bulk stash ───────────────────────────────────────────────────────
    // Set by the game (PP_StashBulk), read ONCE by the host through a JS
    // evaluation whose result crosses the native bridge directly. Nothing here
    // goes near a URL, which is the whole point: a URL is a pipe measured in
    // kilobytes before it stops behaving, and a replay is not.
    var bulk = {};

    function stashBulk(key, value) {
        bulk[key] = value;
    }

    // Consuming read: hands the payload over and forgets it, so a page that is
    // reused for a second run cannot serve the previous run's trace, and a
    // multi-megabyte string does not sit in memory for the rest of the session.
    function takeBulk(key) {
        var value = bulk[key];
        delete bulk[key];
        return value === undefined ? '' : value;
    }

    // ─── Page-level logging ───────────────────────────────────────────────
    // A bundle that fails to BOOT never reaches C#, so nothing on the game side
    // can report it: the host sees a web view that loaded a page and then went
    // quiet forever. This is the one channel that works before Unity exists —
    // the same envelope the SDK's own logs travel in, built by hand here.
    function hostLog(level, message) {
        try {
            sendToHost(JSON.stringify({
                v: 1,
                sdk: 'page',
                kind: 'notification',
                method: 'system.log',
                payload: JSON.stringify({
                    level: level || 'info',
                    category: 'page',
                    message: String(message)
                })
            }));
        } catch (e) {
            // Nothing left to report with; the browser console is all that remains.
            if (window.console && console.error) {
                console.error('pp-shim hostLog failed', e);
            }
        }
    }

    // Unity's own runtime writes UNCAUGHT C# exceptions to console.error, and inside a web view
    // there is no console to read them in. A bundle that dies between "instance created" and its
    // first envelope is invisible without this — the host just watches a page that went quiet.
    // Bounded on purpose: the first few lines carry the fault, and a crash loop must not turn into
    // a message flood across the bridge.
    var forwarded = 0;
    var ForwardLimit = 20;

    function forwardConsole(level) {
        var original = console[level];
        console[level] = function () {
            try {
                if (forwarded < ForwardLimit) {
                    forwarded++;
                    var parts = [];
                    for (var i = 0; i < arguments.length; i++) {
                        parts.push(String(arguments[i]));
                    }
                    hostLog(level === 'warn' ? 'warn' : 'error',
                        'page ' + level + ': ' + parts.join(' ').slice(0, 900));
                }
            } catch (e) {
                // Never let logging break the page it is reporting on.
            }

            if (original) {
                original.apply(console, arguments);
            }
        };
    }

    if (window.console) {
        forwardConsole('error');
        forwardConsole('warn');
    }

    window.PlayPerfectShim = {
        hostLog: hostLog,
        stashBulk: stashBulk,
        takeBulk: takeBulk,
        sendToHost: sendToHost,
        reportScore: reportScore,
        setHaptics: setHaptics,
        haptic: haptic,
        setUnityInstance: setUnityInstance,
        deliver: function (json) {
            var t0 = diagStart();
            try {
                deliverToUnity(json);
            } finally {
                diagMark('D', t0);
            }
        }
    };

    // ─── Launcher-only extras ─────────────────────────────────────────────

    if (inLauncher) {
        // Inbound envelopes come from the launcher over postMessage. UniWebView
        // mode receives them via window.PlayPerfectShim.deliver(json) from
        // native code, so no listener is needed there.
        window.addEventListener('message', function (event) {
            var data = event.data;
            if (!data || data.source !== 'pp-launcher') {
                return;
            }
            if (data.type === 'deliver' && typeof data.payload === 'string') {
                deliverToUnity(data.payload);
            }
        });

        postToLauncher({ source: 'pp-shim', type: 'shim-ready' });

        // Mirror browser console output to the launcher so a single panel
        // shows envelope traffic + browser logs side by side. The original
        // console call still runs in the iframe's devtools.
        var levels = ['log', 'info', 'warn', 'error', 'debug'];
        for (var i = 0; i < levels.length; i++) {
            (function (level) {
                var orig = console[level];
                console[level] = function () {
                    try {
                        var parts = [];
                        for (var j = 0; j < arguments.length; j++) {
                            var a = arguments[j];
                            parts.push(typeof a === 'string' ? a : safeStringify(a));
                        }
                        postToLauncher({ source: 'pp-shim', type: 'console', level: level, text: parts.join(' ') });
                    } catch (e) { /* never let logging break the page */ }
                    if (orig) orig.apply(console, arguments);
                };
            })(levels[i]);
        }
    }

    // The boot line: which copy of the template this page runs (pp-stamp.js; webgl-build.md §5).
    var stamp = window.PlayPerfectTemplate;
    hostLog('info', 'shim: boot, template ' + (stamp ? 'sdk ' + stamp.sdk + ' rev ' + stamp.rev : 'unstamped'));

    function safeStringify(v) {
        try { return JSON.stringify(v); } catch (e) { return String(v); }
    }
})();

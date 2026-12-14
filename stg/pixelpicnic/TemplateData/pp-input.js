// PlayPerfect touch-input timing — optional frame alignment of touch events for a Unity WebGL game.
// Load AFTER pp-fps.js and BEFORE pp-shim.js and the Unity loader. Generic: knows nothing about any game.
//
// Modes (template setting PP_INPUT_MODE, window.PlayPerfectConfig.inputMode; ?pptouch=direct|defer overrides it):
//   direct (default)  nothing is wrapped or listened to: the browser delivers touches as it always did.
//   defer             touchstart/touchmove/touchend/touchcancel are caught in the capture phase on window, queued, and
//                     re-dispatched (the SAME event objects, in order, on their original targets) at the start of the
//                     next animation frame, before the game's rAF callback. Unity runs a whole frame inside its touch
//                     handler; this puts that frame in the frame slot instead of shifting it.
// Events pass through untouched until a Web Audio context is 'running' (the user-gesture audio unlock needs the real
// event). A deferred canvas touch is preventDefault-ed here, since Unity's own call would come too late. A queue that
// no animation frame drains (hidden page) is flushed by a 100 ms timer.
//
// requestAnimationFrame chaining (webgl-build.md §2): in defer mode this file wraps window.requestAnimationFrame through an
// accessor. The wrapper forwards to what was installed before it; a later plain assignment (pp-fps.js replacing the
// function inside getContext) is passed DOWN to the layer below, so this wrapper stays in front of it. Ids are returned
// unchanged, so cancelAnimationFrame needs no wrapper. Each wrapper recycles its per-request closure: a frame allocates
// nothing. direct mode installs nothing.
//
// window.PlayPerfectInput = { mode, status, replayed(e), tap, onFlush } — read by the dev overlay Tools~/pp-diag/pp-diag.js (not shipped):
//   replayed(e)   true for an event this file re-dispatched
//   tap(e)        optional callback, called synchronously with every trusted touch event this file swallows
//   onFlush(t0,ms) optional callback after a flush that re-dispatched events (t0 = start time, ms = duration)
(function () {
    'use strict';

    var QUEUE_SAFETY_MS = 100;       // flush even when no animation frame comes (hidden page)
    var TOUCH_TYPES = ['touchstart', 'touchmove', 'touchend', 'touchcancel'];
    var deferOpts = { capture: true, passive: false };

    var api = window.PlayPerfectInput = { mode: 'direct', status: 'direct', replayed: replayed, tap: null, onFlush: null };

    var perfNow = (window.performance && typeof performance.now === 'function')
        ? function () { return performance.now(); }
        : function () { return Date.now(); };

    var redispatched = typeof WeakSet === 'function' ? new WeakSet() : null;
    var qEvents = [], qTargets = [], qLen = 0;
    var qTimer = 0;
    var flushing = false;
    var audioCtxs = [];

    function replayed(e) {
        return !!(redispatched && redispatched.has(e));
    }

    function wantedMode() {
        var q = /[?&]pptouch=([^&#]*)/.exec(window.location.search || '');
        if (q && (q[1] === 'direct' || q[1] === 'defer')) return q[1];
        var cfg = window.PlayPerfectConfig;
        return cfg && cfg.inputMode === 'defer' ? 'defer' : 'direct';
    }

    // ─── Web Audio: has the page been unlocked? ───────────────────────────

    // Remembers every AudioContext the page creates (construct trap only; nothing else changes).
    function trackAudio() {
        try {
            if (typeof Proxy !== 'function' || typeof Reflect !== 'object') return;
            ['AudioContext', 'webkitAudioContext'].forEach(function (name) {
                var Orig = window[name];
                if (typeof Orig !== 'function') return;
                window[name] = new Proxy(Orig, {
                    construct: function (target, args, newTarget) {
                        var c = Reflect.construct(target, args, newTarget);
                        audioCtxs.push(c);
                        return c;
                    },
                });
            });
        } catch (e) { /* defer then never engages: no context is ever seen running */ }
    }

    function audioRunning() {
        for (var i = 0; i < audioCtxs.length; i++) {
            if (audioCtxs[i].state === 'running') return true;
        }
        return false;
    }

    // ─── the queue ────────────────────────────────────────────────────────

    function onDeferTouch(e) {
        try {
            if (!e.isTrusted || redispatched.has(e)) return;
            if (!audioRunning()) {
                if (qLen) flushInput();   // keep order: what was queued goes before this event
                return;
            }
            e.stopImmediatePropagation();
            if (e.cancelable && e.target && e.target.id === 'unity-canvas') e.preventDefault();
            qEvents[qLen] = e;
            qTargets[qLen] = e.target;
            qLen++;
            if (!qTimer) qTimer = setTimeout(flushInput, QUEUE_SAFETY_MS);
            var tap = api.tap;
            if (tap) { try { tap(e); } catch (err) { /* an observer must never break input */ } }
        } catch (err) { /* the event just goes through */ }
    }

    // Called at the start of every wrapped rAF callback (first one wins) and by the safety timer.
    function flushInput() {
        clearTimeout(qTimer);
        qTimer = 0;
        if (flushing || qLen === 0) return;
        flushing = true;
        var t0 = perfNow();
        try {
            for (var i = 0; i < qLen; i++) {
                var ev = qEvents[i], target = qTargets[i];
                qEvents[i] = qTargets[i] = null;
                try {
                    redispatched.add(ev);
                    target.dispatchEvent(ev);
                } catch (err) { /* one bad event must not drop the rest */ }
            }
        } finally {
            qLen = 0;
            flushing = false;
        }
        var done = api.onFlush;
        if (done) { try { done(t0, perfNow() - t0); } catch (err) { /* observer */ } }
    }

    // ─── requestAnimationFrame layer ──────────────────────────────────────

    var below = null;        // what this layer forwards to: the previous requestAnimationFrame
    var belowDesc = null;    // its property descriptor when that was itself an accessor (another layer)
    var pool = [];           // idle slots: one closure per in-flight request, reused

    function newSlot() {
        var s = { cb: null, fn: null };
        s.fn = function (ts) {
            var cb = s.cb;
            s.cb = null;
            pool.push(s);
            if (qLen) flushInput();
            return cb(ts);
        };
        return s;
    }

    function inputRaf(cb) {
        if (typeof cb !== 'function') return below.call(window, cb);
        var s = pool.length ? pool.pop() : newSlot();
        s.cb = cb;
        return below.call(window, s.fn);
    }

    function hookRaf() {
        if (typeof window.requestAnimationFrame !== 'function') return false;
        below = window.requestAnimationFrame;
        belowDesc = Object.getOwnPropertyDescriptor(window, 'requestAnimationFrame') || null;
        if (belowDesc && !belowDesc.get) belowDesc = null;
        Object.defineProperty(window, 'requestAnimationFrame', {
            configurable: true,
            enumerable: true,
            get: function () { return inputRaf; },
            set: function (fn) {
                if (belowDesc && belowDesc.set) belowDesc.set.call(window, fn); else below = fn;
            },
        });
        return true;
    }

    // ─── boot ─────────────────────────────────────────────────────────────

    try {
        if (wantedMode() === 'defer') {
            if (!redispatched) {
                api.status = 'direct (no WeakSet)';
            } else if (!hookRaf()) {
                api.status = 'direct (no requestAnimationFrame)';
            } else {
                trackAudio();
                for (var i = 0; i < TOUCH_TYPES.length; i++) window.addEventListener(TOUCH_TYPES[i], onDeferTouch, deferOpts);
                api.mode = 'defer';
                api.status = 'defer';
            }
        }
    } catch (e) {
        api.mode = 'direct';
        api.status = 'direct (setup threw: ' + (e && e.message ? e.message : e) + ')';
    }
})();

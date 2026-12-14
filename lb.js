// Game Studio Hub leaderboards: saves every finished run automatically.
// A game reports the end of a run with a "studio-score" window event ({ game, score }). This script asks for a
// player name once (shared by every game on this site), then saves each score to the Studio Ilay Firebase
// Realtime Database (project studio-ilay-scores; rules in firebase/database.rules.json). No button, no extra page.
// Scores that can't be sent (offline) wait in localStorage and go out on the next visit.
// Include with: <script src="https://ilay-asayag.github.io/studio-ilay/lb.js" data-game="sky-dunes"></script>
(function () {
  if (window.__studioLb) return;
  window.__studioLb = true;
  var DB = "https://studio-ilay-scores-default-rtdb.firebaseio.com";
  var BOARD = "https://ilay-asayag.github.io/studio-ilay/leaderboards/";
  var NAMES = { "nebula-rush": "Nebula Rush", "sky-dunes": "Sky Dunes", "pixel-picnic": "Pixel Picnic", "sky-swish": "Sky Swish",
    "spin-strike": "Knife Storm", "throne-rock": "Throne Rock", "powder-dash": "Powder Dash", "pearl-tide": "Iron Pack", "iron-pack": "Iron Pack",
    "shatter-score": "Shatter Score", "neon-derby": "Neon Derby", "whack-attack": "Whack Attack", "pop-n-drop": "Pop n Drop" };
  var KEY = "studio.player", QKEY = "studio.queue";
  var me = document.currentScript, GAME = me && me.dataset.game;
  var FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif";

  // Unity WebGL grabs every key on the page (a capture listener on window that cancels the key), so nothing can be
  // typed into a page field. Register first (this runs before the Unity framework finishes loading) and keep keys
  // aimed at a text field away from Unity.
  ["keydown", "keyup", "keypress"].forEach(function (t) {
    window.addEventListener(t, function (e) {
      var el = e.target;
      if (el && el.tagName !== "CANVAS" && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) e.stopImmediatePropagation();
    }, true);
  });

  function load(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } }
  function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
  function newPid() {
    var a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", s = "p_", r = new Uint8Array(16), i;
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(r); else for (i = 0; i < 16; i++) r[i] = Math.random() * 256;
    for (i = 0; i < 16; i++) s += a[r[i] % a.length];
    return s;
  }
  function player() { var p = load(KEY, {}); if (!p.pid) { p.pid = newPid(); store(KEY, p); } return p; }
  function cleanName(v) { return String(v || "").replace(/\s+/g, " ").trim().slice(0, 20); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function send(path, method, body) {
    return fetch(DB + path, { method: method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
  }
  function saveName(name) {
    var p = player(); p.name = name; store(KEY, p);
    return send("/players/" + p.pid + ".json", "PUT", { name: name, at: { ".sv": "timestamp" } }).catch(function () { });
  }

  // ---------------------------------------------------------------- UI
  var toastEl = null, toastTimer = 0;
  function toast(html, ms) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.setAttribute("role", "status");
      toastEl.style.cssText = "position:fixed;left:50%;top:max(12px,env(safe-area-inset-top));transform:translateX(-50%);z-index:2147483646;" +
        "display:flex;align-items:center;gap:10px;padding:9px 14px;border-radius:999px;background:rgba(20,18,22,.92);color:#fff;" +
        "font:600 14px/1.2 " + FONT + ";box-shadow:0 6px 24px rgba(0,0,0,.35);white-space:nowrap;max-width:94vw;overflow:hidden;transition:opacity .25s";
      document.body.appendChild(toastEl);
    }
    toastEl.innerHTML = html;
    toastEl.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (!toastEl) return;
      toastEl.style.opacity = "0";
      var el = toastEl; toastEl = null; setTimeout(function () { el.remove(); }, 300);
    }, ms || 4500);
  }

  var modal = null;
  function askName() {
    if (modal) return;
    var p = player();
    modal = document.createElement("div");
    modal.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(8,6,12,.72);font:16px/1.4 " + FONT;
    modal.innerHTML = '<form style="width:min(340px,88vw);background:#1e1b21;color:#f3f0f5;border-radius:18px;padding:22px;box-shadow:0 20px 60px rgba(0,0,0,.5)">' +
      '<div style="font-weight:800;font-size:21px;margin-bottom:6px">Pick your player name</div>' +
      '<div style="color:#a9a3b0;font-size:14px;margin-bottom:14px">Every run saves to the leaderboard under this name. Same name in all our games.</div>' +
      '<input name="n" maxlength="20" autocomplete="nickname" placeholder="e.g. Ilay" style="box-sizing:border-box;width:100%;font:inherit;font-size:17px;padding:12px 14px;border-radius:12px;border:1px solid #3a3540;background:#141216;color:#fff;outline:none">' +
      '<div data-msg style="color:#a9a3b0;font-size:13px;margin:8px 0 14px">2 to 20 characters.</div>' +
      '<button style="width:100%;font:inherit;font-weight:700;padding:12px;border:0;border-radius:12px;background:#e5372a;color:#fff;cursor:pointer">Save and play</button></form>';
    document.body.appendChild(modal);
    var form = modal.querySelector("form"), input = modal.querySelector("input"), msg = modal.querySelector("[data-msg]");
    input.value = p.name || "";
    // Unity listens for keys on the whole page; keep typing inside the field.
    ["keydown", "keyup", "keypress"].forEach(function (t) { input.addEventListener(t, function (e) { e.stopPropagation(); }); });
    // Unity can swallow Enter before the browser submits the form, so handle it here.
    input.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    setTimeout(function () { input.focus(); }, 50);
    form.addEventListener("submit", function (e) { e.preventDefault(); submit(); });
    function submit() {
      if (!modal) return;
      var n = cleanName(input.value);
      if (n.length < 2) { msg.textContent = "At least 2 characters, please."; msg.style.color = "#ff8a80"; input.focus(); return; }
      modal.remove(); modal = null;
      var canvas = document.querySelector("canvas"); if (canvas) canvas.focus();
      saveName(n).then(function () {
        if (queue().some(function (x) { return x.live; })) flush();
        else { toast("Playing as <b>" + esc(n) + "</b> &middot; scores save automatically", 3000); flush(); }
      });
    }
  }

  // ---------------------------------------------------------------- scores
  function queue() { return load(QKEY, []); }
  function drop(id) { store(QKEY, queue().filter(function (x) { return x.id !== id; })); }
  var flushing = false;
  function flush() {
    var p = player();
    if (flushing || !p.name) return;
    var item = queue()[0];
    if (!item) return;
    flushing = true;
    send("/scores/" + item.g + ".json", "POST", { p: p.pid, n: p.name, s: item.s, t: { ".sv": "timestamp" } }).then(function () {
      drop(item.id); flushing = false;
      if (item.live) announce(item);
      flush();
    }, function (err) {
      flushing = false;
      // 400/401: the database refused this score for good (unknown game, impossible value), so drop it.
      if (/HTTP 40[01]/.test(String(err))) { drop(item.id); flush(); return; }
      if (item.live) toast("Score " + item.s.toLocaleString() + " kept on this device. It saves when you're back online.", 4500);
    });
  }
  function announce(item) {
    var name = NAMES[item.g] || item.g, link = BOARD + "#" + item.g, pid = player().pid;
    fetch(DB + "/scores/" + item.g + '.json?orderBy="s"&limitToLast=10').then(function (r) { return r.json(); }).then(function (top) {
      var rows = Object.keys(top || {}).map(function (k) { return top[k]; }).sort(function (a, b) { return b.s - a.s; });
      var rank = 0;
      for (var i = 0; i < rows.length; i++) if (rows[i].p === pid && rows[i].s === item.s) { rank = i + 1; break; }
      var tag = rank === 1 ? "New #1 on " + esc(name) + "!" : rank ? "#" + rank + " on " + esc(name) : "Saved";
      toast("&#10003; " + tag + " &middot; " + item.s.toLocaleString() +
        ' <a href="' + link + '" target="_blank" rel="noopener" style="color:#ffbe0b;text-decoration:none">Leaderboard &rsaquo;</a>', 5000);
    }).catch(function () { toast("&#10003; Saved &middot; " + item.s.toLocaleString(), 3500); });
  }
  // Test versions (a build copied under .../v/<name>/, or opened with ?tuning=<name>) never post to the real boards.
  var TEST = /\/v\/[^/]+\//.test(location.pathname) || /[?&]tuning=/.test(location.search);
  function report(game, score) {
    var g = GAME || game, s = Math.max(0, Math.floor(+score || 0));
    if (!g || !NAMES[g]) return;
    if (TEST) { toast("Test version &middot; score " + s.toLocaleString() + " not saved to the leaderboard", 3500); return; }
    var q = queue();
    q.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), g: g, s: s, live: true });
    store(QKEY, q.slice(-50));
    if (!player().name) askName(); else flush();
  }

  window.addEventListener("studio-score", function (e) { var d = e.detail || {}; report(d.game, d.score); });
  window.addEventListener("online", flush);
  window.StudioLeaderboard = { changeName: askName, player: player, board: BOARD, report: report };

  function start() {
    store(QKEY, queue().map(function (x) { x.live = false; return x; })); // older queued scores upload quietly
    if (!player().name && !TEST && !(me && me.dataset.prompt === "off")) askName(); else flush();
  }
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();

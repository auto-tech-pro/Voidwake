/* BaneBamage play counter. Add to a game's page, last thing before </body>:
     <script src="bbcount.js" data-game="voidwake" defer></script>
   It tells our own counter that this game is open, while it is on screen, and nothing else:
   no name, account, save, device id or place. If the counter is down or blocked, nothing happens in the game.
   This browser keeps one thing: the last day the game was opened here, so a second visit isn't counted as a second player.
   Your own devices: open the game once with ?count=me on the end of its link (?count=all undoes it). */
(function () {
  'use strict';
  var HOST = window.BBCOUNT_HOST || 'wss://banebamage-counter.banebamage.workers.dev';
  var PING = window.BBCOUNT_PING || 50000, WAIT = window.BBCOUNT_WAIT || 5000, AWAY = 30 * 60000;
  var me = document.currentScript, game = me && me.getAttribute('data-game');
  if (!game || window.__bbcount) { return; }
  window.__bbcount = 1;
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return undefined; } }
  function set(k, v) { try { if (v === null) { localStorage.removeItem(k); } else { localStorage.setItem(k, v); } return true; } catch (e) { return false; } }
  function note(text) {
    try {
      var d = document.createElement('div'); d.textContent = text; d.setAttribute('role', 'status');
      d.style.cssText = 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;max-width:88vw;padding:12px 18px;border-radius:10px;background:#111;color:#fff;font:600 16px/1.4 system-ui,sans-serif;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,.5);pointer-events:none';
      document.body.appendChild(d); setTimeout(function () { d.remove(); }, 9000);
    } catch (e) { }
  }
  try {
    var m = /[?&]count=(me|all)(?=&|$)/.exec(location.search);
    if (m) {
      var ok = set('bbcount:me', m[1] === 'me' ? '1' : null);
      note(!ok ? 'This browser blocks saving, so it can\u2019t be marked as yours.' : m[1] === 'me' ? 'Got it. Your plays on this device are kept out of the player count.' : 'This device counts as a player again.');
      history.replaceState(history.state, '', location.pathname + location.search.replace(m[0], '').replace(/^&/, '?') + location.hash);
    }
  } catch (e) { }
  if (navigator.webdriver && !window.BBCOUNT_TEST && get('bbcount:me') !== '1') { return; }   // robots and test browsers, unless marked with ?count=me
  if (!('WebSocket' in window)) { return; }

  function today() {   // the day in New York, so "today" means the same on every phone
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); } catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  function monday(d) { var t = Date.parse(d + 'T12:00:00Z'); return t - ((new Date(t).getUTCDay() + 6) % 7) * 864e5; }
  function first() {   // 0 never here before, 1 first this week, 2 first today, 3 again today, 9 can't tell
    var k = 'bbcount:' + game, last = get(k), d = today();
    if (last === undefined || !set(k + ':t', '1')) { return 9; }
    set(k + ':t', null);
    if (!/^\d{4}-\d\d-\d\d$/.test(last || '')) { return 0; }
    if (last >= d) { return 3; }
    return monday(last) === monday(d) ? 2 : 1;
  }
  var ws = null, counted = false, hiddenAt = 0, tries = 0, total = 0, beat = 0, timer = 0, code = null;
  function stop() {
    clearTimeout(timer); clearInterval(beat);
    if (ws) { var w = ws; ws = null; w.onclose = w.onopen = w.onerror = null; try { w.close(1000); } catch (e) { } }
  }
  function later(ms) { clearTimeout(timer); timer = setTimeout(go, ms); }
  function go() {
    if (ws || document.hidden || total > 60) { return; }
    total++;
    var back = counted;
    if (!back && code === null) { code = first(); }
    var w, at = '/v1?g=' + encodeURIComponent(game) + '&f=' + code + '&r=' + (back ? 1 : 0) + '&m=' + (get('bbcount:me') === '1' ? 1 : 0);
    try { w = new WebSocket(HOST + at); } catch (e) { return; }
    ws = w;
    w.onopen = function () {
      counted = true; tries = 0; code = 3; set('bbcount:' + game, today());
      beat = setInterval(function () { try { w.send('p'); } catch (e) { } }, PING);
    };
    w.onerror = function () { };
    w.onclose = function () {
      clearInterval(beat); if (ws === w) { ws = null; }
      if (!counted && window.fetch) {   // some schools and offices block sockets: count the play the plain way, once
        counted = true;
        try { fetch(HOST.replace(/^ws/, 'http') + at, { method: 'POST', mode: 'no-cors', keepalive: true }).then(function () { code = 3; set('bbcount:' + game, today()); }, function () { }); } catch (e) { }
      }
      if (++tries <= 4) { later(Math.min(20000 * Math.pow(3, tries - 1), 600000)); }   // 20 s, 1, 3, 9 min, then give up
    };
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { hiddenAt = Date.now(); stop(); return; }
    if (hiddenAt && Date.now() - hiddenAt > AWAY) { counted = false; code = null; }   // back after half an hour: a new play
    later(counted ? 800 : WAIT);
  });
  window.addEventListener('pagehide', function () { hiddenAt = hiddenAt || Date.now(); stop(); });
  window.addEventListener('pageshow', function (e) { if (e.persisted) { later(800); } });
  if (document.readyState === 'complete') { later(WAIT); } else { window.addEventListener('load', function () { later(WAIT); }); }
})();

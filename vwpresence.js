// Voidwake "pilots online" count (Dec 26, Anthony: "a small way and for others who play know how
// many are online in game"). No server of ours and no account: each open game joins a free public
// MQTT message server over a secure websocket and, every 20 s, sends one random id made fresh for
// this visit. Each game counts the ids it heard in the last 50 s, plus itself.
// - Only the random id is sent: no name, save, device or place.
// - Everything received is untrusted: it must match a strict pattern, is only counted (never shown
//   or run), the id list and the message rate are capped. Anyone could add fake ids, so the game
//   uses the number for display only.
// - No connection, a blocked page or no answer yet: window.vwPilots stays -1 and the game shows
//   nothing. A hidden tab or a sleeping phone leaves the count (heartbeats stop).
// The game reads window.vwPilots (-1 = unknown). The future game server can set the same value.
(function () {
	'use strict';
	window.vwPilots = -1;
	if (window.vwPresenceOff) { return; }
	var BROKERS = window.VW_BROKERS || [
		'wss://broker.emqx.io:8084/mqtt',
		'wss://broker.hivemq.com:8884/mqtt',
		'wss://mqtt.eclipseprojects.io:443/mqtt'
	];
	var TOPIC = 'voidwake-bnbm/presence/v1';
	var BEAT = window.VW_BEAT_MS || 20000;       // heartbeat every 20 s
	var STALE = window.VW_STALE_MS || 50000;     // an id not heard for 50 s is gone
	var GATHER = window.VW_GATHER_MS || 6000;    // after joining, listen this long before showing a number
	var MAX_IDS = 2000;                          // never track more ids than this
	var MAX_MSGS = 300;                          // messages handled per 10 s; the rest are dropped
	var RE = /^[hjl]:[0-9a-f]{12}$/;
	function rid(n) {
		var s = '';
		var a = new Uint8Array(n);
		try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < n; i++) { a[i] = Math.floor(Math.random() * 256); } }
		for (var j = 0; j < n; j++) { s += ('0' + a[j].toString(16)).slice(-2); }
		return s;
	}
	var me = rid(6);
	var seen = {};          // id -> last heard (ms)
	var nseen = 0;
	var ws = null, live = false, joinedAt = 0, beatT = null, tickT = null, retryT = null;
	var backoff = 5000, msgs = 0, msgWin = 0, replyAt = 0, replyPending = false;
	var enc = new TextEncoder(), dec = new TextDecoder();

	// ---- tiny MQTT 3.1.1 client: CONNECT, SUBSCRIBE, PUBLISH (QoS 0), PINGREQ ----
	function lenBytes(n) { var out = []; do { var b = n % 128; n = Math.floor(n / 128); if (n > 0) { b |= 128; } out.push(b); } while (n > 0); return out; }
	function str(s) { var b = enc.encode(s); return [b.length >> 8, b.length & 255].concat(Array.prototype.slice.call(b)); }
	function packet(type, body) { return new Uint8Array([type].concat(lenBytes(body.length), body)); }
	function pConnect(cid) { return packet(0x10, str('MQTT').concat([4, 0x02, 0, 60], str(cid))); }
	function pSub(topic) { return packet(0x82, [0, 1].concat(str(topic), [0])); }
	function pPub(topic, msg) { return packet(0x30, str(topic).concat(Array.prototype.slice.call(enc.encode(msg)))); }
	var PING = new Uint8Array([0xC0, 0]);
	function send(b) { try { if (ws && ws.readyState === 1) { ws.send(b); } } catch (e) { } }

	function count() {
		var now = Date.now(), n = 1;
		for (var k in seen) { if (now - seen[k] > STALE) { delete seen[k]; nseen--; } else { n++; } }
		return n;
	}
	function update() {
		if (!live || Date.now() - joinedAt < GATHER) { window.vwPilots = -1; return; }
		window.vwPilots = count();
	}
	function heard(kind, id) {
		if (id === me) { return; }
		if (kind === 'l') { if (seen[id]) { delete seen[id]; nseen--; } update(); return; }
		if (!seen[id]) {
			if (nseen >= MAX_IDS) { return; }
			nseen++;
		}
		seen[id] = Date.now();
		// a new pilot asks who is here: answer a moment later. Several joins close together share
		// one answer, and answers are at least 3 s apart, so fake joins can't make us chatter.
		if (kind === 'j' && !replyPending) {
			replyPending = true;
			var wait = Math.max(300 + Math.random() * 2500, replyAt + 3000 - Date.now());
			setTimeout(function () { replyPending = false; replyAt = Date.now(); send(pPub(TOPIC, 'h:' + me)); }, wait);
		}
		update();
	}
	var rx = new Uint8Array(0);   // bytes of a packet that arrived split across websocket messages
	function onData(buf) {
		var nb = new Uint8Array(buf);
		if (rx.length + nb.length > 65536) { rx = new Uint8Array(0); return; }
		var b = new Uint8Array(rx.length + nb.length);
		b.set(rx, 0); b.set(nb, rx.length);
		var i = 0;
		while (i < b.length) {
			var type = b[i] >> 4, mult = 1, len = 0, j = i + 1, c, cut = false;
			do { if (j >= b.length) { cut = true; break; } c = b[j++]; len += (c & 127) * mult; mult *= 128; } while ((c & 128) && mult < 2097152);
			var end = j + len;
			if (cut || end > b.length) { break; }
			if (type === 2) {          // CONNACK
				if (len >= 2 && b[j + 1] === 0) { joined(); } else { fail(); return; }
			} else if (type === 3 && len < 200) {   // PUBLISH (tiny ones only)
				var tl = (b[j] << 8) | b[j + 1];
				var qos = (b[i] >> 1) & 3;
				var p = j + 2 + tl + (qos ? 2 : 0);
				var now = Date.now();
				if (now - msgWin > 10000) { msgWin = now; msgs = 0; }
				if (++msgs <= MAX_MSGS && p <= end) {
					var m = '';
					try { m = dec.decode(b.subarray(p, end)); } catch (e) { m = ''; }
					if (RE.test(m)) { heard(m.charAt(0), m.slice(2)); }
				}
			}
			i = end;
		}
		rx = b.slice(i);
	}
	function joined() {
		if (live) { return; }
		live = true; joinedAt = Date.now(); backoff = 5000;
		send(pSub(TOPIC));
		send(pPub(TOPIC, 'j:' + me));
		beatT = setInterval(function () { send(pPub(TOPIC, 'h:' + me)); send(PING); }, BEAT);
		tickT = setInterval(update, 2000);
		setTimeout(update, GATHER + 50);
	}
	function stop(sayBye) {
		if (sayBye && live) { send(pPub(TOPIC, 'l:' + me)); }
		live = false; rx = new Uint8Array(0);
		clearInterval(beatT); clearInterval(tickT); beatT = tickT = null;
		if (ws) { var w = ws; ws = null; try { w.onclose = w.onerror = w.onmessage = null; w.close(); } catch (e) { } }
		seen = {}; nseen = 0;
		window.vwPilots = -1;
	}
	function fail() {
		stop(false);
		if (document.hidden) { return; }
		clearTimeout(retryT);
		retryT = setTimeout(start, backoff);
		backoff = Math.min(backoff * 2, 300000);
	}
	function start() {
		clearTimeout(retryT);
		if (ws || document.hidden) { return; }
		// try every server at once; keep the first that answers, close the rest
		var tries = [], won = false, left = BROKERS.length;
		BROKERS.forEach(function (url) {
			var s;
			try { s = new WebSocket(url, ['mqtt']); } catch (e) { if (--left === 0 && !won) { fail(); } return; }
			s.binaryType = 'arraybuffer';
			tries.push(s);
			var to = setTimeout(function () { try { s.close(); } catch (e) { } }, 10000);
			s.onopen = function () { s.send(pConnect('vw_' + rid(6))); };
			s.onmessage = function (ev) {
				if (!won) {
					var b = new Uint8Array(ev.data);
					if (b[0] !== 0x20) { return; }
					won = true; clearTimeout(to); ws = s;
					tries.forEach(function (o) { if (o !== s) { try { o.onclose = o.onerror = o.onmessage = null; o.close(); } catch (e) { } } });
					s.onmessage = function (e2) { onData(e2.data); };
					s.onclose = s.onerror = function () { if (ws === s) { fail(); } };
				}
				if (ws === s) { onData(ev.data); }
			};
			s.onerror = s.onclose = function () { clearTimeout(to); if (!won && --left === 0) { fail(); } };
		});
		if (BROKERS.length === 0) { fail(); }
	}
	document.addEventListener('visibilitychange', function () {
		if (document.hidden) { clearTimeout(retryT); stop(true); }
		else { backoff = 5000; start(); }
	});
	window.addEventListener('pagehide', function () { stop(true); });
	// start after the page has loaded, so it never competes with the game download
	if (document.readyState === 'complete') { setTimeout(start, 3000); }
	else { window.addEventListener('load', function () { setTimeout(start, 3000); }); }
	window.vwPresenceDebug = function () { return { live: live, ids: nseen, me: me }; };
})();

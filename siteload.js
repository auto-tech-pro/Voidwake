(function () {
	const realFetch = window.fetch.bind(window);
	const MAP = {
		'index.wasm': { src: 'engine.wasm.gz.bin', type: 'application/wasm', key: 'engine-4.3-stable', size: 7997635 },
		'index.pck': { parts: 'game.pck.parts.txt', type: 'application/octet-stream' },
	};
	const CACHE = 'voidwake-site-files';
	const prog = { got: 0, total: 0, files: {} };
	function label() {
		let el = document.getElementById('vw-load');
		if (!el) {
			const st = document.getElementById('status');
			if (!st) { return null; }
			el = document.createElement('div');
			el.id = 'vw-load';
			el.style.cssText = 'position:absolute;left:0;right:0;bottom:calc(10% + 28px);text-align:center;'
				+ 'color:#bfe6f5;font:600 15px Arial,sans-serif;text-shadow:0 1px 3px #000;';
			st.appendChild(el);
		}
		return el;
	}
	function show(text) { const el = label(); if (el) { el.textContent = text; } }
	function mb(n) { return (n / 1048576).toFixed(0); }
	function tick() {
		if (prog.total > prog.got) { show('Downloading game files: ' + mb(prog.got) + ' of ' + mb(prog.total) + ' MB'); }
		else { show('Downloading game files: ' + mb(prog.got) + ' MB'); }
	}
	function readCounted(r) {
		if (!r.body || !window.TextDecoder) { return r.text(); }
		const reader = r.body.getReader();
		const dec = new TextDecoder();
		let out = '';
		function pump() {
			return reader.read().then(function (res) {
				if (res.done) { out += dec.decode(); return out; }
				prog.got += res.value.length;
				out += dec.decode(res.value, { stream: true });
				tick();
				return pump();
			});
		}
		return pump();
	}
	function readBytes(r) {
		if (!r.body) { return r.blob(); }
		const reader = r.body.getReader();
		const parts = [];
		function pump() {
			return reader.read().then(function (res) {
				if (res.done) { return new Blob(parts); }
				prog.got += res.value.length;
				parts.push(res.value);
				tick();
				return pump();
			});
		}
		return pump();
	}
	function b64ToBytes(txt) {
		const bin = atob(txt.trim());
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i); }
		return out;
	}
	function gunzip(blob, type) {
		const body = blob.stream().pipeThrough(new DecompressionStream('gzip'));
		return new Response(body, { status: 200, headers: { 'Content-Type': type } });
	}
	function cacheGet(key) {
		try {
			if (!window.caches) { return Promise.resolve(null); }
			return caches.open(CACHE).then(function (c) { return c.match('/vw/' + key); })
				.then(function (r) { return r ? r.blob() : null; }).catch(function () { return null; });
		} catch (e) { return Promise.resolve(null); }
	}
	function cachePut(key, blob, keepPrefix) {
		try {
			if (!window.caches) { return; }
			caches.open(CACHE).then(function (c) {
				return c.keys().then(function (ks) {
					return Promise.all(ks.filter(function (k) {
						return k.url.indexOf('/vw/' + keepPrefix) >= 0 && k.url.indexOf('/vw/' + key) < 0;
					}).map(function (k) { return c.delete(k); }));
				}).then(function () { return c.put('/vw/' + key, new Response(blob)); });
			}).catch(function () {});
		} catch (e) { /* storage not allowed here */ }
	}
	let extraBase = null;
	let extraStarted = false;
	window.vwExtra = { state: 'idle', got: 0, total: 0 };
	function xset(o) { for (const k in o) { window.vwExtra[k] = o[k]; } }
	function xsleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
	function xread(r, onBytes) {
		const reader = r.body.getReader();
		const chunks = [];
		let n = 0;
		function pump() {
			return reader.read().then(function (res) {
				if (res.done) { return new Blob(chunks); }
				chunks.push(res.value); n += res.value.length; onBytes(n);
				return pump();
			});
		}
		return pump();
	}
	function xget(url, i, counts, asText) {
		let wait = 2000;
		function attempt() {
			counts[i] = 0;
			return realFetch(url, { cache: 'no-store' }).then(function (r) {
				if (!r.ok || !r.body) { throw new Error('HTTP ' + r.status); }
				return xread(r, function (n) {
					counts[i] = n;
					xset({ state: 'loading', got: counts.reduce(function (a, b) { return a + b; }, 0) });
				});
			}).then(function (blob) {
				return false ? blob.text().then(function (t) { return new Blob([b64ToBytes(t)]); }) : blob;
			}).catch(function () {
				counts[i] = 0;
				xset({ state: 'retrying' });
				return xsleep(wait).then(function () { wait = Math.min(wait * 2, 30000); return attempt(); });
			});
		}
		return attempt();
	}
	function xlist(base) {
		let wait = 2000;
		function attempt() {
			return realFetch(base + 'extra.pck.parts.txt', { cache: 'no-store' }).then(function (r) {
				if (!r.ok) { throw new Error('HTTP ' + r.status); }
				return r.text();
			}).catch(function () {
				xset({ state: 'retrying' });
				return xsleep(wait).then(function () { wait = Math.min(wait * 2, 30000); return attempt(); });
			});
		}
		return attempt();
	}
	window.vwExtraStart = function () {
		if (extraStarted) { return; }
		extraStarted = true;
		const base = extraBase || location.href.split('?')[0].split('#')[0].replace(/[^\/]*$/, '');
		xset({ state: 'loading' });
		xlist(base).then(function (list) {
			const lines = list.split('\n').map(function (x) { return x.trim(); }).filter(function (x) { return x.length > 0; });
			const ver = (lines.filter(function (x) { return x.indexOf('# v ') === 0; })[0] || '').slice(4);
			const rows = lines.filter(function (x) { return x[0] !== '#'; }).map(function (x) { return x.split(/\s+/); });
			const total = rows.reduce(function (a, x) { return a + Number(x[1] || 0); }, 0);
			xset({ total: total, got: 0 });
			const key = 'xpk-' + (ver || 'nover');
			return (ver ? cacheGet(key) : Promise.resolve(null)).then(function (hit) {
				if (hit) { xset({ got: total, cached: true }); return hit; }
				const counts = rows.map(function () { return 0; });
				return Promise.all(rows.map(function (x, i) { return xget(base + x[0], i, counts, false); })).then(function (blobs) {
					const gz = new Blob(blobs);
					if (ver) { cachePut(key, gz, 'xpk-'); }
					return gz;
				});
			});
		}).then(function (gz) {
			xset({ state: 'unpacking' });
			return gunzip(gz, 'application/octet-stream').arrayBuffer();
		}).then(function (buf) {
			const eng = (typeof engine !== 'undefined') ? engine : null;
			if (!eng || !eng.copyToFS) { throw new Error('engine not ready'); }
			eng.copyToFS('/vwx/extra.pck', buf);
			xset({ state: 'ready', path: '/vwx/extra.pck', got: window.vwExtra.total });
		}).catch(function (e) {
			xset({ state: 'error', msg: String(e) });
			extraStarted = false;
			setTimeout(window.vwExtraStart, 15000);
		});
	};
	window.vwExtraMounted = function () { xset({ state: 'mounted' }); };
	window.fetch = function (input, init) {
		const url = (typeof input === 'string') ? input : (input && input.url) || '';
		const name = url.split('?')[0].split('/').pop();
		const m = MAP[name];
		if (!m) { return realFetch(input, init); }
		const base = url.slice(0, url.lastIndexOf(name));
		if (name === 'index.pck') { extraBase = base; }
		if (m.parts) {
			return realFetch(base + m.parts, { cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (list) {
				const lines = list.split('\n').map(function (x) { return x.trim(); }).filter(function (x) { return x.length > 0; });
				const ver = (lines.filter(function (x) { return x.indexOf('# v ') === 0; })[0] || '').slice(4);
				const rows = lines.filter(function (x) { return x[0] !== '#'; }).map(function (x) { return x.split(/\s+/); });
				const names = rows.map(function (x) { return x[0]; });
				const key = 'pck-' + (ver || 'nover');
				return (ver ? cacheGet(key) : Promise.resolve(null)).then(function (hit) {
					if (hit) { show('Loading saved game files...'); return gunzip(hit, m.type); }
					rows.forEach(function (x) { prog.total += Number(x[1] || 0); });
					tick();
					return Promise.all(names.map(function (n) {
						return realFetch(base + n, init).then(function (r2) {
							if (!r2.ok) { throw new Error('Missing game file ' + n); }
							return readBytes(r2);
						});
					})).then(function (blobs) {
						show('Unpacking...');
						const gz = new Blob(blobs);
						if (ver) { cachePut(key, gz, 'pck-'); }
						return gunzip(gz, m.type);
					});
				});
			});
		}
		return cacheGet(m.key).then(function (hit) {
			if (hit) { return gunzip(hit, m.type); }
			prog.total += m.size;
			return realFetch(base + m.src, init).then(function (r) {
				if (!r.ok) { return r; }
				return readBytes(r).then(function (gz) {
					cachePut(m.key, gz, 'engine-');
					return gunzip(gz, m.type);
				});
			});
		});
	};
})();

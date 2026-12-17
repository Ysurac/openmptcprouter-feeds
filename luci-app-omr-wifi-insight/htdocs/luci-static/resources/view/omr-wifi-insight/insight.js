'use strict';
'require view';
'require fs';
'require uci';
'require poll';
'require dom';

// written every 10 minutes by omr-wifi-acs to /var/run/omr-wifi-acs:
// "time channel own other_wifi non_wifi noise" (per mille, dBm). rpcd
// checks the ACL on the real path, and /var is a link to /tmp
var STATE_DIR = '/tmp/run/omr-wifi-acs/';
var NS = 'http://www.w3.org/2000/svg';
var W = 720, H = 200, PL = 40, PR = 8, PT = 8, PB = 22;

var SERIES = [
	{ key: 'own', label: _('Own traffic') },
	{ key: 'wifi', label: _('Other Wi-Fi networks') },
	{ key: 'nonwifi', label: _('Non-Wi-Fi interference') }
];

var CSS = '\
.wi-root { --wi-surface:#fff; --wi-grid:#e6e6e6; --wi-text2:#666; --wi-s1:#257de0; --wi-s2:#f47230; --wi-s3:#00b894; }\
:root[data-darkmode="true"] .wi-root { --wi-surface:#191919; --wi-grid:#333; --wi-text2:#9c9c9c; --wi-s1:#338ced; --wi-s2:#e76624; --wi-s3:#00a888; }\
@media (prefers-color-scheme: dark) { :root:where(:not([data-darkmode="false"])) .wi-root { --wi-surface:#191919; --wi-grid:#333; --wi-text2:#9c9c9c; --wi-s1:#338ced; --wi-s2:#e76624; --wi-s3:#00a888; } }\
.wi-tiles { display:flex; flex-wrap:wrap; gap:.6em; margin:.5em 0; }\
.wi-tile { flex:1; min-width:150px; padding:.5em .7em; border-radius:4px; background:rgba(128,128,128,.1); }\
.wi-tile b { display:block; font-size:1.4em; }\
.wi-tile small { color:var(--wi-text2); }\
.wi-legend { display:flex; flex-wrap:wrap; gap:1em; margin:.3em 0; }\
.wi-sw { display:inline-block; width:.8em; height:.8em; border-radius:2px; margin-right:.3em; vertical-align:middle; }\
.wi-chart { position:relative; }\
.wi-chart svg { display:block; width:100%; height:auto; background:var(--wi-surface); }\
.wi-chart text { fill:var(--wi-text2); font-size:10px; }\
.wi-tip { position:absolute; display:none; pointer-events:none; padding:.4em .6em; border-radius:4px; background:var(--wi-surface); border:1px solid var(--wi-grid); box-shadow:0 2px 6px rgba(0,0,0,.2); white-space:nowrap; font-size:90%; }\
.wi-root details { margin:.5em 0 1.5em; }';

function pct(pm) { return (pm / 10).toFixed(1) + ' %'; }

function hhmm(ts) {
	var d = new Date(ts * 1000);
	return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
}

function parse(text) {
	return (text || '').trim().split(/\n/).map(function(l) {
		var f = l.trim().split(/\s+/).map(Number);
		if (f.length < 6 || f.some(isNaN))
			return null;
		return { ts: f[0], channel: f[1], own: f[2], wifi: f[3], nonwifi: f[4], noise: f[5] };
	}).filter(Boolean);
}

function svgEl(name, attrs) {
	var e = document.createElementNS(NS, name);
	for (var k in attrs)
		e.setAttribute(k, attrs[k]);
	return e;
}

function tipText(s) {
	return [ E('strong', {}, '%s · %s %d'.format(hhmm(s.ts), _('channel'), s.channel)) ]
		.concat(SERIES.map(function(se, i) {
			return E('div', {}, [ E('span', { 'class': 'wi-sw', 'style': 'background:var(--wi-s%d)'.format(i + 1) }), '%s: %s'.format(se.label, pct(s[se.key])) ]);
		}))
		.concat(s.noise ? [ E('div', {}, '%s: %d dBm'.format(_('Noise floor'), s.noise)) ] : []);
}

// stacked columns, one per 10 minute sample, over the 24 hours up to the last one
function chart(samples) {
	var end = samples[samples.length - 1].ts, start = end - 86400;
	var pw = W - PL - PR, ph = H - PT - PB;
	var cw = Math.max(1, pw * 600 / 86400 - 1);
	var x = function(ts) { return PL + (ts - start) / 86400 * pw; };
	// a quiet channel would be a flat line at 0-100 %: the scale follows the busiest sample
	var peak = Math.max.apply(null, samples.map(function(s) { return s.own + s.wifi + s.nonwifi; }));
	var top = [ 100, 250, 500, 1000 ].filter(function(v) { return v >= peak; })[0] || 1000;
	var y = function(pm) { return PT + ph - Math.min(pm, top) / top * ph; };
	var svg = svgEl('svg', { viewBox: '0 0 %d %d'.format(W, H), role: 'img', 'aria-label': _('Airtime use over the last 24 hours') });

	[0, top / 4, top / 2, top * 3 / 4, top].forEach(function(v) {
		svg.appendChild(svgEl('line', { x1: PL, x2: W - PR, y1: y(v), y2: y(v), stroke: 'var(--wi-grid)', 'stroke-width': 1 }));
		var t = svgEl('text', { x: PL - 4, y: y(v) + 3, 'text-anchor': 'end' });
		t.textContent = (v / 10) + ' %';
		svg.appendChild(t);
	});
	for (var h = 0; h <= 4; h++) {
		var t = svgEl('text', { x: x(start + h * 21600), y: H - 6, 'text-anchor': h == 0 ? 'start' : (h == 4 ? 'end' : 'middle') });
		t.textContent = hhmm(start + h * 21600);
		svg.appendChild(t);
	}

	samples.forEach(function(s) {
		var base = 0, cx = x(s.ts) - cw;
		SERIES.forEach(function(se, i) {
			var v = s[se.key];
			if (v > 0)
				svg.appendChild(svgEl('rect', { x: cx, width: cw, y: y(base + v), height: y(base) - y(base + v), fill: 'var(--wi-s%d)'.format(i + 1) }));
			base += v;
		});
	});

	var cursor = svgEl('line', { y1: PT, y2: PT + ph, stroke: 'var(--wi-text2)', 'stroke-width': 1, visibility: 'hidden' });
	svg.appendChild(cursor);
	var tip = E('div', { 'class': 'wi-tip' });

	function hide() { tip.style.display = 'none'; cursor.setAttribute('visibility', 'hidden'); }
	function show(clientX) {
		var r = svg.getBoundingClientRect();
		var ts = start + ((clientX - r.left) / r.width * W - PL) / pw * 86400;
		var best = null;
		samples.forEach(function(s) { if (!best || Math.abs(s.ts - 300 - ts) < Math.abs(best.ts - 300 - ts)) best = s; });
		// nothing recorded near the pointer: a gap
		if (!best || Math.abs(best.ts - 300 - ts) > 900)
			return hide();
		var cx = x(best.ts) - cw / 2;
		cursor.setAttribute('x1', cx);
		cursor.setAttribute('x2', cx);
		cursor.setAttribute('visibility', 'visible');
		dom.content(tip, tipText(best));
		tip.style.display = 'block';
		var px = cx / W * r.width;
		tip.style.left = (px > r.width / 2 ? px - tip.offsetWidth - 12 : px + 12) + 'px';
		tip.style.top = '8px';
	}
	svg.addEventListener('mousemove', function(ev) { show(ev.clientX); });
	svg.addEventListener('mouseleave', hide);
	svg.addEventListener('touchstart', function(ev) { show(ev.touches[0].clientX); }, { passive: true });
	svg.addEventListener('touchmove', function(ev) { show(ev.touches[0].clientX); }, { passive: true });
	svg.addEventListener('touchend', hide);

	return E('div', { 'class': 'wi-chart' }, [ svg, tip ]);
}

function tile(label, samples, key) {
	var sum = 0, peak = 0;
	samples.forEach(function(s) { sum += s[key]; peak = Math.max(peak, s[key]); });
	return E('div', { 'class': 'wi-tile' }, [
		label, E('b', {}, pct(sum / samples.length)),
		E('small', {}, '%s · %s %s'.format(_('24 h average'), _('peak'), pct(peak)))
	]);
}

function radioView(radio, samples) {
	var band = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' }[uci.get('wireless', radio, 'band')];
	var title = E('h3', {}, band ? '%s (%s)'.format(radio, band) : radio);

	if (!samples.length)
		return E('div', {}, [ title, E('p', { 'class': 'cbi-section-descr' },
			_('No values yet: the first ones appear 10 to 20 minutes after the radio starts.')) ]);

	var last = samples[samples.length - 1];
	var noises = samples.filter(function(s) { return s.noise; });
	return E('div', {}, [
		title,
		E('div', { 'class': 'wi-tiles' }, SERIES.map(function(se) { return tile(se.label, samples, se.key); }).concat([
			E('div', { 'class': 'wi-tile' }, [ _('Noise floor'),
				E('b', {}, last.noise ? '%d dBm'.format(last.noise) : '-'),
				E('small', {}, noises.length ? '%s %d dBm'.format(_('24 h worst'), Math.max.apply(null, noises.map(function(s) { return s.noise; }))) : '') ])
		])),
		E('div', { 'class': 'wi-legend' }, SERIES.map(function(se, i) {
			return E('span', {}, [ E('span', { 'class': 'wi-sw', 'style': 'background:var(--wi-s%d)'.format(i + 1) }), se.label ]);
		})),
		chart(samples),
		E('details', {}, [
			E('summary', {}, _('Show the values')),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [ _('Time'), _('Channel') ].concat(SERIES.map(function(se) { return se.label; }), [ _('Noise floor') ])
					.map(function(h) { return E('th', { 'class': 'th' }, h); }))
			].concat(samples.slice().reverse().map(function(s) {
				return E('tr', { 'class': 'tr' }, [ hhmm(s.ts), s.channel, pct(s.own), pct(s.wifi), pct(s.nonwifi), s.noise ? s.noise + ' dBm' : '-' ]
					.map(function(c) { return E('td', { 'class': 'td' }, String(c)); }));
			})))
		])
	]);
}

return view.extend({
	load: function() {
		return uci.load('wireless');
	},

	radios: function() {
		return uci.sections('wireless', 'wifi-device').filter(function(s) {
			return s.disabled != '1' && /^[A-Za-z0-9_]+$/.test(s['.name']);
		}).map(function(s) { return s['.name']; });
	},

	update: function(box) {
		var radios = this.radios();
		return Promise.all(radios.map(function(r) {
			return L.resolveDefault(fs.read(STATE_DIR + r + '.history'), '');
		})).then(function(texts) {
			dom.content(box, radios.length ? radios.map(function(r, i) { return radioView(r, parse(texts[i])); })
				: E('p', {}, _('No Wi-Fi radio is enabled.')));
		});
	},

	render: function() {
		var box = E('div');
		var root = E('div', { 'class': 'wi-root' }, [
			E('style', {}, CSS),
			E('h2', {}, _('Wi-Fi Insight')),
			E('p', { 'class': 'cbi-section-descr' },
				_('How the airtime of the channel used by each radio was shared, every 10 minutes over the last 24 hours. Non-Wi-Fi interference is radio energy that is not Wi-Fi frames, from microwave ovens, Bluetooth or video senders for example: its source cannot be told apart. The values are lost when the router restarts.')),
			box
		]);
		poll.add(L.bind(this.update, this, box), 60);
		return this.update(box).then(function() { return root; });
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});

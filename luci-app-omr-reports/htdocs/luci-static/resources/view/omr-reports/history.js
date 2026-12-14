'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require uci';
'require network';
'require omr-reports.chart as chart';

var callHistory = rpc.declare({
	object: 'omr-reports',
	method: 'get_history',
	params: [ 'period' ]
});

var callHour = rpc.declare({
	object: 'omr-reports',
	method: 'get_hour',
	params: [ 'date', 'hour' ]
});

/* sel: the hour shown under the chart, { date: 'YYYYMMDD', hour } */
var hosts, state = { period: '24h', dir: 'rx', sel: null }, data = null, hover = {};

function deviceName(mac) {
	return hosts.getHostnameByMACAddr(mac.toUpperCase()) || mac;
}

function bytes(n) {
	return '%1024.2mB'.format(+n || 0);
}

/* the time t (ms) as the router counts it, read with getUTC*(): its days
 * and hours are the ones of the history, whatever the browser's time zone.
 * shortcut: one offset for the whole window, a DST change in the last 24
 * hours shifts the hours before it by one */
function rt(t) {
	return new Date(t + (data ? data.offset : 0) * 1000);
}

function hhmm(t) {
	var d = rt(t);
	return '%02d:%02d'.format(d.getUTCHours(), d.getUTCMinutes());
}

function ymd(t) {
	var d = rt(t);
	return '%04d%02d%02d'.format(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function dateOf(d) {
	return new Date(+d.substr(0, 4), +d.substr(4, 2) - 1, +d.substr(6, 2));
}

function hourText(date, hour) {
	return '%s, %02d:00 – %02d:59'.format(dateOf(date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }), hour, hour);
}

/* 24h: average bit/s of each minute */
function minutes(d, dir) {
	var pts = [];
	d.points.forEach(function(p, i) {
		if (p)
			pts.push({ t: (d.from + i * 60) * 1000, v: p[dir == 'rx' ? 0 : 1] * 8 / 60, top: p[2] });
	});
	return pts;
}

function curve(d, cap, width, select) {
	var from = d.from * 1000, to = from + 1440 * 60000, labels = [], H3 = 3 * 3600000;
	/* a label every 3 hours of the router */
	for (var t = Math.ceil((from + d.offset * 1000) / H3) * H3 - d.offset * 1000; t <= to; t += H3)
		labels.push([ t, hhmm(t) ]);
	return chart.lineChart({
		points: minutes(d, state.dir), from: from, to: to,
		/* a minute without a read: the router was off or the sampler stopped */
		gap: 120000,
		cap: cap, color: chart.COLORS[state.dir], width: width, labels: labels,
		title: state.dir == 'rx' ? _('Download, minute by minute') : _('Upload, minute by minute'),
		hover: hover,
		tip: function(p) {
			return [ E('div', {}, hhmm(p.t)),
				p.top ? E('div', {}, _('mostly %s').format(deviceName(p.top))) : '' ];
		},
		click: function(p) {
			select(ymd(p.t), rt(p.t).getUTCHours());
		}
	});
}

/* 7d, 30d: a column per day, a row per hour; the darker, the more traffic.
 * An hour: [ rx, tx, peak rx, peak tx ] in bytes, peak of one minute */
function grid(days, cap, width, select) {
	var k = state.dir == 'rx' ? 0 : 1, i, j, max = 1, sat = cap ? chart.SATURATED * cap : Infinity;
	var L = 44, T = 4, B = 22, n = days.length, cw = Math.max(8, Math.min(120, Math.floor((width - L - 8) / n))), ch = 14;
	var w = L + n * cw + 8, H = T + 24 * ch + B, color = chart.COLORS[state.dir];
	days.forEach(function(d) { d.hours.forEach(function(h) { if (h) max = Math.max(max, h[k]); }); });
	var cell = function(i, j) {
		var h = days[i].hours[j];
		return h ? { date: days[i].date, hour: j, v: h[k], peak: h[2 + k] * 8 / 60 } : { date: days[i].date, hour: j, v: null };
	};
	var svg = chart.S('svg', { width: w, height: H, tabindex: 0, role: 'img', style: 'display:block;font-size:10px',
		'aria-label': state.dir == 'rx' ? _('Download per hour') : _('Upload per hour') });
	for (j = 0; j < 24; j += 6)
		svg.appendChild(chart.S('text', { x: L - 6, y: T + j * ch + ch - 4, 'text-anchor': 'end', fill: 'currentColor' }, [ '%02d:00'.format(j) ]));
	for (i = 0; i < n; i++) {
		var dt = dateOf(days[i].date);
		if (n <= 7 || i % 5 == 0 || i == n - 1)
			svg.appendChild(chart.S('text', { x: L + i * cw + (cw - 2) / 2, y: H - 6, 'text-anchor': 'middle', fill: 'currentColor' },
				[ n <= 7 ? dt.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }) : String(dt.getDate()) ]));
		for (j = 0; j < 24; j++) {
			var c = cell(i, j), a = { x: L + i * cw, y: T + j * ch, width: cw - 2, height: ch - 2, rx: 2 };
			if (c.v == null) {
				a.fill = 'none';
				a.stroke = 'currentColor';
				a['stroke-opacity'] = 0.08;
			}
			else if (c.peak >= sat)
				a.fill = chart.SATURATED_COLOR;
			else {
				a.fill = color;
				/* a square root: the quiet hours still show apart from empty ones */
				a['fill-opacity'] = (0.1 + 0.9 * Math.sqrt(c.v / max)).toFixed(2);
			}
			svg.appendChild(chart.S('rect', a));
		}
	}
	var mark = chart.S('rect', { width: cw, height: ch, rx: 3, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, visibility: 'hidden' });
	var selMark = chart.S('rect', { width: cw, height: ch, rx: 3, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-dasharray': '3 2', visibility: 'hidden' });
	svg.appendChild(selMark);
	svg.appendChild(mark);
	days.forEach(function(d, i) {
		if (state.sel && state.sel.date == d.date) {
			selMark.setAttribute('x', L + i * cw - 1);
			selMark.setAttribute('y', T + state.sel.hour * ch - 1);
			selMark.setAttribute('visibility', 'visible');
		}
	});

	var tip = chart.tooltip(), at = null;
	var show = function(i, j) {
		at = { i: i, j: j };
		var c = cell(i, j), st = c.v == null ? '' : chart.state(c.peak, cap);
		mark.setAttribute('x', L + i * cw - 1);
		mark.setAttribute('y', T + j * ch - 1);
		mark.setAttribute('visibility', 'visible');
		dom.content(tip, [
			E('strong', {}, c.v == null ? _('No data') : bytes(c.v)), st ? ' · ' + st : '',
			E('div', {}, hourText(c.date, c.hour)),
			c.v == null ? '' : E('div', {}, _('Peak: %s').format(chart.bits(c.peak)))
		]);
		/* the hours of the evening: above the cell, the page goes on below */
		chart.place(tip, L + i * cw + cw / 2, j >= 12 ? T + j * ch - 4 : T + j * ch + ch + 4, w, j >= 12);
	};
	var hide = function() {
		at = null;
		mark.setAttribute('visibility', 'hidden');
		tip.style.display = 'none';
	};
	var cellAt = function(ev) {
		var r = svg.getBoundingClientRect(), i = Math.floor((ev.clientX - r.left - L) / cw), j = Math.floor((ev.clientY - r.top - T) / ch);
		return i >= 0 && i < n && j >= 0 && j < 24 ? { i: i, j: j } : null;
	};
	svg.addEventListener('pointermove', function(ev) { var c = cellAt(ev); c ? show(c.i, c.j) : hide(); });
	svg.addEventListener('pointerleave', hide);
	svg.addEventListener('click', function(ev) { var c = cellAt(ev); if (c) select(days[c.i].date, c.j); });
	svg.addEventListener('focus', function() { show(n - 1, rt(Date.now()).getUTCHours()); });
	svg.addEventListener('blur', hide);
	svg.addEventListener('keydown', function(ev) {
		var d = { ArrowLeft: [ -1, 0 ], ArrowRight: [ 1, 0 ], ArrowUp: [ 0, -1 ], ArrowDown: [ 0, 1 ] }[ev.key];
		if (!at || (!d && ev.key != 'Enter'))
			return;
		ev.preventDefault();
		if (ev.key == 'Enter')
			return select(days[at.i].date, at.j);
		show(Math.max(0, Math.min(n - 1, at.i + d[0])), Math.max(0, Math.min(23, at.j + d[1])));
	});

	var swatch = function(fill, op) {
		return E('span', { style: 'display:inline-block;width:12px;height:12px;border-radius:2px;vertical-align:middle;background:' + fill + ';opacity:' + op });
	};
	return E('div', {}, [
		E('h4', {}, state.dir == 'rx' ? _('Download per hour') : _('Upload per hour')),
		E('div', { style: 'position:relative' }, [ svg, tip ]),
		E('div', { style: 'font-size:90%;display:flex;gap:.4em;align-items:center;flex-wrap:wrap' }, [
			_('Less'), swatch(color, 0.1), swatch(color, 0.4), swatch(color, 0.7), swatch(color, 1), _('More'),
			cap ? E('span', { style: 'margin-left:1em' }, [ swatch(chart.SATURATED_COLOR, 1), ' ', _('Saturated') ]) : ''
		])
	]);
}

/* the saturations, newest first: runs of minutes (24h) or hours */
function journal(d, cap, select) {
	if (!cap)
		return E('p', {}, E('em', {}, _('Set the download and upload speeds of the WANs in the wizard to see when the line is saturated.')));
	var sat = chart.SATURATED * cap, items = [];
	if (d.period == '24h') {
		var run = null;
		minutes(d, state.dir).forEach(function(p) {
			if (p.v < sat)
				return run = null;
			if (run && p.t - run.end <= 60000) {
				run.end = p.t;
				run.n++;
				if (p.v > run.peak.v)
					run.peak = p;
				return;
			}
			items.push(run = { start: p.t, end: p.t, n: 1, peak: p });
		});
		items = items.map(function(r) {
			return [ ymd(r.start), rt(r.start).getUTCHours(), _('%s, %d min, peak %s').format(hhmm(r.start), r.n, chart.bits(r.peak.v)) +
				(r.peak.top ? ', ' + _('mostly %s').format(deviceName(r.peak.top)) : '') ];
		});
	}
	else
		d.days.forEach(function(day) {
			day.hours.forEach(function(h, j) {
				var peak = h ? h[state.dir == 'rx' ? 2 : 3] * 8 / 60 : 0;
				if (peak >= sat)
					items.push([ day.date, j, _('%s, peak %s').format(hourText(day.date, j), chart.bits(peak)) ]);
			});
		});
	items.reverse();
	return E('div', {}, [
		E('h4', {}, _('Saturations')),
		items.length ? E('ul', {}, items.slice(0, 50).map(function(it) {
			return E('li', {}, E('a', { href: '#', click: function(ev) { ev.preventDefault(); select(it[0], it[1]); } }, it[2]));
		})) : E('p', {}, _('None'))
	]);
}

return view.extend({
	load: function() {
		return Promise.all([ network.getHostHints(), uci.load('network') ]);
	},

	select: function(date, hour) {
		state.sel = { date: date, hour: hour };
		this.draw();
		var node = document.getElementById('omr-history-hour');
		return callHour(date, hour).then(function(r) {
			if (!node || !r || r.error)
				return;
			var total = 0;
			r.devices.forEach(function(d) { total += d.rx; });
			dom.content(node, [
				E('h4', {}, _('At that moment: %s').format(hourText(date, hour))),
				E('table', { 'class': 'table' }, [
					E('tr', { 'class': 'tr table-titles' }, [ _('Device'), _('Download'), _('Upload'), _('Share of the download') ].map(function(t) {
						return E('th', { 'class': 'th' }, t);
					}))
				].concat(r.devices.length ? r.devices.map(function(d) {
					return E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td', 'data-title': _('Device') }, deviceName(d.id)),
						E('td', { 'class': 'td', 'data-title': _('Download') }, bytes(d.rx)),
						E('td', { 'class': 'td', 'data-title': _('Upload') }, bytes(d.tx)),
						E('td', { 'class': 'td', 'data-title': _('Share of the download') }, chart.share(d.rx, total))
					]);
				}) : [ E('tr', { 'class': 'tr placeholder' }, [ E('td', { 'class': 'td' }, _('No data')) ]) ]))
			]);
		});
	},

	draw: function() {
		var node = document.getElementById('omr-history-body');
		if (!node)
			return;
		if (!data || data.error)
			return dom.content(node, E('div', { 'class': 'alert-message warning' },
				_('The history needs the traffic reports: enable them in the Reports tab.')));
		var cap = chart.capacity()[state.dir], width = node.clientWidth || 800, select = L.bind(this.select, this);
		var hourNode = document.getElementById('omr-history-hour');
		dom.content(node, [
			data.period == '24h' ? curve(data, cap, width, select) : grid(data.days, cap, width, select),
			journal(data, cap, select)
		]);
		if (!state.sel && hourNode)
			dom.content(hourNode, E('p', { 'class': 'cbi-section-descr' }, _('Click the chart to see the devices of that hour.')));
	},

	refresh: function() {
		return L.resolveDefault(callHistory(state.period), null).then(L.bind(function(r) {
			data = r;
			this.draw();
		}, this));
	},

	render: function(data) {
		hosts = data[0];
		var self = this;
		var sel = function(opts, key) {
			return E('select', { 'class': 'cbi-input-select', change: function(ev) {
				state[key] = ev.target.value;
				hover.x = null;
				key == 'period' ? self.refresh() : self.draw();
			} }, opts.map(function(o) { return E('option', { value: o[0], selected: o[0] == state[key] ? '' : null }, o[1]); }));
		};
		poll.add(L.bind(this.refresh, this), 60);
		window.setTimeout(L.bind(this.refresh, this), 0);
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Traffic history')),
			E('div', { 'class': 'cbi-map-descr' }, _('The traffic of the LAN devices, read each minute: the last 24 hours minute by minute, 7 or 30 days hour by hour. Traffic handled by flow offloading (Network > Firewall) is not seen.')),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { style: 'display:flex;flex-wrap:wrap;gap:.5em;align-items:center;margin-bottom:1em' }, [
					sel([ [ '24h', _('24 hours') ], [ '7d', _('7 days') ], [ '30d', _('30 days') ] ], 'period'),
					sel([ [ 'rx', _('Download') ], [ 'tx', _('Upload') ] ], 'dir')
				]),
				E('div', { id: 'omr-history-body' }, E('em', { 'class': 'spinning' }, _('Loading…'))),
				E('div', { id: 'omr-history-hour' })
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});

'use strict';
'require view';
'require dom';
'require poll';
'require rpc';
'require uci';
'require ui';
'require network';
'require omr-reports.chart as chart';

var callLive = rpc.declare({
	object: 'omr-reports',
	method: 'live'
});

var callSetName = rpc.declare({
	object: 'omr-reports',
	method: 'set_name',
	params: [ 'mac', 'name' ]
});

/* dBm under which a Wi-Fi signal is weak */
var WEAK = -75;
var INTERVAL = 5;
/* the charts show the last 10 minutes */
var WINDOW = 600000;

/* hist: { t, rx, tx (bit/s), top: { rx, tx } } of each read, hover: pointer x per chart */
var hosts, prev = null, hist = [], hover = { rx: {}, tx: {} };

function deviceName(mac) {
	return hosts.getHostnameByMACAddr(mac.toUpperCase()) || mac;
}

/* the vendor class of its DHCP request: what the device says it runs */
function system(vc) {
	var m;
	if (!vc)
		return '';
	if ((m = vc.match(/^android-dhcp-(\d+)/i)))
		return 'Android ' + m[1];
	if (/^MSFT /.test(vc))
		return 'Windows';
	if ((m = vc.match(/^dhcpcd-[^:]*:([A-Za-z]+)/)))
		return m[1];
	if (/^udhcp /.test(vc))
		return 'Linux';
	return vc;
}

/* the locally administered bit: a random address, no maker behind it */
function isPrivate(mac) {
	return (parseInt(mac.substr(0, 2), 16) & 2) != 0;
}

function rename(mac) {
	var input = E('input', { 'class': 'cbi-input-text', type: 'text', maxlength: 63, style: 'width:100%',
		value: hosts.getHostnameByMACAddr(mac.toUpperCase()) || '' });
	var err = E('div');
	var save = function() {
		var name = input.value.trim().replace(/\s+/g, '-');
		return callSetName(mac, name).then(function(r) {
			if (r && r.error)
				throw r.error == 'name in use' ? _('Another device already has this name.') : _('Use letters, digits and hyphens only.');
			return network.flushCache().then(function() { return network.getHostHints(); });
		}).then(function(h) {
			hosts = h;
			ui.hideModal();
		}).catch(function(e) {
			dom.content(err, E('p', { 'class': 'alert-message error' }, String(e.message || e)));
		});
	};
	input.addEventListener('keydown', function(ev) { if (ev.key == 'Enter') save(); });
	ui.showModal(_('Rename %s').format(deviceName(mac)), [
		E('p', {}, _('The name is kept as the DHCP name of this address (Network > DHCP and DNS > Static Leases), so every page shows it. Leave it empty to drop it: the name the device gives comes back at its next DHCP renewal.')),
		input, err,
		E('div', { 'class': 'right' }, [
			E('button', { 'class': 'btn', click: ui.hideModal }, _('Cancel')), ' ',
			E('button', { 'class': 'btn cbi-button-action', click: ui.createHandlerFn(null, save) }, _('Save'))
		])
	]);
	input.focus();
}

function deviceCell(d) {
	var name = deviceName(d.mac);
	var info = [ name != d.mac ? d.mac : '', isPrivate(d.mac) ? _('private address') : '', system(d.dhcp) ].filter(Boolean).join(' · ');
	return [
		E('a', { href: '#', title: _('Rename'), style: 'font-weight:bold',
			click: function(ev) { ev.preventDefault(); rename(d.mac); } }, name + ' \u270e'),
		info ? E('br') : '', info ? E('small', { style: 'opacity:.75' }, info) : ''
	];
}

function band(ghz) {
	var f = parseFloat(ghz);
	return !f ? '' : f < 3 ? '2.4 GHz' : f < 5.9 ? '5 GHz' : '6 GHz';
}

/* mac: { band, signal } of the stations of the router's Wi-Fi */
function loadWifi() {
	return L.resolveDefault(network.getWifiNetworks(), []).then(function(nets) {
		return Promise.all(nets.map(function(net) {
			return L.resolveDefault(net.getAssocList(), []).then(function(list) {
				return list.map(function(s) {
					return { mac: String(s.mac).toLowerCase(), band: band(net.getFrequency()), signal: s.signal };
				});
			});
		}));
	}).then(function(lists) {
		var w = {};
		lists.forEach(function(l) { l.forEach(function(s) { w[s.mac] = s; }); });
		return w;
	});
}

function wifiText(s) {
	if (!s)
		return '-';
	var t = [ s.band, s.signal ? '%d dBm'.format(s.signal) : '' ].filter(Boolean).join(', ');
	return s.signal && s.signal < WEAK ? _('%s (weak)').format(t) : t;
}

/* the rates between two reads; a total that went down counts as 0 */
function rates(cur, now) {
	var list = [];
	for (var mac in cur.devices) {
		var d = cur.devices[mac], p = prev && prev.devices[mac], dt = prev ? (now - prev.time) / 1000 : 0;
		list.push({
			mac: mac, ip: d.ip, dhcp: d.dhcp,
			rx: p && dt > 0 ? Math.max(0, d.rx - p.rx) / dt : null,
			tx: p && dt > 0 ? Math.max(0, d.tx - p.tx) / dt : null
		});
	}
	return list.sort(function(a, b) { return ((b.rx || 0) + (b.tx || 0)) - ((a.rx || 0) + (a.tx || 0)) || a.mac.localeCompare(b.mac); });
}

function lineStatus(list) {
	var tot = { rx: 0, tx: 0 }, cap = chart.capacity();
	list.forEach(function(d) { tot.rx += d.rx || 0; tot.tx += d.tx || 0; });
	var text = _('Download %s, upload %s').format(chart.rate(tot.rx), chart.rate(tot.tx));
	if (!cap.rx && !cap.tx)
		return E('p', {}, [ text, E('br'), E('em', {}, _('Set the download and upload speeds of the WANs in the wizard to see when the line is saturated.')) ]);
	var share = Math.max(cap.rx ? tot.rx * 8 / cap.rx : 0, cap.tx ? tot.tx * 8 / cap.tx : 0);
	var cls = share >= chart.SATURATED ? 'danger' : share >= chart.LOADED ? 'warning' : 'success';
	var top = list[0] && (list[0].rx || list[0].tx) ? list[0] : null;
	return E('div', { 'class': 'alert-message ' + cls }, [
		E('strong', {}, '%s (%d%%)'.format(chart.state(share, 1), Math.round(share * 100))), ' · ', text,
		share >= chart.LOADED && top ? ' · ' + _('mostly %s').format(deviceName(top.mac)) : ''
	]);
}

function lineChart(dir, title, cap, width) {
	var now = hist.length ? hist[hist.length - 1].t : Date.now();
	return chart.lineChart({
		points: hist.map(function(s) { return { t: s.t, v: s[dir], top: s.top[dir] }; }),
		from: now - WINDOW, to: now,
		/* more than two reads missed (hidden tab, router away) */
		gap: 3 * INTERVAL * 1000,
		cap: cap, color: chart.COLORS[dir], title: title, width: width,
		labels: [ [ now - WINDOW, _('10 min ago') ], [ now, _('now') ] ],
		hover: hover[dir],
		tip: function(p) {
			return [ E('div', {}, new Date(p.t).toLocaleTimeString()), p.top ? E('div', {}, _('mostly %s').format(deviceName(p.top))) : '' ];
		}
	});
}

function render(list, wifi, width) {
	var total = 0, cap = chart.capacity();
	list.forEach(function(d) { total += d.rx || 0; });
	var cw = width >= 700 ? (width - 16) / 2 : width;
	var rows = list.map(function(d) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td', 'data-title': _('Device') }, deviceCell(d)),
			E('td', { 'class': 'td', 'data-title': _('IP address') }, d.ip),
			E('td', { 'class': 'td', 'data-title': _('Wi-Fi') }, wifiText(wifi[d.mac])),
			E('td', { 'class': 'td', 'data-title': _('Download') }, d.rx == null ? '…' : chart.rate(d.rx)),
			E('td', { 'class': 'td', 'data-title': _('Upload') }, d.tx == null ? '…' : chart.rate(d.tx)),
			E('td', { 'class': 'td', 'data-title': _('Share of the download') }, chart.share(d.rx, total))
		]);
	});
	if (!rows.length)
		rows = [ E('tr', { 'class': 'tr placeholder' }, [ E('td', { 'class': 'td' }, _('No data')) ]) ];
	return [
		lineStatus(list),
		E('div', { style: 'display:flex;flex-wrap:wrap;gap:16px;margin-bottom:1em' }, [
			lineChart('rx', _('Download'), cap.rx, cw),
			lineChart('tx', _('Upload'), cap.tx, cw)
		]),
		E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [ _('Device'), _('IP address'), _('Wi-Fi'), _('Download'), _('Upload'), _('Share of the download') ].map(function(t) {
				return E('th', { 'class': 'th' }, t);
			}))
		].concat(rows))
	];
}

return view.extend({
	load: function() {
		return Promise.all([ network.getHostHints(), uci.load('network') ]);
	},

	update: function(node) {
		return Promise.all([ L.resolveDefault(callLive(), null), loadWifi() ]).then(function(r) {
			var cur = r[0], now = Date.now();
			/* the first poll right after the first read: a rate over a few ms */
			if (prev && now - prev.time < 1000)
				return;
			if (!cur || cur.error) {
				prev = null;
				dom.content(node, E('div', { 'class': 'alert-message warning' },
					_('The live rate needs the traffic reports: enable them in the Reports tab.')));
				return;
			}
			var list = rates(cur, now), s = { t: now, rx: 0, tx: 0, top: {} }, max = {};
			prev = { time: now, devices: cur.devices };
			list.forEach(function(d) {
				[ 'rx', 'tx' ].forEach(function(k) {
					s[k] += (d[k] || 0) * 8;
					if ((d[k] || 0) > (max[k] || 0)) {
						max[k] = d[k];
						s.top[k] = d.mac;
					}
				});
			});
			/* the first read has no rate yet */
			if (list.some(function(d) { return d.rx != null; }))
				hist.push(s);
			while (hist.length && now - hist[0].t > WINDOW)
				hist.shift();
			dom.content(node, render(list, r[1], node.clientWidth || 600));
		});
	},

	render: function(data) {
		hosts = data[0];
		var node = E('div', {}, E('em', { 'class': 'spinning' }, _('Loading…')));
		poll.add(L.bind(this.update, this, node), INTERVAL);
		this.update(node);
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Live traffic')),
			E('div', { 'class': 'cbi-map-descr' }, _('Rate of each LAN device, updated every %d seconds. Traffic handled by flow offloading (Network > Firewall) is not seen.').format(INTERVAL)),
			E('div', { 'class': 'cbi-section' }, node)
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});

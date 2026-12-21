'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require network';

var callReport = rpc.declare({
	object: 'omr-reports',
	method: 'get_report',
	params: [ 'period', 'date', 'device' ]
});

var callStatus = rpc.declare({
	object: 'omr-reports',
	method: 'status'
});

var hosts, state = { period: 'day', date: '', device: '' }, report = null;

function bytes(n) {
	return '%1024.2mB'.format(+n || 0);
}

function ymd(d) {
	return d.replace(/-/g, '');
}

function isoDate(d) {
	return d.substr(0, 4) + '-' + d.substr(4, 2) + '-' + d.substr(6, 2);
}

function deviceName(id) {
	var name = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(id) ? hosts.getHostnameByMACAddr(id.toUpperCase()) : hosts.getHostnameByIPAddr(id);
	return name || id;
}

function seriesLabel(s) {
	if (s.length == 6)
		return new Date(+s.substr(0, 4), +s.substr(4, 2) - 1, 1).toLocaleDateString(undefined, { month: 'short' });
	return state.period == 'month' ? s.substr(6, 2) : new Date(+s.substr(0, 4), +s.substr(4, 2) - 1, +s.substr(6, 2)).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
}

/* columns: [ title, value of a row, is a size ] */
function table(cols, rows, onclick) {
	var head = E('tr', { 'class': 'tr table-titles' }, cols.map(function(c) {
		return E('th', { 'class': 'th' }, c[0]);
	}));
	var body = rows.map(function(r) {
		var tr = E('tr', { 'class': 'tr' }, cols.map(function(c) {
			var v = c[1](r);
			return E('td', { 'class': 'td', 'data-title': c[0] }, c[2] ? bytes(v) : (v == null ? '' : String(v)));
		}));
		if (onclick) {
			tr.style.cursor = 'pointer';
			tr.addEventListener('click', function() { onclick(r); });
		}
		return tr;
	});
	if (!rows.length)
		body = [ E('tr', { 'class': 'tr placeholder' }, [ E('td', { 'class': 'td' }, _('No data')) ]) ];
	return E('table', { 'class': 'table' }, [ head ].concat(body));
}

function chart(series) {
	var max = 1, w = 100 / Math.max(series.length, 7), bars = [];
	series.forEach(function(s) { max = Math.max(max, s.rx + s.tx); });
	series.forEach(function(s, i) {
		var hr = 160 * s.rx / max, ht = 160 * s.tx / max, x = i * w;
		var title = '%s: %s %s, %s %s'.format(seriesLabel(s.label), _('Download'), bytes(s.rx), _('Upload'), bytes(s.tx));
		bars.push(E('rect', { x: x + w * 0.1 + '%', y: 180 - hr - ht, width: w * 0.8 + '%', height: ht, fill: '#c97d12' }, [ E('title', {}, title) ]));
		bars.push(E('rect', { x: x + w * 0.1 + '%', y: 180 - hr, width: w * 0.8 + '%', height: hr, fill: '#4a90d9' }, [ E('title', {}, title) ]));
		bars.push(E('text', { x: x + w / 2 + '%', y: 196, 'text-anchor': 'middle', 'font-size': 10, fill: 'currentColor' }, seriesLabel(s.label)));
	});
	var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('width', '100%');
	svg.setAttribute('height', '200');
	svg.setAttribute('role', 'img');
	svg.setAttribute('aria-label', _('Traffic per period'));
	bars.forEach(function(b) { svg.appendChild(svgNode(b)); });
	return E('div', {}, [
		svg,
		E('div', { 'style': 'font-size:90%' }, [
			E('span', { 'style': 'color:#4a90d9' }, '■ '), _('Download'), ' ',
			E('span', { 'style': 'color:#c97d12' }, '■ '), _('Upload'),
			' — ', _('Max: %s').format(bytes(max))
		])
	]);
}

/* E() makes HTML elements: copy them into the SVG namespace */
function svgNode(el) {
	var n = document.createElementNS('http://www.w3.org/2000/svg', el.tagName.toLowerCase());
	for (var i = 0; i < el.attributes.length; i++)
		n.setAttribute(el.attributes[i].name, el.attributes[i].value);
	el.childNodes.forEach(function(c) {
		n.appendChild(c.nodeType == 1 ? svgNode(c) : document.createTextNode(c.textContent));
	});
	return n;
}

function sections(r) {
	return [
		[ _('Devices'), [ _('Device'), _('IP address'), _('MAC address'), _('Download'), _('Upload') ], r.devices.map(function(d) {
			return [ deviceName(d.id), d.ip, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(d.id) ? d.id : '', d.rx, d.tx ];
		}), [ 3, 4 ] ],
		[ _('Applications'), [ _('Application'), _('Category'), _('Download'), _('Upload') ], r.apps.map(function(a) {
			return [ a.app, a.category, a.rx, a.tx ];
		}), [ 2, 3 ] ],
		[ _('Categories'), [ _('Category'), _('Download'), _('Upload') ], r.categories.map(function(c) {
			return [ c.category, c.rx, c.tx ];
		}), [ 1, 2 ] ],
		[ _('Websites'), [ _('Website'), _('Traffic'), _('Connections'), _('Last seen') ], r.hosts.map(function(h) {
			return [ h.host, h.bytes, h.flows, h.last ? new Date(h.last * 1000).toLocaleString() : '' ];
		}), [ 1 ] ]
	];
}

function title(r) {
	return _('Traffic report %s - %s').format(isoDate(r.from), isoDate(r.to)) + (r.device ? ' (' + deviceName(r.device) + ')' : '');
}

function download(name, type, text) {
	var a = E('a', { href: URL.createObjectURL(new Blob([ text ], { type: type })), download: name });
	document.body.appendChild(a);
	a.click();
	setTimeout(function() { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function exportCSV() {
	var q = function(v) { v = String(v == null ? '' : v); return /[",\n;]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
	var out = [ q(title(report)) ];
	sections(report).forEach(function(s) {
		out.push('', q(s[0]), s[1].map(q).join(','));
		s[2].forEach(function(row) { out.push(row.map(q).join(',')); });
	});
	download('traffic-%s-%s.csv'.format(report.from, report.to), 'text/csv', out.join('\n') + '\n');
}

function exportHTML() {
	var esc = function(v) { return String(v == null ? '' : v).replace(/[&<>"]/g, function(c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
	var html = '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(title(report)) + '</title>' +
		'<style>body{font-family:sans-serif}table{border-collapse:collapse;margin-bottom:1em}td,th{border:1px solid #ccc;padding:2px 8px;text-align:left}</style></head><body>' +
		'<h1>' + esc(title(report)) + '</h1><p>' + esc(_('Total: %s received, %s sent').format(bytes(report.total.rx), bytes(report.total.tx))) + '</p>';
	sections(report).forEach(function(s) {
		html += '<h2>' + esc(s[0]) + '</h2><table><tr>' + s[1].map(function(h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr>';
		s[2].forEach(function(row) {
			html += '<tr>' + row.map(function(v, i) { return '<td>' + esc(s[3].indexOf(i) >= 0 ? bytes(v) : v) + '</td>'; }).join('') + '</tr>';
		});
		html += '</table>';
	});
	download('traffic-%s-%s.html'.format(report.from, report.to), 'text/html', html + '</body></html>\n');
}

return view.extend({
	load: function() {
		return Promise.all([
			network.getHostHints(),
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callReport('day', '', ''), null)
		]);
	},

	refresh: function() {
		var self = this;
		return callReport(state.period, state.date, state.device).then(function(r) {
			if (!r || r.error) {
				ui.addNotification(null, E('p', (r && r.error) || _('The report could not be read')));
				return;
			}
			report = r;
			var node = document.getElementById('omr-reports-body');
			if (node)
				node.replaceWith(self.renderReport());
		});
	},

	renderReport: function() {
		var self = this, r = report;
		if (!r)
			return E('div', { id: 'omr-reports-body' }, E('em', {}, _('No data')));
		state.date = state.date || r.to;

		var period = E('select', { 'class': 'cbi-input-select', 'change': function(ev) { state.period = ev.target.value; self.refresh(); } }, [
			[ 'day', _('Day') ], [ 'week', _('Week') ], [ 'month', _('Month') ], [ 'year', _('Year') ]
		].map(function(p) { return E('option', { value: p[0], selected: p[0] == state.period ? '' : null }, p[1]); }));
		var date = E('input', { 'class': 'cbi-input-text', type: 'date', value: isoDate(state.date),
			'change': function(ev) { if (ev.target.value) { state.date = ymd(ev.target.value); self.refresh(); } } });
		var device = E('select', { 'class': 'cbi-input-select', 'change': function(ev) { state.device = ev.target.value; self.refresh(); } },
			[ E('option', { value: '' }, _('All devices')) ].concat(r.devices.map(function(d) {
				return E('option', { value: d.id, selected: d.id == state.device ? '' : null }, deviceName(d.id) + (d.ip ? ' (' + d.ip + ')' : ''));
			})));

		var s = sections(r);
		var blocks = s.map(function(sec, i) {
			var cols = sec[1].map(function(h, j) {
				return [ h, function(row) { return row[j]; }, sec[3].indexOf(j) >= 0 ];
			});
			var click = i == 0 ? function(row) { state.device = r.devices[s[0][2].indexOf(row)].id; self.refresh(); } : null;
			var note = i == 3 ? E('p', { 'class': 'cbi-section-descr' }, _('Websites are kept for 31 days, from %s.').format(isoDate(r.host_from))) : '';
			if (i == 0 && r.device)
				return '';
			return E('div', { 'class': 'cbi-section' }, [ E('h3', {}, sec[0]), note, table(cols, sec[2], click) ]);
		});

		return E('div', { id: 'omr-reports-body' }, [
			E('div', { 'class': 'cbi-section' }, [
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.5em;align-items:center' }, [
					period, date, device,
					E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(self, 'refresh') }, _('Refresh')),
					E('button', { 'class': 'btn cbi-button', 'click': exportCSV }, _('Export CSV')),
					E('button', { 'class': 'btn cbi-button', 'click': exportHTML }, _('Export HTML'))
				]),
				E('h3', {}, title(r)),
				E('p', {}, _('Total: %s received, %s sent').format(bytes(r.total.rx), bytes(r.total.tx))),
				r.partial ? E('p', { 'class': 'cbi-section-descr' }, _('Days older than 31 days only keep their totals per month.')) : '',
				chart(r.series)
			])
		].concat(blocks));
	},

	render: function(data) {
		var st = data[1] || {}, m, s, o;
		hosts = data[0];
		report = data[2] && !data[2].error ? data[2] : null;

		m = new form.Map('omr-reports', _('Traffic reports'),
			_('Traffic per device, application and website, detected by nDPId on the LAN interfaces it monitors (Services > nDPId). Traffic handled by flow offloading (Network > Firewall) is not seen. Devices are known by their MAC address, from the neighbour table of the router.'));

		s = m.section(form.NamedSection, 'settings', 'reports', _('Settings'));
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('Enable'), _('Starts nDPId when needed.'));
		o.rmempty = false;

		o = s.option(form.Value, 'db_dir', _('Storage directory'),
			_('The day being collected is kept in RAM and saved here. On a small flash, use a USB disk.'));
		o.placeholder = '/etc/omr-reports';
		o.validate = function(section_id, value) {
			return (value == '' || (/^\/[A-Za-z0-9._\/-]+$/.test(value) && value.indexOf('..') < 0)) ? true : _('Expecting an absolute path');
		};

		o = s.option(form.Value, 'save_minutes', _('Save interval (min)'));
		o.datatype = 'range(1,1440)';
		o.placeholder = '60';

		o = s.option(form.Value, 'keep_months', _('Keep (months)'));
		o.datatype = 'range(1,120)';
		o.placeholder = '13';

		o = s.option(form.Flag, 'game_priority', _('Gaming priority'),
			_('A device seen playing online games (nDPI category Game) gets the priority of a Gaming network (DSCP CS4) until it has not played for 7 days, through a rule in Network > DSCP.'));

		o = s.option(form.ListValue, 'mail', _('Mail summary'),
			_('Sent after midnight to the address of System > Mail settings.'));
		o.value('none', _('None'));
		o.value('daily', _('Daily'));
		o.value('weekly', _('Weekly (Monday)'));
		o.value('monthly', _('Monthly (1st)'));
		o.default = 'none';
		o.rmempty = false;

		var info = [];
		if (st.enabled && !st.running)
			info.push(_('The collector is not running.'));
		if (st.enabled && (!st.ndpid || !st.ndpisrvd))
			info.push(_('nDPId is not running.'));

		return m.render().then(function(mapEl) {
			/* the report first: the settings stay next to the Save bar */
			var title = mapEl.querySelector('h2'), descr = mapEl.querySelector('.cbi-map-descr');
			if (title)
				mapEl.insertBefore(E('div', {}, [
					info.length ? E('div', { 'class': 'alert-message warning' }, info.join(' ')) : '',
					this.renderReport(),
					st.db_dir ? E('p', { 'class': 'cbi-section-descr' }, _('Stored: %s in %s, from %s to %s.').format(bytes(st.size), st.db_dir, st.oldest || '-', st.newest || '-')) : ''
				]), (descr || title).nextSibling);
			return mapEl;
		}.bind(this));
	}
});

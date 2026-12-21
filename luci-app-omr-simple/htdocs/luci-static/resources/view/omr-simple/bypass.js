'use strict';
'require view';
'require form';
'require fs';
'require uci';

/* Only rules this page can show and save back unchanged: on or off, out of
 * the default (MPTCP master) connection, nothing else. A rule using an
 * option of the advanced page (another output, the server VPN, DSCP,
 * protocol or family limits) is left to that page. On a site rule "proto"
 * is the TCP/UDP limit, on an app rule it is the app. */
function representable(s) {
	var intf = L.toArray(s.interface);

	return intf.length == 1 && (intf[0] == 'default' || intf[0] == 'all') &&
		s.vpn != '1' && !s.dscp && !s.failback && !s.ndpi && !s.category &&
		(s.family || 'ipv4ipv6') == 'ipv4ipv6' &&
		(s['.type'] == 'dpis' || (s.proto || 'all') == 'all') &&
		(s.tcpudp || 'all') == 'all' &&
		s.noipv6 == null;
}

function validateDomain(sid, value) {
	var d = String(value || '').trim().toLowerCase().replace(/\.$/, '');

	if (d === '' || d.length > 253 || /[^a-z0-9.-]/.test(d) ||
	    d.split('.').some(function(l) { return l === '' || l.length > 63 }))
		return _('Expecting a domain name, such as example.com');

	return true;
}

/* Unset is on for omr-bypass, so the stock Flag got it backwards: it
 * removed enabled='0' (turning the rule back on) and wrote '1' on an unset
 * one. Written only when the state really changes, never removed. */
function enabledOption(s) {
	var o = s.option(form.Flag, 'enabled', _('Enabled'));

	o.editable = true;
	o.rmempty = false;
	o.cfgvalue = function(sid) {
		var v = uci.get('omr-bypass', sid, 'enabled');
		return v == null ? '1' : v;
	};
	o.write = function(sid, val) {
		if (this.cfgvalue(sid) != val)
			uci.set('omr-bypass', sid, 'enabled', val);
	};
	o.remove = function() {};

	return o;
}

/* A new rule goes out of the default connection, like on the advanced page */
function addDefault(s) {
	var handleAdd = s.handleAdd;

	s.handleAdd = function(ev, name) {
		var data = this.map.data, add = data.add;

		data.add = function(c, t) {
			var sid = add.apply(this, arguments);
			this.set(c, sid, 'interface', [ 'default' ]);
			return sid;
		};

		try {
			return handleAdd.apply(this, arguments);
		}
		finally {
			data.add = add;
		}
	};
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.read_direct('/usr/share/omr-bypass/omr-bypass-proto.json', 'json'), []),
			uci.load('omr-bypass')
		]);
	},

	render: function(data) {
		var apps = (Array.isArray(data[0]) ? data[0] : []).filter(function(p) {
			return p && p.proto && p.type == 'application';
		}).map(function(p) { return p.proto });
		var m, s, o;

		/* omr-bypass's own services (m6replay, mycanal...) */
		uci.sections('omr-bypass', 'proto').forEach(function(p) {
			if (apps.indexOf(p['.name']) < 0)
				apps.push(p['.name']);
		});

		m = new form.Map('omr-bypass', _('Bypass the server'),
			_('Sites and apps listed here go straight out of your internet connection instead of through the server. Some banking and streaming services refuse server addresses. Sites are matched by name, so devices must use the router for DNS, as they do by default.'));

		s = m.section(form.GridSection, 'domains', _('Sites'));
		s.anonymous = true;
		s.addremove = true;
		s.nodescriptions = true;
		s.addbtntitle = _('Add a site');
		s.filter = function(sid) { return representable(uci.get('omr-bypass', sid)) };
		addDefault(s);

		enabledOption(s);

		o = s.option(form.Value, 'name', _('Site'));
		o.rmempty = false;
		o.placeholder = 'example.com';
		o.validate = validateDomain;

		s = m.section(form.GridSection, 'dpis', _('Apps'),
			_('Apps are recognized from their traffic, which can take a few packets.'));
		s.anonymous = true;
		s.addremove = true;
		s.nodescriptions = true;
		s.addbtntitle = _('Add an app');
		s.filter = function(sid) { return representable(uci.get('omr-bypass', sid)) };
		addDefault(s);

		enabledOption(s);

		o = s.option(form.ListValue, 'proto', _('App'));
		o.rmempty = false;
		/* a name not in the list would show as the first one, and be
		 * saved as it */
		uci.sections('omr-bypass', 'dpis').forEach(function(d) {
			if (d.proto && apps.indexOf(d.proto) < 0)
				apps.push(d.proto);
		});
		apps.sort(function(a, b) { return a.toLowerCase().localeCompare(b.toLowerCase()) });
		apps.forEach(function(a) { o.value(a) });

		return m.render();
	}
});

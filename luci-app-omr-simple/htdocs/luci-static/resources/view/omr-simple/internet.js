'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require ui';
'require openmptcprouter.payload as payload';

var callFileExec = rpc.declare({
	object: 'file', method: 'exec',
	params: [ 'command', 'params' ], expect: { stdout: '' }
});

var callInterfaceDump = rpc.declare({
	object: 'network.interface', method: 'dump',
	expect: { interface: [] }
});

var callNetworkDevices = rpc.declare({
	object: 'luci-rpc', method: 'getNetworkDevices',
	expect: { '': {} }
});

var protos = [ 'dhcp', 'static', 'pppoe', 'modemmanager' ];

/* What the page can edit; anything else (QMI, NCM, MacVLAN, several
 * addresses...) is "other": shown, sent back as it is, never written */
function protoOf(sid) {
	var proto = uci.get('network', sid, 'proto');

	if (uci.get('network', sid, 'type') || protos.indexOf(proto) < 0 ||
	    L.toArray(uci.get('network', sid, 'ipaddr')).length > 1)
		return 'other';

	return proto;
}

/* Hidden with the type it belongs to, an option is removed on save; for
 * "other" it may still mean something to the real protocol (apn,
 * username...): kept then, as the wizard does */
function keepForOther(o) {
	var remove = o.remove;

	o.remove = function(sid) {
		if (this.section.formvalue(sid, 'proto') == 'other')
			return;

		return remove.apply(this, arguments);
	};

	return o;
}

return view.extend({
	load: function() {
		return Promise.all([
			Promise.all(payload.configs.map(function(c) {
				return uci.load(c).catch(function() {});
			})),
			L.resolveDefault(callInterfaceDump(), []),
			L.resolveDefault(callNetworkDevices(), {}),
			L.resolveDefault(callFileExec('/bin/sh', [ '-c', payload.MM_DEVICES_CMD ]), ''),
			L.resolveDefault(callFileExec('/bin/sh', [ '-c', 'grep -q aes /proc/cpuinfo && echo -n 1 || echo -n 0' ]), '')
		]);
	},

	render: function(data) {
		var status = {}, m, s, o;
		var state = payload.snapshot();
		var aes = (data[4] || '').trim() == '1';
		var self = this;

		data[1].forEach(function(i) { status[i.interface] = i });

		var ports = Object.keys(data[2]).filter(function(n) {
			return !payload.excludeRe.test(n) && !uci.sections('network', 'interface').some(function(i) {
				return i.device == n && (i.type == 'macvlan' || i.proto == '6in4');
			});
		}).sort();
		var modems = payload.uniqueValues((data[3] || '').split('\n')).filter(function(d) {
			return d.charAt(0) == '/';
		});

		/* to tell whether the server changed: a new address or key means
		 * the keys stored here are not the ones the server knows */
		var origServers = {};
		uci.sections('openmptcprouter', 'server', function(srv) {
			origServers[srv['.name']] = payload.uniqueValues(srv.ip).join(' ') + '\n' + (srv.password || '');
		});

		/* One empty server form when none is configured; the payload drops
		 * it again unless an address or a key is typed in */
		if (!state.origServerNames.length)
			uci.add('openmptcprouter', 'server', 'vps');

		payload.useEffectiveValues();

		m = new form.Map('network', _('Internet connections'),
			_('Your internet connections, and the server that combines them. The VPN, the proxy and the multipath settings are in the wizard of the advanced view.'));
		m.chain('openmptcprouter');
		m.chain('firewall');

		/* Nothing is staged through ubus uci: the openmptcprouter.wizardadd
		 * call applies the whole state at once, as the wizard does (#4316).
		 * So a login without uci write access on these configs can save. */
		m.readonly = false;
		m.save = function(cb, silent) {
			this.checkDepends();
			return this.parse()
				.then(cb)
				.catch(function(e) {
					if (!silent)
						ui.addNotification(null, E('p', _('Save error: %s').format(e.message || e)), 'error');
					return Promise.reject(e);
				})
				.finally(L.bind(this.renderContents, this));
		};

		s = m.section(form.TypedSection, 'server', _('Server'));
		s.uciconfig = 'openmptcprouter';
		s.anonymous = true;

		o = s.option(form.DynamicList, 'ip', _('Server address'));
		o.datatype = 'host';
		o.write = function(sid, val) {
			var ips = payload.uniqueValues(val);
			uci.unset('openmptcprouter', sid, 'ip');
			if (ips.length)
				uci.set('openmptcprouter', sid, 'ip', ips);
		};

		o = s.option(form.Value, 'password', _('Server key'),
			_('Shown at the end of the server installation.'));
		o.password = true;

		s = m.section(form.TypedSection, 'interface', _('Connections'));
		s.addremove = true;
		s.anonymous = false;
		s.addbtntitle = _('Add a connection');
		s.filter = function(sid) { return state.zoneWan.indexOf(sid) > -1 };
		s.sectiontitle = function(sid) {
			var label = uci.get('network', sid, 'label');
			return label ? '%s (%s)'.format(label, sid) : sid;
		};

		/* Kept in the local cache only, as on the wizard: the payload
		 * carries the zone membership and the backend writes it */
		s.handleAdd = function(ev, name) {
			if (!name) {
				var n = 1;
				while (uci.get('network', 'wan' + n)) n++;
				name = 'wan' + n;
			}
			uci.add('network', 'interface', name);
			uci.set('network', name, 'proto', 'dhcp');
			uci.set('network', name, 'multipath', 'on');
			var w = L.toArray(uci.get('firewall', 'zone_wan', 'network'));
			w.push(name);
			uci.set('firewall', 'zone_wan', 'network', w);
			state.zoneWan.push(name);
			return this.map.save(null, true);
		};

		s.handleRemove = function(sid, ev) {
			var w = L.toArray(uci.get('firewall', 'zone_wan', 'network'));
			if (w.indexOf(sid) > -1) {
				w.splice(w.indexOf(sid), 1);
				uci.set('firewall', 'zone_wan', 'network', w);
			}
			if (state.zoneWan.indexOf(sid) > -1)
				state.zoneWan.splice(state.zoneWan.indexOf(sid), 1);
			uci.remove('network', sid);
			return this.map.save(null, true);
		};

		o = s.option(form.DummyValue, '_status', _('Status'));
		o.cfgvalue = function(sid) {
			var i = status[sid];
			var addr = i && (i['ipv4-address'] || [])[0];

			if (!i)
				return _('Not started yet');
			if (!i.up)
				return _('Down');

			return addr ? _('Connected, address %s').format(addr.address) : _('Connected');
		};

		o = s.option(form.Value, 'label', _('Name'));
		o.optional = true;

		o = s.option(form.ListValue, 'proto', _('Connection type'));
		o.value('dhcp', _('Automatic (DHCP)'));
		o.value('static', _('Fixed address'));
		o.value('pppoe', 'PPPoE');
		o.value('modemmanager', _('Mobile modem'));
		o.value('other', _('Other, set in the advanced view'));
		o.cfgvalue = protoOf;
		o.write = function(sid, val) {
			if (val != 'other')
				uci.set('network', sid, 'proto', val);
		};
		o.remove = function() {};
		o.validate = function(sid, val) {
			if (val == 'other' && protoOf(sid) != 'other')
				return _('Choose a connection type');
			return true;
		};

		o = s.option(form.ListValue, '_port', _('Port'));
		ports.forEach(function(p) { o.value(p) });
		/* a device not in the list (a VLAN, a device that is gone) would
		 * show as the first port, and be saved as it */
		state.zoneWan.forEach(function(sid) {
			var d = uci.get('network', sid, 'device');
			if (d && ports.indexOf(d) < 0 && d.charAt(0) != '/')
				o.value(d);
		});
		o.depends('proto', 'dhcp');
		o.depends('proto', 'static');
		o.depends('proto', 'pppoe');
		o.cfgvalue = function(sid) { return uci.get('network', sid, 'device') };
		o.write = function(sid, val) { uci.set('network', sid, 'device', val) };
		o.remove = function() {};

		o = s.option(form.ListValue, '_modem', _('Modem'));
		modems.forEach(function(d) { o.value(d) });
		state.zoneWan.forEach(function(sid) {
			var d = uci.get('network', sid, 'device');
			if (d && d.charAt(0) == '/' && modems.indexOf(d) < 0)
				o.value(d);
		});
		o.depends('proto', 'modemmanager');
		o.cfgvalue = function(sid) { return uci.get('network', sid, 'device') };
		o.write = function(sid, val) { uci.set('network', sid, 'device', val) };
		o.remove = function() {};

		/* CIDR or a one-address list, as LuCI's interface page saves it */
		o = keepForOther(s.option(form.Value, 'ipaddr', _('IPv4 address')));
		o.datatype = 'ip4addr';
		o.rmempty = false;
		o.cfgvalue = function(sid) { return L.toArray(uci.get('network', sid, 'ipaddr'))[0] };
		o.depends('proto', 'static');

		o = keepForOther(s.option(form.Value, 'netmask', _('IPv4 netmask')));
		o.datatype = 'ip4addr("nomask")';
		o.default = '255.255.255.0';
		o.rmempty = false;
		o.depends('proto', 'static');

		o = keepForOther(s.option(form.Value, 'gateway', _('IPv4 gateway')));
		o.datatype = 'ip4addr("nomask")';
		o.rmempty = false;
		o.depends('proto', 'static');

		o = keepForOther(s.option(form.Value, 'username', _('Username')));
		o.depends('proto', 'pppoe');

		o = keepForOther(s.option(form.Value, 'password', _('Password')));
		o.password = true;
		o.depends('proto', 'pppoe');

		o = keepForOther(s.option(form.Value, 'apn', _('APN')));
		o.optional = true;
		o.depends('proto', 'modemmanager');

		o = keepForOther(s.option(form.Value, 'pincode', _('PIN code')));
		o.optional = true;
		o.datatype = 'and(uinteger,minlength(4),maxlength(8))';
		o.depends('proto', 'modemmanager');

		this.doSave = function() {
			if (document.querySelector('.cbi-input-invalid')) {
				ui.addNotification(null, E('p', _('Some fields are invalid')), 'error');
				return Promise.resolve();
			}

			m.checkDepends();

			return m.parse().then(function() {
				var changed = false;

				uci.sections('openmptcprouter', 'server', function(srv) {
					var now = payload.uniqueValues(srv.ip).join(' ') + '\n' + (srv.password || '');
					if (now != (origServers[srv['.name']] || '\n'))
						changed = true;
				});

				/* the wizard ticks "Force retrieve settings" for the same
				 * reason */
				if (changed)
					uci.set('openmptcprouter', 'settings', 'forceretrieve', '1');

				return payload.send(payload.build(state, {}, aes));
			}).then(function(res) {
				if (res && res.error)
					throw new Error(res.error);

				ui.addNotification(null, E('p', _('Saved. The connections restart: this page reloads in a few seconds.')), 'info');
				window.setTimeout(function() { window.location.reload() }, 3000);
			}).catch(function(e) {
				ui.addNotification(null, E('p', _('Save error: %s').format(e.message || e)), 'error');
			});
		};

		return m.render();
	},

	handleSave: function(ev) {
		return this.doSave();
	},

	handleSaveApply: function(ev) {
		return this.doSave();
	},

	handleReset: function(ev) {
		window.location.reload();
	}
});

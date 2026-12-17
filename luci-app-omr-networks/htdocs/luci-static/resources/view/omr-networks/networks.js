'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';
'require network';
'require fs';

var CONFIGS = [ 'network', 'wireless', 'firewall', 'dhcp', 'unbound', 'openmptcprouter', 'shadowsocks-libev', 'shadowsocks-rust', 'dscp', 'upnpd', 'sqm' ];

var callInterfaceDump = rpc.declare({
	object: 'network.interface',
	method: 'dump',
	expect: { 'interface': [] }
});

var callUnixtime = rpc.declare({
	object: 'luci',
	method: 'getUnixtime',
	expect: { result: 0 }
});

function ip2int(s) {
	var p = String(s).split('.');
	if (p.length != 4 || p.some(function(x) { return !/^\d{1,3}$/.test(x) || +x > 255; }))
		return null;
	return ((+p[0] << 24) >>> 0) + (+p[1] << 16) + (+p[2] << 8) + +p[3];
}

// First 192.168.X.0/24 that overlaps none of the [address, prefix] pairs in
// use. Starts at .20: the low ones are what ISP boxes and modems in front of
// the router use, which the router can't always see.
function freeSubnet(used) {
	var nets = [];
	used.forEach(function(u) {
		var a = ip2int(u[0]), b = +u[1];
		// a default route overlaps everything and says nothing
		if (a != null && b > 0 && b <= 32)
			nets.push([ a, b ]);
	});
	for (var i = 0; i < 253; i++) {
		var x = (i + 18) % 253 + 2;
		var c = (0xc0a80000 + (x << 8)) >>> 0;
		if (!nets.some(function(n) {
			var mask = (~0 << (32 - Math.min(n[1], 24))) >>> 0;
			return ((n[0] & mask) >>> 0) == ((c & mask) >>> 0);
		}))
			return '192.168.' + x;
	}
	return null;
}

// First of <usage>, <usage>2... <usage>9 that no section of ours would
// collide with: the name itself and every "<name>_..." section derived from it
function pickName(usage, taken) {
	for (var i = 1; i <= 9; i++) {
		var n = usage + (i > 1 ? i : '');
		if (!taken.some(function(t) { return t == n || t == 'br-' + n || t.indexOf(n + '_') == 0; }))
			return n;
	}
	return null;
}

// [config, section] pairs created for the network n, from the sections of
// each config ({ network: [...], ... } as uci.sections() returns them).
// Only a network carrying our omr_networks tag is ours, and each section is
// checked against what we wrote in it, so the user's own config is never hit.
function ownedSections(n, s) {
	var res = [];
	var own = function(conf, test) {
		(s[conf] || []).forEach(function(x) {
			if (test(x, x['.name']))
				res.push([ conf, x['.name'] ]);
		});
	};

	if (!(s.network || []).some(function(x) { return x['.name'] == n && x['.type'] == 'interface' && x.omr_networks; }))
		return res;

	own('network', function(x, id) {
		return (id == n && x['.type'] == 'interface') ||
			(id == n + '_dev' && x['.type'] == 'device' && x.name == 'br-' + n);
	});
	own('dhcp', function(x, id) { return id == n && x['.type'] == 'dhcp' && x.interface == n; });
	own('firewall', function(x, id) {
		if (id == n)
			return x['.type'] == 'zone' && x.name == n;
		return id.indexOf(n + '_') == 0 && (x.src == n || x.dest == n);
	});
	own('wireless', function(x, id) { return id.indexOf(n + '_') == 0 && x['.type'] == 'wifi-iface' && x.network === n; });
	// written by the mptcp init script for every interface
	own('openmptcprouter', function(x, id) { return id == n && x['.type'] == 'interface'; });
	own('dscp', function(x, id) { return id == n + '_dscp' && x['.type'] == 'classify' && x.src_ip == n; });
	own('sqm', function(x, id) { return id == n + '_sqm' && x['.type'] == 'queue' && x.interface == 'br-' + n; });
	return res;
}

// Add to or remove from a list that limits a service to some interfaces, only
// when the list is in use: an empty one means every interface.
function syncList(conf, sid, opt, val, add) {
	var l = sid ? L.toArray(uci.get(conf, sid, opt)) : [];
	if (!l.length)
		return;
	if (add && l.indexOf(val) < 0)
		uci.set(conf, sid, opt, l.concat([ val ]));
	else if (!add && l.indexOf(val) > -1)
		uci.set(conf, sid, opt, l.filter(function(v) { return v != val; }));
}

// miniupnpd listens on the interfaces of this option, "lan" when it is unset
function syncUpnp(n, add) {
	if (!uci.get('upnpd', 'config'))
		return;
	var l = L.toArray(uci.get('upnpd', 'config', 'internal_iface') || 'lan');
	if (add && l.indexOf(n) < 0)
		uci.set('upnpd', 'config', 'internal_iface', l.concat([ n ]).join(' '));
	else if (!add && l.indexOf(n) > -1)
		uci.set('upnpd', 'config', 'internal_iface', l.filter(function(v) { return v != n; }).join(' ') || null);
}

// The LAN's bridge device section, when the LAN is a bridge
function lanBridge(devices, name) {
	if (arguments.length < 2)
		name = uci.get('network', 'lan', 'device');
	return devices.filter(function(d) { return d.type == 'bridge' && d.name == name; })[0] || null;
}

// A bridge with bridge-vlan sections filters VLANs (DSA): its port and VLAN
// membership is in those sections, which are not touched here
function vlanFiltering(bridge, vlans) {
	return !!bridge && (bridge.vlan_filtering == '1' || vlans.some(function(v) { return v.device == bridge.name; }));
}

// Ports for a new network: those of the LAN bridge (it keeps at least one),
// and the ports and VLAN devices that no interface, bridge or VLAN uses. The
// WANs are used. phys: the names of the hardware ports and VLAN devices;
// cfg: { interfaces, devices, vlans }.
// Returns { lan: [...], free: [...] }.
function portChoices(phys, cfg) {
	var lan = cfg.interfaces.filter(function(i) { return i['.name'] == 'lan'; })[0];
	var br = lanBridge(cfg.devices, lan ? lan.device : null), used = {};
	var use = function(name) {
		if (!name)
			return;
		used[name] = true;
		// eth0.2 or eth0@x: eth0 is taken too
		used[name.split(/[.@]/)[0]] = true;
	};
	cfg.interfaces.forEach(function(i) { L.toArray(i.device).concat(L.toArray(i.ifname)).forEach(use); });
	cfg.devices.forEach(function(d) {
		use(d.ifname);
		if (d.type == 'bridge' && d !== br)
			L.toArray(d.ports).forEach(use);
	});
	var lanPorts = (br && !vlanFiltering(br, cfg.vlans)) ? L.toArray(br.ports) : [];
	return {
		lan: lanPorts,
		free: phys.filter(function(p) { return !used[p] && lanPorts.indexOf(p) < 0 && (!br || L.toArray(br.ports).indexOf(p) < 0); })
	};
}

function dnsmasqSid() {
	var d = uci.sections('dhcp', 'dnsmasq')[0];
	return d ? d['.name'] : null;
}

function usedSubnets(dump) {
	var used = [];
	dump.forEach(function(i) {
		(i['ipv4-address'] || []).forEach(function(a) { used.push([ a.address, a.mask ]); });
		(i.route || []).forEach(function(r) { used.push([ r.target, r.mask ]); });
	});
	uci.sections('network', 'interface').forEach(function(s) {
		L.toArray(s.ipaddr).forEach(function(a) {
			var p = a.split('/');
			used.push([ p[0], p[1] || (s.netmask ? network.maskToPrefix(s.netmask) : 32) ]);
		});
	});
	uci.sections('network', 'route').forEach(function(s) {
		if (s.target)
			used.push([ s.target, s.netmask ? network.maskToPrefix(s.netmask) : 32 ]);
	});
	return used;
}

function applyChanges() {
	return uci.save().then(function() { ui.changes.apply(true); });
}

var USAGES = {
	guest: { isolate: '1' },
	iot: { isolate: '0', fromLan: true },
	kids: { isolate: '0' },
	gaming: { isolate: '0', gaming: true }
};

// w: { usage, ssid, key, encryption, radios, ports, expire (s), down, up (Mbit/s) };
// now: the router's time, in seconds
function createNetwork(w, dump, now) {
	var usage = w.usage, radios = L.toArray(w.radios), ports = L.toArray(w.ports);
	if (!radios.length && !ports.length)
		throw new Error(_('Choose Wi-Fi radios or ports for this network'));
	// a failed time call gives 0: the network would be past its limit at once
	if (+w.expire > 0 && !(now > 0))
		throw new Error(_('Cannot read the router time'));
	var taken = [];
	[ 'network', 'firewall', 'dhcp', 'wireless', 'openmptcprouter', 'dscp', 'sqm' ].forEach(function(c) {
		uci.sections(c).forEach(function(s) { taken.push(s['.name']); if (s.name) taken.push(s.name); });
	});
	var n = pickName(usage, taken);
	if (!n)
		throw new Error(_('No free name for this network'));
	var net = freeSubnet(usedSubnets(dump));
	if (!net)
		throw new Error(_('No free 192.168.x.0/24 subnet'));
	var zones = uci.sections('firewall', 'zone').map(function(z) { return z.name; });
	var add = function(conf, type, sid, opts) {
		uci.add(conf, type, sid);
		for (var o in opts)
			uci.set(conf, sid, o, opts[o]);
	};

	var devices = uci.sections('network', 'device'), br = lanBridge(devices), members = ports.slice(), moved = [];
	if (br) {
		var lanPorts = L.toArray(br.ports);
		moved = ports.filter(function(p) { return lanPorts.indexOf(p) > -1; });
		if (moved.length && vlanFiltering(br, uci.sections('network', 'bridge-vlan')))
			throw new Error(_('The LAN bridge filters VLANs: its ports are set in Network > Interfaces > Devices'));
		if (moved.length >= lanPorts.length && moved.length)
			throw new Error(_('The LAN must keep at least one port'));
	}

	// nothing is staged before every check above passed
	if (moved.length)
		uci.set('network', br['.name'], 'ports', L.toArray(br.ports).filter(function(p) { return moved.indexOf(p) < 0; }));

	var brOpts = { name: 'br-' + n, type: 'bridge', bridge_empty: '1' };
	if (members.length)
		brOpts.ports = members;
	// given back to the LAN bridge when the network is deleted
	if (moved.length)
		brOpts.omr_networks_lan_ports = moved;
	add('network', 'device', n + '_dev', brOpts);
	// multipath off: never a WAN for mptcp/omr-tracker; ip4table lan: routed
	// and numbered by the mptcp init script like the LAN (metric/table 9999)
	add('network', 'interface', n, {
		proto: 'static', device: 'br-' + n, ipaddr: net + '.1', netmask: '255.255.255.0',
		multipath: 'off', ip4table: 'lan', omr_networks: usage
	});
	// /usr/libexec/omr-networks-expire turns the network off then
	if (+w.expire > 0)
		uci.set('network', n, 'omr_networks_expire', String(now + +w.expire));
	// One cake for the whole network on its bridge. Seen from the router,
	// what it sends there (sqm's upload) is the devices' download.
	if (+w.down > 0 || +w.up > 0)
		add('sqm', 'queue', n + '_sqm', {
			enabled: '1', 'interface': 'br-' + n, qdisc: 'cake', script: 'piece_of_cake.qos', linklayer: 'none',
			upload: String(Math.round(+w.down * 1000 || 0)), download: String(Math.round(+w.up * 1000 || 0)),
			eqdisc_opts: 'dual-dsthost', iqdisc_opts: 'dual-srchost'
		});
	// dhcpv4: dnsmasq's init defaults it to disabled, no range without it
	add('dhcp', 'dhcp', n, { 'interface': n, start: '100', limit: '150', leasetime: '12h', dhcpv4: 'server' });
	syncList('dhcp', dnsmasqSid(), 'interface', n, true);
	syncList('unbound', 'ub_main', 'iface_lan', n, true);

	add('firewall', 'zone', n, { name: n, network: [ n ], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' });
	[ 'wan', 'vpn' ].forEach(function(z) {
		if (zones.indexOf(z) > -1)
			add('firewall', 'forwarding', n + '_' + z, { src: n, dest: z });
	});
	if (USAGES[usage].fromLan && zones.indexOf('lan') > -1)
		add('firewall', 'forwarding', n + '_lan', { src: 'lan', dest: n });
	add('firewall', 'rule', n + '_dhcp', { name: 'Allow-' + n + '-DHCP', src: n, proto: 'udp', dest_port: '67', family: 'ipv4', target: 'ACCEPT' });
	add('firewall', 'rule', n + '_dns', { name: 'Allow-' + n + '-DNS', src: n, proto: 'tcp udp', dest_port: '53', target: 'ACCEPT' });
	// The transparent proxies take the Internet connections in prerouting,
	// so they reach the router's input chain, which rejects them here: UDP
	// (and xray/v2ray TCP) is tproxied with mark 1, and TCP redirected.
	add('firewall', 'rule', n + '_proxy', { name: 'Allow-' + n + '-proxy', src: n, proto: 'tcp udp', mark: '0x1', target: 'ACCEPT' });
	// Any DNS goes to the router. A DNAT from the zone is also what makes fw4
	// accept redirected connections in its input chain ("ct status dnat").
	add('firewall', 'redirect', n + '_dnsredir', { name: n + '-DNS', src: n, proto: 'tcp udp', src_dport: '53', dest_port: '53', family: 'ipv4', target: 'DNAT' });

	// restrict_to_lan: the proxies only take the devices listed here
	[ 'shadowsocks-libev', 'shadowsocks-rust' ].forEach(function(c) {
		syncList(c, 'ss_rules', 'ifnames', 'br-' + n, true);
	});

	if (USAGES[usage].gaming) {
		// CS4, real-time interactive (RFC 4594), on what the network sends: the
		// MPTCP DSCP scheduler and SQM act on it. fw4 takes the interface's subnet.
		// shortcut: no dscp section in the shipped config means omr-dscp is absent, skipped then
		if (uci.sections('dscp').length)
			add('dscp', 'classify', n + '_dscp', { direction: 'both', proto: 'all', src_ip: n, 'class': 'cs4', comment: 'Gaming network ' + n });
		if (uci.get('upnpd', 'config')) {
			syncUpnp(n, true);
			// the zone rejects input: SSDP, miniupnpd's HTTP port and NAT-PMP
			add('firewall', 'rule', n + '_upnp', { name: 'Allow-' + n + '-UPnP', src: n, proto: 'tcp udp',
				dest_port: [ '1900', uci.get('upnpd', 'config', 'port') || '5000', '5351' ].join(' '), target: 'ACCEPT' });
		}
	}

	radios.forEach(function(r) {
		add('wireless', 'wifi-iface', n + '_' + r, {
			device: r, mode: 'ap', network: n, ssid: w.ssid, encryption: w.encryption, key: w.key, isolate: USAGES[usage].isolate
		});
	});
}

function deleteNetwork(n) {
	var s = {};
	[ 'network', 'firewall', 'dhcp', 'wireless', 'openmptcprouter', 'dscp', 'sqm' ].forEach(function(c) { s[c] = uci.sections(c); });
	var owned = ownedSections(n, s);
	if (owned.some(function(cs) { return cs[0] == 'network' && cs[1] == n + '_dev'; })) {
		var br = lanBridge(s.network.filter(function(x) { return x['.type'] == 'device'; }));
		var back = L.toArray(uci.get('network', n + '_dev', 'omr_networks_lan_ports'));
		if (br && back.length) {
			var lanPorts = L.toArray(br.ports);
			uci.set('network', br['.name'], 'ports', lanPorts.concat(back.filter(function(p) { return lanPorts.indexOf(p) < 0; })));
		}
	}
	owned.forEach(function(cs) { uci.remove(cs[0], cs[1]); });
	syncList('dhcp', dnsmasqSid(), 'interface', n, false);
	// omr-schedule adds the LAN interfaces to it and never takes a gone one out
	syncList('unbound', 'ub_main', 'iface_lan', n, false);
	[ 'shadowsocks-libev', 'shadowsocks-rust' ].forEach(function(c) {
		syncList(c, 'ss_rules', 'ifnames', 'br-' + n, false);
	});
	syncUpnp(n, false);
}

return view.extend({
	// exposed for tests/test_subnet.js
	freeSubnet: freeSubnet,
	pickName: pickName,
	ownedSections: ownedSections,
	portChoices: portChoices,
	createNetwork: createNetwork,
	deleteNetwork: deleteNetwork,

	load: function() {
		return Promise.all([
			Promise.all(CONFIGS.map(function(c) { return L.resolveDefault(uci.load(c), null); })),
			L.resolveDefault(callInterfaceDump(), []),
			L.resolveDefault(network.getDevices(), []).then(function(devs) {
				// a hardware port has a device link; tunnels, veth, gretap... have none.
				// The CPU port of a DSA switch is a "switch" without the dsa devtype.
				devs = devs.filter(function(d) {
					var t = d.getType();
					return t == 'ethernet' || (t == 'switch' && d.dev && d.dev.devtype == 'dsa');
				});
				return Promise.all(devs.map(function(d) {
					return L.resolveDefault(fs.stat('/sys/class/net/%s/device'.format(d.getName())), null)
						.then(function(st) { return st ? d.getName() : null; });
				}));
			}).then(function(names) { return names.filter(function(n) { return n; }).sort(); }),
			// VLAN devices that exist now, also the old style eth0.2 ones not in uci
			L.resolveDefault(network.getDevices(), []).then(function(devs) {
				return devs.filter(function(d) { return d.getType() == 'vlan'; }).map(function(d) { return d.getName(); });
			})
		]);
	},

	render: function(data) {
		var dump = data[1];
		var radios = uci.sections('wireless', 'wifi-device');
		var usageNames = { guest: _('Guest'), iot: _('IoT'), kids: _('Kids'), gaming: _('Gaming') };
		var devices = uci.sections('network', 'device');
		// the VLAN devices made in Network > Interfaces > Devices, up or not
		var vlanDevs = devices.filter(function(d) { return (d.type == '8021q' || d.type == '8021ad') && d.name; })
			.map(function(d) { return d.name; });
		data[3].forEach(function(d) { if (vlanDevs.indexOf(d) < 0) vlanDevs.push(d); });
		var choices = portChoices(data[2].concat(vlanDevs.sort()), {
			interfaces: uci.sections('network', 'interface'), devices: devices, vlans: uci.sections('network', 'bridge-vlan')
		});
		var m, s, o;

		var rows = uci.sections('network', 'interface').filter(function(i) { return i.omr_networks; }).map(function(i) {
			var ssids = uci.sections('wireless', 'wifi-iface').filter(function(w) { return w.network === i['.name']; })
				.map(function(w) { return '%s (%s)'.format(w.ssid, w.device); });
			var wired = L.toArray(uci.get('network', i['.name'] + '_dev', 'ports'));
			var until = i.disabled == '1' ? _('Off') :
				i.omr_networks_expire ? new Date(i.omr_networks_expire * 1000).toLocaleString() : _('Always');
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, i['.name']),
				E('td', { 'class': 'td' }, usageNames[i.omr_networks] || i.omr_networks),
				E('td', { 'class': 'td' }, '%s/%s'.format(i.ipaddr, i.netmask)),
				E('td', { 'class': 'td' }, ssids.concat(wired).join(', ')),
				E('td', { 'class': 'td' }, until),
				E('td', { 'class': 'td cbi-section-actions' }, E('button', {
					'class': 'cbi-button cbi-button-remove',
					'click': ui.createHandlerFn(this, function() {
						if (!confirm(_('Delete the network %s, its Wi-Fi, DHCP and firewall settings? Its LAN ports go back to the LAN.').format(i['.name'])))
							return;
						deleteNetwork(i['.name']);
						return applyChanges();
					})
				}, _('Delete')))
			]);
		}, this);

		var list = E('div', { 'class': 'cbi-section' }, [
			E('h3', _('Networks created here')),
			rows.length ? E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, _('Interface')),
					E('th', { 'class': 'th' }, _('Usage')),
					E('th', { 'class': 'th' }, _('Subnet')),
					E('th', { 'class': 'th' }, _('Wi-Fi and ports')),
					E('th', { 'class': 'th' }, _('Until')),
					E('th', { 'class': 'th' })
				])
			].concat(rows)) : E('em', _('None yet.'))
		]);

		var intro = _('Create an isolated network in one step: its own subnet, DHCP and firewall zone, on Wi-Fi and/or on ports. Its devices reach the Internet through the aggregated connection, like the LAN, but not the LAN or this router, apart from DHCP and DNS. Parental control rules (Services > Parental control) can then target a Kids network.');

		// nothing to put a new network on: no form, no Create button
		if (!radios.length && !choices.lan.length && !choices.free.length)
			return E([], [
				E('h2', _('Networks by usage')),
				E('div', { 'class': 'cbi-map-descr' }, intro),
				E('div', { 'class': 'alert-message warning' },
					_('No Wi-Fi radio, free port or unused VLAN device: a new network has nothing to use. Create a VLAN in Network > Interfaces > Devices, or free a port.')),
				list
			]);

		m = new form.JSONMap({ wizard: { usage: 'guest', encryption: 'sae-mixed', radios: radios.map(function(r) { return r['.name']; }) } },
			_('Networks by usage'), intro);

		s = m.section(form.NamedSection, 'wizard', 'wizard', _('New network'));

		o = s.option(form.ListValue, 'usage', _('Usage'));
		o.value('guest', _('Guest: Internet only, Wi-Fi clients cannot reach each other'));
		o.value('iot', _('IoT: Internet only, the LAN can reach these devices'));
		o.value('kids', _('Kids: Internet only, for parental control rules'));
		o.value('gaming', _('Gaming: Internet only, its traffic has priority (DSCP CS4), and UPnP, when enabled, opens its ports'));

		if (radios.length) {
			o = s.option(form.MultiValue, 'radios', _('Wi-Fi radios'), _('None: no Wi-Fi for this network.'));
			radios.forEach(function(r) {
				var label = r.band ? '%s (%s)'.format(r['.name'], r.band) : r['.name'];
				o.value(r['.name'], r.disabled == '1' ? '%s, %s'.format(label, _('disabled')) : label);
			});

			var withWifi = function(section_id, value) {
				return (value || !L.toArray(this.section.formvalue(section_id, 'radios')).length) ? true : _('Needed for the Wi-Fi');
			};

			o = s.option(form.Value, 'ssid', _('SSID'));
			o.datatype = 'maxlength(32)';
			o.validate = withWifi;

			o = s.option(form.ListValue, 'encryption', _('Encryption'));
			o.value('sae-mixed', _('WPA2/WPA3 (mixed)'));
			o.value('psk2', _('WPA2'));

			o = s.option(form.Value, 'key', _('Wi-Fi key'));
			o.password = true;
			o.validate = function(section_id, value) {
				var res = withWifi.apply(this, arguments);
				if (res !== true || !value)
					return res;
				return (value.length >= 8 && value.length <= 63) || /^[0-9a-fA-F]{64}$/.test(value) ? true : _('Expecting 8 to 63 characters');
			};
		}

		if (choices.lan.length || choices.free.length) {
			o = s.option(form.MultiValue, 'ports', _('Ports'),
				_('A port taken from the LAN leaves the LAN: its devices then join this network. The LAN keeps at least one port, and gets its ports back when this network is deleted. A VLAN (for a managed switch or an access point with several SSIDs) is made first in Network > Interfaces > Devices. Wired devices of a network can reach each other.'));
			choices.lan.forEach(function(p) { o.value(p, '%s (%s)'.format(p, _('from the LAN'))); });
			choices.free.forEach(function(p) { o.value(p, '%s (%s)'.format(p, vlanDevs.indexOf(p) > -1 ? _('VLAN') : _('unused'))); });
		}

		o = s.option(form.ListValue, 'expire', _('Time limit'),
			_('At the end, the network and its Wi-Fi are turned off. Delete it and create it again for a new access.'));
		o.value('', _('None'));
		o.value('3600', _('1 hour'));
		o.value('14400', _('4 hours'));
		o.value('86400', _('1 day'));
		o.value('604800', _('1 week'));

		// shortcut: no sqm section (OMR ships sqm.omrvpn) means sqm-scripts is absent, no limit offered then
		if (uci.sections('sqm').length) {
			o = s.option(form.Value, 'down', _('Download limit (Mbit/s)'),
				_('For the whole network, shared by its devices. Empty: no limit.'));
			o.datatype = 'ufloat';
			o = s.option(form.Value, 'up', _('Upload limit (Mbit/s)'));
			o.datatype = 'ufloat';
		}

		o = s.option(form.Button, '_create', ' ');
		o.inputtitle = _('Create network');
		o.inputstyle = 'apply';
		o.onclick = function() {
			return callUnixtime().then(function(now) {
				return m.save(function() {
					var w = {};
					[ 'usage', 'ssid', 'key', 'encryption', 'radios', 'ports', 'expire', 'down', 'up' ].forEach(function(k) {
						w[k] = m.data.get('json', 'wizard', k);
					});
					createNetwork(w, dump, now);
				});
			}).then(applyChanges, function() {});
		};

		return m.render().then(function(node) { return E([], [ node, list ]); });
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});

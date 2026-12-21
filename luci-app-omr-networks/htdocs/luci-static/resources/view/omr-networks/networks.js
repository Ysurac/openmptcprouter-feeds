'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';
'require network';
'require fs';
'require uqr';
'require dom';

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

var callKeyPair = rpc.declare({
	object: 'luci.wireguard',
	method: 'generateKeyPair',
	expect: { keys: {} }
});

var callPubKey = rpc.declare({
	object: 'luci.wireguard',
	method: 'getPublicAndPrivateKeyFromPrivate',
	params: [ 'privkey' ],
	expect: { keys: {} }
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
			(id == n + '_dev' && x['.type'] == 'device' && x.name == 'br-' + n) ||
			x['.type'] == 'wireguard_' + n;
	});
	own('dhcp', function(x, id) { return id == n && x['.type'] == 'dhcp' && x.interface == n; });
	own('firewall', function(x, id) {
		if (id == n)
			return x['.type'] == 'zone' && x.name == n;
		return id.indexOf(n + '_') == 0 && (x.src == n || x.dest == n ||
			(id == n + '_vps' && x['.type'] == 'redirect' && x.src == 'vpn' && x.target == 'DNAT') ||
			(id == n + '_vpsin' && x['.type'] == 'rule' && x.src == 'vpn' && x.target == 'ACCEPT'));
	});
	own('wireless', function(x, id) { return id.indexOf(n + '_') == 0 && x['.type'] == 'wifi-iface' && x.network === n; });
	// written by the mptcp init script for every interface
	own('openmptcprouter', function(x, id) { return id == n && x['.type'] == 'interface'; });
	own('dscp', function(x, id) { return id == n + '_dscp' && x['.type'] == 'classify' && x.src_ip == n; });
	own('sqm', function(x, id) { return id == n + '_sqm' && x['.type'] == 'queue' && (x.interface == 'br-' + n || x.interface == n); });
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
	gaming: { isolate: '0', gaming: true },
	remote: { wireguard: true, toLan: true }
};

// The VPS address remote devices use as endpoint: the master server first
function vpsAddress() {
	var srv = uci.sections('openmptcprouter', 'server').filter(function(x) { return L.toArray(x.ip).length; });
	srv.sort(function(a, b) { return (b.master == '1') - (a.master == '1'); });
	return srv.length ? L.toArray(srv[0].ip)[0] : null;
}

// First UDP port from 51820 that no WireGuard interface listens on
function freePort() {
	var used = uci.sections('network', 'interface').map(function(x) { return +x.listen_port; });
	for (var p = 51820; p < 51920; p++)
		if (used.indexOf(p) < 0)
			return p;
	return null;
}

// First host address of the network n that no peer of it has
function peerAddress(n) {
	var a = L.toArray(uci.get('network', n, 'addresses'))[0], used = {};
	if (!a)
		return null;
	var net = a.split('/')[0].replace(/\.\d+$/, '');
	uci.sections('network', 'wireguard_' + n).forEach(function(x) {
		L.toArray(x.allowed_ips).forEach(function(ip) { used[ip.split('/')[0]] = true; });
	});
	for (var i = 2; i < 255; i++)
		if (!used[net + '.' + i] && net + '.' + i != a.split('/')[0])
			return net + '.' + i;
	return null;
}

// The wg-quick configuration of a peer: everything through the router
function clientConfig(n, peer, serverPub) {
	return [
		'[Interface]',
		'PrivateKey = ' + peer.private_key,
		'Address = ' + L.toArray(peer.allowed_ips)[0],
		'DNS = ' + L.toArray(uci.get('network', n, 'addresses'))[0].split('/')[0],
		// shortcut: 1280 fits inside any tunnel to the VPS, measure the path for more
		'MTU = 1280',
		'',
		'[Peer]',
		'PublicKey = ' + serverPub,
		'Endpoint = ' + vpsAddress() + ':' + uci.get('network', n, 'listen_port'),
		'AllowedIPs = 0.0.0.0/0',
		'PersistentKeepalive = 25'
	].join('\n') + '\n';
}

// w: { name, priv, pub }: a peer of the remote access network n
function addPeer(n, w) {
	var ip = peerAddress(n);
	if (!ip)
		throw new Error(_('No free address in this network'));
	var sid = uci.add('network', 'wireguard_' + n);
	uci.set('network', sid, 'description', w.name);
	uci.set('network', sid, 'public_key', w.pub);
	// kept to show its QR code again, like luci-proto-wireguard does
	uci.set('network', sid, 'private_key', w.priv);
	uci.set('network', sid, 'allowed_ips', [ ip + '/32' ]);
	return sid;
}

// w: { usage, ssid, key, encryption, radios, ports, expire (s), down, up (Mbit/s) };
// now: the router's time, in seconds
function createNetwork(w, dump, now) {
	var usage = w.usage, radios = L.toArray(w.radios), ports = L.toArray(w.ports), wg = USAGES[usage].wireguard;
	if (wg) {
		radios = ports = [];
		if (!vpsAddress())
			throw new Error(_('No VPS: remote devices reach this router through it'));
		if (!w.priv || !freePort())
			throw new Error(_('No WireGuard key or free port'));
	}
	else if (!radios.length && !ports.length)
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

	// the device of the network: a WireGuard interface is its own
	var dev = wg ? n : 'br-' + n;
	if (wg) {
		var port = freePort();
		// multipath off: never a WAN for mptcp/omr-tracker; ip4table lan: routed
		// and numbered by the mptcp init script like the LAN (metric/table 9999)
		add('network', 'interface', n, {
			proto: 'wireguard', private_key: w.priv, listen_port: String(port), addresses: [ net + '.1/24' ],
			mtu: '1280', multipath: 'off', ip4table: 'lan', omr_networks: usage
		});
		// Peers can't reach the router directly: the VPS forwards the port. A
		// redirect from the vpn zone without dest_ip is what openmptcprouter-vps
		// has the VPS forward to the router (as interfaces.js does).
		add('firewall', 'redirect', n + '_vps', { name: 'WireGuard-' + n, src: 'vpn', proto: 'udp', src_dport: String(port), target: 'DNAT' });
		// The VPS sends it to the tunnel address and port of the router: the
		// redirect changes nothing there, and fw4 accepts only what it changed.
		// openmptcprouter-vps keeps a *_vpsin rule off the VPS.
		add('firewall', 'rule', n + '_vpsin', { name: 'Allow-WireGuard-' + n, src: 'vpn', proto: 'udp', dest_port: String(port), target: 'ACCEPT' });
	}
	else {
		var brOpts = { name: 'br-' + n, type: 'bridge', bridge_empty: '1' };
		if (members.length)
			brOpts.ports = members;
		// given back to the LAN bridge when the network is deleted
		if (moved.length)
			brOpts.omr_networks_lan_ports = moved;
		add('network', 'device', n + '_dev', brOpts);
		add('network', 'interface', n, {
			proto: 'static', device: 'br-' + n, ipaddr: net + '.1', netmask: '255.255.255.0',
			multipath: 'off', ip4table: 'lan', omr_networks: usage
		});
	}
	// /usr/libexec/omr-networks-expire turns the network off then
	if (+w.expire > 0)
		uci.set('network', n, 'omr_networks_expire', String(now + +w.expire));
	// One cake for the whole network on its bridge. Seen from the router,
	// what it sends there (sqm's upload) is the devices' download.
	if (+w.down > 0 || +w.up > 0)
		add('sqm', 'queue', n + '_sqm', {
			enabled: '1', 'interface': dev, qdisc: 'cake', script: 'piece_of_cake.qos', linklayer: 'none',
			upload: String(Math.round(+w.down * 1000 || 0)), download: String(Math.round(+w.up * 1000 || 0)),
			eqdisc_opts: 'dual-dsthost', iqdisc_opts: 'dual-srchost'
		});
	// dhcpv4: dnsmasq's init defaults it to disabled, no range without it
	if (!wg)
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
	if (USAGES[usage].toLan && zones.indexOf('lan') > -1)
		add('firewall', 'forwarding', n + '_tolan', { src: n, dest: 'lan' });
	if (!wg)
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
		syncList(c, 'ss_rules', 'ifnames', dev, true);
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
		syncList(c, 'ss_rules', 'ifnames', n, false);
	});
	syncUpnp(n, false);
}

// The interface n and its own Wi-Fi on or off. until: the end of a time
// limit (seconds), none when 0. The schedule is left as it is.
function setNetworkOn(n, on, until) {
	var secs = [ [ 'network', n ] ].concat(uci.sections('wireless', 'wifi-iface').filter(function(x) {
		return x['.name'].indexOf(n + '_') == 0 && x.network === n;
	}).map(function(x) { return [ 'wireless', x['.name'] ]; }));
	secs.forEach(function(cs) {
		if (on)
			uci.unset(cs[0], cs[1], 'disabled');
		else
			uci.set(cs[0], cs[1], 'disabled', '1');
	});
	if (on && until > 0)
		uci.set('network', n, 'omr_networks_expire', String(until));
	else
		uci.unset('network', n, 'omr_networks_expire');
}

var RE_HM = /^([01]\d|2[0-3]):[0-5]\d$/;

// Weekly schedule of n: on at <on>, off at <off>, on the days (1 Monday ...
// 7 Sunday, as date +%u) it is turned on. No days: no schedule.
function setSchedule(n, days, on, off) {
	days = L.toArray(days).filter(function(d) { return /^[1-7]$/.test(d); });
	if (!days.length) {
		[ 'omr_networks_days', 'omr_networks_on', 'omr_networks_off' ].forEach(function(o) { uci.unset('network', n, o); });
		return;
	}
	if (!RE_HM.test(on) || !RE_HM.test(off) || on == off)
		throw new Error(_('Expecting two different times, as HH:MM'));
	uci.set('network', n, 'omr_networks_days', days);
	uci.set('network', n, 'omr_networks_on', on);
	uci.set('network', n, 'omr_networks_off', off);
}

function dayNames() {
	return [ null, _('Mon'), _('Tue'), _('Wed'), _('Thu'), _('Fri'), _('Sat'), _('Sun') ];
}

function qrBox(config) {
	return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:1em;align-items:flex-start' }, [
		E('div', { 'style': 'width:260px;background:#fff;padding:8px' },
			E(uqr.renderSVG(config, { pixelSize: 4, whiteColor: 'white', blackColor: 'black' }))),
		E('pre', { 'style': 'flex:1;min-width:260px;white-space:pre-wrap;word-break:break-all' }, config)
	]);
}

function devicesModal(n) {
	var priv = uci.get('network', n, 'private_key');
	return callPubKey(priv).then(function(keys) {
		var pub = keys.pub, show = E('div');
		var peers = uci.sections('network', 'wireguard_' + n);
		var name = E('input', { 'class': 'cbi-input-text', 'placeholder': _('Name of the device') });
		var rows = peers.map(function(p) {
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, p.description || p['.name']),
				E('td', { 'class': 'td' }, L.toArray(p.allowed_ips).join(', ')),
				E('td', { 'class': 'td cbi-section-actions' }, [
					p.private_key ? E('button', { 'class': 'cbi-button', 'click': function() {
						dom.content(show, qrBox(clientConfig(n, p, pub)));
					} }, _('QR code')) : '',
					' ',
					E('button', { 'class': 'cbi-button cbi-button-remove', 'click': ui.createHandlerFn(this, function() {
						uci.remove('network', p['.name']);
						return applyChanges();
					}) }, _('Remove'))
				])
			]);
		});
		ui.showModal(_('Devices of %s').format(n), [
			E('p', _('Each phone or laptop gets its own key. Scan its QR code with the WireGuard app, or copy its configuration. It then uses the Internet and reaches the LAN through this router, by way of the VPS.')),
			rows.length ? E('table', { 'class': 'table' }, rows) : E('em', _('No device yet.')),
			E('div', { 'style': 'margin:1em 0' }, [ name, ' ', E('button', { 'class': 'cbi-button cbi-button-add', 'click': ui.createHandlerFn(this, function() {
				var v = name.value.trim();
				if (!/^[A-Za-z0-9 ._-]{1,32}$/.test(v))
					return ui.addNotification(null, E('p', _('Expecting a name of 1 to 32 letters, digits, spaces, dots, dashes or underscores')), 'warning');
				return callKeyPair().then(function(k) {
					var sid = addPeer(n, { name: v, priv: k.priv, pub: k.pub });
					dom.content(show, [
						E('p', { 'class': 'alert-message notice' }, _('Scan it now, then save and apply: the device works once applied.')),
						qrBox(clientConfig(n, uci.get('network', sid), pub))
					]);
				}).catch(function(e) { ui.addNotification(null, E('p', e.message), 'error'); });
			}) }, _('Add device')) ]),
			show,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Close')), ' ',
				E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() { ui.hideModal(); applyChanges(); } }, _('Save & Apply'))
			])
		]);
	});
}

function turnOnModal(n) {
	var sel = E('select', { 'class': 'cbi-input-select' }, [
		E('option', { 'value': '' }, _('No time limit')),
		E('option', { 'value': '3600' }, _('1 hour')),
		E('option', { 'value': '14400' }, _('4 hours')),
		E('option', { 'value': '86400' }, _('1 day')),
		E('option', { 'value': '604800' }, _('1 week'))
	]);
	ui.showModal(_('Turn on %s').format(n), [
		E('p', [ _('Time limit'), ' ', sel ]),
		E('div', { 'class': 'right' }, [
			E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')), ' ',
			E('button', { 'class': 'cbi-button cbi-button-apply', 'click': ui.createHandlerFn(this, function() {
				return callUnixtime().then(function(now) {
					if (+sel.value > 0 && !(now > 0))
						throw new Error(_('Cannot read the router time'));
					setNetworkOn(n, true, +sel.value > 0 ? now + +sel.value : 0);
					ui.hideModal();
					return applyChanges();
				}).catch(function(e) { ui.addNotification(null, E('p', e.message), 'error'); });
			}) }, _('Turn on'))
		])
	]);
}

function scheduleModal(n) {
	var days = L.toArray(uci.get('network', n, 'omr_networks_days')), names = dayNames();
	var boxes = [ 1, 2, 3, 4, 5, 6, 7 ].map(function(d) {
		return E('label', { 'style': 'margin-right:1em' }, [
			E('input', { 'type': 'checkbox', 'value': String(d), 'checked': days.indexOf(String(d)) > -1 ? '' : null }), ' ', names[d]
		]);
	});
	var on = E('input', { 'type': 'time', 'class': 'cbi-input-text', 'value': uci.get('network', n, 'omr_networks_on') || '08:00' });
	var off = E('input', { 'type': 'time', 'class': 'cbi-input-text', 'value': uci.get('network', n, 'omr_networks_off') || '22:00' });
	var save = function(clear) {
		try {
			setSchedule(n, clear ? [] : boxes.map(function(b) { return b.firstChild; }).filter(function(c) { return c.checked; })
				.map(function(c) { return c.value; }), on.value, off.value);
		}
		catch (e) {
			return ui.addNotification(null, E('p', e.message), 'warning');
		}
		ui.hideModal();
		return applyChanges();
	};
	ui.showModal(_('Schedule of %s').format(n), [
		E('p', _('The network and its Wi-Fi are turned on at the first time on the days checked, and off at the second one, the next day when it is earlier. In between, they can still be turned on or off by hand.')),
		E('p', boxes),
		E('p', [ _('On at'), ' ', on, ' ', _('Off at'), ' ', off ]),
		E('div', { 'class': 'right' }, [
			E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')), ' ',
			days.length ? E('button', { 'class': 'cbi-button cbi-button-remove', 'click': function() { save(true); } }, _('Remove schedule')) : '',
			' ',
			E('button', { 'class': 'cbi-button cbi-button-apply', 'click': function() { save(false); } }, _('Save & Apply'))
		])
	]);
}

return view.extend({
	// exposed for tests/test_subnet.js
	freeSubnet: freeSubnet,
	pickName: pickName,
	ownedSections: ownedSections,
	portChoices: portChoices,
	createNetwork: createNetwork,
	deleteNetwork: deleteNetwork,
	addPeer: addPeer,
	clientConfig: clientConfig,
	setNetworkOn: setNetworkOn,
	setSchedule: setSchedule,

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
		var usageNames = { guest: _('Guest'), iot: _('IoT'), kids: _('Kids'), gaming: _('Gaming'), remote: _('Remote access') };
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
			var n = i['.name'], wg = i.proto == 'wireguard';
			var wired = L.toArray(uci.get('network', n + '_dev', 'ports'));
			var peers = wg ? uci.sections('network', 'wireguard_' + n).map(function(p) { return p.description || p['.name']; }) : [];
			var until = i.disabled == '1' ? _('Off') :
				i.omr_networks_expire ? new Date(i.omr_networks_expire * 1000).toLocaleString() : _('Always');
			var days = L.toArray(i.omr_networks_days), names = dayNames();
			if (days.length)
				until = [ until, E('br'), '%s %s-%s'.format(days.map(function(d) { return names[+d]; }).join(' '), i.omr_networks_on, i.omr_networks_off) ];
			var btn = function(cls, label, fn) {
				return [ E('button', { 'class': 'cbi-button ' + cls, 'click': ui.createHandlerFn(this, fn) }, label), ' ' ];
			};
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, n),
				E('td', { 'class': 'td' }, usageNames[i.omr_networks] || i.omr_networks),
				E('td', { 'class': 'td' }, wg ? L.toArray(i.addresses).join(', ') : '%s/%s'.format(i.ipaddr, i.netmask)),
				E('td', { 'class': 'td' }, ssids.concat(wired, peers).join(', ')),
				E('td', { 'class': 'td' }, until),
				E('td', { 'class': 'td cbi-section-actions' }, [].concat(
					wg ? btn('cbi-button-action', _('Devices'), function() { return devicesModal(n); }) : [],
					i.disabled == '1' ? btn('cbi-button-apply', _('Turn on'), function() { turnOnModal(n); }) :
						btn('cbi-button-neutral', _('Turn off'), function() { setNetworkOn(n, false); return applyChanges(); }),
					btn('cbi-button-action', _('Schedule'), function() { scheduleModal(n); }),
					btn('cbi-button-remove', _('Delete'), function() {
						if (!confirm(_('Delete the network %s, its Wi-Fi, DHCP and firewall settings? Its LAN ports go back to the LAN.').format(n)))
							return;
						deleteNetwork(n);
						return applyChanges();
					})
				))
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

		// nothing to put a local network on: only remote access is offered
		var local = radios.length || choices.lan.length || choices.free.length;
		var notLocal = { usage: 'remote', '!reverse': true };

		m = new form.JSONMap({ wizard: { usage: local ? 'guest' : 'remote', encryption: 'sae-mixed', radios: radios.map(function(r) { return r['.name']; }) } },
			_('Networks by usage'), intro);

		s = m.section(form.NamedSection, 'wizard', 'wizard', _('New network'));

		if (!local)
			s.description = E('div', { 'class': 'alert-message warning' },
				_('No Wi-Fi radio, free port or unused VLAN device: a new network has nothing to use. Create a VLAN in Network > Interfaces > Devices, or free a port.'));

		o = s.option(form.ListValue, 'usage', _('Usage'));
		if (local) {
			o.value('guest', _('Guest: Internet only, Wi-Fi clients cannot reach each other'));
			o.value('iot', _('IoT: Internet only, the LAN can reach these devices'));
			o.value('kids', _('Kids: Internet only, for parental control rules'));
			o.value('gaming', _('Gaming: Internet only, its traffic has priority (DSCP CS4), and UPnP, when enabled, opens its ports'));
		}
		o.value('remote', _('Remote access: phones and laptops away from home use the Internet and reach the LAN through this router, by way of the VPS (WireGuard)'));

		if (radios.length) {
			o = s.option(form.MultiValue, 'radios', _('Wi-Fi radios'), _('None: no Wi-Fi for this network.'));
			o.depends(notLocal);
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
			o.depends(notLocal);

			o = s.option(form.ListValue, 'encryption', _('Encryption'));
			o.value('sae-mixed', _('WPA2/WPA3 (mixed)'));
			o.value('psk2', _('WPA2'));
			o.depends(notLocal);

			o = s.option(form.Value, 'key', _('Wi-Fi key'));
			o.password = true;
			o.depends(notLocal);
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
			o.depends(notLocal);
		}

		o = s.option(form.ListValue, 'expire', _('Time limit'),
			_('At the end, the network and its Wi-Fi are turned off. Turn it on again from the list below.'));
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
					if (!USAGES[w.usage] || !USAGES[w.usage].wireguard)
						return createNetwork(w, dump, now);
					return callKeyPair().then(function(k) {
						w.priv = k.priv;
						createNetwork(w, dump, now);
					});
				});
			}).then(applyChanges, function() {});
		};

		return m.render().then(function(node) { return E([], [ node, list ]); });
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});

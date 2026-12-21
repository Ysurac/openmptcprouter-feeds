'use strict';
'require baseclass';
'require rpc';
'require uci';

/* The openmptcprouter.wizardadd payload, shared by the wizard and the
 * simple view's Internet connections page (luci-app-omr-simple). The
 * backend takes it as the full desired state: a field left out is often
 * deleted, so both pages must send the same thing. */

var callOMRWizardAdd = rpc.declare({
	object: 'openmptcprouter', method: 'wizardadd',
	params: [
		'interfaces', 'servers',
		'delete_intfs', 'delete_servers',
		'add_interface', 'add_interface_ifname',
		'add_server_name',
		'disableipv6', 'ula',
		'default_vpn', 'default_proxy',
		'encryption',
		'shadowsocks_key', 'shadowsocks2022_key',
		'glorytun_key', 'dsvpn_key',
		'mqvpn_key', 'mqvpn_scheduler', 'mqvpn_port',
		'mlvpn_password', 'softethervpn_password', 'ubond_password',
		'v2ray_user', 'xray_user', 'xray_transport',
		'v2rayudp', 'forceretrieve',
		'mptcpovervpn_vpn', 'country', 'dns64',
		'vxlan', 'vxlan_mode', 'vxlan_bridge_if',
		'master'
	],
	expect: { '': {} }
});

/* Every config the payload reads */
var configs = [
	'openmptcprouter', 'network', 'firewall', 'shadowsocks-libev',
	'shadowsocks-rust', 'v2ray', 'xray', 'glorytun', 'dsvpn', 'mlvpn',
	'ubond', 'softethervpn', 'sqm', 'qos', 'mqvpn', 'omr-tracker', 'unbound'
];

function wizardAddOnce(payload) {
	return callOMRWizardAdd(
		payload.interfaces,
		payload.servers,
		payload.delete_intfs,
		payload.delete_servers,
		payload.add_interface,
		payload.add_interface_ifname,
		payload.add_server_name,
		payload.disableipv6,
		payload.ula,
		payload.default_vpn,
		payload.default_proxy,
		payload.encryption,
		payload.shadowsocks_key,
		payload.shadowsocks2022_key,
		payload.glorytun_key,
		payload.dsvpn_key,
		payload.mqvpn_key,
		payload.mqvpn_scheduler,
		payload.mqvpn_port,
		payload.mlvpn_password,
		payload.softethervpn_password,
		payload.ubond_password,
		payload.v2ray_user,
		payload.xray_user,
		payload.xray_transport,
		payload.v2rayudp,
		payload.forceretrieve,
		payload.mptcpovervpn_vpn,
		payload.country,
		payload.dns64,
		payload.vxlan,
		payload.vxlan_mode,
		payload.vxlan_bridge_if,
		payload.master
	);
}

function splitDeviceAndVlan(device) {
	var d = device || '';
	if (!d || d.indexOf('/') !== -1)
		return { ifname: d, vlan: '' };

	var idx = d.lastIndexOf('.');
	if (idx <= 0)
		return { ifname: d, vlan: '' };

	return {
		ifname: d.substring(0, idx),
		vlan: d.substring(idx + 1)
	};
}

function uniqueValues(list) {
	var seen = {};
	return L.toArray(list).map(function(v) {
		return String(v == null ? '' : v).trim();
	}).filter(function(s) {
		if (!s || seen[s])
			return false;
		seen[s] = true;
		return true;
	});
}

/* Force TTL: /etc/firewall.ttl sets a network device section's ttl on the
 * device that section names, so it is read from the section naming the
 * interface's device. A modem's sysfs path names no device: its value is on
 * a nameless <intf>_dev, where the backend keeps it. */
function ttlOf(sid) {
	var dev = uci.get('network', sid, 'device') || '';
	var sec = null;
	if (dev)
		uci.sections('network', 'device', function(d) {
			if (!sec && d.name === dev)
				sec = d['.name'];
		});
	if (!sec && uci.get('network', sid + '_dev') && !uci.get('network', sid + '_dev', 'name'))
		sec = sid + '_dev';
	return sec ? (uci.get('network', sec, 'ttl') || '') : '';
}

return baseclass.extend({
	configs: configs,
	splitDeviceAndVlan: splitDeviceAndVlan,
	uniqueValues: uniqueValues,
	ttlOf: ttlOf,

	/* Devices never offered as a WAN or LAN port */
	excludeRe: /^(lo|6in4-omr6in4|mlvpn0|ifb|sit|gre|ip6|teql|erspan|tun|bond|vxlan|omrvxlan)/,

	/* What proto modemmanager takes as device: each modem's sysfs path
	 * (modem.generic.device), as the Lua wizard listed them. Fixed command,
	 * so the ACL can grant it as is: rpcd matches it with fnmatch(), so it
	 * must not hold any of * ? [ */
	MM_DEVICES_CMD: 'timeout 1 /usr/bin/mmcli -L 2>/dev/null | awk -F/ \'NF > 5 {print $6}\' | ' +
		'while read m x; do timeout 1 /usr/bin/mmcli -m "$m" --output-keyvalue 2>/dev/null | ' +
		'awk -F": " \'/^modem.generic.device /{print $2}\'; done',

	/* What the page shows and the payload sends before any change: the
	 * interfaces of the lan and wan zones, the servers and their pins */
	snapshot: function() {
		var state = {
			zoneLan: L.toArray(uci.get('firewall', 'zone_lan', 'network')),
			zoneWan: L.toArray(uci.get('firewall', 'zone_wan', 'network')),
			origIntfNames: [],
			origServerNames: [],
			origPins: {}
		};

		/* Snapshot existing interfaces/servers so deletions done in the form
		 * can be sent to the backend (nothing is staged via ubus uci anymore,
		 * see #4316). */
		state.zoneLan.concat(state.zoneWan).forEach(function(i) {
			if (uci.get('network', i) && state.origIntfNames.indexOf(i) === -1)
				state.origIntfNames.push(i);
		});
		uci.sections('openmptcprouter', 'server', function(srv) {
			state.origServerNames.push(srv['.name']);
			state.origPins[srv['.name']] = srv.api_pin || '';
		});

		return state;
	},

	/* Country and DNS64 act on omr-tracker and unbound: show what is in
	 * effect there, not the wizard's own copy, which a change on the
	 * OMR-Tracker or unbound page leaves behind (the backend compares
	 * with the same values). Set client-side only: an untouched field then
	 * sends what is in effect, and nothing is pushed. */
	useEffectiveValues: function() {
		var effCountry = uci.get('omr-tracker', 'defaults') ?
			(uci.get('omr-tracker', 'defaults', 'country') || 'world') :
			(uci.get('openmptcprouter', 'settings', 'country') || 'world');
		if (effCountry !== (uci.get('openmptcprouter', 'settings', 'country') || 'world'))
			uci.set('openmptcprouter', 'settings', 'country', effCountry);
		var isOn = function(v) { return ['1', 'true', 'yes', 'on'].indexOf(String(v)) !== -1; };
		var effDns64 = isOn(uci.get('unbound', 'ub_main') ?
			uci.get('unbound', 'ub_main', 'dns64') :
			uci.get('openmptcprouter', 'settings', 'dns64')) ? '1' : '0';
		if (effDns64 !== (isOn(uci.get('openmptcprouter', 'settings', 'dns64')) ? '1' : '0'))
			uci.set('openmptcprouter', 'settings', 'dns64', effDns64);
	},

	/* state: from snapshot(), with zoneWan/zoneLan kept up to date by the
	 * page. ttlValues: Force TTL values edited on the page. aes: the CPU has
	 * AES instructions (default cipher when none is set). */
	build: function(state, ttlValues, aes) {
		var zoneLan = state.zoneLan, zoneWan = state.zoneWan;
		var allIntfs = {};
		zoneLan.forEach(function(i) { allIntfs[i] = true; });
		zoneWan.forEach(function(i) { allIntfs[i] = true; });

		var interfaces = [];
		Object.keys(allIntfs).forEach(function(intf) {
			if (!uci.get('network', intf))
				return;

			var proto = uci.get('network', intf, 'proto') || 'static';
			var typeintf = uci.get('network', intf, 'type') || '';
			var device = uci.get('network', intf, 'device') || '';
			var dev = splitDeviceAndVlan(device);

			interfaces.push({
				name: intf,
				label: uci.get('network', intf, 'label') || '',
				proto: proto,
				type: typeintf,
				masterintf: uci.get('network', intf, 'masterintf') || '',
				ifname: dev.ifname,
				vlan: dev.vlan,
				device_ncm: proto === 'ncm' ? device : '',
				device_qmi: proto === 'qmi' ? device : '',
				device_modemmanager: proto === 'modemmanager' ? device : '',
				ipaddr: uci.get('network', intf, 'ipaddr') || '',
				ip6addr: uci.get('network', intf, 'ip6addr') || '',
				netmask: uci.get('network', intf, 'netmask') || '',
				gateway: uci.get('network', intf, 'gateway') || '',
				ip6gw: uci.get('network', intf, 'ip6gw') || '',
				ipv6: uci.get('openmptcprouter', intf, 'ipv6') ||
					(proto === 'dhcp' ? '0' : (uci.get('network', intf, 'ipv6') || '0')),
				apn: uci.get('network', intf, 'apn') || '',
				pincode: uci.get('network', intf, 'pincode') || '',
				delay: uci.get('network', intf, 'delay') || '',
				username: uci.get('network', intf, 'username') || '',
				password: uci.get('network', intf, 'password') || '',
				auth: uci.get('network', intf, 'auth') || '',
				mode: uci.get('network', intf, 'mode') || '',
				sqmenabled: uci.get('sqm', intf, 'enabled') || '0',
				sqmautorate: uci.get('sqm', intf, 'autorate') || '0',
				qosenabled: uci.get('qos', intf, 'enabled') || '0',
				/* a LAN has no multipath field: 'on' turned MPTCP on
				 * for a LAN that had no value (the mptcp init takes
				 * none as off) */
				multipath: uci.get('network', intf, 'multipath') ||
					(zoneLan.indexOf(intf) !== -1 ? 'off' : 'on'),
				lan: zoneLan.indexOf(intf) !== -1 ? '1' : '0',
				ttl: ttlValues.hasOwnProperty(intf) ? ttlValues[intf] : ttlOf(intf),
				downloadspeed: uci.get('network', intf, 'downloadspeed') || '0',
				uploadspeed: uci.get('network', intf, 'uploadspeed') || '0',
				testspeed: uci.get('openmptcprouter', intf, 'testspeed') || '0',
				multipathvpn: uci.get('openmptcprouter', intf, 'multipathvpn') || '0'
			});
		});

		var servers = [];
		var master = '';
		uci.sections('openmptcprouter', 'server', function(srv) {
			var sid = srv['.name'];
			var ips = uniqueValues(uci.get('openmptcprouter', sid, 'ip'));
			var password = uci.get('openmptcprouter', sid, 'password') || '';

			/* Skip a section that was added client-side (the empty "vps"
			 * placeholder, or "Add a new server" clicked and left
			 * alone) and still has neither an address nor a key: sending
			 * it would persist an addressless server, which the backend
			 * then has to treat as "a VPS is configured". After deleting
			 * the last real VPS that made the next save start the VPN and
			 * the proxy right back up. Sections that already exist in uci
			 * are always sent, so emptying a real server still updates it. */
			if (!ips.length && password === '' &&
			    state.origServerNames.indexOf(sid) === -1)
				return;

			if (!master && (uci.get('openmptcprouter', sid, 'master') === '1'))
				master = sid;

			var server = {
				name: sid,
				ips: ips,
				password: password,
				username: uci.get('openmptcprouter', sid, 'username') || 'openmptcprouter',
				disabled: uci.get('openmptcprouter', sid, 'disabled') || '0'
			};
			/* Only a pin the user typed in or emptied: the router learns
			 * one in the background, often after this page loaded, and
			 * sending the empty load-time value made the backend forget
			 * it. Left out, the backend keeps whatever it has. */
			var pin = uci.get('openmptcprouter', sid, 'api_pin') || '';
			if (pin !== (state.origPins[sid] || ''))
				server.api_pin = pin;
			servers.push(server);
		});

		if (!master && servers.length)
			master = servers[0].name;

		var delIntfs = state.origIntfNames.filter(function(n) {
			return !uci.get('network', n);
		});
		var delServers = state.origServerNames.filter(function(n) {
			return !uci.get('openmptcprouter', n);
		});

		return {
			interfaces: JSON.stringify(interfaces),
			servers: JSON.stringify(servers),
			delete_intfs: JSON.stringify(delIntfs),
			delete_servers: JSON.stringify(delServers),
			add_interface: '',
			add_interface_ifname: '',
			add_server_name: '',
			disableipv6: uci.get('openmptcprouter', 'settings', 'disable_ipv6') || '1',
			ula: uci.get('network', 'globals', 'ula_prefix') || '',
			default_vpn: uci.get('openmptcprouter', 'settings', 'vpn') || 'mqvpn',
			default_proxy: uci.get('openmptcprouter', 'settings', 'proxy') || '',
			encryption: (function(enc) {
				return enc === 'chacha20' ? 'chacha20-ietf-poly1305' : enc;
			})(uci.get('openmptcprouter', 'settings', 'encryption') || (aes ? 'aes-256-gcm' : 'chacha20-ietf-poly1305')),
			shadowsocks_key: uci.get('shadowsocks-libev', 'sss0', 'key') || '',
			shadowsocks2022_key: uci.get('shadowsocks-rust', 'sss0', 'password') || '',
			glorytun_key: uci.get('glorytun', 'vpn', 'key') || '',
			dsvpn_key: uci.get('dsvpn', 'vpn', 'key') || '',
			mqvpn_key: uci.get('mqvpn', 'auth', 'key') || '',
			mqvpn_scheduler: uci.get('mqvpn', 'multipath', 'scheduler') || '',
			mqvpn_port: uci.get('mqvpn', 'server', 'port') || '',
			mlvpn_password: uci.get('mlvpn', 'general', 'password') || '',
			softethervpn_password: uci.get('softethervpn', 'openmptcprouter', 'password') || '',
			ubond_password: uci.get('ubond', 'general', 'password') || '',
			v2ray_user: uci.get('v2ray', 'omrout', 's_vmess_user_id') || '',
			xray_user: uci.get('xray', 'omrout', 's_vmess_user_id') || '',
			xray_transport: uci.get('xray', 'omrout', 'ss_network') || 'tcp',
			v2rayudp: (uci.get('v2ray', 'main_transparent_proxy', 'redirect_udp') === '1' ||
				uci.get('xray', 'main_transparent_proxy', 'redirect_udp') === '1') ? '1' : '0',
			forceretrieve: uci.get('openmptcprouter', 'settings', 'forceretrieve') === '1' ? '1' : '',
			mptcpovervpn_vpn: uci.get('openmptcprouter', 'settings', 'mptcpovervpn') || 'wireguard',
			country: uci.get('openmptcprouter', 'settings', 'country') || 'world',
			dns64: uci.get('openmptcprouter', 'settings', 'dns64') || '0',
			vxlan: uci.get('openmptcprouter', 'settings', 'vxlan') || '0',
			vxlan_mode: uci.get('openmptcprouter', 'settings', 'vxlan_mode') || 'l3',
			vxlan_bridge_if: uci.get('openmptcprouter', 'settings', 'vxlan_bridge_if') || 'lan',
			master: master
		};
	},

	/* "Object not found" means the openmptcprouter object is not on ubusd,
	 * which is the case while rpcd restarts and walks its exec plugins. Retry
	 * once when it is back, then report the real error. */
	send: function(payload) {
		return wizardAddOnce(payload).catch(function(err) {
			var msg = (err && (err.message || err.toString())) || '';
			if (msg.indexOf('Object not found') === -1)
				throw err;

			return new Promise(function(resolve) {
				window.setTimeout(resolve, 1500);
			}).then(function() {
				return wizardAddOnce(payload);
			});
		});
	}
});

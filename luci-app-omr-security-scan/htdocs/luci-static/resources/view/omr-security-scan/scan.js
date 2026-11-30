'use strict';
'require view';
'require rpc';
'require ui';
'require dom';

/* One-click security assessment of the router's own settings. The checks
 * run in the omr-security-scan rpcd plugin, read-only; this page only holds
 * the texts, so they are translated, and links to where each one is fixed. */

var callScan = rpc.declare({
	object: 'omr-security-scan',
	method: 'scan',
	expect: { checks: [] }
});

var statusLabels = {
	ok: [ _('OK'), '#2e7d32' ],
	info: [ _('Info'), '#1565c0' ],
	warning: [ _('Warning'), '#ef6c00' ],
	risk: [ _('Risk'), '#c62828' ]
};

var unknownConfig = _('The web server configuration was not found.');

/* id: title, text per status, how to fix it, where */
var checks = {
	root_password: {
		title: _('Router password'),
		ok: _('The root account has a password.'),
		warning: _('The root account could not be read in /etc/shadow.'),
		risk: _('The root account has no password: anyone who reaches the router can log in to it.'),
		fix: _('Set a password.'),
		link: 'admin/system/admin/password'
	},
	ssh_wan: {
		title: _('SSH access from the Internet'),
		ok: _('SSH is not reachable from a WAN zone.'),
		risk: _('The SSH server answers on a port that the firewall accepts from a WAN zone.'),
		fix: _('Bind SSH to the LAN interface, or remove the firewall rule that opens its port.'),
		link: 'admin/system/admin/dropbear'
	},
	ssh_blank_root: {
		title: _('SSH login without a password'),
		ok: _('SSH does not let root in without a password.'),
		risk: _('root has no password and SSH allows password logins for root: the SSH server then lets root in without any password.'),
		fix: _('Set a root password, or turn off password authentication for root in the SSH settings.'),
		link: 'admin/system/admin/password'
	},
	luci_wan: {
		title: _('Web interface access from the Internet'),
		ok: _('The web interface is not reachable from a WAN zone.'),
		info: unknownConfig,
		risk: _('The web interface listens on a port that the firewall accepts from a WAN zone.'),
		fix: _('Remove the firewall rule that opens its port.'),
		link: 'admin/network/firewall/rules'
	},
	luci_https: {
		title: _('HTTPS for the web interface'),
		ok: _('HTTP requests are redirected to HTTPS.'),
		info: unknownConfig,
		warning: _('The web interface is used over plain HTTP: the password and the session travel in clear on the LAN.'),
		fix: _('Enable "Redirect to HTTPS".'),
		link: 'admin/system/admin/uhttpd'
	},
	wan_zone_policy: {
		title: _('WAN firewall zones'),
		ok: _('The WAN zones reject incoming connections.'),
		warning: _('A WAN zone forwards traffic between its own networks (forward policy ACCEPT).'),
		risk: _('A WAN zone accepts every incoming connection to the router (input policy ACCEPT).'),
		fix: _('Set the input and forward policies of the WAN zones to reject.'),
		link: 'admin/network/firewall/zones'
	},
	wifi: {
		title: _('Wi-Fi security'),
		ok: _('No enabled Wi-Fi access point uses a weak encryption.'),
		warning: _('A Wi-Fi network allows WPA1 or TKIP, or has WPS enabled.'),
		risk: _('A Wi-Fi network is open or uses WEP: anyone nearby can join it or read its traffic.'),
		fix: _('Use WPA2-PSK (CCMP) or WPA3-SAE, and turn WPS off.'),
		link: 'admin/network/wireless'
	},
	upnp: {
		title: _('UPnP'),
		ok: _('UPnP is off, or on in secure mode with access rules limited to ports 1024 and above.'),
		warning: _('A UPnP access rule lets devices open ports below 1024.'),
		risk: _('UPnP secure mode is off: any device on the LAN can open ports to any other device.'),
		fix: _('Turn on secure mode and keep the default rules, or turn UPnP off if no application needs it.'),
		link: 'admin/services/upnp'
	},
	dns_rebind: {
		title: _('DNS rebinding protection'),
		ok: _('The DNS server drops answers that point a public name to a private address.'),
		warning: _('DNS rebinding protection is off: a web page can reach the router and the LAN devices through a public name.'),
		fix: _('Turn on "Rebind protection".'),
		link: 'admin/network/dns'
	},
	port_forwards: {
		title: _('Port forwards'),
		ok: _('No port is forwarded from a WAN zone.'),
		info: _('These ports are forwarded from a WAN zone: each one exposes the device behind it.'),
		risk: _('A forward sends all ports to one device (DMZ): every service of that device is exposed to the Internet.'),
		fix: _('Forward only the ports that are needed, and remove the forwards no longer used.'),
		link: 'admin/network/firewall/forwards'
	},
	vps_api_pin: {
		title: _('Server API certificate'),
		ok: _('The router checks the certificate public key of each server API.'),
		warning: _('A server has no API certificate pin yet: the router will trust the first certificate it is shown.'),
		risk: _('A server API answered with another certificate key than the pinned one: someone may be intercepting the connection, or the server was reinstalled.'),
		fix: _('Enter the pin printed by the server installer in the wizard. If the server was reinstalled, empty the pin to trust its new certificate.'),
		link: 'admin/system/openmptcprouter/wizard'
	},
	firmware_age: {
		title: _('Firmware age'),
		ok: _('The firmware was built less than a year ago.'),
		info: _('The build date of the firmware is unknown.'),
		warning: _('The firmware was built more than a year ago and misses the security fixes made since.'),
		fix: _('Update the firmware.'),
		link: 'admin/system/flash'
	}
};

return view.extend({
	renderResults: function(results) {
		var counts = { ok: 0, info: 0, warning: 0, risk: 0 };
		var rows = results.filter(function(r) {
			return checks[r.id] && statusLabels[r.status];
		}).map(function(r) {
			var c = checks[r.id], label = statusLabels[r.status];
			var showFix = (r.status == 'warning' || r.status == 'risk' || (r.status == 'info' && r.id == 'port_forwards'));
			counts[r.status]++;
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'style': 'width:1%;white-space:nowrap' },
					E('span', { 'style': 'display:inline-block;min-width:5em;text-align:center;padding:.2em .6em;border-radius:.3em;color:#fff;background:' + label[1] }, label[0])),
				E('td', { 'class': 'td' }, [
					E('strong', {}, c.title), E('br'),
					c[r.status] || '',
					r.detail ? E('div', {}, E('code', {}, r.detail)) : ''
				]),
				E('td', { 'class': 'td' }, showFix ? [
					c.fix, ' ',
					E('a', { 'href': L.url(c.link) }, _('Open the settings'))
				] : '')
			]);
		});

		return E('div', {}, [
			E('p', {}, _('Risks: %d, warnings: %d, OK: %d').format(counts.risk, counts.warning, counts.ok)),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th' }, _('Status')),
					E('th', { 'class': 'th' }, _('Check')),
					E('th', { 'class': 'th' }, _('How to fix it'))
				])
			].concat(rows))
		]);
	},

	handleScan: function(out) {
		return callScan().then(L.bind(function(results) {
			dom.content(out, this.renderResults(results));
		}, this)).catch(function(err) {
			dom.content(out, E('p', {}, _('The scan failed: %s').format(err.message || err)));
		});
	},

	render: function() {
		var out = E('div');
		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('Security scan')),
			E('div', { 'class': 'cbi-map-descr' }, _('Checks the settings of this router for common security weaknesses. The scan only reads the configuration, it changes nothing.')),
			E('div', { 'class': 'cbi-section' }, [
				E('button', {
					'class': 'cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleScan', out)
				}, _('Scan')),
				out
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});

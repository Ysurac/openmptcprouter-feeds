'use strict';
'require view';
'require form';
'require rpc';
'require uci';

var callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: { '': {} }
});

/* Sections OMR creates itself, never shown here */
var ownSections = /^(omrvxlan|allow_dhcp_request_vpn)|_(dnsredir|vps)$/;

/* Only forwards this page can show and save back unchanged: from the
 * server (zone vpn) to one port of one LAN address */
function representable(s) {
	return (s.target || 'DNAT') == 'DNAT' &&
		s.src == 'vpn' &&
		[ undefined, 'tcp udp', 'tcp', 'udp' ].indexOf(s.proto) > -1 &&
		/^\d+$/.test(s.src_dport || '') &&
		/^\d+$/.test(s.dest_port || s.src_dport) &&
		s.dest_ip != null &&
		!s.src_ip && !s.src_mac && !s.src_dip && !s.ipset && !s.helper && !s.extra &&
		!ownSections.test(s['.name']);
}

/* How a forward from the server reaches the router: the VPN, the XRay or
 * V2Ray proxy (a "v2ray" forward, VPN none), or not at all */
function forwardPath() {
	var vpn = uci.get('openmptcprouter', 'settings', 'vpn') || 'none';

	if (vpn != 'none')
		return 'vpn';

	if (uci.get('xray', 'main', 'enabled') == '1' || uci.get('v2ray', 'main', 'enabled') == '1')
		return 'proxy';

	return null;
}

return view.extend({
	/* shortcut: reads the openmptcprouter, xray and v2ray configs (they hold
	 * the server keys) for two options; a restricted login (phase 2) needs an
	 * rpcd method returning only the path instead */
	load: function() {
		return Promise.all([
			L.resolveDefault(callHostHints(), {}),
			uci.load('openmptcprouter'),
			/* Not installed on every router (STEER has neither) */
			L.resolveDefault(uci.load('xray')),
			L.resolveDefault(uci.load('v2ray'))
		]);
	},

	render: function(data) {
		var hints = data[0];
		var path = forwardPath();
		var m, s, o;

		if (!path) {
			this.handleSave = this.handleSaveApply = this.handleReset = null;

			return E([
				E('h2', _('Port forwarding')),
				E('p', _('Port forwarding needs a VPN, or the XRay or V2Ray proxy, to the server. Choose one in the wizard of the advanced view.'))
			]);
		}

		m = new form.Map('firewall', _('Port forwarding'),
			_('Open a port on the public address of your server and send it to a device of your network. After Save & Apply, the server needs a few seconds to open or close the port.'));

		m.chain('dhcp');

		s = m.section(form.GridSection, 'redirect');
		s.anonymous = true;
		s.addremove = true;
		s.sortable = false;
		s.nodescriptions = true;
		s.addbtntitle = _('Add a port');
		s.filter = function(sid) { return representable(uci.get('firewall', sid)) };

		/* Set what this page doesn't show before the modal opens; an edit
		 * keeps them as they are, the "v2ray" flag included */
		s.handleAdd = function(ev) {
			var sid = this.map.data.add('firewall', 'redirect');

			this.map.data.set('firewall', sid, 'src', 'vpn');
			this.map.data.set('firewall', sid, 'dest', 'lan');
			this.map.data.set('firewall', sid, 'target', 'DNAT');

			if (path == 'proxy')
				this.map.data.set('firewall', sid, 'v2ray', '1');

			this.map.addedSection = sid;

			return this.renderMoreOptionsModal(sid);
		};

		o = s.option(form.Value, 'name', _('Name'));
		o.rmempty = false;
		o.placeholder = _('Game console');

		o = s.option(form.ListValue, 'proto', _('Protocol'));
		o.value('tcp udp', 'TCP + UDP');
		o.value('tcp', 'TCP');
		o.value('udp', 'UDP');
		/* unset is "tcp udp" for fw4 and the server: keep it unset */
		o.cfgvalue = function(sid) { return uci.get('firewall', sid, 'proto') || 'tcp udp' };

		o = s.option(form.Value, 'src_dport', _('Public port'));
		o.rmempty = false;
		o.datatype = 'port';
		o.validate = function(sid, value) {
			/* the server keeps 65000 and up for itself */
			if (+value >= 65000)
				return _('Use a port below 65000');

			return true;
		};

		o = s.option(form.Value, 'dest_ip', _('Device'));
		o.rmempty = false;
		o.datatype = 'ip4addr("nomask")';
		Object.keys(hints).forEach(function(mac) {
			L.toArray(hints[mac].ipaddrs).forEach(function(ip) {
				o.value(ip, hints[mac].name ? '%s (%s)'.format(hints[mac].name, ip) : ip);
			});
		});

		o = s.option(form.Value, 'dest_port', _('Device port'));
		o.datatype = 'port';
		o.placeholder = _('same as public');

		o = s.option(form.Flag, '_reserve', _('Keep this address'),
			_('Always give this device the same address, so the forward keeps reaching it.'));
		o.modalonly = true;
		o.cfgvalue = function() { return '0' };
		o.remove = function() {};
		o.write = function(sid, value) {
			var ip = this.section.formvalue(sid, 'dest_ip');
			var mac = Object.keys(hints).filter(function(mac) {
				return L.toArray(hints[mac].ipaddrs).indexOf(ip) > -1;
			})[0];

			if (value != '1' || !mac || uci.sections('dhcp', 'host').some(function(h) {
				return L.toArray(h.mac).some(function(x) { return x.toUpperCase() == mac.toUpperCase() });
			}))
				return;

			var host = uci.add('dhcp', 'host');

			uci.set('dhcp', host, 'mac', mac);
			uci.set('dhcp', host, 'ip', ip);

			if (hints[mac].name)
				uci.set('dhcp', host, 'name', hints[mac].name);
		};

		return m.render();
	}
});

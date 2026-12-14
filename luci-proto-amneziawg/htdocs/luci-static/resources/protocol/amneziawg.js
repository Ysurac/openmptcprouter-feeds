'use strict';
'require uci';
'require form';
'require network';

// Keys are 32 bytes: 43 base64 characters and one '='. The netifd handler
// also turns 'generate' into a fresh private key.
function validateKey(section_id, value) {
	if (!value || value == 'generate' || /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/.test(value))
		return true;

	return _('Invalid Base64 key string');
}

// H1-H4 are a message type number or, since AmneziaWG 2.0, a range of them
function validateHeader(section_id, value) {
	if (!value || /^\d+(-\d+)?$/.test(value))
		return true;

	return _('Expecting a number or a range like 100-200');
}

return network.registerProtocol('amneziawg', {
	getI18n() {
		return _('AmneziaWG VPN');
	},

	getIfname() {
		return this._ubus('l3_device') || this.sid;
	},

	getPackageName() {
		return 'amneziawg-tools';
	},

	isFloating() {
		return true;
	},

	isVirtual() {
		return true;
	},

	getDevices() {
		return null;
	},

	containsDevice(ifname) {
		return (network.getIfnameOf(ifname) == this.getIfname());
	},

	renderFormOptions(s) {
		let o;

		o = s.taboption('general', form.Value, 'private_key', _('Private Key'), _('Required. Base64-encoded private key for this interface.'));
		o.password = true;
		o.validate = validateKey;
		o.rmempty = false;

		o = s.taboption('general', form.Value, 'listen_port', _('Listen Port'), _('Optional. UDP port used for outgoing and incoming packets.'));
		o.datatype = 'port';
		o.placeholder = _('random');
		o.optional = true;

		o = s.taboption('general', form.DynamicList, 'addresses', _('IP Addresses'));
		o.datatype = 'ipaddr';
		o.optional = true;

		o = s.taboption('general', form.Flag, 'nohostroute', _('No Host Routes'), _('Optional. Do not create host routes to peers.'));
		o.optional = true;

		o = s.taboption('advanced', form.Value, 'mtu', _('MTU'), _('Optional. Maximum Transmission Unit of tunnel interface.'));
		o.datatype = 'range(0,8940)';
		o.placeholder = '1420';
		o.optional = true;

		o = s.taboption('advanced', form.Value, 'fwmark', _('Firewall Mark'), _('Optional. 32-bit mark for packets during firewall processing. Enter value in hex, starting with <code>0x</code>.'));
		o.optional = true;
		o.validate = function(section_id, value) {
			if (value.length > 0 && !value.match(/^0x[a-fA-F0-9]{1,8}$/))
				return _('Invalid hexadecimal value');

			return true;
		};

		o = s.taboption('advanced', form.DynamicList, 'ip6prefix', _('IPv6 routed prefix'), _('This is the prefix routed to you by your provider for use by clients'));
		o.datatype = 'cidr6';

		// -- obfuscation: both ends must use the same values -------------------------

		try {
			s.tab('obfuscation', _('Obfuscation'), _('These values must match the server. With MPTCP over VPN, OpenMPTCProuter copies them from the server and overwrites any change made here.'));
		}
		catch(e) {}

		for (const [ opt, label, desc ] of [
			[ 'jc', _('Junk packet count (Jc)'), _('Junk packets sent before each handshake.') ],
			[ 'jmin', _('Junk packet minimum size (Jmin)'), null ],
			[ 'jmax', _('Junk packet maximum size (Jmax)'), null ],
			[ 's1', _('Handshake initiation padding (S1)'), null ],
			[ 's2', _('Handshake response padding (S2)'), null ],
			[ 's3', _('Cookie reply padding (S3)'), null ],
			[ 's4', _('Transport packet padding (S4)'), null ]
		]) {
			o = s.taboption('obfuscation', form.Value, 'awg_' + opt, label, desc);
			o.datatype = 'uinteger';
			o.optional = true;
		}

		for (let i = 1; i <= 4; i++) {
			o = s.taboption('obfuscation', form.Value, 'awg_h' + i, _('Message type header (H%d)').format(i));
			o.validate = validateHeader;
			o.optional = true;
		}

		for (let i = 1; i <= 5; i++) {
			o = s.taboption('obfuscation', form.Value, 'awg_i' + i, _('Signature packet (I%d)').format(i));
			o.optional = true;
		}

		// -- peers -----------------------------------------------------------------------

		try {
			s.tab('peers', _('Peers'));
		}
		catch(e) {}

		o = s.taboption('peers', form.SectionValue, '_peers', form.GridSection, 'amneziawg_%s'.format(s.section));
		o.depends('proto', 'amneziawg');

		const ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;

		ss.renderSectionPlaceholder = function() {
			return E('em', _('No peers defined yet.'));
		};

		o = ss.option(form.Flag, 'disabled', _('Disabled'));
		o.editable = true;
		o.optional = true;
		o.width = '5%';

		o = ss.option(form.Value, 'description', _('Description'), _('Optional. Description of peer.'));
		o.optional = true;

		o = ss.option(form.Value, 'public_key', _('Public Key'));
		o.modalonly = true;
		o.validate = validateKey;
		o.rmempty = false;

		o = ss.option(form.Value, 'preshared_key', _('Preshared Key'), _('Optional. Base64-encoded preshared key. Adds in an additional layer of symmetric-key cryptography for post-quantum resistance.'));
		o.modalonly = true;
		o.validate = validateKey;
		o.password = true;

		o = ss.option(form.DynamicList, 'allowed_ips', _('Allowed IPs'));
		o.datatype = 'ipaddr';

		o = ss.option(form.Flag, 'route_allowed_ips', _('Route Allowed IPs'), _('Optional. Create routes for Allowed IPs for this peer.'));
		o.modalonly = true;

		o = ss.option(form.Value, 'endpoint_host', _('Endpoint Host'), _('Optional. Host of peer. Names are resolved prior to bringing up the interface.'));
		o.datatype = 'host';
		o.textvalue = function(section_id) {
			const host = this.cfgvalue(section_id);
			const port = this.section.cfgvalue(section_id, 'endpoint_port');

			return host ? '%h:%s'.format(host, port || '51820') : '*';
		};

		o = ss.option(form.Value, 'endpoint_port', _('Endpoint Port'), _('Optional. Port of peer.'));
		o.modalonly = true;
		o.placeholder = '51820';
		o.datatype = 'port';

		o = ss.option(form.Value, 'persistent_keepalive', _('Persistent Keep Alive'), _('Optional. Seconds between keep alive messages. Default is 0 (disabled). Recommended value if this device is behind a NAT is 25.'));
		o.modalonly = true;
		o.datatype = 'range(0,65535)';
		o.placeholder = '0';
	},

	deleteConfiguration() {
		uci.sections('network', 'amneziawg_%s'.format(this.sid), function(s) {
			uci.remove('network', s['.name']);
		});
	}
});

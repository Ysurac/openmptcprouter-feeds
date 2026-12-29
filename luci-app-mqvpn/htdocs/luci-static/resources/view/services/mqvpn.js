'use strict';
'require form';
'require uci';

return L.view.extend({
	load: function() {
		return uci.load('mqvpn');
	},

	render: function() {
		var m, s, o;

		m = new form.Map('mqvpn', _('MQVPN'), _('QUIC-based VPN tunnel'));

		s = m.section(form.NamedSection, 'settings', 'settings', _('General'));
		s.addremove = false;

		o = s.option(form.Flag, 'enable', _('Enabled'));
		o.default = o.disabled;

		s = m.section(form.NamedSection, 'server', 'server', _('Server'));
		s.addremove = false;

		o = s.option(form.Value, 'ip', _('Server address'));
		o.description = _('IP address or hostname of the MQVPN server');
		o.datatype = 'host';
		o.rmempty = false;

		o = s.option(form.Value, 'port', _('Server port'));
		o.datatype = 'port';
		o.placeholder = '443';
		o.rmempty = false;

		o = s.option(form.Value, 'server_name', _('Server name (SNI)'));
		o.description = _('TLS SNI/verification name, if different from the server address');
		o.rmempty = true;

		/* rmempty = false on every option below whose value the daemon always
		 * needs: form.js drops an option whose value equals the widget default,
		 * so simply opening this page and saving it queued the removal of the
		 * log level, the kill switch, the congestion control, auto WAN and the
		 * rest -- 15 removals in total with the depends()-gated ones. A missing
		 * option is only harmless while every reader's idea of the default
		 * matches this page's, which is exactly the assumption that broke in
		 * #4348, #4349 and #4352. */
		o = s.option(form.Flag, 'insecure', _('Insecure TLS'));
		o.description = _('Skip TLS certificate verification');
		o.default = o.enabled;
		o.rmempty = false;

		/* Set from the VPS API by openmptcprouter-vps (GHSA-qq6x-5r9f-2w3m);
		 * shown so it can be checked against the VPS or entered by hand. */
		o = s.option(form.Value, 'pinned_pubkey', _('Server key pin'));
		o.description = _('Base64 SHA-256 of the server certificate public key, retrieved from the VPS. When set, only a server holding this key is accepted and Insecure TLS is ignored');
		o.placeholder = 'sha256//...';
		o.rmempty = true;
		o.validate = function(section_id, value) {
			if (!value || /^\s*(sha256\/\/)?[A-Za-z0-9+\/]{43}=(\s*;\s*(sha256\/\/)?[A-Za-z0-9+\/]{43}=){0,3}\s*$/.test(value))
				return true;
			return _('Expecting a base64 SHA-256 pin (sha256// optional), at most 4 separated by ;');
		};

		s = m.section(form.NamedSection, 'tls', 'tls', _('TLS'));
		s.addremove = false;

		o = s.option(form.Value, 'cipher', _('Cipher suites'));
		o.description = _('Colon-separated list of TLS cipher suites (leave empty for defaults)');
		o.placeholder = 'TLS_AES_128_GCM_SHA256:TLS_CHACHA20_POLY1305_SHA256';
		o.rmempty = true;

		s = m.section(form.NamedSection, 'auth', 'auth', _('Authentication'));
		s.addremove = false;

		o = s.option(form.Value, 'user', _('User'));
		o.description = _('Optional: identifies this client on the server (shown in status/logs)');
		o.rmempty = true;
		/* mqvpn refuses to start on a name it would not accept from a
		 * server-side user, and in the generated INI a ' #' or ' ;' starts a
		 * comment, which would silently cut the name. */
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			if (/["\\\x00-\x1f]/.test(value) || /\s[#;]/.test(value) ||
			    unescape(encodeURIComponent(value)).length > 63)
				return _('Expecting at most 63 bytes, without ", \\, control characters, or # or ; after a space');
			return true;
		};

		o = s.option(form.Value, 'key', _('Key'));
		o.rmempty = false;
		o.password = true;

		s = m.section(form.NamedSection, 'interface', 'interface', _('Interface'));
		s.addremove = false;

		o = s.option(form.Value, 'tun_name', _('Tunnel name'));
		o.default = 'mqvpn0';
		o.rmempty = true;

		o = s.option(form.ListValue, 'log_level', _('Log level'));
		o.value('debug', _('Debug'));
		o.value('info',  _('Info'));
		o.value('warn',  _('Warning'));
		o.value('error', _('Error'));
		o.description = _('Info is the default: it records the path and connection events needed to follow a tunnel problem. Warning keeps the log quieter but still records why a tunnel failed to establish; Error hides the tunnel setup result entirely.');
		o.default = 'info';
		o.rmempty = false;

		o = s.option(form.Value, 'mtu', _('MTU'));
		o.description = _('TUN MTU cap in bytes (1280–9000, leave empty for auto)');
		o.datatype = 'range(1280, 9000)';
		o.placeholder = 'auto';
		o.rmempty = true;

		/* Both ends must agree: openmptcprouter-vps sends these two to the
		 * server, where they apply to every client of it */
		o = s.option(form.Value, 'path_mtu', _('Path MTU'));
		o.description = _('Largest IP packet the networks to the server carry without fragmenting (1280–9000): mqvpn sizes its QUIC packets to fit, 1500 gives a tunnel MTU of 1418. Leave empty to use the server\'s value, 0 for 1400-byte packets. Also set on the server, for all its clients.');
		o.datatype = 'uinteger';
		o.placeholder = '0';
		/* Plain decimal only: +value took "01500" and "00", which the
		 * init refuses, and the tunnel then stayed down */
		o.validate = function(section_id, value) {
			var n = +value;
			if (!value || value === '0' ||
			    (/^[1-9][0-9]{3}$/.test(value) && n >= 1280 && n <= 9000))
				return true;
			return _('Expecting 0 or a value from 1280 to 9000');
		};
		o.rmempty = true;

		o = s.option(form.Flag, 'pmtud', _('Path MTU discovery'));
		o.description = _('Probe the size of packets the networks to the server carry instead of using a fixed one, up to the Path MTU when set. Also set on the server, for all its clients.');
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'kill_switch', _('Kill switch'));
		o.description = _('Block all traffic if the VPN tunnel goes down');
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'reconnect', _('Reconnect'));
		o.description = _('Automatically reconnect on failure');
		o.default = o.enabled;
		o.rmempty = false;

		o = s.option(form.Value, 'reconnect_interval', _('Reconnect interval'));
		o.description = _('Seconds before the first reconnection attempt; the wait doubles after each failed attempt, up to 60 seconds');
		o.datatype = 'uinteger';
		o.default = '5';
		/* rmempty = false for the same reason as the flags above: the stored
		 * value is the one the daemon reads (init.d falls back to 5 only when
		 * the option is absent), so it has to be written, not dropped for
		 * matching the widget's default. */
		o.rmempty = false;
		/* retain: an option whose dependency is off is removed by form.js on
		 * every save, so merely opening this page and saving it deleted the
		 * settings behind each disabled feature -- the reinjection mode, the
		 * FEC scheme, both reorder limits and the manual path lists. Keep
		 * them, so turning the feature back on finds what was configured for
		 * it. Same fix as the wizard's #4350. */
		o.retain = true;
		o.depends('reconnect', '1');

		o = s.option(form.Flag, 'route_via_server', _('Route via server'));
		o.description = _('Send all traffic to the server\'s tunnel address as gateway (0.0.0.0/1 and 128.0.0.0/1 routes); the default route is left as it is');
		o.default = o.disabled;

		o = s.option(form.Flag, 'no_routes', _('No automatic routes'));
		o.description = _('Skip all automatic route setup and manage routes manually');
		o.default = o.enabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'routed_lan', _('Routed LAN'));
		o.description = _('Send the LAN into the tunnel with its own addresses, masqueraded by the server instead of this router. The routers of a high availability pair can then share the LAN on the server. Needs a server that supports it.');
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.DynamicList, 'dns', _('DNS servers'));
		// mqvpn 0.22 refuses to start on a DNS entry that is not a bare address
		o.datatype = 'ipaddr("nomask")';
		o.rmempty = true;

		s = m.section(form.NamedSection, 'control', 'control', _('Control API'));
		s.addremove = false;

		o = s.option(form.Value, 'control_port', _('Port'));
		o.description = _('TCP port for the JSON control API, used to add and remove paths on failover (default: 9091)');
		o.datatype = 'port';
		o.placeholder = '9091';
		o.rmempty = true;

		o = s.option(form.Value, 'control_addr', _('Bind address'));
		o.description = _('Address to bind the control API (default: 127.0.0.1)');
		o.datatype = 'ipaddr';
		o.placeholder = '127.0.0.1';
		o.rmempty = true;

		s = m.section(form.NamedSection, 'multipath', 'multipath', _('Multipath'));
		s.addremove = false;

		o = s.option(form.ListValue, 'scheduler', _('Scheduler'));
		o.value('wlb',         _('Weighted Load Balancing'));
		o.value('wlb_udp_pin', _('WLB with UDP pinning'));
		o.value('minrtt',      _('Minimum RTT'));
		o.value('wrtt',        _('Weighted RTT'));
		o.value('wrr',         _('Weighted Round Robin'));
		o.value('backup',      _('Backup', 'multipath mode'));
		o.value('backup_fec',  _('Backup with FEC'));
		o.value('rap',         _('RAP'));
		o.value('redundant',   _('Redundant'));
		o.value('dscp',        _('DSCP'));
		o.default = 'minrtt';
		/* Removed when it equals the default, the VPS sync would then adopt
		 * the server's own scheduler: Minimum RTT could not be chosen back */
		o.rmempty = false;
		o.description = _('With "Weighted RTT" or "Weighted Round Robin", each path\'s weight is taken from its interface\'s "Weight" setting (Network page, same value used by the MPTCP weight schedulers and settable via the API) and pushed to mqvpn automatically. "Weighted RTT" favors the highest-weight path until it\'s congestion-window-limited, while "Weighted Round Robin" interleaves traffic across paths in proportion to their weight. "Redundant" broadcasts every packet on every usable path; use only for loss-critical, low-bitrate traffic.');

		o = s.option(form.ListValue, 'cc', _('Congestion control'));
		o.value('bbr2',      _('BBR2'));
		o.value('bbr',       _('BBR'));
		o.value('cubic',     _('CUBIC'));
		o.value('new_reno',  _('New Reno'));
		o.value('copa',      _('Copa'));
		o.value('unlimited', _('Unlimited'));
		o.value('none',      _('None'));
		o.default = 'bbr2';
		o.rmempty = false;

		o = s.option(form.Flag, 'auto_wan', _('Auto WAN'));
		o.description = _('Automatically add WAN interfaces as multipath paths. If disabled, use the paths defined below.');
		o.default = o.enabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'reinjection_control', _('Reinjection control'));
		o.description = _('Enable reinjection control');
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.ListValue, 'reinjection_mode', _('Reinjection mode'));
		o.value('default', _('Default'));
		o.value('deadline', _('Deadline'));
		o.default = 'default';
		o.rmempty = false;
		o.retain = true;
		o.depends('reinjection_control', '1');

		o = s.option(form.Flag, 'fec_enable', _('FEC'));
		o.description = _('Enable Forward Error Correction');
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.ListValue, 'fec_scheme', _('FEC scheme'));
		o.value('galois_calculation', _('Galois Calculation'));
		o.value('packet_mask',        _('Packet Mask'));
		o.value('reed_solomon',       _('Reed-Solomon'));
		o.value('xor',                _('XOR'));
		o.default = 'reed_solomon';
		o.rmempty = false;
		o.retain = true;
		o.depends('fec_enable', '1');

		o = s.option(form.Flag, 'sync_path_labels', _('Sync path labels to server'));
		o.description = _('Announce this path\'s weight and DSCP mask (set via the control API\'s set_path_weight/set_path_dscp_mask) to the server, so it adopts the same labels for downlink scheduling. Disable to stop announcing entirely -- the server then cannot adopt this client\'s labels regardless of its own setting. Both labels are managed on the Network page\'s "DSCP / Weight Routing" section, not here -- weight per WAN, and DSCP class pins (upload side only; mqvpn\'s downlink always mirrors upload, it cannot be pinned to a different WAN).');
		o.default = o.enabled;

		o = s.option(form.Value, 'init_max_path_id', _('Initial max path ID'));
		o.description = _('draft-21 initial_max_path_id transport parameter. Lower it (e.g. 2) to force PATHS_BLOCKED for testing; leave empty for the default');
		o.datatype = 'and(uinteger,max(128))';
		o.rmempty = true;

		o = s.option(form.Flag, 'redundant', _('Redundant mode'));
		o.description = _('Upload only: send a copy of each outgoing UDP packet over every usable path, so a live stream keeps going when one connection drops. mqvpn does not remove the copies, the receiving application must discard them (SRT does). Uses up to twice the data with two paths, three times with three: every connection should be able to carry the stream on its own. No effect with the "Backup with FEC" scheduler.');
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Value, 'redundant_ports', _('Redundant ports'));
		o.description = _('Comma-separated destination UDP ports to copy, at most 16 (leave empty for all UDP)');
		o.placeholder = '5004,5005';
		/* mqvpn refuses to start on a list it cannot parse rather than copy
		 * all UDP */
		o.validate = function(section_id, value) {
			if (!value)
				return true;
			var ports = value.split(',');
			if (ports.length > 16)
				return _('Expecting at most 16 ports');
			for (var i = 0; i < ports.length; i++) {
				var p = ports[i].trim();
				if (!/^[0-9]+$/.test(p) || +p < 1 || +p > 65535)
					return _('Expecting a comma-separated list of ports');
			}
			return true;
		};
		o.rmempty = true;
		o.retain = true;
		o.depends('redundant', '1');

		o = s.option(form.DynamicList, 'path', _('Paths'));
		o.description = _('Network interfaces to use as multipath paths');
		o.rmempty = true;
		o.retain = true;
		o.depends('auto_wan', '0');

		o = s.option(form.DynamicList, 'backup_path', _('Backup paths'));
		o.description = _('Network interfaces to use as backup multipath paths');
		o.rmempty = true;
		o.retain = true;
		o.depends('auto_wan', '0');

		s = m.section(form.NamedSection, 'reorder', 'reorder', _('Reorder'));
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('Enable reorder buffer'));
		o.description = _('Reorder the inner UDP datagrams that arrive out of order over different paths (off by default, also applied on the server)');
		o.default = o.disabled;
		o.rmempty = false;

		o = s.option(form.Value, 'max_wait_ms', _('Max wait (ms)'));
		o.description = _('Max hold time before releasing a gap (ms)');
		o.datatype = 'uinteger';
		o.placeholder = '30';
		o.rmempty = true;
		o.retain = true;
		o.depends('enabled', '1');

		o = s.option(form.Value, 'cap_packets', _('Cap packets'));
		o.description = _('Max buffered datagrams per flow (power of two, at most 65536)');
		o.datatype = 'uinteger';
		o.placeholder = '1024';
		/* mqvpn ignores any other value with a warning and keeps 1024 */
		o.validate = function(section_id, value) {
			var n = +value;
			if (!value || (n >= 1 && n <= 65536 && (n & (n - 1)) == 0))
				return true;
			return _('Expecting a power of two from 1 to 65536');
		};
		o.rmempty = true;
		o.retain = true;
		o.depends('enabled', '1');

		s = m.section(form.TypedSection, 'reorder_rule', _('Reorder rules'));
		s.addremove = true;
		s.anonymous = true;

		o = s.option(form.ListValue, 'proto', _('Protocol'));
		/* the only protocol mqvpn reorders: it applied a TCP rule to UDP */
		o.value('udp', _('UDP'));
		o.rmempty = false;

		o = s.option(form.Value, 'port', _('Port'));
		o.datatype = 'port';
		o.rmempty = false;

		o = s.option(form.ListValue, 'profile', _('Profile'));
		o.value('cellular_bond', _('Cellular Bond'));
		o.value('fiber_lte',     _('Fiber + LTE'));
		o.value('quic_bulk',     _('QUIC Bulk'));
		o.value('low_latency',   _('Low Latency'));
		o.value('default_udp',   _('Default UDP (pass-through)'));
		o.rmempty = false;

		s = m.section(form.NamedSection, 'advanced', 'advanced', _('Advanced'));
		s.addremove = false;

		o = s.option(form.Value, 'recv_rate_limit', _('Receive rate limit'));
		o.description = _('Client-only: cap QUIC receive window to N bytes/sec (0 = no cap)');
		o.datatype = 'uinteger';
		o.placeholder = '0';
		o.rmempty = true;

		o = s.option(form.Flag, 'tun_offload', _('Tunnel offload'));
		o.description = _('Read large batches of traffic from the tunnel interface at once, lowering CPU use at high throughput. Also set on the server, for all its clients.');
		o.default = o.enabled;
		o.rmempty = false;

		o = s.option(form.Flag, 'tun_gro', _('Tunnel GRO'));
		o.description = _('Merge consecutive TCP packets, and same-size UDP datagrams, written to the tunnel interface. Also set on the server, for all its clients.');
		o.default = o.enabled;
		o.rmempty = false;
		o.retain = true;
		o.depends('tun_offload', '1');

		return m.render();
	}
});

'use strict';
'require form';
'require fs';
'require view';
'require uci';

var cfgtypes = ['defaults','interface'];

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.stat('/usr/bin/httping'), {}),
			L.resolveDefault(fs.stat('/usr/bin/dig'), {}),
			L.resolveDefault(fs.stat('/usr/sbin/glorytun-udp'), {}),
//			L.resolveDefault(fs.stat('/usr/bin/nping'), {}),
//			L.resolveDefault(fs.stat('/usr/bin/arping'), {}),
			uci.load('omr-tracker')
		]);
	},

	render: function (stats) {
		var m, s, o;

		m = new form.Map('omr-tracker', _('OMR-Tracker - Interfaces'),
			_('Names must match the interface name found in /etc/config/network.') + '<br />' +
			_('Names may contain characters A-Z, a-z, 0-9, _ and no spaces-'));

		//s = m.section(form.GridSection, 'defaults');
		s = m.section(form.GridSection);
		s.addremove = true;
		s.anonymous = false;
		s.nodescriptions = true;
		s.cfgsections = function() {
			return this.map.data.sections(this.map.config)
				.filter(function(s) { return cfgtypes.indexOf(s['.type']) !== -1; })
				.map(function(s) { return s['.name']; });
		};

		s.handleAdd = function(ev) {
			this.sectiontype = 'interface';
			var promise = form.GridSection.prototype.handleAdd.apply(this, arguments);
			this.sectiontype = undefined;
			return promise;
		};

		// Purely cosmetic in-modal section divider (DummyValue, never read
		// from or written to uci). Pass advanced=true to gate it behind the
		// "Show advanced settings" toggle like any other option.
		function heading(name, title, advanced) {
			var h = s.option(form.DummyValue, name);
			h.rawhtml = true;
			h.modalonly = true;
			h.cfgvalue = function() { return '<h3 style="margin:1em 0 .25em">' + title + '</h3>'; };
			if (advanced)
				h.depends('_show_adv', '1');
			return h;
		}

		// omr-tracker gives an interface section without the option the value
		// of the defaults section, and the tracker's own default when that has
		// none either (_validate_section in the init script). Show the value
		// the tracker runs with, and write only a change: a box left as it was
		// keeps the interface following the defaults section, and an unticked
		// box is written as 0 rather than removed, which would bring the
		// defaults' value back.
		function inheritFlag(o, fallback) {
			var inherited = function(section_id) {
				var v = null;
				if (uci.get('omr-tracker', section_id, '.type') == 'interface')
					v = uci.get('omr-tracker', 'defaults', o.option);
				return (v != null) ? v : fallback;
			};
			o.default = fallback;
			o.cfgvalue = function(section_id) {
				var v = uci.get('omr-tracker', section_id, this.option);
				return (v != null) ? v : inherited(section_id);
			};
			o.parse = function(section_id) {
				if (!this.isActive(section_id))
					return form.Flag.prototype.parse.apply(this, arguments);
				var fval = this.formvalue(section_id);
				if (fval == this.cfgvalue(section_id))
					return Promise.resolve();
				return Promise.resolve(this.write(section_id, fval));
			};
		}

		// The same for a value, falling back to the option's default. The
		// form's default alone was shown for an interface without the value,
		// where the tracker runs with the defaults section's: a save then
		// removed a value equal to it, or wrote it, and the tracker changed.
		// An emptied field goes back to the inherited value.
		function inheritValue(o) {
			var fallback = o.default;
			o.cfgvalue = function(section_id) {
				var v = uci.get('omr-tracker', section_id, this.option);
				if (v == null && uci.get('omr-tracker', section_id, '.type') == 'interface')
					v = uci.get('omr-tracker', 'defaults', this.option);
				return (v != null) ? v : fallback;
			};
			o.parse = function(section_id) {
				if (!this.isActive(section_id) || !this.isValid(section_id))
					return Object.getPrototypeOf(this).parse.apply(this, arguments);
				var fval = this.formvalue(section_id);
				if (fval == null || fval === '')
					return Promise.resolve(this.remove(section_id));
				if (fval == this.cfgvalue(section_id))
					return Promise.resolve();
				return Promise.resolve(this.write(section_id, fval));
			};
		}

		o = s.option(form.Flag, 'enabled', _('Enabled'),
			_('Enable monitoring and automatic state changes for this interface.'));
		inheritFlag(o, '1');

		o = s.option(form.Flag, '_show_adv', _('Show advanced settings'));
		o.description = _('Reveal additional tracking parameters below: custom hosts, quality checks and interface state thresholds.');
		o.default = '0';
		o.cfgvalue = function() { return '0'; };
		o.write = function() {};
		o.remove = function() {};
		o.modalonly = true;

		o = s.option(form.ListValue, 'country', _('Country'),
			_('Select the host group used for connectivity tests on this interface.'));
		o.default = 'world';
		o.modalonly = true;

		const hostSections = uci.sections('omr-tracker').filter(s => s['.type'] === 'hosts_defaults');
		const countryData = {};

		hostSections.forEach(s => {
			const name = s['.name'];
			countryData[name] = {
				hosts: s.hosts || [],
				hosts6: s.hosts6 || []
			};
			o.value(name, _(name));
		});

		o = s.option(form.ListValue, 'type', _('Tracking method'),_('Always ping gateway, then test connection by ping, httping or dns. None mode only ping gateway.'));
		o.default = 'ping';
		o.value('none');
		o.value('ping');
		if (stats[0].type === 'file') {
			o.value('httping');
		}
		if (stats[1].type === 'file') {
			o.value('dns');
		}
		if (stats[2].type === 'file') {
			o.value('glorytun-udp');
		}
		/*
		if (stats[3].type === 'file') {
			o.value('nping-tcp');
			o.value('nping-udp');
			o.value('nping-icmp');
			o.value('nping-arp');
		}
		if (stats[4].type === 'file') {
			o.value('arping');
		}
		*/

		/*
		o = s.option(form.Flag, 'httping_ssl', _('Enable ssl tracking'),
			_('Enables https tracking on ssl port 443'));
		o.depends('type', 'httping');
		o.rmempty = false;
		o.modalonly = true;
		*/
		/*
		o = s.option(form.Value, 'reliability', _('Tracking reliability'),
			_('Acceptable values: 1-100. This many Tracking IP addresses must respond for the link to be deemed up'));
		o.datatype = 'range(1, 100)';
		o.default = '1';
		*/
		/*
		o = s.option(form.ListValue, 'glorytun_down', _('Consider path down since'));
		o.depends('type', 'glorytun-udp');
		o.default = 'running';
		o.value('deleting', _('deleting');
		o.value('probing', _('probing');
		o.value('degregated', _('degregated');
		o.value('lossy', _('lossy');
		o.value('waiting', _('waiting');
		o.value('ready', _('ready');
		o.value('running', _('running');
		o.modalonly = true;
		*/

		// ── Test: the essentials, visible without opening advanced settings ──
		heading('_heading_test', _('Test'), false);

		o = s.option(form.ListValue, 'count', _('Ping count'),
			_('Number of probes sent during each test cycle.'));
		// none pings the gateway this many times too
		o.depends('type', 'none');
		o.depends('type', 'ping');
		o.depends('type', 'httping');
		o.depends('type', 'dns');
		o.default = '1';
		o.value('1');
		o.value('2');
		o.value('3');
		o.value('4');
		o.value('5');
		o.modalonly = true;

		o = s.option(form.Value, "timeout", _("Ping timeout"),
			_('Maximum time to wait for each test response before it is counted as failed.'));
		o.default = '4';
		o.value('1', _('%d second').format('1'));
		for (var i = 2; i <= 10; i++)
			o.value(String(i), _('%d seconds').format(i));
		o.rmempty = false;
		o.modalonly = true;

		o = s.option(form.Value, 'interval', _('Ping interval'),
			_('Delay between normal test cycles while the interface is considered healthy.'));
		o.default = '10';
		o.value('1', _('%d second').format('1'));
		o.value('3', _('%d seconds').format('3'));
		o.value('5', _('%d seconds').format('5'));
		o.value('10', _('%d seconds').format('10'));
		o.value('20', _('%d seconds').format('20'));
		o.value('30', _('%d seconds').format('30'));
		o.value('60', _('%d minute').format('1'));
		o.value('300', _('%d minutes').format('5'));
		o.value('600', _('%d minutes').format('10'));
		o.value('900', _('%d minutes').format('15'));
		o.value('1800', _('%d minutes').format('30'));
		o.value('3600', _('%d hour').format('1'));
		o.modalonly = true;
		o.rmempty = false;

		// ── Test settings (advanced): everything else that shapes how the test runs ──
		heading('_heading_test_settings', _('Test settings'), true);

		o = s.option(form.ListValue, 'family', _('Internet Protocol'),
			_('Choose whether checks use IPv4 targets, IPv6 targets, or both.'));
		o.default = 'ipv4';
		o.value('ipv4', _('IPv4'));
		o.value('ipv6', _('IPv6'));
		o.value('ipv4ipv6', _('IPv4 & IPv6'));
		o.depends('_show_adv', '1');
		o.modalonly = true;

		hostSections.forEach(country => {
			const cname = country['.name'];
			let o4 = s.option(form.DynamicList, `_hosts_${cname}`, _('IPv4 Hosts (%s)').format(cname),_('This hostname or IP address will be pinged to determine if the link is up or down. Leave blank to use defaults settings.'));
			o4.modalonly = true;
			o4.depends({ country: cname, _show_adv: '1' });
			o4.cfgvalue = function (section_id) {
				return countryData[cname].hosts;
			};
			o4.write = function (section_id, formvalue) {
				uci.set('omr-tracker', cname, 'hosts', formvalue);
			};

			let o6 = s.option(form.DynamicList, `_hosts6_${cname}`, _('IPv6 Hosts (%s)').format(cname),_('This hostname or IP address will be pinged to determine if the link is up or down. Leave blank to use defaults settings.'));
			o6.modalonly = true;
			o6.depends({ country: cname, _show_adv: '1' });
			o6.cfgvalue = function (section_id) {
				return countryData[cname].hosts6;
			};
			o6.write = function (section_id, formvalue) {
				uci.set('omr-tracker', cname, 'hosts6', formvalue);
			};
		});

		o = s.option(form.Value, 'latency_ip', _('Custom check IPv4'),
			_('IPv4 address or hostname used instead of the hosts list to check the connection and latency when no VPS is defined. Leave empty to use the hosts list.'));
		o.datatype = 'host';
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Value, 'latency_ip6', _('Custom check IPv6'),
			_('IPv6 address or hostname used instead of the hosts list to check the connection and latency when no VPS is defined. Leave empty to use the hosts list.'));
		o.datatype = 'host';
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Flag, 'server_http_test', _('Server http test'),
			_('Check if connection work with http by sending a request to server API'));
		inheritFlag(o, '0');
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Flag, 'server_test', _('Server test'),
			_('Check if connection work by sending a ping or http request to server over all interfaces, failed if only current interface is not able to.'));
		inheritFlag(o, '0');
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Flag, 'mail_alert', _('Mail alert'),
			_('Send a mail when connection status change. You need to configure e-mail settings here.'));
		inheritFlag(o, '0');
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Value, 'size', _('Ping size'),
			_('Payload size in bytes for ICMP probes when using ping tracking.'));
		o.depends({ type: 'ping', _show_adv: '1' });
		o.default = '56';
		o.value('8');
		o.value('24');
		o.value('56');
		o.value('120');
		o.value('248');
		o.value('504');
		o.value('1016');
		o.value('1472');
		o.value('2040');
		o.datatype = 'range(1, 65507)';
		o.modalonly = true;

		o =s.option(form.Value, 'max_ttl', _('Max TTL'),
			_('Maximum TTL or hop limit allowed for ping-based checks.'));
		o.default = '60';
		o.depends({ type: 'ping', _show_adv: '1' });
		o.value('10');
		o.value('20');
		o.value('30');
		o.value('40');
		o.value('50');
		o.value('60');
		o.value('70');
		o.datatype = 'range(1, 255)';
		o.modalonly = true;

		o = s.option(form.Flag, 'check_quality', _('Check link quality'),
			_('Mark the interface down when latency, packet loss or congestion crosses the thresholds below.'));
		o.depends({ type: 'ping', _show_adv: '1' });
		inheritFlag(o, '0');
		o.modalonly = true;

		o = s.option(form.ListValue, 'quality_action', _('On poor quality'),
			_('Set as MPTCP backup keeps an interface in MPTCP "on" as backup only, used when no other connection is available. A master interface is still marked down.'));
		o.depends({ check_quality: '1', _show_adv: '1' });
		o.value('down', _('Mark down'));
		o.value('backup', _('Set as MPTCP backup'));
		o.default = 'down';
		inheritValue(o);
		o.modalonly = true;

		o = s.option(form.Value, 'failure_latency', _('Failure latency [ms]'),
			_('Latency above this value is treated as a failure while quality checks are enabled.'));
		o.depends({ check_quality: '1', _show_adv: '1' });
		o.default = '1000';
		o.value('25');
		o.value('50');
		o.value('75');
		o.value('100');
		o.value('150');
		o.value('200');
		o.value('250');
		o.value('300');
		o.modalonly = true;

		o = s.option(form.Value, 'failure_loss', _('Failure packet loss [%]'),
			_('Packet loss above this percentage is treated as a failure.'));
		o.depends({ check_quality: '1', _show_adv: '1' });
		o.default = '40';
		o.value('2');
		o.value('5');
		o.value('10');
		o.value('20');
		o.value('25');
		o.modalonly = true;

		o = s.option(form.Value, 'recovery_latency', _('Recovery latency [ms]'),
			_('Latency must fall below this value before the interface is considered recovered.'));
		o.depends({ check_quality: '1', _show_adv: '1' });
		o.default = '500';
		o.value('25');
		o.value('50');
		o.value('75');
		o.value('100');
		o.value('150');
		o.value('200');
		o.value('250');
		o.value('300');
		o.modalonly = true;

		o = s.option(form.Value, 'recovery_loss', _('Recovery packet loss [%]'),
			_('Packet loss must fall below this percentage before the interface is considered recovered.'));
		o.depends({ check_quality: '1', _show_adv: '1' });
		o.default = '10';
		o.value('2');
		o.value('5');
		o.value('10');
		o.value('20');
		o.value('25');
		o.modalonly = true;

		o = s.option(form.Value, 'failure_congestion', _('Failure congestion score'),
			_('Congestion score (0-100, computed by omr-metrics from bufferbloat, loss, jitter and queue depth) above this value is treated as a failure. Leave empty to ignore congestion. Requires the omr-metrics package.'));
		o.depends({ check_quality: '1', _show_adv: '1' });
		o.datatype = 'range(0, 100)';
		o.value('60');
		o.value('70');
		o.value('80');
		o.value('90');
		o.modalonly = true;

		o = s.option(form.Value, 'recovery_congestion', _('Recovery congestion score'),
			_('Congestion score must fall below this value before the interface is considered recovered. Leave empty to ignore congestion. Requires the omr-metrics package.'));
		o.depends({ check_quality: '1', _show_adv: '1' });
		o.datatype = 'range(0, 100)';
		o.value('40');
		o.value('50');
		o.value('60');
		o.value('70');
		o.modalonly = true;

		o = s.option(form.Value, 'post_interval', _('Post-tracking interval'),
			_('Minimum delay between two runs of the post-tracking scripts while the interface state is stable. State changes always trigger them immediately. Higher values reduce CPU load.'));
		o.default = '10';
		o.value('5', _('%d seconds').format('5'));
		o.value('10', _('%d seconds').format('10'));
		o.value('30', _('%d seconds').format('30'));
		o.value('60', _('%d minute').format('1'));
		o.value('300', _('%d minutes').format('5'));
		o.datatype = 'uinteger';
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Value, 'post_interval_down', _('Post-tracking interval (down)'),
			_('Minimum delay between two runs of the post-tracking scripts while the interface is down. State changes always trigger them immediately. Leave empty to use 6 times the post-tracking interval above.'));
		o.default = '60';
		o.value('30', _('%d seconds').format('30'));
		o.value('60', _('%d minute').format('1'));
		o.value('300', _('%d minutes').format('5'));
		o.value('600', _('%d minutes').format('10'));
		o.value('1800', _('%d minutes').format('30'));
		o.datatype = 'uinteger';
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Value, 'failure_interval', _('Failure interval'),
			_('Ping interval during failure detection'));
		// the tracker's own default (init script)
		o.default = '20';
		o.value('1', _('%d second').format('1'));
		o.value('3', _('%d seconds').format('3'));
		o.value('5', _('%d seconds').format('5'));
		o.value('10', _('%d seconds').format('10'));
		o.value('20', _('%d seconds').format('20'));
		o.value('30', _('%d seconds').format('30'));
		o.value('60', _('%d minute').format('1'));
		o.value('300', _('%d minutes').format('5'));
		o.value('600', _('%d minutes').format('10'));
		o.value('900', _('%d minutes').format('15'));
		o.value('1800', _('%d minutes').format('30'));
		o.value('3600', _('%d hour').format('1'));
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Flag, 'keep_failure_interval', _('Keep failure interval'),
			_('Keep ping failure interval during failure state'));
		o.default = false;
		o.depends('_show_adv', '1');
		o.modalonly = true;

		// ── Interface state (advanced): failover try-count thresholds ──
		heading('_heading_iface_state', _('Interface state'), true);

		o = s.option(form.ListValue, 'tries', _('Interface down'),
			_('Interface will be deemed down after this many failed ping tests'));
		o.default = '5';
		o.value('1');
		o.value('2');
		o.value('3');
		o.value('4');
		o.value('5');
		o.value('6');
		o.value('7');
		o.value('8');
		o.value('9');
		o.value('10');
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.ListValue, 'tries_up', _('Interface up'),
			_('Downed interface will be deemed up after this many successful ping tests'));
		o.default = "5";
		o.value('1');
		o.value('2');
		o.value('3');
		o.value('4');
		o.value('5');
		o.value('6');
		o.value('7');
		o.value('8');
		o.value('9');
		o.value('10');
		o.depends('_show_adv', '1');
		o.modalonly = true;

		o = s.option(form.Flag, 'restart_down', _('Restart if down'),
			_('Restart interface if detected as down.'));
		inheritFlag(o, '0');
		o.modalonly = true;

		o = s.option(form.Flag, 'monitor_only', _('Monitor only'),
			_('Only report the connection state (status page, logs, mail alert) and never act on a failure: the interface stays in use and is never restarted.'));
		inheritFlag(o, '0');
		o.modalonly = true;

		// An interface's own: the tracker of the defaults section is no link
		var interfaceOnly = function(section_id) {
			return uci.get('omr-tracker', section_id, '.type') == 'interface' &&
				form.AbstractValue.prototype.checkDepends.apply(this, arguments);
		};

		o = s.option(form.Flag, 'standby', _('Standby'),
			_('Keep the interface down while another WAN in MPTCP is up, and bring it up only when none is. Set "Bring up on boot" off on the interface to keep it down from boot.'));
		o.checkDepends = interfaceOnly;
		o.modalonly = true;

		o = s.option(form.Value, 'standby_delay', _('Standby delay'),
			_('Seconds another WAN must be up before the interface is taken down again, and how long it stays down after boot while the other WANs come up.'));
		o.datatype = 'uinteger';
		o.placeholder = '300';
		o.depends('standby', '1');
		o.checkDepends = interfaceOnly;
		o.modalonly = true;


		/*
		o = s.option(form.DynamicList, 'flush_conntrack', _('Flush conntrack table'),
			_('Flush global firewall conntrack table on interface events'));
		o.value('ifup', _('ifup (netifd)'));
		o.value('ifdown', _('ifdown (netifd)'));
		o.modalonly = true;
		*/

		// "Show advanced settings" opens unticked every time: an option it
		// hides is inactive on save, and LuCI removes an inactive option
		// unless it is retained, so every modal save wiped the tuned values
		s.children.forEach(function(opt) {
			if ((opt.deps || []).some(function(d) { return d._show_adv != null; }))
				opt.retain = true;
		});

		// The values that _validate_section in the init script takes from
		// the defaults section for an interface that has none
		var inheritedValues = [ 'country', 'type', 'count', 'timeout', 'interval',
			'family', 'latency_ip', 'latency_ip6', 'size', 'max_ttl',
			'failure_latency', 'failure_loss', 'recovery_latency', 'recovery_loss',
			'failure_congestion', 'recovery_congestion', 'post_interval',
			'post_interval_down', 'failure_interval', 'tries', 'tries_up' ];
		s.children.forEach(function(opt) {
			if (inheritedValues.indexOf(opt.option) !== -1)
				inheritValue(opt);
		});

		return m.render();
	}
})

'use strict';
'require view';
'require form';
'require uci';
'require network';
'require tools.widgets as widgets';

return view.extend({
	load() {
		return Promise.all([
			network.getHostHints(),
			uci.load('firewall')
		]);
	},

	render([hosts]) {
		let m, s, o;

		m = new form.Map('eqos', _('Client speed limits'),
			_('Limit the download and upload speed of LAN clients.'));

		s = m.section(form.TypedSection, 'eqos');
		s.anonymous = true;

		/* hardware offloaded flows skip the kernel qdiscs */
		if (uci.sections('firewall', 'defaults').some((d) => d.flow_offloading_hw == '1'))
			s.description = '<strong>%s</strong>'.format(_('Hardware flow offloading is enabled in the firewall: offloaded connections are not limited.'));

		o = s.option(form.Flag, 'enabled', _('Enable'));
		o.rmempty = false;

		o = s.option(widgets.NetworkSelect, 'network', _('Networks'),
			_('Networks whose clients can be limited. A network with SQM enabled on its device is skipped.'));
		o.multiple = true;
		o.nocreate = true;
		o.default = 'lan';

		s = m.section(form.GridSection, 'device', _('Limits'),
			_('Speed in Mbit/s, empty means unlimited. A MAC address covers every IPv4 and IPv6 address of the client.'));
		s.anonymous = true;
		s.addremove = true;
		s.sortable = true;

		o = s.option(form.Flag, 'enabled', _('Enabled'));
		o.default = o.enabled;
		o.editable = true;

		o = s.option(form.Value, 'ip', _('Client'), _('MAC address, IP address or subnet'));
		o.datatype = 'or(macaddr,ipaddr)';
		o.rmempty = false;
		for (const [mac, name] of hosts.getMACHints())
			o.value(mac, name ? '%s (%s)'.format(name, mac) : mac);
		o.textvalue = function(section_id) {
			const v = this.cfgvalue(section_id);
			const name = hosts.getHostnameByMACAddr(v) || hosts.getHostnameByIPAddr(v) || hosts.getHostnameByIP6Addr(v);
			return name ? '%s (%s)'.format(name, v) : v;
		};

		o = s.option(form.Value, 'download', _('Download (Mbit/s)'));
		o.datatype = 'ufloat';
		o.placeholder = _('unlimited');

		o = s.option(form.Value, 'upload', _('Upload (Mbit/s)'));
		o.datatype = 'ufloat';
		o.placeholder = _('unlimited');

		o = s.option(form.Value, 'comment', _('Comment'));

		return m.render();
	}
});

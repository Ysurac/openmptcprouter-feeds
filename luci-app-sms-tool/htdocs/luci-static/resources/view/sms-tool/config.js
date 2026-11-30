'use strict';
'require view';
'require form';
'require fs';
'require uci';

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(fs.list('/dev'), []),
			L.resolveDefault(uci.load('mail'))
		]);
	},

	render([devs]) {
		let m, s, o;

		m = new form.Map('sms_tool', _('SMS configuration'));

		s = m.section(form.NamedSection, 'general', 'sms_tool', _('Modem'));

		o = s.option(form.Value, 'port', _('AT port'),
			_('Serial port of the modem that answers AT commands. If ModemManager uses the same port, reading may fail now and then.'));
		for (const d of devs.filter((d) => /^tty(USB|ACM)\d+$/.test(d.name)).sort((a, b) => L.naturalCompare(a.name, b.name)))
			o.value('/dev/' + d.name);
		o.rmempty = false;

		o = s.option(form.ListValue, 'storage', _('Message storage'));
		o.value('SM', _('SIM card'));
		o.value('ME', _('Modem memory'));
		o.default = 'SM';

		s = m.section(form.NamedSection, 'general', 'sms_tool', _('Forwarding'),
			_('Received messages are forwarded to each target set below. Messages already on the SIM when a target is added are not sent to it.'));

		o = s.option(form.Flag, 'forward_mail', _('Forward by email'),
			_('Uses the SMTP server set in System > Mail.'));
		o.rmempty = false;

		o = s.option(form.Value, 'forward_to', _('Email address'));
		o.datatype = 'string';
		o.placeholder = uci.get('mail', 'default', 'to') || _('Recipient set in System > Mail');
		o.validate = function(section_id, value) {
			return (!value || /^[^\s@-][^\s@]*@[^\s@]+$/.test(value)) ? true : _('Invalid email address');
		};
		o.depends('forward_mail', '1');

		o = s.option(form.Value, 'forward_webhook', _('Webhook URL'),
			_('Each message is POSTed as JSON with the fields router, sender, timestamp and text.'));
		o.placeholder = 'https://example.com/hook';
		o.validate = function(section_id, value) {
			return (!value || /^https?:\/\/[^\s]+$/.test(value)) ? true : _('Expecting an http:// or https:// URL');
		};

		o = s.option(form.Value, 'forward_number', _('Forward to phone number'),
			_('Sent from this modem. Accents are replaced and a long message is cut to 3 SMS. Messages from this number are not sent back to it.'));
		o.placeholder = '+33612345678';
		o.validate = function(section_id, value) {
			return (!value || /^\+?[0-9]{3,20}$/.test(value)) ? true : _('Invalid phone number');
		};

		const anyTarget = [ { forward_mail: '1' }, { forward_webhook: /./ }, { forward_number: /./ } ];

		o = s.option(form.Value, 'interval', _('Check interval (s)'));
		o.datatype = 'min(10)';
		o.placeholder = '60';
		anyTarget.forEach((d) => o.depends(d));

		o = s.option(form.Flag, 'forward_delete', _('Delete forwarded messages'),
			_('Free the SIM storage once a message is sent to every target.'));
		anyTarget.forEach((d) => o.depends(d));

		return m.render();
	}
});

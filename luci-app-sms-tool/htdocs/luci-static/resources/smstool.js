'use strict';
'require baseclass';
'require fs';
'require uci';

return baseclass.extend({
	/* sms_tool with the configured port, arguments passed as is (no shell) */
	run(args) {
		return uci.load('sms_tool').then(() => {
			const port = uci.get('sms_tool', 'general', 'port');
			const storage = uci.get('sms_tool', 'general', 'storage') || 'SM';

			if (!port)
				throw new Error(_('No modem port is configured, set it in the Configuration tab.'));

			return fs.exec('/usr/bin/sms_tool', [ '-d', port, '-s', storage ].concat(args));
		}).then((res) => {
			const out = (res.stdout || '').trim();

			if (res.code != 0)
				throw new Error((res.stderr || '').trim() || out || _('sms_tool failed with code %d').format(res.code));

			return out;
		});
	}
});

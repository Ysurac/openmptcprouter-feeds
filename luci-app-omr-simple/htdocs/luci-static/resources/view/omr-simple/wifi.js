'use strict';
'require view';
'require uci';
'require rpc';
'require ui';

var callCountryList = rpc.declare({
	object: 'iwinfo',
	method: 'countrylist',
	params: [ 'device' ],
	expect: { results: [] }
});

var bandNames = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };

function radiosOf(s) {
	return L.toArray(s.device);
}

function bandOf(radio) {
	var band = uci.get('wireless', radio, 'band');
	var hwmode = uci.get('wireless', radio, 'hwmode');

	return band || (hwmode == '11a' ? '5g' : (hwmode ? '2g' : null));
}

function bandLabel(s) {
	return radiosOf(s).map(function(r) { return bandNames[bandOf(r)] || r }).join(' + ');
}

function noCountry(radio) {
	var c = uci.get('wireless', radio, 'country');
	return !c || c == '00';
}

/* The encryption to write, or null when this page can't handle the
 * network: enterprise or WEP, or 6 GHz/MLO (WPA3 only) without SAE.
 * An existing WPA2/WPA3 choice is kept. */
function encryptionFor(s, sae) {
	var enc = s.encryption || 'none';

	if (/^(psk|sae)/.test(enc))
		return enc;

	if (enc != 'none' && enc != 'owe')
		return null;

	if (s.mlo == '1' || radiosOf(s).some(function(r) { return bandOf(r) == '6g' }))
		return sae ? 'sae' : null;

	return 'psk2';
}

/* uci.set() stages a change even for the same value: a no-op save would
 * then restart Wi-Fi */
function put(sid, opt, val) {
	if (uci.get('wireless', sid, opt) != val)
		uci.set('wireless', sid, opt, val);
}

function validKey(value) {
	if (value.length < 8 || value.length > 63)
		return _('The password must be 8 to 63 characters long');

	return true;
}

function validSsid(value) {
	if (!value.length || new Blob([ value ]).size > 32)
		return _('The network name must be 1 to 32 bytes long');

	return true;
}

return view.extend({
	load: function() {
		return uci.load('wireless').then(function() {
			var radio = uci.sections('wireless', 'wifi-device').map(function(r) { return r['.name'] })[0];

			return radio ? L.resolveDefault(callCountryList(radio), []) : [];
		});
	},

	render: function(countries) {
		var sae = L.hasSystemFeature('hostapd', 'sae');
		var aps = uci.sections('wireless', 'wifi-iface').filter(function(s) { return s.mode == 'ap' });
		var editable = aps.filter(function(s) { return encryptionFor(s, sae) != null });
		var others = aps.filter(function(s) { return encryptionFor(s, sae) == null });

		/* One set of fields for every network when they already share
		 * their name, password and state, else one per network */
		var shared = editable.length > 1 && editable.every(function(s) {
			return s.ssid == editable[0].ssid && s.key == editable[0].key &&
				(s.disabled == '1') == (editable[0].disabled == '1');
		});

		this.groups = (shared ? [ editable ] : editable.map(function(s) { return [ s ] })).map(function(group) {
			return {
				sids: group.map(function(s) { return s['.name'] }),
				label: shared ? _('All bands') : bandLabel(group[0]),
				enabled: new ui.Checkbox(group.some(function(s) { return s.disabled != '1' }) ? '1' : '0'),
				ssid: new ui.Textfield(group[0].ssid || '', { validate: validSsid }),
				key: new ui.Textfield(group[0].key || '', { password: true, validate: validKey })
			};
		});

		var missing = {};

		editable.forEach(function(s) {
			radiosOf(s).filter(noCountry).forEach(function(r) { missing[r] = true });
		});

		this.countryRadios = Object.keys(missing);
		this.country = null;

		/* no list when the driver can't tell: the field would block saving */
		if (this.countryRadios.length && countries.length)
			this.country = new ui.Select('', Object.fromEntries(countries.map(function(c) {
				return [ c.iso3166, '%s - %s'.format(c.iso3166, c.country) ];
			})), { optional: true, sort: true, placeholder: _('Choose your country') });

		var body = [
			E('h2', _('Wi-Fi')),
			E('p', { 'class': 'cbi-map-descr' },
				_('The name and the password of your wireless networks.'))
		];

		if (!aps.length)
			body.push(E('p', _('There is no wireless access point on this router.')));

		this.groups.forEach(function(g) {
			body.push(E('div', { 'class': 'cbi-section' }, [
				E('h3', g.label),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Enabled')),
					E('div', { 'class': 'cbi-value-field' }, g.enabled.render())
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Network name')),
					E('div', { 'class': 'cbi-value-field' }, g.ssid.render())
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Password')),
					E('div', { 'class': 'cbi-value-field' }, g.key.render())
				])
			]));
		});

		if (this.country)
			body.push(E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title' }, _('Country')),
					E('div', { 'class': 'cbi-value-field' }, [
						this.country.render(),
						E('div', { 'class': 'cbi-value-description' },
							_('The channels and the transmit power allowed depend on the country. Without it, the 5 GHz band may not start.'))
					])
				])
			]));

		others.forEach(function(s) {
			body.push(E('p', { 'class': 'cbi-value-description' },
				_('%s "%s" uses a security mode this page does not handle: change it in the advanced view.')
					.format(bandLabel(s), s.ssid || '?')));
		});

		return E(body);
	},

	/* An error message, or null when every field is valid */
	check: function() {
		var valid = true;

		this.groups.forEach(function(g) {
			[ g.ssid, g.key ].forEach(function(w) {
				w.triggerValidation();
				valid = valid && w.isValid();
			});
		});

		if (!valid)
			return _('Some fields are invalid');

		if (this.country && !this.country.getValue())
			return _('Choose your country');

		return null;
	},

	handleSave: function(ev) {
		var sae = L.hasSystemFeature('hostapd', 'sae');
		var err = this.check();

		if (err) {
			ui.addNotification(null, E('p', err), 'error');
			return Promise.resolve(false);
		}

		this.groups.forEach(function(g) {
			var on = (g.enabled.getValue() == '1');

			g.sids.forEach(function(sid) {
				var s = uci.get('wireless', sid);

				put(sid, 'ssid', g.ssid.getValue());
				put(sid, 'key', g.key.getValue());
				put(sid, 'encryption', encryptionFor(s, sae));

				if (!on) {
					put(sid, 'disabled', '1');
					return;
				}

				put(sid, 'disabled', null);
				radiosOf(s).forEach(function(r) { put(r, 'disabled', null) });
			});
		});

		if (this.country)
			this.countryRadios.forEach(L.bind(function(r) {
				put(r, 'country', this.country.getValue());
			}, this));

		return uci.save().then(function() { return true });
	},

	/* Unchecked: the browser loses the router while Wi-Fi restarts, so a
	 * checked apply would roll the change back */
	handleSaveApply: function(ev) {
		var err = this.check();

		if (err) {
			ui.addNotification(null, E('p', err), 'error');
			return Promise.resolve();
		}

		return new Promise(L.bind(function(resolve) {
			ui.showModal(_('Apply the Wi-Fi settings'), [
				E('p', _('Wi-Fi restarts: devices connected through Wi-Fi are disconnected and must connect again, with the new name and password if you changed them.')),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': function() { ui.hideModal(); resolve() } }, _('Cancel')), ' ',
					E('button', {
						'class': 'btn cbi-button-positive',
						'click': ui.createHandlerFn(this, function() {
							ui.hideModal();
							return this.handleSave(ev).then(function(saved) {
								if (saved)
									ui.changes.apply(false);
							}).finally(resolve);
						})
					}, _('Apply'))
				])
			]);
		}, this));
	},

	handleReset: null
});

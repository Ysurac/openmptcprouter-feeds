'use strict';
'require view';
'require ui';
'require smstool';

/* The parts of a long SMS are separate messages on the SIM */
function mergeParts(msgs) {
	const merged = [], byRef = {};

	for (const m of msgs) {
		if (m.error)
			continue;

		if (m.total > 1) {
			const key = m.sender + '/' + m.reference;

			if (!byRef[key]) {
				byRef[key] = { sender: m.sender, timestamp: m.timestamp, parts: [], indexes: [] };
				merged.push(byRef[key]);
			}

			byRef[key].parts[m.part - 1] = m.content;
			byRef[key].indexes.push(m.index);
		}
		else {
			merged.push({ sender: m.sender, timestamp: m.timestamp, parts: [ m.content ], indexes: [ m.index ] });
		}
	}

	return merged;
}

return view.extend({
	load() {
		return smstool.run([ '-j', 'recv' ]).then((out) => {
			return mergeParts(JSON.parse(out || '{}').msg || []);
		}).catch((e) => e);
	},

	deleteMessages(indexes) {
		return indexes.reduce((p, idx) => p.then(() => smstool.run([ 'delete', String(idx) ])), Promise.resolve())
			.then(() => location.reload())
			.catch((e) => ui.addNotification(null, E('p', e.message), 'error'));
	},

	handleSend() {
		const number = document.getElementById('sms-number').value.trim();
		const text = document.getElementById('sms-text').value.replace(/\r?\n/g, ' ');

		if (!/^\+?[0-9]{3,20}$/.test(number))
			return ui.addNotification(null, E('p', _('Invalid phone number')), 'error');

		if (!text.length || new TextEncoder().encode(text).length > 160)
			return ui.addNotification(null, E('p', _('The message must be 1 to 160 bytes long')), 'error');

		return smstool.run([ 'send', number, text ]).then(() => {
			document.getElementById('sms-text').value = '';
			ui.addNotification(null, E('p', _('Message sent to %s').format(number)), 'info');
		}).catch((e) => ui.addNotification(null, E('p', e.message), 'error'));
	},

	render(msgs) {
		const inbox = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Date')),
				E('th', { 'class': 'th' }, _('From')),
				E('th', { 'class': 'th' }, _('Message')),
				E('th', { 'class': 'th cbi-section-actions' })
			])
		]);

		if (msgs instanceof Error) {
			inbox.appendChild(E('tr', { 'class': 'tr' }, E('td', { 'class': 'td', 'colspan': 4 }, E('em', msgs.message))));
			msgs = [];
		}
		else if (!msgs.length) {
			inbox.appendChild(E('tr', { 'class': 'tr placeholder' }, E('td', { 'class': 'td' }, E('em', _('No message')))));
		}

		for (const m of msgs.slice().reverse())
			inbox.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, m.timestamp),
				E('td', { 'class': 'td' }, m.sender),
				E('td', { 'class': 'td', 'style': 'white-space:pre-wrap' }, m.parts.join('')),
				E('td', { 'class': 'td cbi-section-actions' }, E('button', {
					'class': 'btn cbi-button cbi-button-remove',
					'click': ui.createHandlerFn(this, 'deleteMessages', m.indexes)
				}, _('Delete')))
			]));

		return E([], [
			E('h2', _('SMS messages')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Received messages')),
				inbox,
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn cbi-button', 'click': () => location.reload() }, _('Refresh')),
					' ',
					E('button', {
						'class': 'btn cbi-button cbi-button-remove',
						'disabled': msgs.length ? null : true,
						'click': ui.createHandlerFn(this, () => {
							if (confirm(_('Delete all the messages?')))
								return this.deleteMessages(msgs.flatMap((m) => m.indexes));
						})
					}, _('Delete all'))
				])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Send a message')),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'sms-number' }, _('Phone number')),
					E('div', { 'class': 'cbi-value-field' }, E('input', { 'id': 'sms-number', 'type': 'tel', 'class': 'cbi-input-text', 'placeholder': '+33612345678' }))
				]),
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'sms-text' }, _('Message')),
					E('div', { 'class': 'cbi-value-field' }, E('textarea', { 'id': 'sms-text', 'rows': 4, 'maxlength': 160, 'style': 'width:100%' }))
				]),
				E('div', { 'class': 'right' }, E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleSend')
				}, _('Send')))
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});

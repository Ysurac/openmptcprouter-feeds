'use strict';
'require view';
'require ui';
'require smstool';

return view.extend({
	handleRun(kind) {
		const input = document.getElementById(kind + '-cmd');
		const output = document.getElementById(kind + '-out');
		const cmd = input.value.trim();

		if (!cmd)
			return;

		output.textContent = _('Waiting for the modem…');

		return smstool.run([ kind, cmd ])
			.then((out) => { output.textContent = out || _('No answer'); })
			.catch((e) => { output.textContent = e.message; });
	},

	section(kind, title, label, placeholder) {
		return E('div', { 'class': 'cbi-section' }, [
			E('h3', title),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title', 'for': kind + '-cmd' }, label),
				E('div', { 'class': 'cbi-value-field' }, [
					E('input', {
						'id': kind + '-cmd', 'type': 'text', 'class': 'cbi-input-text', 'placeholder': placeholder,
						'keydown': (ev) => { if (ev.key == 'Enter') this.handleRun(kind); }
					}),
					' ',
					E('button', { 'class': 'btn cbi-button cbi-button-action', 'click': ui.createHandlerFn(this, 'handleRun', kind) }, _('Run'))
				])
			]),
			E('pre', { 'id': kind + '-out', 'class': 'command-output' })
		]);
	},

	render() {
		return E([], [
			E('h2', _('USSD and AT commands')),
			this.section('ussd', _('USSD code'), _('Code'), '*100#'),
			this.section('at', _('AT command'), _('Command'), 'ATI')
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});

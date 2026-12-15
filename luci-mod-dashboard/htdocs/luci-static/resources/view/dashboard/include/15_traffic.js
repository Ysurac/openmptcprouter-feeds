'use strict';
'require baseclass';
'require view.dashboard.lib.charts as charts';
'require view.dashboard.lib.history as history';

const NET = 4, WAN = 5;

// OMR: the backend gives the list of multipath WAN devices, whose rates add up.
function devices(sample) {
	return Array.isArray(sample?.[WAN]) ? sample[WAN] : [];
}

function rate(cur, prev, seconds, index) {
	const names = devices(cur);
	if (!names.length || names.join() !== devices(prev).join() || !Number.isFinite(seconds) || seconds <= 0)
		return null;

	let sum = null;

	for (const name of names) {
		const a = prev?.[NET]?.[name];
		const b = cur?.[NET]?.[name];

		if (!Array.isArray(a) || !Array.isArray(b))
			continue;

		// Do not calculate rates across a device recreation or an uncertain read.
		if (a[2] == null || a[2] !== b[2])
			continue;

		if ([ 0, 1 ].some(i => !Number.isFinite(a[i]) || !Number.isFinite(b[i]) || a[i] < 0 || b[i] < a[i]))
			continue;

		sum = (sum || 0) + (b[index] - a[index]) * 8 / seconds;
	}

	return sum;
}

function points(index) {
	const points = history.series((cur, prev, seconds) => rate(cur, prev, seconds, index));
	const last = points[points.length - 1];
	if (last && history.now - last.t > history.step * 2.5)
		points.push({ t: history.now, v: null });
	return points;
}

return baseclass.extend({
	title: _('WAN traffic'),
	widgets: [
		{ id: 'wan', slot: 'charts', title: _('WAN traffic'), order: 10 }
	],

	load() {
		return history.load();
	},

	render() {
		const down = points(0);
		const up = points(1);
		const last = points => points.length ? points[points.length - 1].v : null;
		const scale = charts.rateScale(Math.max(1, ...down.concat(up).map(p => p.v || 0)));
		const available = down.some(p => p.v != null) || up.some(p => p.v != null);
		const current = last(down) != null && last(up) != null;
		const sample = history.samples[history.samples.length - 1];
		const device = devices(sample).join(' · ');
		const body = [];

		if (available) {
			body.push(this.plot = charts.lines({
				node: this.plot,
				span: history.span(),
				max: scale.max,
				ticks: scale.ticks,
				ariaLabel: this.title,
				series: [ { values: down, area: true }, { values: up, area: true } ]
			}), charts.legend([
				{ className: 'dashboard-series-1', label: _('Download'), value: scale.format(last(down)) },
				{ className: 'dashboard-series-2', label: _('Upload'), value: scale.format(last(up)) }
			]));
		}
		if (!current)
			body.push(charts.empty(history.failed ? _('No data received')
				: !sample ? history.status() : !device ? _('Not connected') : available ? _('Waiting for a new sample...') : history.status()));

		// No null children: older LuCI DOM helpers render them as literal text.
		return { charts: [ { id: 'wan', node: this.chart = charts.card({
			node: this.chart,
			title: this.title,
			desc: device ? device + ' · ' + scale.unit : scale.unit,
			body: body
		}) } ] };
	}
});

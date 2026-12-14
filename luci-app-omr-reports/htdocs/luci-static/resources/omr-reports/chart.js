'use strict';
'require baseclass';
'require dom';
'require uci';

/* Shared by the Live and History tabs of the traffic reports. */

/* the colors of the Reports tab, checked for light and dark themes */
var COLORS = { rx: '#4a90d9', tx: '#c97d12' };
/* status critical: a saturated line, always with its label */
var SATURATED_COLOR = '#dc3c3d';

function S(tag, attrs, children) {
	var n = document.createElementNS('http://www.w3.org/2000/svg', tag);
	for (var k in attrs)
		n.setAttribute(k, attrs[k]);
	(children || []).forEach(function(c) { n.appendChild(typeof c == 'string' ? document.createTextNode(c) : c); });
	return n;
}

/* 1, 2 or 5 times a power of ten: at most 4 steps up to max */
function niceStep(max) {
	var raw = max / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
	return p * (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10);
}

function bits(v) {
	/* %m leaves a value under 1000 as it is */
	return '%1000.2mbit/s'.format(Math.round(v));
}

function tooltip() {
	return E('div', { style: 'position:absolute;pointer-events:none;display:none;white-space:nowrap;padding:4px 8px;border-radius:4px;z-index:1;' +
		'border:1px solid rgba(128,128,128,.4);background:var(--background-color-high,#fff);color:var(--text-color-high,#000);font-size:90%' });
}

/* beside x, on the side with room; above y when up */
function place(tip, x, y, w, up) {
	tip.style.display = '';
	tip.style.left = (x > w / 2 ? x - 8 : x + 8) + 'px';
	tip.style.top = y + 'px';
	tip.style.transform = (x > w / 2 ? 'translateX(-100%)' : '') + (up ? ' translateY(-100%)' : '');
}

return baseclass.extend({
	COLORS: COLORS,
	SATURATED_COLOR: SATURATED_COLOR,
	/* share of the WAN speeds set in the wizard from which the line is
	 * loaded, saturated */
	LOADED: 0.5,
	SATURATED: 0.85,

	S: S,
	bits: bits,
	tooltip: tooltip,
	place: place,

	/* bytes/s */
	rate: function(bps) {
		return bits(bps * 8);
	},

	/* bit/s: the download and upload speeds (kbit/s) of the WANs in use,
	 * from the network config the view loaded */
	capacity: function() {
		var c = { rx: 0, tx: 0 };
		uci.sections('network', 'interface').forEach(function(s) {
			if (s.multipath != 'master' && s.multipath != 'on')
				return;
			c.rx += (+s.downloadspeed || 0) * 1000;
			c.tx += (+s.uploadspeed || 0) * 1000;
		});
		return c;
	},

	state: function(v, cap) {
		if (!cap)
			return '';
		return v >= this.SATURATED * cap ? _('Saturated') : v >= this.LOADED * cap ? _('Loaded') : _('Calm');
	},

	/* a thin meter: v out of total */
	share: function(v, total, color) {
		if (v == null || !total)
			return '-';
		var pct = Math.round(100 * v / total);
		return E('div', { style: 'display:flex;align-items:center;gap:.5em' }, [
			E('div', { style: 'flex:0 0 80px;height:8px;border-radius:4px;background:rgba(128,128,128,.25)' },
				E('div', { style: 'height:100%;border-radius:4px;background:' + (color || COLORS.rx) + ';width:' + pct + '%' })),
			E('span', { style: 'font-variant-numeric:tabular-nums' }, pct + '%')
		]);
	},

	/* A rate over time, one direction and its own scale.
	 * o: { points: [ { t (ms), v (bit/s) } ], from, to (ms), gap (ms: a longer
	 * jump breaks the line), cap (bit/s, 0: none), color, title, width,
	 * labels: [ [ t, text ] ], hover: { x } kept by the caller across redraws,
	 * tip: function(point) -> nodes under the value, click: function(point) } */
	lineChart: function(o) {
		var self = this, H = 150, L = 78, R = 12, T = 10, B = 22, w = Math.max(o.width, 260), pw = w - L - R, ph = H - T - B;
		var pts = o.points, max = Math.max(1000, o.cap || 0);
		pts.forEach(function(p) { max = Math.max(max, p.v); });
		var step = niceStep(max), ymax = step * Math.ceil(max / step);
		var x = function(t) { return L + pw * (t - o.from) / (o.to - o.from); };
		var y = function(v) { return T + ph * (1 - v / ymax); };
		var last = pts[pts.length - 1];
		var svg = S('svg', { width: w, height: H, tabindex: 0, role: 'img', style: 'display:block;font-size:10px;overflow:visible',
			'aria-label': o.title + (last ? ': ' + bits(last.v) : '') });

		for (var v = 0; v <= ymax + step / 2; v += step) {
			svg.appendChild(S('line', { x1: L, x2: w - R, y1: y(v), y2: y(v), stroke: 'currentColor', 'stroke-opacity': 0.15 }));
			svg.appendChild(S('text', { x: L - 6, y: y(v) + 3, 'text-anchor': 'end', fill: 'currentColor', style: 'font-variant-numeric:tabular-nums' }, [ '%1000.0mbit/s'.format(v) ]));
		}
		(o.labels || []).forEach(function(l, i, a) {
			var anchor = i == 0 && x(l[0]) < L + 20 ? 'start' : i == a.length - 1 && x(l[0]) > w - R - 20 ? 'end' : 'middle';
			svg.appendChild(S('text', { x: x(l[0]), y: H - 6, 'text-anchor': anchor, fill: 'currentColor' }, [ l[1] ]));
		});
		if (o.cap) {
			svg.appendChild(S('line', { x1: L, x2: w - R, y1: y(o.cap), y2: y(o.cap), stroke: 'currentColor', 'stroke-opacity': 0.5 }));
			svg.appendChild(S('text', { x: w - R, y: y(o.cap) - 4, 'text-anchor': 'end', fill: 'currentColor' }, [ _('WAN speed') ]));
		}

		/* runs of points without a gap: one line and one area each */
		var runs = [], run = null;
		pts.forEach(function(p, i) {
			if (!run || p.t - pts[i - 1].t > o.gap)
				runs.push(run = []);
			run.push(p);
		});
		/* saturated: the segments between two saturated points, a dot for a lone one */
		var line = '', area = '', hot = '', dots = [], sat = o.cap ? this.SATURATED * o.cap : Infinity;
		runs.forEach(function(r) {
			r.forEach(function(p, i) {
				var c = x(p.t).toFixed(1) + ',' + y(p.v).toFixed(1);
				line += (i ? 'L' : 'M') + c;
				area += (i ? 'L' : 'M' + x(p.t).toFixed(1) + ',' + y(0) + 'L') + c;
				if (p.v < sat)
					return;
				if (i && r[i - 1].v >= sat)
					hot += 'M' + x(r[i - 1].t).toFixed(1) + ',' + y(r[i - 1].v).toFixed(1) + 'L' + c;
				else if (!(i + 1 < r.length && r[i + 1].v >= sat))
					dots.push(p);
			});
			area += 'L' + x(r[r.length - 1].t).toFixed(1) + ',' + y(0) + 'Z';
		});
		if (last) {
			svg.appendChild(S('path', { d: area, fill: o.color, 'fill-opacity': 0.1, stroke: 'none' }));
			svg.appendChild(S('path', { d: line, fill: 'none', stroke: o.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
			if (hot)
				svg.appendChild(S('path', { d: hot, fill: 'none', stroke: SATURATED_COLOR, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
			dots.forEach(function(p) {
				svg.appendChild(S('circle', { cx: x(p.t), cy: y(p.v), r: 3, fill: SATURATED_COLOR }));
			});
			svg.appendChild(S('circle', { cx: x(last.t), cy: y(last.v), r: 4, fill: o.color }));
		}

		/* the crosshair snaps to the nearest point */
		var cross = S('line', { y1: T, y2: T + ph, stroke: 'currentColor', 'stroke-opacity': 0.6, visibility: 'hidden' });
		var dot = S('circle', { r: 4, fill: o.color, visibility: 'hidden' });
		svg.appendChild(cross);
		svg.appendChild(dot);
		var tip = tooltip(), shown = null;
		var nearest = function(px) {
			var best = null;
			pts.forEach(function(p) { if (!best || Math.abs(x(p.t) - px) < Math.abs(x(best.t) - px)) best = p; });
			return best;
		};
		var show = function(px) {
			var p = nearest(px);
			if (!p)
				return;
			shown = p;
			var bx = x(p.t);
			cross.setAttribute('x1', bx);
			cross.setAttribute('x2', bx);
			dot.setAttribute('cx', bx);
			dot.setAttribute('cy', y(p.v));
			dot.setAttribute('fill', p.v >= sat ? SATURATED_COLOR : o.color);
			cross.setAttribute('visibility', 'visible');
			dot.setAttribute('visibility', 'visible');
			var st = self.state(p.v, o.cap);
			dom.content(tip, [ E('strong', {}, bits(p.v)), st ? ' · ' + st : '' ].concat(o.tip ? o.tip(p) : []));
			place(tip, bx, T, w);
		};
		var hide = function() {
			o.hover.x = null;
			shown = null;
			cross.setAttribute('visibility', 'hidden');
			dot.setAttribute('visibility', 'hidden');
			tip.style.display = 'none';
		};
		/* offsetX would be relative to the line or text under the pointer */
		svg.addEventListener('pointermove', function(ev) {
			o.hover.x = ev.clientX - svg.getBoundingClientRect().left;
			show(o.hover.x);
		});
		svg.addEventListener('pointerleave', hide);
		svg.addEventListener('focus', function() { o.hover.x = w - R; show(o.hover.x); });
		svg.addEventListener('blur', hide);
		svg.addEventListener('keydown', function(ev) {
			var i = pts.indexOf(shown);
			if (i < 0 || (ev.key != 'ArrowLeft' && ev.key != 'ArrowRight' && ev.key != 'Enter'))
				return;
			ev.preventDefault();
			if (ev.key == 'Enter')
				return o.click && o.click(shown);
			i = Math.max(0, Math.min(pts.length - 1, i + (ev.key == 'ArrowLeft' ? -1 : 1)));
			o.hover.x = x(pts[i].t);
			show(o.hover.x);
		});
		if (o.click) {
			svg.style.cursor = 'pointer';
			svg.addEventListener('click', function() { if (shown) o.click(shown); });
		}
		/* drawn again at each read: the pointer stays where it was */
		if (o.hover.x != null)
			show(o.hover.x);

		return E('div', { style: 'flex:1 1 300px;min-width:0' }, [
			E('h4', {}, o.title),
			E('div', { style: 'position:relative' }, [ svg, tip ]),
			hot || dots.length ? E('div', { style: 'font-size:90%' }, [
				E('span', { style: 'display:inline-block;width:14px;height:2px;vertical-align:middle;background:' + SATURATED_COLOR }), ' ', _('Saturated')
			]) : ''
		]);
	}
});

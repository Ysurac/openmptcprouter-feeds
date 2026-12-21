'use strict';
'require baseclass';
'require rpc';
'require ui';

/* Pages shown in the simple view, besides admin/simple. A listed page keeps
 * its parents and its own subpages; the other subpages of a parent are
 * dropped. Pages are never moved: themes build links as
 * admin/<category>/<page>. */
var allowlist = [
	'admin/simple',
	'admin/dashboard',
	'admin/status/overview',
	'admin/system/openmptcprouter/status',
	'admin/system/admin/password',
	'admin/system/flash',
	'admin/system/reboot',
	'admin/logout'
];

var callUciSet = rpc.declare({
	object: 'uci',
	method: 'set',
	params: [ 'config', 'section', 'values' ]
});

var callUciCommit = rpc.declare({
	object: 'uci',
	method: 'commit',
	params: [ 'config' ]
});

function prune(node, path) {
	for (var name in node.children) {
		var p = path ? path + '/' + name : name;

		if (allowlist.indexOf(p) > -1)
			continue;

		if (allowlist.some(function(k) { return k.indexOf(p + '/') == 0 }))
			prune(node.children[name], p);
		else
			delete node.children[name];
	}
}

return baseclass.extend({
	/* dataset: the <body> data attributes set by the theme header,
	 * omrMode is 'simple' or 'advanced'. Changes and returns tree. */
	filter: function(tree, dataset) {
		if (dataset.omrMode == 'simple')
			prune(tree, '');
		else if (tree.children && tree.children.admin && tree.children.admin.children)
			delete tree.children.admin.children.simple;

		return tree;
	},

	switchMode: function(mode) {
		return callUciSet('luci', 'main', { omr_mode: mode })
			.then(function(rv) { return rv ? rv : callUciCommit('luci') })
			.then(function(rv) {
				if (rv)
					throw new Error(rpc.getStatusText(rv));

				location.reload();
			})
			.catch(function(e) {
				ui.addNotification(null, E('p', _('Could not change the view: %s').format(e.message)), 'error');
			});
	},

	/* A link in the theme's mode list, for a login allowed to switch */
	renderSwitch: function(ul, dataset) {
		if (!ul || dataset.omrCanSwitch != '1')
			return;

		var simple = (dataset.omrMode == 'simple');

		ul.appendChild(E('li', { 'class': 'omr-mode-switch' }, [
			E('a', {
				'href': '#',
				'role': 'button',
				'title': simple ? _('Show all the settings') : _('Show only the essential settings'),
				'click': ui.createHandlerFn(this, function(ev) {
					ev.preventDefault();
					return this.switchMode(simple ? 'advanced' : 'simple');
				})
			}, [ simple ? _('Advanced view') : _('Simple view') ])
		]));

		ul.style.display = '';
	}
});

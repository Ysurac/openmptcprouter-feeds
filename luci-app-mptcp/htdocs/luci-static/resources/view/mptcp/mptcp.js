'use strict';
'require rpc';
'require form';
'require fs';
'require uci';
'require tools.widgets as widgets';

/*
 * Copyright (C) 2024-2026 Ycarus (Yannick Chabanois) <contact@openmptcprouter.com> for OpenMPTCProuter
 * This is free software, licensed under the GNU General Public License v3.
 * See /LICENSE for more information
 */

var callSystemBoard = rpc.declare({
    object: 'system',
    method: 'board'
});


// 040-multipath-weight's reading of network.<iface>.multipath_weight:
// not a number is unset (100), 0 is 1, over 256 is 256
function normalizeWeightValue(value) {
	if (value == null || value === '')
		return value;
	if (!/^[0-9]+$/.test(value))
		return null;
	value = +value;
	return String(value < 1 ? 1 : (value > 256 ? 256 : value));
}

return L.view.extend({
    load: function() {
	return Promise.all([
	    L.resolveDefault(callSystemBoard(), {}),
	    L.resolveDefault(fs.read('/proc/sys/net/mptcp/available_path_managers'), ''),
	    L.resolveDefault(fs.read('/proc/sys/net/mptcp/scheduler'), '')
	]);
    },

    render: function(res) {
	var m, s, o;
	var boardinfo = res[0];
	// Mainline MPTCP registers its path managers by name and advertises the
	// list here ('kernel userspace', plus any BPF path manager). A kernel
	// that advertises nothing is either the out-of-tree v0.9x stack or a 6.x
	// one predating net.mptcp.path_manager: there the legacy vocabulary below
	// is all we have to go on.
	var availablePathManagers = String(res[1] || '').trim().split(/\s+/).filter(function(name) {
		return name.length > 0;
	});
	// The scheduler the kernel actually runs. The mptcp init falls back to
	// 'default' when the selected one can't be set (a BPF object that fails
	// to register, a name this kernel doesn't know), and the list below would
	// otherwise keep showing the selected one.
	var activeScheduler = String(res[2] || '').trim();

	// Compared as numbers, not as a float of the version string: "6.6"
	// read as 6.6 is above 6.18.
	var kernelVersion = String(boardinfo.kernel || '').split('.');
	var kernelMajor = parseInt(kernelVersion[0], 10) || 0;
	var kernelMinor = parseInt(kernelVersion[1], 10) || 0;
	function kernelAtLeast(major, minor) {
		return kernelMajor > major || (kernelMajor == major && kernelMinor >= minor);
	}

	// x86_64 routers aggregate up to 16 WANs, the others 8: the most the
	// mptcp init passes to "ip mptcp limits set"
	var mptcpLimitMax = (boardinfo.release && boardinfo.release.target == 'x86/64') ? 16 : 8;

	function normalizeSchedulerValue(value) {
		if (value == null)
			return value;

		var normalized = String(value).trim();

		if (normalized.endsWith('.o'))
			normalized = normalized.slice(0, -2);

		if (normalized.startsWith('mptcp_'))
			normalized = normalized.slice(6);

		return normalized;
	}

	// Every out-of-tree v0.9x path manager (default/fullmesh/ndiffports/
	// binder/netlink) is an in-kernel one, so on a kernel that registers its
	// path managers by name they all mean the same thing: 'kernel'. A config
	// upgraded from that stack, or restored from such a backup, still carries
	// one of those names, which is not in the list and would leave the
	// dropdown showing nothing.
	function normalizePathManagerValue(value) {
		if (value == null)
			return value;

		var normalized = String(value).trim();

		if (normalized === '' || availablePathManagers.indexOf(normalized) >= 0)
			return normalized;

		if (availablePathManagers.indexOf('kernel') >= 0)
			return 'kernel';

		return normalized;
	}

	m = new form.Map('network', _('MPTCP'),_('Networks MPTCP settings.'));

	s = m.section(form.TypedSection, 'globals');

	o = s.option(form.ListValue, 'multipath', _('Multipath TCP'));
	o.value("enable", _("enable"));
	o.value("disable", _("disable"));
	o.readonly = true;

	o = s.option(form.ListValue, "mptcp_checksum", _("Multipath TCP checksum"));
	o.value(1, _("enable"));
	o.value(0, _("disable"));

	if (parseFloat(boardinfo.kernel.substring(0,4)) < 6) {
		o = s.option(form.ListValue, "mptcp_debug", _("Multipath Debug"));
		o.value(1, _("enable"));
		o.value(0, _("disable"));
	}

	if (availablePathManagers.length > 0) {
		o = s.option(form.ListValue, "mptcp_path_manager", _("Multipath TCP path-manager"),
			_("Path managers registered by the running kernel. 'kernel' is the in-kernel one, which creates the extra subflows itself; 'userspace' hands that over to mptcpd."));
		availablePathManagers.forEach(function(name) {
			o.value(name, name);
		});
		o.cfgvalue = function(section_id) {
			return normalizePathManagerValue(uci.get('network', section_id, 'mptcp_path_manager'));
		};
		o.write = function(section_id, value) {
			uci.set('network', section_id, 'mptcp_path_manager', normalizePathManagerValue(value));
		};
	} else {
		o = s.option(form.ListValue, "mptcp_path_manager", _("Multipath TCP path-manager"), _("Default is fullmesh"));
		o.value("default", _("default"));
		o.value("fullmesh", "fullmesh");

		if (parseFloat(boardinfo.kernel.substring(0,4)) < 6) {
			o.value("ndiffports", "ndiffports");
			o.value("binder", "binder");
			o.value("netlink", _("Netlink"));
		}
	}

	var scheduler = s.option(form.ListValue, "mptcp_scheduler", _("Multipath TCP scheduler"), _('BPF schedulers (not available on all platforms):') + '<br />' +
		_('bpf_burst => same as the default scheduler') + '<br />' +
		_('bpf_red => sends all packets redundantly on all available subflows') + '<br />' +
		_('bpf_first => always picks the first subflow to send data')  + '<br />' +
		_('bpf_rr => always picks the next available subflow to send data (round-robin)') + '<br />' +
		_('bpf_ecf => sends on the lowest-latency subflow, and on a slower one only when that does not delay the data') + '<br />' +
		_('bpf_blest => sends on the lowest-latency subflow, and on a slower one only when that does not block the fastest one') + '<br />' +
		_('bpf_overflow => uses the subflows by weight: a lower weight only carries what the higher ones cannot')

	);
	scheduler.value("default", _("default"));
	if (parseFloat(boardinfo.kernel.substring(0,4)) < 6) {
		scheduler.value("roundrobin", "round-robin");
		scheduler.value("redundant", "redundant");
		scheduler.value("blest", "BLEST");
		scheduler.value("ecf", "ECF");
	}

	if (parseFloat(boardinfo.kernel.substring(0,3)) > 6) {
	    scheduler.cfgvalue = function(section_id) {
		return normalizeSchedulerValue(uci.get('network', section_id, 'mptcp_scheduler'));
	    };

	    scheduler.write = function(section_id, value) {
		uci.set('network', section_id, 'mptcp_scheduler', normalizeSchedulerValue(value));
	    };

	    scheduler.load = function(section_id) {
		    return L.resolveDefault(fs.list('/usr/share/bpf/scheduler'), []).then(L.bind(function(entries) {
			    for (var i = 0; i < entries.length; i++)
				    if (entries[i].type == 'file' && entries[i].name.match(/\.o$/))
					this.value(normalizeSchedulerValue(entries[i].name), entries[i].name);
			    return this.super('load', [section_id]);
		    }, this));
	    };
	    // bpf_burst => same as the default scheduler
	    // bpf_red => sends all packets redundantly on all available subflows
	    // bpf_first => always picks the first subflow to send data
	    // bpf_rr => always picks the next available subflow to send data (round-robin)
	    // bpf_ecf => sends on the lowest-latency subflow, and on a slower one only when that does not delay the data
	    // bpf_blest => sends on the lowest-latency subflow, and on a slower one only when that does not block the fastest one
	    // bpf_overflow => uses the subflows by weight: a lower weight only carries what the higher ones cannot
	}

	scheduler.onchange = function(ev, section_id, value) {
		return m.checkDepends();
	};

	scheduler.renderWidget = function(section_id, option_index, cfgvalue) {
		var widget = form.ListValue.prototype.renderWidget.apply(this, [section_id, option_index, cfgvalue]);
		var selected = normalizeSchedulerValue(cfgvalue);

		if (activeScheduler && selected && selected != activeScheduler)
			L.dom.append(widget, E('div', { 'class': 'cbi-value-description' }, [
				E('strong', {}, [ _('The kernel uses the %s scheduler: %s could not be enabled, see the system log.').format(activeScheduler, selected) ])
			]));

		return widget;
	};

	o = s.option(form.Flag, "mptcp_dscp_weight_vps_sync", _("Mirror DSCP/weight pins to gateway"),
		_("When using a DSCP or weight BPF scheduler, also sync each WAN’s pin to the gateway (VPS) so it also holds for traffic the gateway sends (downloads), not just traffic the router sends (uploads). Disabling this only stops future syncs -- it does not remove pins already pushed to the gateway."));
	o.default = "1";
	o.depends("mptcp_scheduler", "bpf_dscp");
	o.depends("mptcp_scheduler", "bpf_weight");
	o.depends("mptcp_scheduler", "bpf_weight_rr");
	o.depends("mptcp_scheduler", "bpf_burstweight");
	o.depends("mptcp_scheduler", "bpf_overflow");
	/* Every option below that depends() on another field keeps its stored
	 * value while hidden: form.js otherwise removes it on any save, so a
	 * save made with another scheduler or with mptcp_pm_type=0 silently
	 * dropped e.g. mptcpd_enable / mptcp_force_multipath / this pin sync
	 * (the #4349/#4352 option-drop family). */
	o.retain = true;

	if (parseFloat(boardinfo.kernel.substring(0,4)) < 6) {
		o = s.option(form.Value, "mptcp_syn_retries", _("Multipath TCP SYN retries"));
		o.datatype = "uinteger";
		o.rmempty = false;
	}

	if (parseFloat(boardinfo.kernel.substring(0,4)) < 6) {
		o = s.option(form.ListValue, "mptcp_version", _("Multipath TCP version"));
		o.value(0, _("0"));
		o.value(1, _("1"));
		o.default = 0;
	}

	o = s.option(form.ListValue, "congestion", _("Congestion Control"),_("Default is cubic"));
	o.load = function(section_id) {
		return fs.exec_direct('/sbin/sysctl', ['-n', 'net.ipv4.tcp_available_congestion_control']).then(L.bind(function(entries) {
			/* sysctl ends its answer with a newline: split on ' ', the last
			 * choice was "bbr\n", which matched neither the saved value nor
			 * what the kernel takes */
			var congestioncontrol = entries.toString().trim().split(/\s+/);
			for (var d in congestioncontrol) {
				this.value(congestioncontrol[d]);
			};
			return this.super('load', [section_id]);
		}, this));
	};

	// tcp_bbr.loss_thresh of OMR's BBRv3 kernel patch, in 1/256. Empty is the
	// kernel default; also sent to the server, which sends the downloads.
	o = s.option(form.ListValue, "bbr_loss_thresh", _("BBR loss tolerance"),_("Packet loss rate above which BBR stops increasing its rate. Raise it for radio links (4G/5G, fixed wireless, satellite) that lose packets without being congested. Also applied on the server."));
	o.value('', _("Default (2%)"));
	o.value('13', '5%');
	o.value('26', '10%');
	o.value('51', '20%');
	o.depends('congestion', 'bbr');
	// hidden with another congestion control: keep the value
	o.retain = true;

	if (parseFloat(boardinfo.kernel.substring(0,4)) >= 6) {
		o = s.option(form.ListValue, "mptcp_pm_type", _("Path Manager type"));
		o.value(0, _("In-kernel path manager"));
		o.value(1, _("Userspace path manager"));
		o.default = 0;
		// LuCI's CBI removes an option instead of writing it whenever the
		// submitted value equals .default and rmempty is left at its class
		// default of true (see issue #4348 for the same pattern). That would
		// silently delete network.globals.mptcp_pm_type on every Save & Apply
		// of this page (not just when this field itself is touched), and the
		// init script's own fallback for an absent value is "1" (userspace
		// path manager) -- the opposite of this field's default -- which
		// disables in-kernel fullmesh subflow creation entirely and breaks
		// multi-WAN bonding down to the master WAN only (issue #4349).
		o.rmempty = false;

		o = s.option(form.ListValue, "mptcp_disable_initial_config", _("Initial MPTCP configuration"));
		o.depends("mptcp_pm_type","1");
		o.value("0", _("enable"));
		o.value("1", _("disable"));
		o.default = "0";
		o.retain = true;

		o = s.option(form.ListValue, "mptcp_force_multipath", _("Force Multipath configuration"));
		o.depends("mptcp_pm_type","1");
		o.value("1", _("enable"));
		o.value("0", _("disable"));
		o.default = "1";
		o.retain = true;

		/* MPTCPd options in a box of their own on the same globals section;
		 * depends() looks options up by cbid, so mptcp_pm_type of the first
		 * box still shows and hides them */
		var d = m.section(form.TypedSection, 'globals', _('MPTCPd'), _('Used with the userspace path manager only.'));
		d.anonymous = true;

		o = d.option(form.ListValue, "mptcpd_enable", _("Enable MPTCPd"));
		o.depends("mptcp_pm_type","1");
		o.value("enable", _("enable"));
		o.value("disable", _("disable"));
		o.default = "disable";
		o.retain = true;

		o = d.option(form.DynamicList, "mptcpd_path_manager", _("MPTCPd path managers"));
		o.load = function(section_id) {
			return L.resolveDefault(fs.list('/usr/lib/mptcpd'), []).then(L.bind(function(entries) {
				for (var i = 0; i < entries.length; i++)
					if (entries[i].type == 'file' && entries[i].name.match(/\.so$/))
						this.value(entries[i].name);
				return this.super('load', [section_id]);
			}, this));
		};
		o.depends("mptcp_pm_type","1");
		o.retain = true;

		o = d.option(form.DynamicList, "mptcpd_plugins", _("MPTCPd plugins"));
		o.load = function(section_id) {
			return L.resolveDefault(fs.list('/usr/lib/mptcpd'), []).then(L.bind(function(entries) {
				for (var i = 0; i < entries.length; i++)
					if (entries[i].type == 'file' && entries[i].name.match(/\.so$/))
						this.value(entries[i].name);
				return this.super('load', [section_id]);
			}, this));
		};
		o.depends("mptcp_pm_type","1");
		o.retain = true;

		o = d.option(form.DynamicList, "mptcpd_addr_flags", _("MPTCPd Address annoucement flags"));
		o.value("subflow","subflow");
		o.value("signal","signal");
		o.value("backup","backup");
		o.value("fullmesh","fullmesh");
		o.depends("mptcp_pm_type","1");
		o.retain = true;

		o = d.option(form.DynamicList, "mptcpd_notify_flags", _("MPTCPd Address notification flags"));
		o.value("existing","existing");
		o.value("skip_link_local","skip_link_local");
		o.value("skip_loopback","skip_loopback");
		o.depends("mptcp_pm_type","1");
		o.retain = true;

		/* omr_pm settings: shown only when omr_pm is a selected path manager
		 * (the list's form value is tested as "a.so,b.so"). Empty means the
		 * plugin default, given as placeholder: no .default, so an untouched
		 * field is not written on save. */
		var omrPm = function(name, title, descr, range, placeholder) {
			var opt = d.option(form.Value, name, title, descr);
			opt.datatype = 'range(' + range + ')';
			opt.placeholder = placeholder;
			opt.depends('mptcpd_path_manager', /(^|,)omr_pm(\.so)?(,|$)/);
			opt.retain = true;
			return opt;
		};
		omrPm('mptcpd_join_kb', _('Join threshold (kB)'), _('An MPTCP connection opens its additional subflows once it has sent and received this much data. 0 opens them at once.'), '0,4194304', '512');
		omrPm('mptcpd_join_delay', _('Join delay (s)'), _('Seconds after which an MPTCP connection opens its additional subflows, whatever it moved. 0 turns this off.'), '0,86400', '10');
		o = d.option(widgets.NetworkSelect, 'mptcpd_metered', _('Metered WANs'), _('WANs that carry a connection only once it has moved the metered threshold, or when its own WAN is down or congested. Needs omr-metrics.'));
		o.multiple = true;
		o.nocreate = true;
		o.depends('mptcpd_path_manager', /(^|,)omr_pm(\.so)?(,|$)/);
		o.retain = true;
		omrPm('mptcpd_metered_kb', _('Metered threshold (kB)'), _('An MPTCP connection uses the metered WANs like the others once it has sent and received this much data. 0 uses them at once.'), '0,4194304', '10240');
		omrPm('mptcpd_congestion_backup', _('Congestion score for backup'), _('Congestion score (0-100, computed by omr-metrics) at which the subflows of a WAN go backup. 0 disables.'), '0,100', '60');
		omrPm('mptcpd_congestion_drop', _('Congestion score to close subflows'), _('Congestion score at which the subflows of a WAN are closed. Must be above the backup score. 0 disables.'), '0,100', '0');
		omrPm('mptcpd_congestion_hysteresis', _('Congestion hysteresis'), _('A WAN gets back to a better state only once its score is this much below the threshold.'), '0,100', '15');
		omrPm('mptcpd_congestion_hold', _('Congestion hold time (s)'), _('Minimum seconds a WAN stays in a worse state before it recovers.'), '0,86400', '30');
		omrPm('mptcpd_congestion_interval', _('Congestion check interval (s)'), _('Seconds between two reads of the omr-metrics congestion scores.'), '1,3600', '5');

		// One value above the kernel's maximum made "ip mptcp limits set"
		// fail for both limits
		o = s.option(form.Value, "mptcp_subflows", _("Max subflows"),_("specifies the maximum number of additional subflows allowed for each MPTCP connection"));
		o.datatype = "range(0," + mptcpLimitMax + ")";
		o.rmempty = false;
		o.default = 3;

		o = s.option(form.Value, "mptcp_stale_loss_cnt", _("Retranmission intervals"),_("The number of MPTCP-level retransmission intervals with no traffic and pending outstanding data on a given subflow required to declare it stale. A low stale_loss_cnt value allows for fast active-backup switch-over, an high value maximize links utilization on edge scenarios e.g. lossy link with high BER or peer pausing the data processing."));
		o.datatype = "uinteger";
		o.rmempty = false;
		o.default = 4;

		o = s.option(form.Value, "mptcp_add_addr_accepted", _("Max add address"),_("specifies the maximum number of ADD_ADDR (add address) suboptions accepted for each MPTCP connection"));
		o.datatype = "range(0," + mptcpLimitMax + ")";
		o.rmempty = false;
		o.default = 1;

		o = s.option(form.Value, "mptcp_add_addr_timeout", _("Control message timeout"),_("Set the timeout after which an ADD_ADDR (add address) control message will be resent to an MPTCP peer that has not acknowledged a previous ADD_ADDR message."));
		o.datatype = "uinteger";
		o.rmempty = false;
		o.default = 120;
		if (kernelAtLeast(6, 18)) {
			o = s.option(form.Value, "mptcp_blackhole_timeout", _("Blackhole timeout"),_("Initial time period in second to disable MPTCP on active MPTCP sockets when a MPTCP firewall blackhole issue happens. This time period will grow exponentially when more blackhole issues get detected right after MPTCP is re-enabled and will reset to the initial value when the blackhole issue goes away."));
			o.datatype = "uinteger";
			o.rmempty = false;
			o.default = 0;

			o = s.option(form.Value, "mptcp_close_timeout", _("Close timeout"),_("Set the make-after-break timeout: in absence of any close or shutdown syscall, MPTCP sockets will maintain the status unchanged for such time, after the last subflow removal, before moving to TCP_CLOSE."));
			o.datatype = "uinteger";
			o.rmempty = false;
			o.default = 60;

			o = s.option(form.Value, "mptcp_syn_retrans_before_tcp_fallback", _("SYN retransmissions before TCP fallback"),_("The number of SYN + MP_CAPABLE retransmissions before falling back to TCP, i.e. dropping the MPTCP options."));
			o.datatype = "uinteger";
			o.rmempty = false;
			o.default = 2;
		}
	} else {
		o = s.option(form.Value, "mptcp_fullmesh_num_subflows", _("Fullmesh subflows for each pair of IP addresses"));
		o.datatype = "uinteger";
		o.rmempty = false;
		o.default = 1;
		//o.depends("mptcp_path_manager","fullmesh")

		o = s.option(form.ListValue, "mptcp_fullmesh_create_on_err", _("Re-create fullmesh subflows after a timeout"));
		o.value(1, _("enable"));
		o.value(0, _("disable"));
		//o.depends("mptcp_path_manager","fullmesh");

		o = s.option(form.Value, "mptcp_ndiffports_num_subflows", _("ndiffports subflows number"));
		o.datatype = "uinteger";
		o.rmempty = false;
		o.default = 1;
		//o.depends("mptcp_path_manager","ndiffports")

		o = s.option(form.ListValue, "mptcp_rr_cwnd_limited", _("Fill the congestion window on all subflows for round robin"));
		o.value("Y", _("enable"));
		o.value("N", _("disable"));
		o.default = "Y";
		//o.depends("mptcp_scheduler","roundrobin")

		o = s.option(form.Value, "mptcp_rr_num_segments", _("Consecutive segments that should be sent for round robin"));
		o.datatype = "uinteger";
		o.rmempty = false;
		o.default = 1;
		//o.depends("mptcp_scheduler","roundrobin")
	}

	s = m.section(form.TypedSection, "interface", _("Interfaces Settings"));
	s.filter = function(section) {
	    return (!section.match("^oip.*") && !section.match("^lo.*") && section != "omrvpn" && section != "OWVPN" && section != "omr6in4");
	}

	o = s.option(form.ListValue, "multipath", _("Multipath TCP"), _("One interface must be set as master"));
	o.value("on", _("enabled"));
	o.value("off", _("disabled"));
	o.value("master", _("master"));
	o.value("backup", _("backup"));
	//o.value("handover", _("handover"));
	o.default = "off";
	// Same rmempty/default collision as mptcp_pm_type above: without this,
	// every interface currently set to "off" has network.<iface>.multipath
	// silently deleted on each Save & Apply of this page. Not harmless: the
	// init script falls back to its own copy of the mode in
	// openmptcprouter.<iface>.multipath before it falls back to "off", so a
	// deleted setting brings back whatever mode the interface had before
	// (discussion #4368).
	o.rmempty = false;

	o = s.option(form.Value, "multipath_weight", _("Weight"), _("Only used by the weight schedulers (bpf_weight, bpf_weight_rr, bpf_burstweight, bpf_overflow) and path managers. Ignored if no weight scheduler is selected.") + '<br />' + _("A weight >100 make it more attractive, a weight <100 make it less attractive. Max 256"));
	// 1 to 256, as "ip route" takes it: the schedulers read 0 as no weight
	// (neutral 100) and add the weight to a signed counter
	o.datatype = "and(uinteger,range(1,256))";
	// 100 shown as a placeholder, not a default: with a default every Save
	// of this page wrote multipath_weight='100' on each interface that had
	// none. Unset means 100 for every reader (omr-weight-sync, mqvpn).
	o.placeholder = "100";
	o.rmempty = true;
	// A weight stored out of range (0, 300) failed the datatype and
	// blocked every save of this page: shown as 040-multipath-weight reads
	// it. A save that doesn't change the field leaves a number unwritten
	// and drops what is not one
	o.cfgvalue = function(section_id) {
		return normalizeWeightValue(uci.get('network', section_id, 'multipath_weight'));
	};

	return m.render();
    }
});
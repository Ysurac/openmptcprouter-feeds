#!/bin/sh
#
# Copyright (C) 2026 Ycarus (Yannick Chabanois) <ycarus@zugaina.org> for OpenMPTCProuter
#
# This is free software, licensed under the GNU General Public License v2.
# See /LICENSE for more information.
#
# The lock omr-bypass and omr-dscp build their firewall sections under.
# "uci commit firewall" writes out the pending changes of every process, and
# a "uci set" can fail while another process commits: a script that changes
# the firewall config takes it too, around its own changes and their commit.
# Only around them, never a firewall reload or a slow command: an omr-bypass
# start gives up after 15 s without it. Not reentrant.

OMR_UCI_LOCK="${OMR_UCI_LOCK:-/var/run/omr-bypass.lock}"
_omr_uci_locked=""

# omr_uci_lock [seconds]: waits that long at most (60 by default), then
# returns 1 without the lock: the caller goes on without it, or gives up
omr_uci_lock() {
	local _i=0 _pid _who="${initscript:-$0}"
	while ! mkdir "$OMR_UCI_LOCK" 2>/dev/null; do
		_pid="$(cat "$OMR_UCI_LOCK/pid" 2>/dev/null)"
		# Left by a killed process. One waiter at a time, and only if it is
		# still that pid's: two of them removed it, the second one the new
		# lock of the first.
		if [ -n "$_pid" ] && ! kill -0 "$_pid" 2>/dev/null && mkdir "$OMR_UCI_LOCK/gone" 2>/dev/null; then
			if [ "$(cat "$OMR_UCI_LOCK/pid" 2>/dev/null)" = "$_pid" ]; then
				mv "$OMR_UCI_LOCK" "$OMR_UCI_LOCK.$$"
				rm -rf "$OMR_UCI_LOCK.$$"
			else
				rmdir "$OMR_UCI_LOCK/gone"
			fi
			continue
		fi
		_i=$((_i + 1))
		if [ "$_i" -ge "${1:-60}" ]; then
			logger -t "omr-uci-lock" "${_who##*/}: the firewall config is still being changed after ${_i}s"
			return 1
		fi
		sleep 1
	done
	echo "$$" > "$OMR_UCI_LOCK/pid"
	_omr_uci_locked=1
}

omr_uci_unlock() {
	[ -n "$_omr_uci_locked" ] || return 0
	rm -rf "$OMR_UCI_LOCK"
	_omr_uci_locked=""
}

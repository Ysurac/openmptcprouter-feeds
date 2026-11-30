#!/bin/sh

# shellcheck disable=SC2039

# shellcheck source=/dev/null
. /lib/functions.sh
# shellcheck source=/dev/null
. /lib/functions/keepalived/common.sh

RSYNC_USER=$(get_rsync_user)
RSYNC_HOME=$(get_rsync_user_home)
KEYS_DIR=/etc/keepalived/keys

utc_timestamp() {
	date -u +%s
}

update_last_sync_time() {
	uci_revert_state keepalived "$1" last_sync_time
	uci_set_state keepalived "$1" last_sync_time "$(utc_timestamp)"
}

# The SSH client keys must never reach the peers. /etc/keepalived/keys is
# kept across sysupgrade, which puts it in sysupgrade -l like any config
# file, and every peer would then hold the key that logs into all of them.
sync_skip() { # <path> <ssh key>
	case "$1" in
		"$KEYS_DIR" | "$KEYS_DIR"/* | "$2") return 0 ;;
	esac
	return 1
}

update_last_sync_status() {
	local cfg="$1"
	shift
	local status="$*"

	uci_revert_state keepalived "$cfg" last_sync_status
	uci_set_state keepalived "$cfg" last_sync_status "$status"
}

ha_sync_send() {
	local cfg=$1
	local address ssh_key ssh_port sync_list sync_dir sync_file count
	local ssh_options ssh_remote dirs_list files_list excludes
	local changelog="/tmp/changelog"
	local stamp need_sync

	config_get address "$cfg" address
	[ -z "$address" ] && return 0

	config_get ssh_port "$cfg" ssh_port 22
	config_get sync_dir "$cfg" sync_dir "$RSYNC_HOME"
	[ -z "$sync_dir" ] && return 0
	config_get ssh_key "$cfg" ssh_key "$sync_dir"/.ssh/id_rsa
	config_get sync_list "$cfg" sync_list

	# Skip the whole SSH/rsync round while nothing the receiver actually
	# applies has changed since the last successful sync: the per-minute
	# cron otherwise floods the receiver's log with dropbear and sudo
	# entries. The watch set is the union of the peer's sync_list and the
	# files the hotplug scripts register with add_sync_file (the only
	# files the receiver installs); the full transfer list below is left
	# untouched. Broad, constantly-rewritten configs that are transferred
	# but never applied on the receiver (e.g. /etc/config/openmptcprouter,
	# /etc/config/network via sysupgrade -l) are intentionally excluded so
	# they no longer trigger a sync every minute. A real check is still
	# forced every 30 minutes to catch receiver-side drift, and any
	# failure removes the stamp so retries happen every minute.
	stamp="/tmp/keepalived/rsync-${cfg}.stamp"
	if [ -f "$stamp" ] && [ -z "$(find "$stamp" -mmin +30 2>/dev/null)" ]; then
		local watch_list
		watch_list="$sync_list $(sed -n 's/^[[:space:]]*add_sync_file[[:space:]]\{1,\}//p' /etc/hotplug.d/keepalived/* 2>/dev/null)"
		# fall back to the full list if no watch set could be derived
		[ -n "$(echo "$watch_list" | tr -d '[:space:]')" ] || watch_list="$sync_list $(sysupgrade -l)"
		need_sync=0
		for sync_file in $watch_list; do
			sync_skip "$sync_file" "$ssh_key" && continue
			if [ -d "$sync_file" ]; then
				# A directory's mtime only moves when an entry is added
				# or removed, not when a file inside it is edited
				[ -n "$(find "$sync_file" -newer "$stamp" 2>/dev/null | head -n 1)" ] && need_sync=1
			elif [ -e "$sync_file" ] && [ "$sync_file" -nt "$stamp" ]; then
				need_sync=1
			fi
			[ "$need_sync" = "1" ] && break
		done
		if [ "$need_sync" = "0" ]; then
			log_debug "no applied file changed since last sync for $cfg"
			update_last_sync_time "$cfg"
			update_last_sync_status "$cfg" "Up to Date"
			return 0
		fi
	fi

	for sync_file in $sync_list $(sysupgrade -l); do
		# rsync exits 23 on a missing source and then nothing at all is
		# synced (e.g. /tmp/dhcp.leases on a router without dnsmasq)
		[ -e "$sync_file" ] || continue
		sync_skip "$sync_file" "$ssh_key" && continue
		[ -f "$sync_file" ] && dir="${sync_file%/*}"
		[ -d "$sync_file" ] && dir="${sync_file}"

		list_contains files_list "${sync_file}" || append files_list "${sync_file}"
		list_contains dirs_list "${sync_dir}${dir}" || append dirs_list "${sync_dir}${dir}"
	done

	ssh_options="-y -y -i $ssh_key -p $ssh_port"
	ssh_remote="$RSYNC_USER@$address"
	# a listed parent directory (e.g. /etc/keepalived) would still carry
	# the keys: anchored with --relative, these match the full path
	excludes="--exclude=$KEYS_DIR/ --exclude=$ssh_key"

	# shellcheck disable=SC2086
	timeout 10 ssh $ssh_options $ssh_remote mkdir -m 755 -p "$dirs_list /tmp" || {
		log_err "can not connect to $address. check key or connection"
		rm -f "$stamp"
		update_last_sync_time "$cfg"
		update_last_sync_status "$cfg" "SSH Connection Failed"
		return 0
	}

	# shellcheck disable=SC2086
	# --timeout (I/O): a peer gone mid-transfer (power, link) sends no RST,
	# rsync waited forever holding the lock, and no file reached any peer
	# again until a reboot
	if rsync --timeout=60 --out-format='%n' --dry-run -a --relative ${excludes} ${files_list} -e "ssh $ssh_options" --rsync-path="sudo rsync" "$ssh_remote":"$sync_dir" > "$changelog"; then
		count=$(wc -l "$changelog")
		if [ "${count%% *}" = "0" ]; then
			log_debug "all files are up to date"
			mkdir -p /tmp/keepalived && touch "$stamp"
			update_last_sync_time "$cfg"
			update_last_sync_status "$cfg" "Up to Date"
			return 0
		fi
	else
		log_err "rsync dry run failed for $address"
		rm -f "$stamp"
		update_last_sync_time "$cfg"
		update_last_sync_status "$cfg" "Rsync Detection Failed"
		return 0
	fi

	# shellcheck disable=SC2086
	rsync --timeout=60 -a --relative ${excludes} ${files_list} ${changelog} -e "ssh $ssh_options" --rsync-path="sudo rsync" "$ssh_remote":"$sync_dir" || {
		log_err "rsync transfer failed for $address"
		rm -f "$stamp"
		update_last_sync_time "$cfg"
		update_last_sync_status "$cfg" "Rsync Transfer Failed"
		return 0
	}

	log_info "keepalived sync is compeleted for $address"
	mkdir -p /tmp/keepalived && touch "$stamp"
	update_last_sync_time "$cfg"
	update_last_sync_status "$cfg" "Successful"
}

ha_sync_receive() {
	local cfg=$1
	local ssh_pubkey
	local name auth_file home_dir

	config_get name "$cfg" name
	config_get sync_dir "$cfg" sync_dir "$RSYNC_HOME"
	[ -z "$sync_dir" ] && return 0
	config_get ssh_pubkey "$cfg" ssh_pubkey
	[ -z "$ssh_pubkey" ] && return 0

	home_dir=$sync_dir
	auth_file="$home_dir/.ssh/authorized_keys"

	if ! grep -q "^$ssh_pubkey$" "$auth_file" 2> /dev/null; then
		log_notice "public key not found. Updating"
		echo "$ssh_pubkey" > "$auth_file"
		chown "$RSYNC_USER":"$RSYNC_USER" "$auth_file"
	fi

	/etc/init.d/keepalived-inotify enabled || /etc/init.d/keepalived-inotify enable
	/etc/init.d/keepalived-inotify running "$name" || /etc/init.d/keepalived-inotify start "$name"
}

ha_sync_each_peer() {
	local cfg="$1"
	local c_name="$2"
	local name sync sync_mode

	config_get name "$cfg" name
	[ "$name" != "$c_name" ] && return 0

	config_get sync "$cfg" sync 0
	[ "$sync" = "0" ] && return 0

	config_get sync_mode "$cfg" sync_mode
	[ -z "$sync_mode" ] && return 0

	case "$sync_mode" in
		send) ha_sync_send "$cfg" ;;
		receive) ha_sync_receive "$cfg" ;;
	esac
}

ha_sync_peers() {
	config_foreach ha_sync_each_peer peer "$1"
}

ha_sync() {
	config_list_foreach "$1" unicast_peer ha_sync_peers
}

main() {
	local lockfile="/var/lock/keepalived-rsync.lock"

	if ! lock -n "$lockfile" > /dev/null 2>&1; then
		log_info "another process is already running"
		return 1
	fi

	config_load keepalived
	config_foreach ha_sync vrrp_instance

	lock -u "$lockfile"

	return 0
}

main "$@"

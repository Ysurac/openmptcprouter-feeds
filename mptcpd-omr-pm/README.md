# mptcpd-omr-pm

`omr_pm`, an [mptcpd](https://github.com/multipath-tcp/mptcpd) path manager
plugin for OpenMPTCProuter. With the userspace path manager
(`net.mptcp.pm_type=1`) the kernel creates no additional subflow: `omr_pm`
creates them, for the MPTCP connections the router opens (proxies, VPNs),
from the addresses of the in-kernel endpoint table.

It differs from the in-kernel path manager in two ways:

- **Lazy joins.** Through the proxy each LAN connection is its own MPTCP
  connection to the VPS, and most are web requests that end before their
  joins are up: one handshake per WAN, NAT and conntrack entries and LTE
  data for nothing. A connection gets its additional subflows only once it
  moved `join_kb` kB, lasted `join_delay` seconds, or at once when the WAN
  of its initial subflow left, is backup or is congested.
- **Congestion.** The congestion score omr-metrics computes for each WAN
  moves that WAN's subflows to backup priority (MP_PRIO) and, if
  configured, closes them. The scheduler stops sending on a congested link
  without waiting for its subflow to go stale. The in-kernel path manager
  can't do this for userspace-managed connections: an endpoint flag change
  (`ip mptcp endpoint change id N backup`) skips them.

## Endpoint table

`omr_pm` does not add or remove endpoints. The `mptcp` multipath script keeps
the endpoint table in sync with the WANs in both path manager modes, so it
stays the source of truth:

- endpoint ids (the VPS pins traffic on them)
- `subflow`/`fullmesh`/`backup` flags
- removal of the endpoint of a WAN that omr-tracker sees down

A connection joins only from endpoints of its own address family that have
the `subflow` flag. An endpoint with the `backup` flag always joins as
backup.

## Requirements

- Kernel 5.14 or newer (the init script checks this).
- On the router: `mptcp_pm_type` set to `1` (userspace) and mptcpd enabled.
- On the VPS: the in-kernel path manager (`pm_type` 0). The userspace path
  manager accepts no joins unless a listener runs, and the VPS runs none.
  openmptcprouter-vps keeps the VPS on `pm_type` 0 whatever the router
  uses.
- omr-metrics for the congestion part. Without its files `omr_pm` still
  does the lazy joins, and every WAN follows its endpoint flags alone.

## Enabling

```sh
uci set network.globals.mptcp_pm_type=1
uci set network.globals.mptcpd_enable=enable
uci add_list network.globals.mptcpd_path_manager=omr_pm
uci commit network
/etc/init.d/mptcp restart
/etc/init.d/mptcpd restart
```

In LuCI: *Network → MPTCP*, set *Path Manager type* to userspace, *Enable
MPTCPd*, and pick `omr_pm.so` in *MPTCPd path managers*.

Leave `addr_adv` out of *MPTCPd plugins*. It adds and deletes kernel
endpoints on address changes, which fights the multipath script. The init
script always passes `--load-plugins`, so mptcpd loads only the plugins
listed. Without that option it would load every `.so` in `/usr/lib/mptcpd`.

## Settings

The init script reads these from `network.globals` and passes them to the
plugin as environment variables. An empty or invalid value falls back to
the default (the init script logs `invalid omr_pm settings`). There is no
LuCI field for them yet.

| uci option | Environment | Default | Range | Meaning |
|---|---|---|---|---|
| `mptcpd_join_kb` | `OMR_MPTCPD_JOIN_KB` | 512 | 0–4194304 | kB acked + received before a connection joins. 0 joins at once. |
| `mptcpd_join_delay` | `OMR_MPTCPD_JOIN_DELAY` | 10 | 0–86400 | Seconds after which a connection joins, whatever it moved. |
| `mptcpd_congestion_backup` | `OMR_MPTCPD_BACKUP` | 60 | 0–100 | Score at which a WAN's subflows go backup. 0 disables. |
| `mptcpd_congestion_drop` | `OMR_MPTCPD_DROP` | 0 | 0–100 | Score at which a WAN's subflows are closed. 0 disables. Must be above `backup`, or it is disabled. |
| `mptcpd_congestion_hysteresis` | `OMR_MPTCPD_HYSTERESIS` | 15 | 0–100 | A WAN recovers only once its score is below the threshold minus this. Capped at the lowest threshold − 1. |
| `mptcpd_congestion_hold` | `OMR_MPTCPD_HOLD` | 30 | 0–86400 | Minimum seconds in a worse state before a WAN recovers. |
| `mptcpd_congestion_interval` | `OMR_MPTCPD_INTERVAL` | 5 | 1–3600 | Seconds between reads of the metrics files. |

Example:

```sh
uci set network.globals.mptcpd_join_kb=256
uci set network.globals.mptcpd_congestion_drop=85
uci commit network
/etc/init.d/mptcpd restart
```

These variables have no uci option. Set them only when running mptcpd by
hand:

| Environment | Default | Meaning |
|---|---|---|
| `OMR_METRICS_DIR` | `/tmp/metrics` | Directory of the omr-metrics `<interface>.json` files |
| `OMR_MPTCPD_MAX_AGE` | 120 | A metrics file older than this (seconds) gives no score |
| `OMR_MPTCPD_RETRY` | 30 | A failed subflow is retried after `retry × failures` seconds |
| `OMR_MPTCPD_MAX_FAILS` | 3 | Failures after which a subflow is not retried |

## How congestion is applied

From each `/tmp/metrics/<interface>.json` the plugin reads `device`,
`device_ip`, `status` and `congestion.score`. It matches the endpoint by
device, or by IP when the endpoint has no device. A WAN has no score, and
stays active, when any of these is true:

- its tracker isn't `online`
- the score is negative
- the file is older than `OMR_MPTCPD_MAX_AGE`

Each WAN is in one of three states:

| State | Score | Effect on its subflows |
|---|---|---|
| active | below `backup` | normal priority |
| backup | `backup` or more | MP_PRIO backup |
| dropped | `drop` or more | closed, not joined again |

A worse state applies at once. A better state applies only once the score
is below the threshold minus `hysteresis`, and only after `hold` seconds in
the worse state. A WAN whose score hovers around a threshold therefore
does not flap.

Congestion is relative. When every primary WAN of an address family is
congested, the least congested one stays active. Otherwise backup priority
on all of them would mean no priority at all, and dropping all of them
would leave the initial subflow alone. WANs that already have the endpoint
`backup` flag don't count here.

## How joins are decided

Joins are delayed only while a connection is pending. During that time the
plugin reads each pending connection's byte counters once a second through
MPTCP `sock_diag` (`bytes_acked` + `bytes_received`). If the dump fails,
connections join at once. The number of additional subflows per connection
follows the kernel's `subflows` limit (`ip mptcp limits`).

If the peer sent `deny_join_id0`, the plugin doesn't join its initial
address.

Setting the priority of a new subflow right after it comes up can fail:
until the peer has acked the third ACK of the join, the kernel answers
MP_PRIO with "subflow not found". The plugin therefore waits 2 seconds
before setting a new subflow's priority.

## Logs

mptcpd runs with `--log=stderr`, and procd sends that to syslog tagged
`mptcpd`:

```sh
logread -e mptcpd
```

At start the plugin logs its settings (`omr_pm: initialized: joins after
512 kB or 10s, backup at 60, …`). Each state change is logged with the
WAN, its endpoint id and its score. `l_debug` messages never print: mptcpd
`-d` enables only the debug sections registered before it loads the
plugins.

## Files

| Path | From |
|---|---|
| `/usr/lib/mptcpd/omr_pm.so` | this package, built from [`src/omr_pm.c`](src/omr_pm.c) |
| `/etc/init.d/mptcpd` | `mptcpd` package (reads the settings above) |

The build links against `libmptcpd` and its headers, which the `mptcpd`
package exports in `Build/InstallDev`.

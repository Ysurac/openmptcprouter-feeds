# OpenMPTCProuter Web Interface — User Manual

This is a complete walkthrough of every page, tab, and setting in the
router's web control panel (LuCI), covering the `openmptcprouter-feeds`
package repository.

OpenMPTCProuter turns several separate internet connections — a fibre or
DSL line, one or more 4G/5G modems, satellite, Wi-Fi-as-WAN — into one
resilient connection by combining Multipath TCP with a VPN tunnel to a
server you control. If one link drops, your traffic keeps flowing over the
others; if all of them are up, their bandwidth can be combined. Everything
in this manual is configured through LuCI, which you reach by pointing a
browser at the router's LAN address and logging in with your administrator
account.

The default **OMR** theme puts the menu in a sidebar on the left:
Dashboard, Status, System, Services, Network, Proxy and VPN. The moon icon
at the top right switches between light and dark mode. The screenshots in
this manual were taken on a reference bench router with three WANs (two
Ethernet lines and one LTE link), a server, and no Wi-Fi radio. Public
addresses and credentials are masked.


---

## Table of contents

- [Start here](#start-here): [Settings Wizard](#settings-wizard) · [Status overview](#status-overview) · [Dashboard](#dashboard)
- [Network](#network): [Interfaces](#interfaces) · [MPTCP](#mptcp) · [DSCP](#dscp) · [SQM QoS](#sqm-qos) · [Client speed limits](#client-speed-limits) · [Quota](#quota) · [Networks by usage](#networks-by-usage) · [Wireless, Switch, Routing, DHCP, DNS, Diagnostics](#wireless-switch-routing-dhcp-dns-diagnostics) · [Cellular modems](#cellular-modems--mbim--modemmanager)
- [Bonded VPN links](#bonded-vpn-links): [DSVPN](#dsvpn) · [Glorytun TCP](#glorytun-tcp) · [Glorytun UDP](#glorytun-udp) · [MLVPN](#mlvpn) · [MQVPN](#mqvpn)
- [Proxy & routing](#proxy--routing): [Shadowsocks-libev](#shadowsocks-libev) · [Shadowsocks-Rust](#shadowsocks-rust) · [XRay and V2Ray](#xray-and-v2ray) · [OMR-Bypass](#omr-bypass)
- [Filtering, parental control & reports](#filtering-parental-control--reports): [Ad blocking](#ad-blocking) · [Parental control](#parental-control) · [Traffic reports](#traffic-reports) · [Security scan](#security-scan)
- [Monitoring & alerts](#monitoring--alerts): [OMR-Tracker Manager](#omr-tracker-manager) · [Interface Events](#interface-events) · [WAN Metrics](#wan-metrics) · [iPerf](#iperf) · [nDPId](#ndpid)
- [System](#system): [Firewall](#firewall) · [High availability](#high-availability-vrrp) · [bpftune](#bpftune) · [E-Mail](#e-mail) · [Shutdown](#shutdown) · [SmartDNS](#smartdns) · [Sysupgrade](#sysupgrade)
- [Appearance](#appearance): [Themes](#themes)
- [A note on completeness](#a-note-on-completeness)

---

## Start here

### Settings Wizard

```
https://<router-ip>/cgi-bin/luci/admin/system/openmptcprouter/wizard
```

![Settings Wizard](images/wizard.png)

The starting point for a new router: a four-step wizard that walks through
connecting to your server, choosing your proxy/VPN and encryption, and
defining your LAN and WAN interfaces. Each step has Previous/Next
navigation, and a final **Save & Apply** sends everything to the router at
once.

**Step 1 — Server**

| Field | Meaning |
|---|---|
| Server IP or hostname | The address of your VPS. Used for both the proxy and the VPN tunnel. |
| Server username / Server key | Credentials used to fetch your personal settings and further keys automatically from the server's API. |
| Server API certificate pin | The SHA-256 fingerprint of the server API's public key, printed at the end of the server installation. Left empty, the router trusts the key it sees on its first connection. Empty it after reinstalling the server. |
| Set server as master | Marks this entry as the primary server — exactly one server can hold this role. |
| Disable server | Temporarily turns this server entry off without deleting it. |
| Add a new server | Adds another VPS entry, for multi-server setups. |

**Step 2 — Settings** (General, IPv6, Proxy, VPN, MPTCP over VPN, Country tabs)

Ticking `Show advanced settings` under General reveals the Proxy, VPN,
IPv6 and Country tabs, which are hidden by default to keep first-time
setup simple.

| Field | Meaning |
|---|---|
| Encryption | None, AES-256-GCM, ChaCha20, or other ciphers — shared by Shadowsocks, V2Ray/XRay, Glorytun and OpenVPN. ChaCha20 is recommended if your router's CPU has no AES hardware acceleration. |
| Force retrieve settings | Re-downloads all keys from the server instead of reusing saved ones. |
| Enable IPv6 / IPv6 Prefix / Enable DNS64 | Turn IPv6 off if your server doesn't offer it; set your public IPv6 prefix; turn on DNS64 if your network needs NAT64. |
| Default Proxy | Which technology carries your TCP (and, for some choices, UDP) traffic: Shadowsocks, Shadowsocks-Rust 2022, V2Ray (VLESS/VMESS/Trojan/SOCKS), XRay variants, or none. |
| V2Ray/XRay UDP, XRay Transport | Also route UDP through V2Ray/XRay; choose its transport mode (TCP, gRPC, XHTTP). |
| VPN key/password fields | One per installed VPN engine (Glorytun, DSVPN, MQVPN, MLVPN, UBOND, SoftEther) — normally filled in automatically from the server. |
| Default VPN | Which VPN carries ICMP (and UDP, when Shadowsocks is the proxy): Glorytun TCP/UDP, DSVPN, MQVPN, MLVPN, UBOND, OpenVPN TCP, OpenVPN Bonding, SoftEther, or none. |
| MQVPN scheduler / MQVPN port | How MQVPN spreads traffic over the WANs (Minimum RTT by default; the same list as on the [MQVPN](#mqvpn) page); the UDP port of the MQVPN server (useful when other UDP ports are blocked, e.g. 443). |
| VXLAN / VXLAN mode / VXLAN bridge interface | Optionally build a VXLAN tunnel over the VPN — Layer 3 for a routed point-to-point link, or Layer 2 to bridge it straight into your LAN. |
| MPTCP over VPN | Wraps Multipath TCP inside OpenVPN, WireGuard (default) or AmneziaWG, for ISPs that block MPTCP directly. |
| Country | World / China / Europe / France / USA / Custom — for China this switches to reachable DNS servers and disables DNSSEC. |

**Step 3 — LAN interfaces**

| Field | Meaning |
|---|---|
| Label | An optional friendly name. |
| Protocol | Static address or DHCP. |
| Physical interface | Which network port/device this LAN uses. |
| IPv4 address / netmask | For static addressing (netmask defaults to 255.255.255.0). |

**Step 4 — WAN interfaces** (click `Add an interface` for each connection to bond in)

| Field | Meaning |
|---|---|
| Type | Normal, MacVLAN, or Bridge. |
| Protocol | Static, DHCP, DHCPv6, ModemManager, NCM, PPPoE, QMI, or Other. |
| Physical interface / VLAN ID | The port/device this WAN uses, and an optional VLAN tag. |
| IPv4/IPv6 address, netmask, gateway | For static addressing. |
| IPv6 | Disabled, or Enabled via SLAAC/DHCPv6 — must also be turned on under Advanced Settings. |
| Device / APN / PIN code | For modem-based WANs: which detected modem, the carrier's APN, and the SIM PIN. |
| Service Type (NCM) | Modem default, prefer LTE, prefer UMTS, LTE, UMTS/GPRS, GPRS only, or auto. |
| Authentication Type (QMI/PPPoE) | NONE / PAP / CHAP / PAP-CHAP, with matching username/password. |
| Multipath TCP | Enabled, Disabled, Master, or Backup — how this link participates in bonding. |
| Force TTL | Often fixes carriers that detect and block tethering; 65 is a common value. |
| MPTCP over VPN (per interface) | Route this link's MPTCP traffic over the VPN tunnel. |
| Enable SQM / Enable QoS | Turns on traffic shaping for this link (shown only if those packages are installed). |
| Calculate speed | Runs an automatic speed test for this connection. |
| Download / Upload speed (Kb/s) | Manually set or corrected line speed, used for shaping. |

**Removing the server**

To stop using a VPS altogether, do all of it in a single pass of the wizard:
**Remove** every server block in step 1, then in step 2 set **Default Proxy**
and **Default VPN** to *None*, and Save & Apply. The router drops back to a
plain multi-WAN router — the tunnel is brought down and disabled, the VPN and
the proxy are stopped, and traffic leaves directly through the WANs, with
failover between them still working. Leaving the proxy/VPN set to something
other than *None* keeps a VPS-shaped configuration behind, which is what makes
a removal look like it did not stick.

With no server configured the wizard still shows one empty server block: it is
there so the next setup has a form to fill in, and it is discarded again on
save unless you type an address or a key into it.

> **In practice** — run the wizard once during initial setup, and again
> whenever you add or remove a server or WAN link. Steps 1–2 rarely need
> revisiting after the first pass; steps 3–4 are where you'll come back to
> add a new modem or line.

*Deeper technical detail: [Settings Wizard user guide](../luci-app-openmptcprouter/docs/wizard-guide.md).*

### Status overview

```
https://<router-ip>/cgi-bin/luci/admin/system/openmptcprouter/status
```

![Status overview](images/status.png)

A live network diagram, refreshing every 10 seconds, that draws a line
from your computer through the router, through each active WAN/tunnel
link, out to your server — each with its own health colour and detail.

| Field | Meaning |
|---|---|
| Anonymize public IPs | Masks part of any public address shown on screen — handy before sharing a screenshot (used to prepare the image above). Display-only, per browser. |
| Client node | Your computer's address, and whether the router assigned it. |
| Router node | Hostname, address, firmware version, CPU load/temperature, uptime, active proxy/VPN, and any warnings (DNS trouble, tunnel down). |
| Each WAN/tunnel node | Connection status, IP/gateway, latency, whether MPTCP is active, mobile operator name and signal bars, and specific problems (no IP, gateway down, no reply from server). |
| Server node | Server version, load, uptime, and traffic counters (proxy / VPN / total). |

> **In practice** — this is a read-only page. Check it whenever you want an
> at-a-glance answer to "is everything actually working right now?"

*Deeper technical detail: [Status overview user guide](../luci-app-openmptcprouter/docs/status-guide.md).*

### Dashboard

```
https://<router-ip>/cgi-bin/luci/admin/dashboard
```

![Dashboard](images/dashboard.png)

A live home screen that refreshes itself, with nothing to configure.

Four summary cards sit at the top: **Internet** (connected or not, with the
public IPv4), **Uptime** (with the hardware model), **CPU usage** and
**Memory**. Below them, two charts cover the last five minutes: **WAN
traffic** (download and upload over all WANs) and **System load** (CPU and
memory).

The tabs underneath hold the details:

| Tab | Shows |
|---|---|
| Internet | Server version, load average, uptime, traffic used (proxy / VPN / total); whether IPv4 and IPv6 are up, with their addresses. |
| System | Router uptime, local time, load average, kernel version, hardware model, CPU architecture, firmware version. |
| Resources | CPU usage, load average (1, 5 and 15 minutes), memory, buffered/cached and swap use. |
| DHCP Devices | Every device on your LAN, with hostname, IP address and MAC address (shown when a DHCP server is running). |
| Wireless | Per radio: SSID, band, channel, bitrate, BSSID, encryption, client count, plus a live table of connected Wi-Fi clients with signal and speed. Only shown on a router with Wi-Fi. |
| Layout | Choose and order the status cards, live charts and detail tabs by dragging them. An empty list shows the defaults. |


---

## Network

The standard OpenWrt network section, with OpenMPTCProuter's link-bonding
controls layered on top.

### Interfaces

```
https://<router-ip>/cgi-bin/luci/admin/network/network
```

![Interfaces](images/interfaces.png)

Unchanged from stock OpenWrt for the basics (protocol, IP addressing,
firewall zone, DHCP, bridging, VLANs) — that part is skipped here since
it's identical to any OpenWrt router. What's project-specific is a set of
extra fields on each interface's **Advanced Settings** tab, used for link
bonding:

| Field | Meaning |
|---|---|
| Weight | Makes a link more (above 100) or less (below 100) attractive for traffic distribution, up to 256. |
| Cost | A path cost used when choosing between interfaces — lower is preferred. |
| Multipath setting | Enabled / Disabled / Master / Backup — exactly one interface should be Master. |
| Additional latency | An artificial delay (ms) added to the interface, useful for balancing very asymmetric links. |
| Override IPv4/IPv6 routing table | Pick a specific routing table for this interface instead of the default. |

The **Protocol** list of a new interface also offers **AmneziaWG**, a
WireGuard variant whose packets are harder for a censor to recognise. Its
page is the WireGuard one (private key, listen port, peers) plus the
obfuscation parameters, which must match on both ends.

### MPTCP

```
https://<router-ip>/cgi-bin/luci/admin/network/mptcp/mptcp
```

![MPTCP settings](images/mptcp.png)

The control centre for Multipath TCP itself — the technology that combines
your WANs into one resilient connection. Eight tabs: MPTCP, Diagnostics,
DSCP / Weight Routing, Bandwidth, Established connections, MPTCP Fullmesh,
MPTCP monitoring, and MPTCP Support Check.

**Tab: MPTCP — global settings**

| Field | Meaning |
|---|---|
| Multipath TCP checksum | Adds a checksum to multipath data so corrupted/tampered traffic is detected. Leave on unless you have a specific reason not to. |
| Path-manager | How the router builds extra paths (subflows) to the far end. `fullmesh` (default) connects every WAN to every available remote address; older systems also offer ndiffports, binder, netlink. |
| Scheduler | Decides which WAN carries each piece of data. `default` suits most setups. Depending on your device, BPF schedulers add: `bpf_burst` (same as default), `bpf_red` (every packet on every WAN), `bpf_first` (always the first WAN), `bpf_rr` (round-robin), `bpf_ecf` and `bpf_blest` (the fastest WAN first, a slower one only when it doesn't hold the data back), `bpf_overflow` (WANs filled in weight order), and the DSCP and weight schedulers. Older systems offer round-robin, redundant, BLEST and ECF instead. If the chosen scheduler can't be loaded, the page says which one the kernel is actually using. |
| Mirror DSCP/weight pins to gateway | Only shown with a DSCP or weighted scheduler selected. Applies your per-traffic-class WAN choice to downloads from the gateway too, not just uploads. |
| Congestion Control | The algorithm managing how fast the router ramps up sending speed (default `cubic`). |
| Path Manager type | Built-in ("in-kernel", default) or external ("userspace"). Leave on default unless you know you need the userspace path manager. |
| Max subflows | Maximum extra paths per session, i.e. how many WANs one connection can use at once. Default 3. |
| Retransmission intervals | Failed retries (with data still queued) before the router gives up on a path. Lower switches away from a bad WAN faster; higher perseveres longer. Default 4. |
| Max add address | How many extra-address announcements are accepted per connection. Default 1. |
| Blackhole timeout | How long (seconds) multipath is temporarily disabled on a connection after something silently swallows multipath traffic. Default 3600. |
| Close timeout | After the last path of a connection drops, how long it's kept "waiting" before fully closing. Default 60. |

<details>
<summary>Userspace path-manager options (only shown when Path Manager type = Userspace)</summary>

Initial MPTCP configuration, Force Multipath configuration, Enable
MPTCPd, MPTCPd path managers/plugins, and address announcement/
notification flags — advanced controls for the external
multipath-management helper. Expert configurations only.
</details>

**Interfaces Settings** (per WAN, on this same page)

| Field | Meaning |
|---|---|
| Multipath TCP | Enabled / Disabled / Master / Backup for that WAN. |
| Weight | Only matters with a weighted scheduler. Above 100 = more traffic, below 100 = less. Default 100, max 256. |

**Tab: Diagnostics**

```
https://<router-ip>/cgi-bin/luci/admin/network/mptcp/mptcp_diagnostics
```

![MPTCP Diagnostics](images/mptcp-diagnostics.png)

A live troubleshooting dashboard that refreshes every 15 seconds, with
nothing to configure: a plain-language list of detected issues (falling
back to single-path, WAN paths going silent, receive-queue pruning, reset
storms), a table confirming each MPTCP-enabled WAN actually has a working
endpoint, the live subflows on each WAN, a summary of current kernel MPTCP
settings, and a detailed protocol-counter table (handshakes, path-joins,
retransmissions, resets) with plain explanations.

**Tab: DSCP / Weight Routing**

Only shows content once a DSCP or weighted scheduler is active. Lets you
pin specific traffic types to specific WANs — e.g. always send voice/video
calls over your low-latency link, and bulk downloads over your cheaper
one.

| Field | Meaning |
|---|---|
| DSCP class pins (table) | Pick a traffic class (Voice, Video, SIP/signaling, Network control, Best effort, and others) and assign an Upload interface and, if gateway sync is on, a Download interface (blank = mirror the upload choice). |
| WAN weight | Only with a weighted scheduler: a Weight per multipath-enabled WAN (default 100, max 256), shared by both directions. |

**Bandwidth · Established connections · MPTCP Fullmesh · MPTCP monitoring**

Four read-only, auto-refreshing views: live per-WAN and combined bandwidth
graphs; the list of multipath sessions currently open; a map of which
address pairs currently have a subflow built between them; and a raw dump
of low-level MPTCP kernel counters for deep troubleshooting.

**MPTCP Support Check** tests, WAN by WAN, whether MPTCP actually works
between that WAN and your server. Use it when a link never seems to join
the aggregation: a provider that strips MPTCP shows up here.


*Deeper technical detail: [MPTCP user guide](../luci-app-mptcp/docs/mptcp-guide.md).*

### DSCP

```
https://<router-ip>/cgi-bin/luci/admin/network/dscp
```

![DSCP](images/dscp.png)

A separate, complementary tool to the MPTCP tab's own DSCP/weight pinning
above: instead of choosing which WAN carries a traffic type, this one tags
your traffic with a priority label (a DSCP class) that the router — and
its traffic-shaping/QoS system — can use to decide what to favour when the
connection is busy.

**Rules page**

| Field | Meaning |
|---|---|
| Direction | Upload, download, or both. |
| Protocol | TCP, UDP, all, or more specialised (IP, ICMP, ESP for VPN tunnels). |
| Source / destination host | Limit the rule to one device or one external address; blank matches everything. |
| Source / destination ports | Limit the rule to a specific port. |
| Class | Normal/Best Effort, Low priority, High priority, SIP, Real-Time Interactive, Broadcast Video, Network routing, Latency sensitive, or Voice (highest). |
| Comment | A free-text note for your own reference. |

**Domains page** — the same idea, matched by typing a domain name instead
of an address.

> **In practice** — reach for this when a specific app or service feels
> sluggish while the rest of the household is online: tag it with a higher
> class such as Voice or Real-Time Interactive so the router favours it
> under load. (The screenshot above shows this bench's own built-in
> default rules for DNS, the OMR API, VPN, and proxy traffic.)

*Deeper technical detail: [DSCP user guide](../luci-app-omr-dscp/docs/dscp-guide.md).*

### SQM QoS

```
https://<router-ip>/cgi-bin/luci/admin/network/sqm
```

![SQM QoS](images/sqm.png)

Smart Queue Management — keeps the connection feeling responsive even
while it's fully loaded, fixing the common "someone's downloading and now
everything else lags" problem (bufferbloat).

**Basic Settings**

| Field | Meaning |
|---|---|
| Enable this SQM instance | Turns shaping on for the chosen connection. |
| Enable SQM autorate | Switches from a fixed speed limit to automatic mode: the router continuously measures the line and adjusts the limit itself. |
| Base download / upload speed | Your connection's normal expected speed — the reference point, and the fixed limit if autorate is off. |
| Min/Max download & upload speed | Only with autorate: the bounds the automatic system is allowed to set. |

**Queue Discipline**

| Field | Meaning |
|---|---|
| Queuing discipline | Must be `cake` for autorate to work. A router restart is needed after installing a new one. |
| Queue setup script | A ready-made shaping profile; each option explains itself in the interface. |

<details>
<summary>Advanced &amp; dangerous configuration (expert use only)</summary>

"Show and Use Advanced Configuration" reveals multi-queue support, whether
incoming priority tags are kept or ignored, and congestion-notification
handling. "Show and Use Dangerous Configuration" unlocks queue size
limits, latency targets, and raw option strings — the interface's own text
warns these have no error checking.
</details>

**Link Layer Adaptation** — **Which link layer to account for** lets the
shaper account for connection-specific overhead (e.g. VDSL2-style
"Ethernet with overhead", or ADSL-style "ATM") so the enforced limit
matches your real available bandwidth, plus a matching **Per Packet
Overhead** value.

<details>
<summary>Autorate settings (only relevant with autorate enabled)</summary>

| Field | Meaning |
|---|---|
| Starlink support | A special adjustment mode tuned for satellite connections. |
| Reflector ping interval / Pingers numbers | How often, and against how many reference servers, latency is quietly measured for a reliable reading. |
| Delay threshold (ms) | How much extra delay is tolerated before the system reduces the speed limit. |
| Sleep functionality | Pauses background measuring when the connection is idle, to save resources. |
</details>

> **In practice** — turn this on for any connection where calls or gaming
> feel laggy whenever someone else is downloading. Enabling autorate and
> letting it self-adjust is the right call for most people.

*Deeper technical detail: [SQM QoS user guide](../luci-app-sqm-autorate/docs/sqm-guide.md).*

### Client speed limits

```
https://<router-ip>/cgi-bin/luci/admin/network/eqos
```

![Client speed limits](images/eqos.png)

Caps the download and upload speed of individual LAN devices, for example
so that one console update can't take the whole line.

| Field | Meaning |
|---|---|
| Enable | Turns the limits on. |
| Networks | Which LAN networks' clients can be limited. A network whose device already has SQM enabled is skipped. |
| Client | A MAC address (covers every IPv4 and IPv6 address of that device), an IP address, or a subnet. |
| Download / Upload (Mbit/s) | The cap in each direction; empty means unlimited. |
| Comment | A note for your own reference. |

A warning appears when hardware flow offloading is on in the firewall:
offloaded connections bypass the limits.

### Quota

```
https://<router-ip>/cgi-bin/luci/admin/network/quota
```

![Quota](images/quota.png)

Puts a monthly data cap on one connection (ideal for a metered mobile SIM)
or a combined group of connections, and decides what happens automatically
once that cap is hit.

**Settings — per interface**

| Field | Meaning |
|---|---|
| TX / RX / TX+RX quota | Monthly caps for upload, download, and combined data in kilobytes. 0 = no cap on that measure. |
| Begin / End date | A custom billing-cycle window, for plans that don't reset on the 1st. |
| Daily budget method | Disabled (only the monthly total is tracked); *Block when the interval budget is exceeded* (temporarily cut off if usage runs well ahead of a fair daily pace); or *Limit speed using remaining daily volume* (gradually throttle as the daily allowance is approached). |
| Budget threshold (%) | How much of the calculated budget can be used before pacing kicks in (default 80%). |
| Action when quota is reached | Cut (disconnect for the rest of the month) or Throttle (stay connected, but slower). |
| Block LAN and proxy when cut | While cut, also block LAN devices from that connection and stop the built-in proxy tunnel over it. |
| Download / Upload limit (Mbps) | The speed cap used once Throttle is chosen. |
| Enforcement scope | *This month only* (lifts automatically at the new month) or *All future months* (stays cut/throttled until manually cleared). |
| Reset exceeded state | Manually clears a persistent cut/throttle. |

**Global quota** — group several connections under one named, shared cap;
every listed connection is cut or throttled together once the shared total
is hit.

**Graphs page** — a live dashboard (refreshes every 15 seconds), one card
per connection or group: progress bars for total/download/upload usage
against the cap, and status badges (Disabled, Exceeded, Throttled).

> **In practice** — set this up on a mobile WAN with a limited plan, enter
> the cap, choose Throttle or Cut, then check the Graphs page to watch
> remaining data for the month at a glance.

*Deeper technical detail: [Quota user guide](../luci-app-omr-quota/docs/quota-guide.md).*

### Networks by usage

```
https://<router-ip>/cgi-bin/luci/admin/network/omr-networks
```

![Networks by usage](images/omr-networks.png)

*The reference bench has no Wi-Fi radio and no free port, so the page only
shows its warning and an empty list.*

Creates an isolated network in one step: its own subnet, DHCP and firewall
zone, on Wi-Fi and/or on ports. Its devices reach the Internet through the
aggregated connection, like the LAN, but they can't reach the LAN or the
router itself, apart from DHCP and DNS.

| Field | Meaning |
|---|---|
| Usage | **Guest** (Internet only; Wi-Fi clients can't see each other), **IoT** (Internet only; the LAN can still reach these devices), **Kids** (Internet only; meant as a target for [parental control](#parental-control) rules), or **Gaming** (Internet only; its traffic gets priority with DSCP CS4, and UPnP, when enabled, can open its ports). |
| Wi-Fi radios / SSID / Encryption / Wi-Fi key | The radios that broadcast this network, its name and its security; choose none for a wired-only network. |
| Ports | LAN ports moved to this network. The LAN always keeps at least one port, and gets its ports back when this network is deleted. A VLAN device (for a managed switch, or an access point with several SSIDs) can be used instead of a port. |

**Networks created here** lists what the page made, each with a delete
button that removes the network with its Wi-Fi, DHCP and firewall settings.

> **In practice** — make a Guest network for visitors' phones, or an IoT
> network for smart plugs and cameras, without touching the firewall by hand.

### Wireless, Switch, Routing, DHCP, DNS, Diagnostics

Standard OpenWrt network pages, functionally unchanged, so full
field-by-field documentation is skipped here.

| Page | What it's for |
|---|---|
| Wireless | Radio/network configuration — SSID, encryption, channel, associated clients. *Not shown here — the reference bench has no Wi-Fi radio.* |
| Switch | VLAN port assignment for the built-in switch chip. *Not shown here — no manageable switch chip on the reference bench.* |
| [Routing](images/routing.png) | Static IPv4/IPv6 routes and routing rules. |
| [DHCP](images/dhcp.png) | Active leases and DHCP/DNS server configuration, static leases, general server options. |
| [DNS](images/dns.png) | DNS forwarding, custom domain/IP entries, caching, and IP sets used in firewall rules. OpenMPTCProuter hides its own auto-generated entries (named `omr_…`) from these lists. |
| [Diagnostics](images/network-diagnostics.png) | Built-in Ping, Traceroute and Nslookup tools with live output. |

![Routing](images/routing.png)

![DHCP](images/dhcp.png)

![DNS](images/dns.png)

![Diagnostics](images/network-diagnostics.png)

### Cellular modems — MBIM & ModemManager

Neither of these packages adds its own menu entry. Instead, each adds a
new choice to the **Protocol** dropdown when creating or editing a network
interface, turning it into a cellular (mobile broadband) connection. *No
screenshot here — the reference bench has no cellular modem attached; its
three WANs are all Ethernet.*

**MBIM Cellular** (common on USB and mini-PCIe 4G/5G modems)

| Field | Meaning |
|---|---|
| Modem device | Which detected modem to use, when more than one is installed. |
| APN / PIN | Your carrier's access point name, and the SIM's PIN if locked. |
| Authentication Type | PAP/CHAP (either), PAP, CHAP, or none (default). |
| PDP Type | IPv4/IPv6 (default), IPv4 only, or IPv6 only. |
| Modem init timeout | Seconds to wait for the modem to become ready (defaults to 10 if blank). |

**ModemManager** (generally the more full-featured option where supported)

| Field | Meaning |
|---|---|
| Modem device | Shown with manufacturer and model. |
| APN / PIN / PUK | The carrier's APN, SIM PIN, and PUK (to reset a SIM locked out after too many wrong PINs). |
| PLMN | Manually force a specific operator by numeric code. |
| Allowed / Preferred network technology | Restrict the modem to specific generations (2G/3G/4G/5G) or let it choose automatically. |
| IP Type | IPv4/IPv6 (default), IPv4 only, or IPv6 only. |
| Initial EPS Bearer | None (default), Default, or Custom — some carrier/modem combinations require this. |

Status → **Cellular Network** shows a live, read-only overview per
detected modem: Modem Info (manufacturer, model, IMEI, power/connection
state), Network Registration (technology, operator, signal bars), Cell
Location, and SIMs (active slot, operator, ICCID/IMSI).

**Modem → SMS** (from `luci-app-sms-tool`, for modems with an AT command
port) reads, sends and deletes text messages on the SIM, sends USSD codes
(such as a balance check) and raw AT commands, and can forward incoming
messages by mail, to a web hook (as JSON), or by SMS to another number.
*Not shown here: the reference bench has no modem.*

> **In practice** — pick MBIM or ModemManager as the Protocol when adding
> a cellular modem as a WAN; fill in the APN and PIN at minimum.

---

## Bonded VPN links

Each of these is a tunnel technology the router can use to reach your VPS
— this is the layer that Multipath TCP rides on top of. All five follow a
similar pattern: an **Instances** table (add, remove, enable inline) with
a pop-up for the remaining settings.

### DSVPN

```
https://<router-ip>/cgi-bin/luci/admin/vpn/dsvpn
```

![DSVPN](images/dsvpn.png)

| Field | Meaning |
|---|---|
| Enabled / Label | Switch this tunnel on/off; a free-text name for your own reference. |
| Mode | Client (this router dials out to your VPS — the normal choice) or Server (waits for an incoming connection — normally only used on the VPS side). |
| Host / Port | The address and port of the other end; must match on both sides and be reachable through any firewall/NAT. |
| Key | The shared secret authenticating and encrypting the tunnel — must be identical on both ends. |
| Interface name | The internal name of the virtual adapter this tunnel creates. |
| Local IP / Remote IP | The private tunnel addresses on each end — what's "local" here must be "remote" there, and vice versa. |


### Glorytun TCP

```
https://<router-ip>/cgi-bin/luci/admin/vpn/glorytun-tcp
```

![Glorytun TCP](images/glorytun-tcp.png)

General Settings: Enabled, Label, Mode (Client/Server), Host, Port, Key,
Interface name, Local IP / Remote IP — identical concepts to DSVPN above.

**Advanced Settings**

| Field | Meaning |
|---|---|
| MPTCP | Lets this tunnel's own underlying connection spread across multiple network paths at the TCP level, if supported. |
| chacha (force fallback cipher) | Forces ChaCha20 instead of the default cipher — mainly useful on older/low-power routers lacking hardware-accelerated crypto. |
| Timeout | Milliseconds of inactivity before the tunnel is considered dead and reconnects (default 10000). |
| Multiqueue | Spreads the tunnel's packet processing across CPU cores. |


### Glorytun UDP

```
https://<router-ip>/cgi-bin/luci/admin/vpn/glorytun-udp
```

![Glorytun UDP](images/glorytun-udp.png)

General Settings match Glorytun TCP. **Advanced Settings**:

| Field | Meaning |
|---|---|
| Persist | Keeps the virtual tunnel interface present even through a brief restart, avoiding routes flapping during a short reconnect. |
| chacha (force fallback cipher) | Same as Glorytun TCP — ChaCha20 for lower-power hardware. |
| Key rotation timeout | How often encryption keys are automatically renewed (default 7 days). |
| Clock sync tolerance | How far the two endpoints' clocks may drift before the tunnel flags a problem (default 10 minutes). |
| Keep alive timeout | How often "still alive" packets are sent to detect a dead link (default 25 seconds). |
| Dynamic rate detection | Automatically measures the real available speed and adapts — useful on variable-speed links like cellular. |


### MLVPN

```
https://<router-ip>/cgi-bin/luci/admin/vpn/mlvpn
```

![MLVPN](images/mlvpn.png)

MLVPN's whole purpose is combining several WAN links into one connection
to your server, so most of its settings tune that bonding behaviour
directly.

**General Settings**

| Field | Meaning |
|---|---|
| Mode | Client (dials out) or Server (waits for connections — used on the VPS). |
| Host / First Port | The server address, and the starting port of the small range MLVPN needs to combine several links at once (default 65201). |
| Password | The shared secret; must match on both ends. |
| Interface name | Default `mlvpn0`. |

**Advanced Settings**

| Field | Meaning |
|---|---|
| Timeout (s) | Inactivity before a link is considered dead and MLVPN tries to recover it (default 30). |
| Reorder buffer size | How much data is held to re-sequence packets from bonded links arriving out of order (default 128). |
| Disable encryption | Turns off encryption entirely to save CPU — only if you understand and accept the trade-off. |
| Loss tolerance / Latency tolerance | How much packet loss (default 50) or delay in ms (default 300) an individual bonded link can have before MLVPN treats it as unreliable/degraded. |


### MQVPN

```
https://<router-ip>/cgi-bin/luci/admin/vpn/mqvpn
```

![MQVPN](images/mqvpn.png)

Unlike the others, MQVPN manages a single tunnel as one long settings page
of clearly labelled groups, rather than a table of multiple entries. A
second **Metrics** tab next to **Settings** (visible in the screenshot)
has since been added: a live, auto-refreshing view of tunnel build info,
aggregate byte/datagram counters, and a per-path table (state, RTT,
congestion window, in-flight/sent/lost packets) for every connected
client — not detailed field-by-field here, since it's read-only; see the
user guide linked below for the full breakdown.

**Server & Authentication**

| Field | Meaning |
|---|---|
| Server address / Server port | Your VPS's address (suggested default port 443). |
| Server name (SNI) / Insecure TLS | Only needed if the certificate name differs from the connect address; skipping certificate verification is convenient for testing but weakens the connection's ability to confirm you're really talking to your own server. |
| User / Key | An optional device label for the server's logs, and the required shared credential. |

**Interface**

| Field | Meaning |
|---|---|
| Tunnel name | Default `mqvpn0`. |
| Kill switch | Blocks all outgoing traffic if the tunnel drops, preventing accidental leaks outside the tunnel. |
| Reconnect / Reconnect interval | Automatically retries a failed tunnel (on by default), with a configurable wait between attempts. |
| Route via server / No automatic routes | Adds a route to the server's own address before changing the default route; or skips all automatic routing for full manual control. |
| DNS servers | DNS addresses to use once the tunnel is up. |

**Multipath — the bonding behaviour**

| Field | Meaning |
|---|---|
| Scheduler | Weighted Load Balancing, Weighted Load Balancing with UDP pinning, Minimum RTT, Weighted RTT, Weighted Round Robin, Backup, Backup with FEC, RAP, Redundant, or DSCP (by traffic class). |
| Congestion control | BBR2 (default), BBR, CUBIC, New Reno, Copa, Unlimited, or None. |
| Auto WAN | On by default: automatically bonds every WAN; turn off to hand-pick Paths vs Backup paths. |
| FEC (Forward Error Correction) | Sends redundant data alongside your traffic so some lost packets can be reconstructed without a resend. |
| FEC scheme | Galois Calculation, Packet Mask, Reed-Solomon (default), or XOR. |
| Sync path labels to server | Shares this device's per-link priority/weight with the server, so it matches your preferences for return traffic too. |

**Reorder**

| Field | Meaning |
|---|---|
| Enable reorder buffer | Buffers and re-sequences out-of-order data (off by default). |
| Max wait / Cap packets | How long to hold data waiting for a missing piece, and the buffer's maximum packet count. |
| Reorder rules | Per protocol/port, apply a ready-made profile: Cellular Bond, Fibre + LTE, QUIC Bulk, Low Latency, or Default UDP. |

<details>
<summary>TLS, Control API &amp; other advanced fields</summary>

| Field | Meaning |
|---|---|
| Cipher suites | An optional allow-list of encryption methods; blank uses sensible defaults. |
| MTU | Optional cap on packet size (1280–9000 bytes); blank lets the system choose. |
| Log level | Debug, Info, Warning, or Error. |
| Control API port / Bind address | An optional local monitoring interface, off by default; bind address defaults to localhost only. |
| Reinjection control / mode | Fine-tunes how the tunnel resends data that may be lost or duplicated across links. |
| Receive rate limit | Client-side only: an optional cap on incoming data, 0 = unlimited. |
</details>

> **In practice** — leave Auto WAN on unless you specifically want to hand-pick
> which links bond. Try FEC and/or the reorder buffer on lossy or
> mismatched links.

*Deeper technical detail: [MQVPN user guide](../luci-app-mqvpn/docs/mqvpn-guide.md), including the Metrics tab.*

---

## Proxy & routing

These services decide *which* traffic gets tunnelled to your VPS at all,
and how it's load-balanced once it gets there. The proxies have their own
**Proxy** menu; OMR-Bypass is under **Services**.

### Shadowsocks-libev

```
https://<router-ip>/cgi-bin/luci/admin/proxy/shadowsocks-libev
```

![Shadowsocks-libev](images/ss-libev.png)

Three tabs: Local Instances, Remote Servers, Redir Rules.

**Local Instances** — each row is a running proxy process (intercepting
redirector, single-connection forwarder, general-purpose local proxy, or
server component), with a live Running status and Enabled/Disabled toggle.

| Field | Meaning |
|---|---|
| Remote server | Which configured server this instance connects to — both the instance and the server it points to must be enabled to actually work. |
| Local address / port | Where this instance listens, for client-type instances. |
| Tunnel address | Only for the single-connection forwarder: the fixed remote address/port to forward to. |
| Mode of operation | TCP only, UDP only, or both. |
| Enable MPTCP | Lets this instance use Multipath TCP internally. |

**Remote Servers**

| Field | Meaning |
|---|---|
| Import Links | Paste one or more `ss://` share-links from your VPS provider; the server details fill in automatically. |
| Method | The encryption cipher — modern AEAD ciphers (AES-GCM, ChaCha20-Poly1305) or legacy ones (RC4, AES-CFB/CTR, Camellia, Salsa20); "none" exists only for testing. |
| Server / Server port / Password / Key (base64) | The connection details, provided by your VPS. |
| Plugin / Plugin Options | An obfuscation plugin to disguise the proxy traffic. |

**Redir Rules** — controls which traffic is actually funnelled into the
transparent-redirect instance. Logic: a packet's source is checked first
(bypass / forward / check-destination lists), and only if the result is
"check destination" is the destination then checked the same way.

| Field | Meaning |
|---|---|
| Source tab | Lists of source addresses/subnets to always bypass or always forward, plus a default action for anything unmatched. |
| Destination tab | The same bypass/forward lists matched against destinations, with an optional file upload for long lists, and a switch to forward destinations that have recently sent several TCP resets. |


### Shadowsocks-Rust

```
https://<router-ip>/cgi-bin/luci/admin/proxy/shadowsocks-rust
```

![Shadowsocks-Rust](images/ss-rust.png)

A newer, higher-performance alternative to Shadowsocks-libev, with the
same three-tab structure. Differences worth noting:

| Field | Meaning |
|---|---|
| Keep Alive (sec) | An extra Local Instances setting controlling how long idle connections stay open. |
| Method | Deliberately narrower than libev's list: just "none" (testing) and `2022-blake3-aes-256-gcm` — the modern "2022 edition" Shadowsocks cipher. |
| Password | No separate base64-key field here — just a password field that also accepts base64. |

Redir Rules is identical to Shadowsocks-libev's version above.

> **In practice** — choose Rust for its performance.

### XRay and V2Ray

```
https://<router-ip>/cgi-bin/luci/admin/proxy/xray/general
https://<router-ip>/cgi-bin/luci/admin/proxy/v2ray/general
```

![XRay](images/xray.png)

The configuration editors of the two other proxy engines the wizard can
choose as **Default Proxy**. The two pages are built the same way, with
seven tabs. The wizard already fills them in from your server; edit them
only for a setup it doesn't cover.

| Tab | What it's for |
|---|---|
| General | Running status, on/off, log level and files, a memory cap, the location of the geoip/geosite files, an optional raw JSON config file that replaces everything built from these pages, and the statistics API. |
| Inbounds | Listeners that accept connections (tag, address, port, protocol). Only those marked Active reach the running configuration. |
| Outbounds | Where traffic goes out: protocol (VLESS, VMess, Trojan, SOCKS, VLESS REALITY…), TLS settings, chaining through another outbound, and multiplexing. |
| Routing | The domain strategy and an ordered list of rules matching domain, IP, port, network, source, user, inbound tag or sniffed protocol. |
| DNS · Policy | The proxy's own DNS servers and static hosts; per-level timeouts, buffer size and traffic statistics. |
| Reverse | On current XRay, turns on the VLESS reverse bridge to the VPS that carries the port forwards. The bridge/portal lists only apply to old versions. |

### OMR-Bypass

```
https://<router-ip>/cgi-bin/luci/admin/services/omr-bypass
```

![OMR-Bypass](images/omr-bypass.png)

Defines traffic that should skip the router's normal behaviour of
tunnelling everything to the VPS. Two tabs: **Bypass Rules** and **DPI
Flows** (the [nDPId](#ndpid) live flow table, handy to find the name of a
protocol to bypass). Domain-based rules only work if client devices use
the router itself as their DNS server.

**Global settings**

| Field | Meaning |
|---|---|
| Bypassed domains IP refresh | Domain rules work by resolving each domain to an IP, so the router re-checks the IPs once a day (02:00 by default), at another hour, or every hour. A refresh can briefly interrupt connections if an IP actually changed. |
| Protocols database update / URL | How often the database of protocols and services used by the rules is downloaded again, and from where (empty: the OpenMPTCProuter server). A download is only used when it is a valid database. |
| ASN prefixes update | How often the address blocks of the ASNs in your rules are fetched again from RIPE. |
| Reset connections detected late | nDPI sometimes recognises a protocol only after its connection has already gone through the proxy. With this on, such a TCP connection is reset so the client reconnects and the new connection is bypassed; the application sees the connection drop once. |

Below that come eleven independent rule tables, each rule individually
enable-able.

**What "Output interface" does to matched traffic**

| Option | Effect |
|---|---|
| A specific named interface | The actual bypass — matched traffic goes straight out that one connection instead of through the bonded tunnel. |
| No routing change (DSCP marking only) | Traffic still goes through the usual tunnel; only used to tag its priority. |
| None | Blocks matched traffic entirely. |
| VPN on server | Routes matched traffic through a VPN configured on the remote VPS instead of a physical interface. |
| Failback | If the chosen output interface goes down, automatically switches to an alternate. |
| DSCP marking | Independently tags matched packets with a QoS priority. |

**The eleven ways to identify traffic**

| Rule type | Matches by |
|---|---|
| Domains | Destination domain name; depends on the router seeing the DNS lookup. |
| IPs and Networks | Destination IP or subnet directly — no DNS dependency. |
| Ports destination / Ports source | Destination port, or originating source port, and protocol. |
| DSCP | Traffic arriving from the LAN with a DSCP value the device already set (a value set by this router is not matched). |
| MAC-Address | All traffic from one client device, by its hardware address. |
| Source LAN IP address or network | Traffic from a specific local device or subnet. |
| Source interface policies | Everything entering the router on a given local interface, sent directly out of an ordered list of WANs: the first one that is up is used, the next one takes over when it fails (as seen by OMR-Tracker), and the preferred one comes back once it recovers. Destination rules above still win. |
| ASN | Any destination belonging to a given provider's/cloud service's entire network block. |
| Protocols and services | The actual application detected via deep packet inspection (nDPI). |
| Protocol categories | The same DPI detection, but matching a whole category at once. |

> **In practice** — use this for traffic that should skip the tunnel: a
> streaming domain that performs better direct, a smart-home device that
> should never be tunnelled, or a whole category of DPI-detected traffic.

*Deeper technical detail: [OMR-Bypass user guide](../luci-app-omr-bypass/docs/bypass-guide.md).*

---

## Filtering, parental control & reports

Pages for a home or small-office network: block ads and dangerous sites,
set rules for the children's devices, see who uses the connection, and
check the router's own security settings.

### Ad blocking

```
https://<router-ip>/cgi-bin/luci/admin/status/omr-adblock
https://<router-ip>/cgi-bin/luci/admin/services/omr-adblock/settings
```

![Ad blocking dashboard](images/omr-adblock.png)

*Ad blocking is turned off on the reference bench, so its dashboard is
empty.*

Blocks ads, trackers and malware domains for every device that uses the
router as its DNS server. The lists are downloaded, merged and kept
compressed in RAM; the router's DNS server (dnsmasq) loads them when it
starts.

**Status → Ad blocking** is the dashboard: DNS queries and the share
blocked over the last hours, the number of domains in the blocklist,
queries per hour, and the top queried domains, top blocked domains and top
clients. A **Client** selector narrows it all to one device. The
statistics are kept in RAM and start again after a reboot.

**Services → Ad blocking** has three tabs:

![Ad blocking lists](images/omr-adblock-lists.png)

| Tab | What it's for |
|---|---|
| Settings | Enable; **Force the router DNS** (devices that ask another DNS server on port 53 get the router's answer, and DNS over TLS/QUIC on port 853 is refused, so they can't go around the filter); the **update schedule** of the lists (a cron time); query statistics and how long to keep them (up to a week); keeping a copy of the blocklist on flash so it's active at boot before the network is up; and download tuning. A status box shows the state of the last update and the RAM used. |
| Lists | Blocklists and allowlists. Add lists from a built-in catalog (searchable, with a size for each), or your own by URL or local file: hosts files, plain domain lists (with `*.` wildcards), dnsmasq files and the domain rules of Adblock Plus lists are understood. **Security preset** adds malware, phishing and scam lists; **Family preset** adds adult content, gambling, and search engines without SafeSearch. |
| Domains | Domains allowed or blocked by hand, on top of the lists, and a **Check a domain** box that searches the loaded blocklist or the downloaded lists for a domain, with **Allow** and **Block** buttons that take effect at once, without downloading the lists again. Two switches also block the Firefox canary domain (so Firefox doesn't turn on its own DNS over HTTPS) and the iCloud Private Relay domains (which would bypass the blocklist). |

> **In practice** — enable it, apply the Security preset (or the Family
> one), turn on Force the router DNS, and Save & Apply.

### Parental control

```
https://<router-ip>/cgi-bin/luci/admin/services/omr-parental
```

![Parental control](images/omr-parental.png)

Rules that limit when and how the children's devices use the Internet.
Each rule targets devices (by MAC address) and/or whole networks, such as
a Kids network made in [Networks by usage](#networks-by-usage). The
router itself (DNS, DHCP, this web interface) always stays reachable.

**General settings**

| Field | Meaning |
|---|---|
| Enable | Turns parental control on. |
| Activity threshold | Packets a device must send in a minute for that minute to count against its daily limit (default 100). Lower counts an idle phone's background traffic; higher misses light use. |
| Request page | Lets a blocked device open a page on the router that says why it's blocked and ask for more time or for a site. Requests appear at the top of this page; a time request gives access back for that long, and a site request adds the site to the rule's allowed sites. |
| Alerts | Log, and optionally mail, when a daily limit is used up, a request arrives, or a blocked site is visited. |

**Rules**

| Field | Meaning |
|---|---|
| Name / Devices / Networks | Who the rule applies to. |
| Days / Blocked from / Blocked until | A time window when access is cut, on the chosen days (every day when none is chosen). A window that ends before it starts runs past midnight. |
| Daily limit (min) | Minutes of Internet use per day; access is cut once they are used. |
| Blocked applications / categories | Applications (blocked by the addresses their domains resolve to) and categories of sites: adult content, gambling, dating, social networks, chat, games, streaming, shopping, AI, violence, drugs, piracy, scams, malware, and VPNs/proxies/encrypted DNS (ways around the filter). |
| Blocked sites / Allowed sites | Domains always blocked, or never blocked; a domain covers its subdomains. |
| SafeSearch | Forces the safe results of Google, YouTube (restricted mode), Bing, DuckDuckGo, Brave and Yandex. |
| Log the sites visited | Records the domains these devices ask for, for the rule's report. |

The rules table also shows **Today** (minutes used), a **Reward** button
(more minutes for today), **Pause** (cut access now, for a while or until
resumed), and a **Report** with Internet time per day, blocked sites, and
sites visited over the last 7 days.

Site and category blocking works through the router's DNS: the devices
must use it (turn on *Force the router DNS* in Ad blocking), and a browser
with its own DNS over HTTPS escapes it unless the "VPNs, proxies and
encrypted DNS" category is blocked too.

> **In practice** — create one rule per child with their devices, a
> bedtime window and a daily limit, then turn on the request page so they
> can ask instead of guessing why the Internet stopped.

### Traffic reports

```
https://<router-ip>/cgi-bin/luci/admin/status/omr-reports/live
```

![Traffic reports, live](images/omr-reports.png)

Who and what uses the connection: traffic per LAN device, per application
and per website, as detected by [nDPId](#ndpid) on the LAN interfaces it
monitors. Devices are known by their MAC address; a click on the pencil
next to one gives it a name, stored as its DHCP static lease name so every
page shows it. Traffic handled by flow offloading (Network → Firewall) is
not seen.

| Tab | Shows |
|---|---|
| Live | Download and upload of the whole LAN over the last 10 minutes, and each device's current rate and share of the download, updated every 5 seconds. |
| History | The last 24 hours minute by minute, or 7 or 30 days hour by hour, in either direction. Click the chart to see which devices used that hour. Once the WAN speeds are set in the wizard, the moments the line was saturated are marked. |
| Reports | Settings (enable, storage directory, save interval, how many months to keep, and an optional daily, weekly or monthly summary by mail) and the reports themselves: traffic per period, per device, per application and per website. Websites are kept for 31 days; older days keep only their monthly totals. |

![Traffic reports, history](images/omr-reports-history.png)

> **In practice** — enable it in the Reports tab, store it on a USB disk
> if the router's flash is small, and use History to find out who was
> downloading when the line felt slow.

### Security scan

```
https://<router-ip>/cgi-bin/luci/admin/status/omr-security-scan
```

![Security scan](images/omr-security-scan.png)

Press **Scan** to check the router's settings for common weaknesses. The
scan only reads the configuration and changes nothing. Each check is
marked Risk, Warning or OK, with what to do and a link to the right
settings page.

The checks: the root password; SSH reachable from the Internet; SSH
letting root in without a password; the web interface reachable from the
Internet; HTTPS for the web interface; the WAN firewall zones; Wi-Fi
encryption and WPS; UPnP secure mode; DNS rebinding protection; ports
forwarded from the Internet (and DMZ); the certificate pin of each server
API; and the age of the firmware.

*The reference bench has no root password, which is why the scan above
reports two risks.*

---

## Monitoring & alerts

The tools that watch whether your connections and services are actually
healthy, keep a history of what happened, and let you dig into raw traffic
when something needs troubleshooting.

### OMR-Tracker Manager

```
https://<router-ip>/cgi-bin/luci/admin/services/omr-tracker/interface
```

![OMR-Tracker Manager](images/omr-tracker.png)

The system that constantly checks whether each connection is *actually*
working — not just switched on — so the router can stop using a
connection the moment it goes bad, and bring it back the moment it
recovers. A single bad result doesn't declare a connection dead: several
failures *in a row* are required before it's marked down, and several
successes in a row before it's trusted again, so a borderline connection
doesn't flap on and off.

**Interface page** (one row per monitored connection)

| Field | Meaning |
|---|---|
| Tracking method | Gateway-only check, standard ping, web-request "ping" (httping), a DNS lookup test, or (for VPN interfaces) checking the tunnel's own health. |
| Server test | Before declaring this connection down, also confirms the central server is unreachable from every other connection too. |
| Check link quality | Goes beyond up/down: watches latency and packet loss so a technically-connected but poor link can be flagged degraded. |
| Failure / Recovery latency & packet loss | Thresholds for marking a link failing, and separately (stricter) thresholds it must beat to be marked healthy again. |
| Interface down / Interface up | How many failed, or successful, checks in a row are needed before the status actually flips. |
| Restart if down | Automatically restarts the connection once marked down. |
| Mail alert | Emails you whenever this connection's status changes. |

**Proxy & Server pages** — the same monitoring concept applied to the
router's built-in proxy service and to the central VPS server, with
automatic fallback to a backup server if configured.

> **In practice** — enable monitoring on each WAN so the router
> automatically detours around a connection the instant it drops, with
> email alerts if wanted.

*Deeper technical detail: [OMR-Tracker Manager user guide](../luci-app-omr-tracker/docs/tracker-guide.md).*

### Interface Events

```
https://<router-ip>/cgi-bin/luci/admin/services/omr-tracker/events
```

![Interface Events](images/omr-tracker-events.png)

A history log and viewer for everything OMR-Tracker Manager detects —
every time a connection went up or down, and why.

| Field | Meaning |
|---|---|
| Summary panel | Total events kept, log size, oldest/newest event, the current retention rule, and a per-connection down-count breakdown. |
| Filter bar | Narrow by connection, up/down, or a specific reason. |
| Main table | Every recorded event with time, connection, device, up/down, reason, a detail message, and the latency/loss measured at that moment. |
| Clear history | Wipes the entire log after a confirmation dialog. |
| Maximum age / Maximum log size | Automatic cleanup rules (defaults: 2 days, or 10 MB, whichever comes first) — set on the companion **Event History Settings** page. |

> **In practice** — after noticing a connection has been unreliable,
> filter this log down to it and scroll through its recent history.

*Deeper technical detail: [Interface Events user guide](../luci-app-omr-events/docs/events-guide.md).*

### WAN Metrics

```
https://<router-ip>/cgi-bin/luci/admin/services/omr-tracker/metrics
```

![WAN Metrics](images/omr-tracker-metrics.png)

A live performance dashboard, refreshing every 5 seconds, grouped into
sections per connection:

| Section | Shows |
|---|---|
| Connectivity | Name, device, up/down status with detail, IPv4/IPv6 addresses, gateways. |
| Quality | Current/best/worst latency, jitter, loss percentage, and an overall Congestion score (0–100, colour-coded None → Severe). |
| Bandwidth | Current download/upload speed and totals since last startup. |
| Signal | Wi-Fi (SSID, AP, channel, signal, rate) or cellular (operator, state, signal quality). |
| Traffic Control | Shaping method, sent/dropped packets, queued data. |
| BBR | Estimated max speed, pacing rate, delivery rate, congestion window, minimum RTT, retransmission count. |

Underneath each card, three small live trend graphs track Congestion,
Latency and Loss. A **Forecast panel** shows a trend arrow and a
~5-minute-ahead prediction; a **Decision panel** shows the weight/share and
score currently driving which connection is favoured.

**Metrics Settings** page:

| Field | Meaning |
|---|---|
| Send metrics to VPS / Send interval | Uploads this router's statistics to the central server — needed for the Decision/Forecast panels. |
| Enable weight sync / model-assigned weights | Lets traffic split adjust automatically based on measured quality. |
| Enable prediction / Prediction horizon | Has the server forecast how quality will change, from 1 second up to a full day ahead. |
| Use custom metrics server | Send statistics to your own server instead of the standard one. |

> **In practice** — open this whenever you want to see, in real time,
> which connection is currently best or struggling.

*Deeper technical detail: [WAN Metrics user guide](../luci-app-omr-metrics/docs/metrics-guide.md) and its companion [Metrics Settings guide](../luci-app-omr-metrics/docs/settings-guide.md).*

### iPerf

```
https://<router-ip>/cgi-bin/luci/admin/services/iperf
```

![iPerf](images/iperf.png)

Runs network speed/throughput tests between the router and public test
servers, similar to a speed test. Marked as a beta feature.

| Field | Meaning |
|---|---|
| Mode of operation / Internet protocol | TCP or UDP; IPv4 or IPv6. |
| Target bitrate | 0 = unlimited; UDP tests generally need a limit for meaningful results. |
| Parallel streams / Time to transmit | How many simultaneous test connections, and how long each run lasts. |
| Server | A dropdown of public test servers grouped by region. |
| Test (button) | Runs an upload test followed immediately by a download test. |

> **In practice** — choose a nearby server, leave the rest at defaults,
> and click Test for a quick real-world reading.

### nDPId

```
https://<router-ip>/cgi-bin/luci/admin/services/ndpid
```

![nDPId](images/ndpid.png)

*On the reference bench nDPId runs but its flow tracker is stopped, so the
table above is empty.*

Deep packet inspection: identifies which application or protocol is
generating traffic, feeding both this page and OMR-Bypass's protocol-based
rules.

| Page | What it shows |
|---|---|
| Active Flows | A live table of current connections: detected Application, underlying Protocol, Category, transport, source/destination, packet count, detection state. Read-only, with a filter box. |
| Protocols | A searchable reference list of every protocol/application the engine can recognise, filterable by category and Protocol vs Application, showing Cleartext vs Encrypted. |
| Settings | Enable nDPId, which interfaces to inspect, and (in an advanced section) deep tuning: per-thread limits, detection-engine internals, certificate/STUN tuning, the internal result-distribution service, Netifyd-compatibility output, and automatic ipset grouping of detected traffic. |

> **In practice** — enable with default settings and pick the interfaces
> to monitor, then check Active Flows to see what's using the network
> right now.

*Deeper technical detail: [nDPId user guide](../luci-app-ndpid/docs/ndpid-guide.md).*

---

## System

Administrative pages: network security, redundancy, background tuning,
alerts, power, DNS, and firmware.

### Firewall

```
https://<router-ip>/cgi-bin/luci/admin/network/firewall
```

![Firewall](images/firewall.png)

Functionally identical to stock OpenWrt's firewall pages. The one
project-specific behaviour: rules and IP sets the system creates
automatically for its own multipath/DSCP handling are hidden from these
lists, so you only see and manage your own entries.

| Page | What it's for |
|---|---|
| General Settings | Default policies, SYN-flood protection, flow offloading, and firewall Zones. |
| Port Forwards | Expose a LAN device/service to the internet. |
| Traffic Rules | Allow or block specific traffic between zones/hosts/ports. |
| NAT Rules | Control the source address used for outbound/forwarded traffic. |
| IP Sets | Reusable address lists for use in rules. |
| Custom Rules | Raw iptables commands, run after every firewall restart. |

### High availability (VRRP)

```
https://<router-ip>/cgi-bin/luci/admin/services/keepalived/ha
```

![High availability](images/keepalived-ha.png)

Runs two (or more) OpenMPTCProuter boxes on the same LAN as a redundant
pair. The clients use one shared **virtual IP** as their gateway and DNS,
and that address always sits on whichever router is currently healthy — if
one router dies, loses its aggregation tunnel, or loses its proxy, another
one picks the address up in about three seconds.

You fill this page in once, on one router: the LAN IP of every router in
preferred-master order, the virtual IP, and the LuCI password of the other
routers. **Save & Deploy HA** then generates the whole setup — VRRP
instance, health tracking, configuration sync, DHCP options — on every
router in the list, over their web interface. The credentials are used
once and never stored. The app must be installed on every router.

| Field | Meaning |
|---|---|
| Enable HA | Unticking it and deploying again removes everything this page generated. Do that on each router: unlike the other settings, the disable is not pushed to the peers. |
| Virtual IP | The shared address the clients use as gateway and DNS. Must be a free address, not one of the routers'. |
| Router IPs | The LAN IP of every router, in order of preference — the first entry is the preferred master and the source of the config sync. |
| LAN interface | Which interface carries the shared address. `lan` is resolved to the right device on each router, which is what you want for a mixed pair. |
| Virtual router ID | VRRP group number; the same on all routers, unique on the LAN. |
| Advertisement interval (s) | Failover takes roughly three times this value. |
| Track VPN / proxy / WAN health | Hand the virtual IP to a healthy backup when this router's tunnel, proxy, or a WAN link fails, even though the router itself is still running. All on by default. |
| Advertise VIP via DHCP | Hands the virtual IP to clients as their gateway and DNS. |

The **Status** table at the top shows which role this router holds, its
live VRRP state (`MASTER` holds the virtual IP), and the result of the
last configuration sync with each peer. **Test peer connections** checks
the other routers without changing anything. **Generate sync key** creates
the SSH key the configuration sync uses, if it is missing (deploying
normally creates and exchanges it by itself).

Each router keeps its own WAN and VPS configuration — those are never
synchronized, and each router needs its own VPS user. Established
connections do not survive a failover; new ones work immediately.

### bpftune

```
https://<router-ip>/cgi-bin/luci/admin/services/bpftune
```

![bpftune](images/bpftune.png)

A background service that automatically tunes low-level Linux networking
settings (TCP buffer sizes, congestion control) for better performance.

| Field | Meaning |
|---|---|
| Enable / Daemon mode | Turns the auto-tuning service on and runs it continuously in the background (recommended, on by default). |
| Rollback on stop | Undoes any tuning changes if the service is stopped. |
| Learning rate | How aggressively/frequently it adjusts settings, from very slow to fast. |
| Disabled tuners / Allowed tuners | Turn specific tuning modules off, or restrict to only an explicit allow-list. |

<details>
<summary>Respawn settings</summary>

Threshold, timeout and max retries controlling how the service recovers if
it crashes.
</details>


### E-Mail

```
https://<router-ip>/cgi-bin/luci/admin/services/mail
```

![E-Mail](images/mail.png)

Configures the router to send email alerts through an outgoing mail
server, used by other services on the router that need to notify you.

| Field | Meaning |
|---|---|
| Server / Port | Your outgoing mail server and its port (default 25). |
| TLS / STARTTLS | Whichever secure-connection method your mail provider requires. |
| Username / Password | Your mail account credentials. |
| From / To | The sending address, and the address alerts should be sent to. |

> **In practice** — fill in your provider's server details and a sending
> account, so the router can email you alerts going forward.

### Shutdown

```
https://<router-ip>/cgi-bin/luci/admin/system/shutdown
```

![Shutdown](images/shutdown.png)

One purpose: powers off the router. A warning appears if there are unsaved
changes elsewhere, since they'll be lost. **Perform shutdown** is the only
control on the page — there's no reboot button here.

### SmartDNS

```
https://<router-ip>/cgi-bin/luci/admin/services/smartdns
```

![SmartDNS](images/smartdns.png)

A local, high-performance DNS resolver that speeds up lookups, picks the
fastest-responding server, and helps avoid DNS tampering. A status line
shows RUNNING or NOT RUNNING at all times.

| Field | Meaning |
|---|---|
| Enable / Local Port | Turns SmartDNS on; setting the port to 53 makes it the router's main DNS resolver. |
| Automatically Set Dnsmasq | Keeps the router's main DNS service pointed at SmartDNS automatically whenever the port changes. |
| Speed Check Mode / Response Mode | How SmartDNS measures which candidate server responds fastest, and whether it returns the first, fastest, or fastest-overall reply. |
| Domain prefetch / Serve expired | Proactively refreshes popular domains before they expire; answers instantly from a possibly-stale cache while refreshing in the background. |
| Cache Size / Cache Persist | How many results are kept in memory, and whether the cache survives a reboot. |

<details>
<summary>Second server, DNS64, upstream servers, domain rules &amp; proxying</summary>

An optional secondary DNS listener with its own independent settings; a
DNS64 prefix for helping IPv6-only devices reach IPv4-only destinations; a
managed list of Upstream Servers (each with type, TLS verification, and
grouping); Domain Rules for forwarding or blocking specific domains,
mapping domains directly to fixed addresses, or filtering results against
an IP blacklist; routing SmartDNS's own upstream queries through a
SOCKS5/HTTP proxy; and a Custom Settings tab for raw advanced
configuration.
</details>

> **In practice** — enable it, optionally adjust a couple of upstream
> servers, and click Restart — the many advanced tabs are only for
> specific filtering, privacy, or performance setups.

### Sysupgrade

```
https://<router-ip>/cgi-bin/luci/admin/system/sysupgrade
```

![Sysupgrade](images/sysupgrade.png)

Search for, download, and install a new firmware version — or update
packages — directly from the web interface, with configuration
backup/restore built into the process.

| Field | Meaning |
|---|---|
| Search for upgrades | Checks the update server for a version newer than what's installed. |
| Edit installed packages | Available once an upgrade is found, in advanced mode: add or remove specific packages before the image is built. |
| Keep settings | Preserves your current configuration across the upgrade (default on); unchecked resets to factory defaults. |
| Request firmware / Flash firmware | Asks the server to build a matching image, then downloads and flashes it — don't unpower the device during this step. |

> **In practice** — click Search for upgrades; if one's available, Request
> firmware, decide whether to keep settings, then Flash firmware and wait
> for the page to confirm success.

---

## Appearance

Switched with **Design** under **System → System → Language and Style**.
Purely cosmetic — changing themes never affects network settings or
router behaviour.

### Themes

```
https://<router-ip>/cgi-bin/luci/admin/system/system
```

![Themes](images/themes.png)

| Theme | Style |
|---|---|
| OMR (default) | The project's current theme, used for every screenshot in this manual: menu in a left sidebar, a breadcrumb at the top, and a moon icon that switches between light and dark mode (following the device's own setting until you choose). **OMR Dark** and **OMR Light** pin one mode. Selected automatically on first boot, unless you had already picked another theme. |
| OpenMPTCProuter | The previous default, based on the classic LuCI Bootstrap look, with the OMR logo and update status in its top menu bar. |
| OpenWrt2020 | Upstream OpenWrt's own current default — a clean, modern blue/white look. |
| Bootstrap, Material | Upstream OpenWrt themes, each with Dark and Light variants. |
| Argon | A polished community theme with light/dark mode (automatic or manual) and a customisable login-screen background, including video wallpapers. |
| Design | Optimised for mobile, with a bottom navigation bar and an app-like feel for adding the router's UI to a phone's home screen. |
| Alpha (beta) | A Bootstrap/Material-inspired theme still in beta, with extra options — background blur, overlay colour, and up to three custom quick-nav shortcut links. |

> **In practice** — pick whichever look you prefer. OMR is the recommended
> default, OpenWrt2020 matches stock OpenWrt, and the rest are community
> themes offering a mobile-first layout or extra customisation.

---

## A note on completeness

This manual sticks to plain language and covers the pages of the
`openmptcprouter-feeds` packages installed on the reference bench (as of
December 2026, firmware v0.66 on kernel 7.3). It leaves out pages that
are standard OpenWrt or that need hardware the bench lacks, and keeps
field descriptions short rather than exhaustive.

Most of the apps above also carry their own, more technical guide in
their package's own `docs/` folder — written against the actual source
and, in most cases, verified live against a real running router rather
than just the code. Those go deeper than this manual does on purpose:
exact backend `ubus`/rpcd calls, byte-level protocol/config quirks,
conditions under which a section silently hides itself, and specific
gotchas confirmed by live testing. Reach for one of these when this
manual's summary isn't enough:

| Page (in this manual) | User guide |
|---|---|
| [Settings Wizard](#settings-wizard) | [luci-app-openmptcprouter/docs/wizard-guide.md](../luci-app-openmptcprouter/docs/wizard-guide.md) |
| [Status overview](#status-overview) | [luci-app-openmptcprouter/docs/status-guide.md](../luci-app-openmptcprouter/docs/status-guide.md) |
| [MPTCP](#mptcp) | [luci-app-mptcp/docs/mptcp-guide.md](../luci-app-mptcp/docs/mptcp-guide.md) |
| [DSCP](#dscp) | [luci-app-omr-dscp/docs/dscp-guide.md](../luci-app-omr-dscp/docs/dscp-guide.md) |
| [SQM QoS](#sqm-qos) | [luci-app-sqm-autorate/docs/sqm-guide.md](../luci-app-sqm-autorate/docs/sqm-guide.md) |
| [Quota](#quota) | [luci-app-omr-quota/docs/quota-guide.md](../luci-app-omr-quota/docs/quota-guide.md) |
| [MQVPN](#mqvpn) | [luci-app-mqvpn/docs/mqvpn-guide.md](../luci-app-mqvpn/docs/mqvpn-guide.md) |
| [OMR-Bypass](#omr-bypass) | [luci-app-omr-bypass/docs/bypass-guide.md](../luci-app-omr-bypass/docs/bypass-guide.md) |
| [OMR-Tracker Manager](#omr-tracker-manager) | [luci-app-omr-tracker/docs/tracker-guide.md](../luci-app-omr-tracker/docs/tracker-guide.md) |
| [Interface Events](#interface-events) | [luci-app-omr-events/docs/events-guide.md](../luci-app-omr-events/docs/events-guide.md) |
| [WAN Metrics](#wan-metrics) | [luci-app-omr-metrics/docs/metrics-guide.md](../luci-app-omr-metrics/docs/metrics-guide.md) + [settings-guide.md](../luci-app-omr-metrics/docs/settings-guide.md) |
| [nDPId](#ndpid) | [luci-app-ndpid/docs/ndpid-guide.md](../luci-app-ndpid/docs/ndpid-guide.md) |
| [High availability (VRRP)](#high-availability-vrrp) | [luci-app-keepalived-ha/docs/ha-guide.md](../luci-app-keepalived-ha/docs/ha-guide.md) |

The pages added in this edition (Client speed limits, Networks by usage,
XRay and V2Ray, Ad blocking, Parental control, Traffic reports, Security
scan) have no separate guide yet: this manual is their documentation.

Three more user guides exist for pages this manual doesn't have a
dedicated section for yet:

- **Advanced Settings** (`admin/system/openmptcprouter/settings`) — TCP/kernel tuning, feature toggles, obfuscation, hardware offload, per-server port redirection: [luci-app-openmptcprouter/docs/settings-guide.md](../luci-app-openmptcprouter/docs/settings-guide.md)
- **Backup on server** (`admin/system/openmptcprouter/backup`) — full router-config backup/restore against your VPS: [luci-app-openmptcprouter/docs/backup-guide.md](../luci-app-openmptcprouter/docs/backup-guide.md)
- **Show all settings** (`admin/system/openmptcprouter/debug`) — a raw, read-only dump of the entire UCI configuration, for troubleshooting: [luci-app-openmptcprouter/docs/debug-guide.md](../luci-app-openmptcprouter/docs/debug-guide.md)



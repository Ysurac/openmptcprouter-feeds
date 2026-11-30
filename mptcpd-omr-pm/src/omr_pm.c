// SPDX-License-Identifier: GPL-2.0-only
/*
 * omr_pm: mptcpd path manager for OpenMPTCProuter
 *
 * Copyright (C) 2026 Ycarus (Yannick Chabanois) <ycarus@zugaina.org> for OpenMPTCProuter project
 *
 * With net.mptcp.pm_type=1 the kernel creates no additional subflow: this
 * plugin does, for the connections the router opens (proxies, VPNs), from
 * every address of the in-kernel endpoint table. That table stays the
 * source of truth because the multipath script keeps it in sync with the
 * WANs in both path manager modes: the endpoint ids the VPS pins traffic
 * on, the subflow/fullmesh/backup flags and the removal of the endpoint of
 * a WAN omr-tracker sees down.
 *
 * Unlike the in-kernel path manager, it does not join a connection at
 * once. Through the proxy each LAN connection is its own MPTCP connection
 * to the VPS, and most are web requests that end before their joins are
 * up: a handshake per WAN, NAT and conntrack entries and LTE data for
 * nothing. A connection gets its joins once it moved OMR_MPTCPD_JOIN_KB,
 * lasted OMR_MPTCPD_JOIN_DELAY seconds, or at once when the WAN of its
 * initial subflow left, is backup or congested.
 *
 * The congestion score omr-metrics computes for each WAN
 * (/tmp/metrics/<interface>.json) moves the WAN's subflows to backup
 * priority (MP_PRIO) and, if configured, closes them, so the scheduler
 * stops sending on a congested link without waiting for its subflow to go
 * stale. An endpoint flag change would do the first with the in-kernel
 * path manager, but the kernel skips the connections of the userspace one.
 */

#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <stddef.h>
#include <unistd.h>

#include <arpa/inet.h>
#include <net/if.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>

#include <linux/inet_diag.h>
#include <linux/mptcp.h>
#include <linux/netlink.h>
#include <linux/sock_diag.h>

#include <ell/ell.h>
#include <json-c/json.h>

#include <mptcpd/addr_info.h>
#include <mptcpd/path_manager.h>
#include <mptcpd/plugin.h>
#include <mptcpd/types.h>

#define PLUGIN_NAME "omr_pm"

#define SCORE_UNKNOWN	-1

/*
 * A subflow connect is non-blocking and its failure is not always reported
 * by an event: give up on it after the default SYN retries (127s), not
 * sooner, or a second connect would race the first one to the same pair.
 */
#define PENDING_TIMEOUT	130

// Endpoints missing from this many dumps in a row are gone, not replaced
#define MISSING_DUMPS	2

/*
 * SUB_ESTABLISHED comes before the peer acked the third ACK of the join:
 * until then the kernel answers MP_PRIO with "subflow not found", and the
 * subflow kept its priority
 */
#define PRIO_DELAY	2

/*
 * A connection missing from a complete sock_diag dump is gone, its CLOSED
 * event lost (netlink overflow): unless it is younger than the dump
 */
#define REAP_AGE	5

enum ep_state {
	EP_ACTIVE,
	EP_BACKUP,
	EP_DROPPED,
};

static char const *const state_names[] = { "active", "backup", "dropped" };

struct omr_ep {
	mptcpd_aid_t id;
	struct sockaddr_storage addr;
	mptcpd_flags_t flags;
	char dev[IF_NAMESIZE];
	int score;
	enum ep_state cstate;	// from the score, with hysteresis and hold
	enum ep_state state;	// cstate after the keep-one-active guard
	uint64_t changed;
	unsigned int gen;	// bumped on every state change
	unsigned int missing;
	bool seen;
	bool moved;	// cstate changed in this refresh, from prev
	enum ep_state prev;
	bool metered;	// its interface is in OMR_MPTCPD_METERED
};

enum sf_state {
	SF_PENDING,	// create sent, no event yet
	SF_UP,
	SF_WAIT,	// closed or failed, retried after "when"
};

struct omr_sf {
	struct sockaddr_storage laddr;
	struct sockaddr_storage raddr;
	enum sf_state state;
	bool initial;
	bool backup;
	bool removing;
	unsigned int ep_gen;
	unsigned int fails;
	uint64_t when;	// up since, or the next try
};

struct omr_raddr {
	mptcpd_aid_t id;
	struct sockaddr_storage addr;
	bool no_join;	// initial address of a peer that sent deny_join_id0
};

struct omr_conn {
	mptcpd_token_t token;
	struct l_queue *raddrs;
	struct l_queue *sfs;
	struct sockaddr_storage laddr;	// of the initial subflow
	mptcpd_aid_t ep_id;	// its endpoint, 0 if none
	uint64_t since;
	uint64_t bytes;		// acked and received, from the last diag
	bool joined;		// gets its additional subflows
	bool big;		// moved metered_kb: metered WANs join as any
	unsigned int diag_gen;	// last dump that listed it
};

struct omr_metric {
	char file[NAME_MAX + 1];
	time_t mtime;
	ino_t ino;	// rewritten by a rename: mtime alone has 1s steps
	char dev[IF_NAMESIZE];
	char ip[INET6_ADDRSTRLEN];
	int score;
	bool online;
	bool metered;
	bool seen;
};

static struct {
	unsigned int interval;
	unsigned int backup;
	unsigned int drop;
	unsigned int hysteresis;
	unsigned int hold;
	unsigned int max_age;
	unsigned int retry;
	unsigned int max_fails;
	unsigned int join_kb;
	unsigned int join_delay;
	unsigned int metered_kb;
	char const *metered;	// interface names, space separated
	char const *metrics_dir;
} cfg;

static struct mptcpd_pm *g_pm;
static struct l_queue *g_eps;
static struct l_queue *g_metrics;
static struct l_hashmap *g_conns;
static struct l_timeout *g_tick;
static struct l_timeout *g_join_tick;
static unsigned int g_subflow_limit = 8;
static bool g_dumping;
static int g_diag_fd = -1;
static uint32_t g_diag_seq;
static unsigned int g_diag_gen;
static uint64_t g_diag_last;
static bool g_diag_failed;	// no byte counts: joins at once
static bool g_metered;		// an endpoint is metered: sizes read after joins

// ----------------------------------------------------------------
//                          Helpers
// ----------------------------------------------------------------

static uint64_t now_s(void)
{
	struct timespec ts;

	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (uint64_t) ts.tv_sec;
}

/*
 * A v4 subflow of an AF_INET6 MPTCP socket is reported with a v4-mapped
 * address: keep everything as AF_INET so it compares with the endpoints.
 */
static void sa_store(struct sockaddr_storage *dst, struct sockaddr const *sa)
{
	memset(dst, 0, sizeof(*dst));
	if (sa == NULL)
		return;

	if (sa->sa_family == AF_INET) {
		memcpy(dst, sa, sizeof(struct sockaddr_in));
	} else if (sa->sa_family == AF_INET6) {
		struct sockaddr_in6 const *const s6 = (void const *) sa;

		if (IN6_IS_ADDR_V4MAPPED(&s6->sin6_addr)) {
			struct sockaddr_in *const s4 = (void *) dst;

			s4->sin_family = AF_INET;
			s4->sin_port = s6->sin6_port;
			memcpy(&s4->sin_addr, &s6->sin6_addr.s6_addr[12], 4);
		} else {
			memcpy(dst, sa, sizeof(struct sockaddr_in6));
		}
	}
}

static in_port_t sa_port(struct sockaddr_storage const *ss)
{
	if (ss->ss_family == AF_INET)
		return ((struct sockaddr_in const *) ss)->sin_port;
	if (ss->ss_family == AF_INET6)
		return ((struct sockaddr_in6 const *) ss)->sin6_port;
	return 0;
}

static void sa_set_port(struct sockaddr_storage *ss, in_port_t port)
{
	if (ss->ss_family == AF_INET)
		((struct sockaddr_in *) ss)->sin_port = port;
	else if (ss->ss_family == AF_INET6)
		((struct sockaddr_in6 *) ss)->sin6_port = port;
}

static bool sa_equal(struct sockaddr_storage const *a,
		     struct sockaddr_storage const *b,
		     bool port)
{
	if (a->ss_family != b->ss_family)
		return false;

	if (port && sa_port(a) != sa_port(b))
		return false;

	if (a->ss_family == AF_INET)
		return ((struct sockaddr_in const *) a)->sin_addr.s_addr ==
			((struct sockaddr_in const *) b)->sin_addr.s_addr;

	if (a->ss_family == AF_INET6)
		return memcmp(&((struct sockaddr_in6 const *) a)->sin6_addr,
			      &((struct sockaddr_in6 const *) b)->sin6_addr,
			      sizeof(struct in6_addr)) == 0;

	return false;
}

static char const *sa_ntop(struct sockaddr_storage const *ss,
			   char *buf, socklen_t len)
{
	void const *src = NULL;

	if (ss->ss_family == AF_INET)
		src = &((struct sockaddr_in const *) ss)->sin_addr;
	else if (ss->ss_family == AF_INET6)
		src = &((struct sockaddr_in6 const *) ss)->sin6_addr;

	if (src == NULL || inet_ntop(ss->ss_family, src, buf, len) == NULL)
		snprintf(buf, len, "?");

	return buf;
}

static unsigned int env_uint(char const *name, unsigned int def,
			     unsigned int min, unsigned int max)
{
	char const *const v = getenv(name);
	char *end;
	unsigned long n;

	if (v == NULL || *v == '\0')
		return def;

	errno = 0;
	n = strtoul(v, &end, 10);
	if (errno != 0 || *end != '\0' || n < min || n > max) {
		l_warn("%s: ignoring %s=%s (%u..%u)", PLUGIN_NAME, name, v,
		       min, max);
		return def;
	}

	return (unsigned int) n;
}

// ----------------------------------------------------------------
//                       Congestion scores
// ----------------------------------------------------------------

static bool word_listed(char const *list, char const *word)
{
	size_t const len = strlen(word);

	for (char const *p = list; p != NULL && *p != '\0'; ) {
		size_t const n = strcspn(p, " ");

		if (n == len && n != 0 && strncmp(p, word, n) == 0)
			return true;
		p += n;
		p += strspn(p, " ");
	}

	return false;
}

static bool metric_match_file(void const *a, void const *b)
{
	return strcmp(((struct omr_metric const *) a)->file, b) == 0;
}

static bool metric_unseen(void *data, void *user_data)
{
	struct omr_metric *const m = data;

	(void) user_data;

	if (m->seen)
		return false;

	l_free(m);
	return true;
}

static void metric_parse(struct omr_metric *m, char const *path)
{
	json_object *root, *o, *c;

	m->dev[0] = '\0';
	m->ip[0] = '\0';
	m->score = SCORE_UNKNOWN;
	m->online = false;
	m->metered = false;

	root = json_object_from_file(path);
	if (root == NULL)
		return;

	if (json_object_object_get_ex(root, "interface", &o)
	    && json_object_is_type(o, json_type_string))
		m->metered = word_listed(cfg.metered,
					 json_object_get_string(o));

	if (json_object_object_get_ex(root, "device", &o)
	    && json_object_is_type(o, json_type_string))
		snprintf(m->dev, sizeof(m->dev), "%s",
			 json_object_get_string(o));

	if (json_object_object_get_ex(root, "device_ip", &o)
	    && json_object_is_type(o, json_type_string))
		snprintf(m->ip, sizeof(m->ip), "%s",
			 json_object_get_string(o));

	// omr-metrics writes "online" for the tracker's OK, anything else
	// is a WAN the tracker handles (and takes the endpoint out of)
	if (json_object_object_get_ex(root, "status", &o)
	    && json_object_is_type(o, json_type_string))
		m->online = strcmp(json_object_get_string(o), "online") == 0;

	if (json_object_object_get_ex(root, "congestion", &c)
	    && json_object_object_get_ex(c, "score", &o)
	    && json_object_is_type(o, json_type_int)) {
		int const s = json_object_get_int(o);

		m->score = s < 0 ? 0 : s > 100 ? 100 : s;
	}

	json_object_put(root);
}

/*
 * Each file is parsed again only when its mtime moved: post-tracking
 * rewrites it once per tracker cycle, far less often than every tick.
 */
static void metrics_read(void)
{
	DIR *const dir = opendir(cfg.metrics_dir);
	struct dirent *d;

	if (dir == NULL) {
		l_queue_clear(g_metrics, l_free);
		return;
	}

	for (struct l_queue_entry const *e = l_queue_get_entries(g_metrics);
	     e; e = e->next)
		((struct omr_metric *) e->data)->seen = false;

	while ((d = readdir(dir)) != NULL) {
		size_t const len = strlen(d->d_name);
		char path[PATH_MAX];
		struct omr_metric *m;
		struct stat st;

		// dotfiles are omr-metrics' own temporary and state files
		if (d->d_name[0] == '.' || len < 6 || len > NAME_MAX
		    || strcmp(d->d_name + len - 5, ".json") != 0)
			continue;

		if (snprintf(path, sizeof(path), "%s/%s", cfg.metrics_dir,
			     d->d_name) >= (int) sizeof(path)
		    || stat(path, &st) != 0 || !S_ISREG(st.st_mode))
			continue;

		m = l_queue_find(g_metrics, metric_match_file, d->d_name);
		if (m == NULL) {
			m = l_new(struct omr_metric, 1);
			snprintf(m->file, sizeof(m->file), "%s", d->d_name);
			l_queue_push_tail(g_metrics, m);
		}

		if (m->mtime != st.st_mtime || m->ino != st.st_ino) {
			m->mtime = st.st_mtime;
			m->ino = st.st_ino;
			metric_parse(m, path);
		}

		m->seen = true;
	}

	closedir(dir);
	l_queue_foreach_remove(g_metrics, metric_unseen, NULL);
}

/*
 * A WAN without a recent sample from an online tracker has no score: its
 * subflows then follow the endpoint flags alone, as with the in-kernel
 * path manager.
 */
static bool metric_is_ep(struct omr_metric const *m,
			 struct omr_ep const *ep, char const *ip)
{
	return ep->dev[0] != '\0' ? strcmp(m->dev, ep->dev) == 0
		: strcmp(m->ip, ip) == 0;
}

static int ep_score(struct omr_ep const *ep)
{
	time_t const now = time(NULL);
	char ip[INET6_ADDRSTRLEN];

	sa_ntop(&ep->addr, ip, sizeof(ip));

	for (struct l_queue_entry const *e = l_queue_get_entries(g_metrics);
	     e; e = e->next) {
		struct omr_metric const *const m = e->data;

		if (!metric_is_ep(m, ep, ip))
			continue;

		// A stale file of a renamed WAN may come before the live one
		if (!m->online || m->score < 0
		    || now - m->mtime > (time_t) cfg.max_age)
			continue;

		return m->score;
	}

	return SCORE_UNKNOWN;
}

// Whatever the file's age: being metered is a property of the WAN, and the
// metrics files are the only place naming the interface of a device
static bool ep_metered(struct omr_ep const *ep)
{
	char ip[INET6_ADDRSTRLEN];

	if (cfg.metered == NULL)
		return false;

	sa_ntop(&ep->addr, ip, sizeof(ip));

	for (struct l_queue_entry const *e = l_queue_get_entries(g_metrics);
	     e; e = e->next) {
		struct omr_metric const *const m = e->data;

		if (m->metered && metric_is_ep(m, ep, ip))
			return true;
	}

	return false;
}

// ----------------------------------------------------------------
//                          Endpoints
// ----------------------------------------------------------------

static bool ep_match_id(void const *a, void const *b)
{
	return ((struct omr_ep const *) a)->id == L_PTR_TO_UINT(b);
}

static struct omr_ep *ep_by_addr(struct sockaddr_storage const *ss)
{
	for (struct l_queue_entry const *e = l_queue_get_entries(g_eps);
	     e; e = e->next) {
		struct omr_ep *const ep = e->data;

		if (ep->missing == 0 && sa_equal(&ep->addr, ss, false))
			return ep;
	}

	return NULL;
}

static bool ep_usable(struct omr_ep const *ep)
{
	return ep->missing == 0 && (ep->flags & MPTCPD_ADDR_FLAG_SUBFLOW);
}

static bool ep_wants_backup(struct omr_ep const *ep)
{
	return (ep->flags & MPTCPD_ADDR_FLAG_BACKUP) || ep->state != EP_ACTIVE;
}

static enum ep_state ep_next_cstate(struct omr_ep const *ep, uint64_t now)
{
	int const s = ep->score;
	int const backup = (int) cfg.backup;
	int const drop = (int) cfg.drop;
	int const hyst = (int) cfg.hysteresis;
	bool const held = now - ep->changed < cfg.hold;

	if (s == SCORE_UNKNOWN)
		return EP_ACTIVE;

	// Worse is applied at once, better only after the hold time and
	// below the threshold minus the hysteresis, so a link whose score
	// hovers around a threshold does not flap
	switch (ep->cstate) {
	case EP_ACTIVE:
		if (drop && s >= drop)
			return EP_DROPPED;
		if (backup && s >= backup)
			return EP_BACKUP;
		return EP_ACTIVE;
	case EP_BACKUP:
		if (drop && s >= drop)
			return EP_DROPPED;
		if (!backup || (s < backup - hyst && !held))
			return EP_ACTIVE;
		return EP_BACKUP;
	case EP_DROPPED:
		if (drop && (s >= drop - hyst || held))
			return EP_DROPPED;
		if (backup && s >= backup - hyst)
			return EP_BACKUP;
		return EP_ACTIVE;
	}

	return EP_ACTIVE;
}

static void eps_apply_states(uint64_t now)
{
	// Per address family: a connection joins from its own family only
	struct omr_ep *best[2] = { NULL, NULL };
	int best_score[2] = { 0, 0 };
	bool any_active[2] = { false, false };
	char ip[INET6_ADDRSTRLEN];

	for (struct l_queue_entry const *e = l_queue_get_entries(g_eps);
	     e; e = e->next) {
		struct omr_ep *const ep = e->data;
		enum ep_state const c = ep_next_cstate(ep, now);
		bool const v6 = ep->addr.ss_family == AF_INET6;

		ep->moved = c != ep->cstate;
		if (ep->moved) {
			ep->prev = ep->cstate;
			ep->cstate = c;
			ep->changed = now;
		}

		if (!ep_usable(ep) || (ep->flags & MPTCPD_ADDR_FLAG_BACKUP))
			continue;

		if (ep->cstate == EP_ACTIVE) {
			any_active[v6] = true;
		} else {
			// The WAN kept so far stays kept until another one is
			// less congested by more than the hysteresis: two
			// congested WANs swapping places each cycle flipped it,
			// and every connection with it
			int const s = ep->score - (ep->state == EP_ACTIVE
						   ? (int) cfg.hysteresis : 0);

			if (best[v6] == NULL || s < best_score[v6]) {
				best[v6] = ep;
				best_score[v6] = s;
			}
		}
	}

	/*
	 * Congestion is relative: with every primary WAN congested, backup
	 * priority on all of them is no priority at all, and all dropped
	 * would leave the initial subflow alone. The least congested one
	 * keeps carrying traffic.
	 */
	for (int f = 0; f < 2; f++)
		if (any_active[f])
			best[f] = NULL;

	for (struct l_queue_entry const *e = l_queue_get_entries(g_eps);
	     e; e = e->next) {
		struct omr_ep *const ep = e->data;
		enum ep_state const s =
			ep == best[ep->addr.ss_family == AF_INET6]
			? EP_ACTIVE : ep->cstate;

		if (s == ep->state && !ep->moved)
			continue;

		if (s != ep->cstate)
			l_info("%s: %s %s (id %u) congestion %d: %s, kept "
			       "active as the least congested WAN",
			       PLUGIN_NAME, ep->dev,
			       sa_ntop(&ep->addr, ip, sizeof(ip)), ep->id,
			       ep->score, state_names[ep->cstate]);
		else if (ep->score == SCORE_UNKNOWN)
			l_info("%s: %s %s (id %u) no recent congestion score: "
			       "%s -> %s",
			       PLUGIN_NAME, ep->dev,
			       sa_ntop(&ep->addr, ip, sizeof(ip)), ep->id,
			       state_names[s == ep->state ? ep->prev
					   : ep->state],
			       state_names[s]);
		else
			l_info("%s: %s %s (id %u) congestion %d: %s -> %s",
			       PLUGIN_NAME, ep->dev,
			       sa_ntop(&ep->addr, ip, sizeof(ip)), ep->id,
			       ep->score,
			       state_names[s == ep->state ? ep->prev
					   : ep->state],
			       state_names[s]);

		if (s == ep->state)
			continue;

		ep->state = s;
		ep->gen++;
	}
}

// ----------------------------------------------------------------
//                          Connections
// ----------------------------------------------------------------

static struct omr_sf *sf_find(struct omr_conn const *c,
			      struct sockaddr_storage const *laddr,
			      struct sockaddr_storage const *raddr)
{
	for (struct l_queue_entry const *e = l_queue_get_entries(c->sfs);
	     e; e = e->next) {
		struct omr_sf *const sf = e->data;

		// One subflow per local address and remote address/port pair:
		// the local port is only known once it is established
		if (sa_equal(&sf->raddr, raddr, true)
		    && sa_equal(&sf->laddr, laddr, false))
			return sf;
	}

	return NULL;
}

static bool raddr_match_addr(void const *a, void const *b)
{
	return sa_equal(&((struct omr_raddr const *) a)->addr, b, true);
}

static bool raddr_match_id(void const *a, void const *b)
{
	return ((struct omr_raddr const *) a)->id == L_PTR_TO_UINT(b);
}

static void conn_free(void *data)
{
	struct omr_conn *const c = data;

	l_queue_destroy(c->raddrs, l_free);
	l_queue_destroy(c->sfs, l_free);
	l_free(c);
}

static void sf_failed(struct omr_sf *sf, uint64_t now)
{
	sf->state = SF_WAIT;
	sf->removing = false;
	sf->fails++;
	sf->when = now + (uint64_t) cfg.retry * sf->fails;
}

static void sf_create(struct omr_conn *c, struct omr_ep const *ep,
		      struct omr_raddr const *r, struct omr_sf *sf,
		      bool backup, uint64_t now)
{
	int err;

	if (sf == NULL) {
		sf = l_new(struct omr_sf, 1);
		sf->laddr = ep->addr;
		sf->raddr = r->addr;
		sf->ep_gen = ep->gen;
		l_queue_push_tail(c->sfs, sf);
	}

	/*
	 * The endpoint id is the local address id, as with the in-kernel
	 * path manager: the VPS schedulers pin traffic to a WAN on it.
	 * The join starts with the backup priority it needs: mptcpd sends
	 * it with the OMR patch only, and the kernel must take it (6.18
	 * does). Elsewhere the join is not backup and no MP_PRIO follows,
	 * sf->backup records the request, not what the kernel did.
	 */
	sf->backup = backup;
	err = mptcpd_pm_add_subflow(g_pm, c->token, ep->id, r->id,
				    (struct sockaddr const *) &ep->addr,
				    (struct sockaddr const *) &r->addr,
				    sf->backup);
	if (err != 0) {
		l_debug("%s: token 0x%08x: subflow from id %u not sent: %d",
			PLUGIN_NAME, c->token, ep->id, err);
		sf_failed(sf, now);
		return;
	}

	sf->state = SF_PENDING;
	sf->when = now;
}

static unsigned int conn_extra_subflows(struct omr_conn const *c)
{
	unsigned int n = 0;

	for (struct l_queue_entry const *e = l_queue_get_entries(c->sfs);
	     e; e = e->next) {
		struct omr_sf const *const sf = e->data;

		if (!sf->initial && sf->state != SF_WAIT)
			n++;
	}

	return n;
}

// Another established subflow keeps the connection going without this one
static bool conn_has_other_up(struct omr_conn const *c,
			      struct omr_sf const *skip)
{
	for (struct l_queue_entry const *e = l_queue_get_entries(c->sfs);
	     e; e = e->next) {
		struct omr_sf const *const sf = e->data;
		struct omr_ep const *ep;

		if (sf == skip || sf->state != SF_UP || sf->removing)
			continue;

		ep = ep_by_addr(&sf->laddr);
		if (ep == NULL || ep->state != EP_DROPPED)
			return true;
	}

	return false;
}

/*
 * Records waiting for a retry are dropped once their local address left
 * the endpoint table or their remote address was withdrawn: nothing would
 * ever match them again.
 */
static bool sf_stale(void *data, void *user_data)
{
	struct omr_sf *const sf = data;
	struct omr_conn const *const c = user_data;

	if (sf->state == SF_UP)
		return false;

	if (ep_by_addr(&sf->laddr) != NULL
	    && l_queue_find(c->raddrs, raddr_match_addr, &sf->raddr) != NULL)
		return false;

	l_free(sf);
	return true;
}

// The WAN of the initial subflow can't carry the connection alone
static char const *conn_trouble(struct omr_conn const *c)
{
	struct omr_ep const *ep;

	if (c->ep_id == 0)
		return NULL;

	ep = l_queue_find(g_eps, ep_match_id, L_UINT_TO_PTR(c->ep_id));
	if (ep == NULL || ep->missing != 0
	    || !sa_equal(&ep->addr, &c->laddr, false))
		return "its WAN left";
	if (ep_wants_backup(ep))
		return "its WAN is backup or congested";

	return NULL;
}

// Without the sizes, a metered WAN joins as any other, as in-kernel
static bool conn_big(struct omr_conn *c)
{
	if (!c->big && (g_diag_failed
			|| c->bytes >= (uint64_t) cfg.metered_kb * 1024))
		c->big = true;

	return c->big;
}

// Sizes still matter: for its joins, or for its metered joins
static bool conn_waits(struct omr_conn *c)
{
	return !c->joined || (g_metered && !conn_big(c));
}

/*
 * Decided once per connection: the joins pay off for one that moves data
 * or lasts, and are the way out for one whose initial WAN is going away.
 */
static bool conn_joined(struct omr_conn *c, uint64_t now)
{
	char const *why;

	if (c->joined)
		return true;

	why = conn_trouble(c);
	if (why == NULL) {
		if (c->bytes >= (uint64_t) cfg.join_kb * 1024)
			why = "data";
		else if (g_diag_failed)
			why = "no connection sizes";
		else if (cfg.join_delay && now - c->since >= cfg.join_delay)
			why = "age";
		else
			return false;
	}

	l_debug("%s: token 0x%08x: joins (%s) after %llu kB and %llus",
		PLUGIN_NAME, c->token, why,
		(unsigned long long) (c->bytes / 1024),
		(unsigned long long) (now - c->since));
	c->joined = true;
	return true;
}

static void conn_reconcile(struct omr_conn *c, uint64_t now)
{
	struct omr_raddr const *first = NULL;
	unsigned int extra;
	bool big, trouble;

	l_queue_foreach_remove(c->sfs, sf_stale, c);

	// Not joined yet: the initial subflow alone, on an active WAN
	if (!conn_joined(c, now))
		return;

	extra = conn_extra_subflows(c);
	big = conn_big(c);
	trouble = conn_trouble(c) != NULL;

	// A "subflow" endpoint without "fullmesh" joins the initial remote
	// address only, as the in-kernel path manager does
	for (struct l_queue_entry const *e = l_queue_get_entries(c->raddrs);
	     e && first == NULL; e = e->next)
		if (!((struct omr_raddr const *) e->data)->no_join)
			first = e->data;

	for (struct l_queue_entry const *e = l_queue_get_entries(g_eps);
	     e; e = e->next) {
		struct omr_ep *const ep = e->data;
		// A metered WAN carries a small connection only as its way
		// out, and then as backup: the other WANs first
		bool const metered_wait = ep->metered && !big;
		bool const may_join = !metered_wait || trouble;
		bool const want_backup = ep_wants_backup(ep) || metered_wait;

		if (ep->missing != 0)
			continue;

		for (struct l_queue_entry const *re =
			     l_queue_get_entries(c->raddrs);
		     re; re = re->next) {
			struct omr_raddr const *const r = re->data;
			struct omr_sf *const sf = sf_find(c, &ep->addr,
							  &r->addr);

			if (ep->addr.ss_family != r->addr.ss_family)
				continue;

			if (sf == NULL) {
				if (ep_usable(ep) && !r->no_join && may_join
				    && ep->state != EP_DROPPED
				    && extra < g_subflow_limit
				    && ((ep->flags & MPTCPD_ADDR_FLAG_FULLMESH)
					|| r == first)) {
					sf_create(c, ep, r, NULL, want_backup,
						  now);
					extra++;
				}
				continue;
			}

			if (sf->ep_gen != ep->gen) {
				sf->ep_gen = ep->gen;
				sf->fails = 0;
				if (sf->state == SF_WAIT)
					sf->when = now;
			}

			switch (sf->state) {
			case SF_PENDING:
				if (now - sf->when > PENDING_TIMEOUT)
					sf_failed(sf, now);
				break;
			case SF_WAIT:
				if (ep_usable(ep) && !r->no_join && may_join
				    && ep->state != EP_DROPPED
				    && sf->fails < cfg.max_fails
				    && now >= sf->when
				    && extra < g_subflow_limit) {
					sf_create(c, ep, r, sf, want_backup,
						  now);
					extra++;
				}
				break;
			case SF_UP:
				// The initial subflow is never closed here:
				// backup priority is as far as it goes
				if (ep->state == EP_DROPPED && !sf->initial) {
					if (!sf->removing
					    && conn_has_other_up(c, sf)
					    && mptcpd_pm_remove_subflow(
						    g_pm, c->token,
						    (struct sockaddr *) &sf->laddr,
						    (struct sockaddr *) &sf->raddr) == 0)
						sf->removing = true;
					break;
				}

				if (!sf->initial && now - sf->when < PRIO_DELAY)
					break;

				// The initial subflow on a metered WAN is the
				// routing's choice, not this plugin's
				bool const b = sf->initial ? ep_wants_backup(ep)
					: want_backup;

				if (sf->backup != b
				    && mptcpd_pm_set_backup(
					    g_pm, c->token,
					    (struct sockaddr *) &sf->laddr,
					    (struct sockaddr *) &sf->raddr,
					    b) == 0)
					sf->backup = b;
				break;
			}
		}
	}
}

static void conn_reconcile_cb(void const *key, void *value, void *user_data)
{
	(void) key;

	conn_reconcile(value, *(uint64_t *) user_data);
}

/*
 * The in-kernel path manager closes the subflows of a deleted endpoint;
 * omr-tracker deletes the endpoint of a WAN it sees down and counts on it.
 */
static void conn_drop_ep_cb(void const *key, void *value, void *user_data)
{
	struct omr_conn *const c = value;
	struct omr_ep const *const ep = user_data;

	(void) key;

	for (struct l_queue_entry const *e = l_queue_get_entries(c->sfs);
	     e; e = e->next) {
		struct omr_sf *const sf = e->data;

		if (sf->initial || sf->state != SF_UP || sf->removing
		    || !sa_equal(&sf->laddr, &ep->addr, false))
			continue;

		if (mptcpd_pm_remove_subflow(g_pm, c->token,
					     (struct sockaddr *) &sf->laddr,
					     (struct sockaddr *) &sf->raddr) == 0)
			sf->removing = true;
	}
}

// ----------------------------------------------------------------
//                        Connection sizes
// ----------------------------------------------------------------

#ifndef IPPROTO_MPTCP
#define IPPROTO_MPTCP	262
#endif

// Every state but TCP_LISTEN (kernel state bits, not in the libc headers):
// a half-closed connection is not gone
#define DIAG_STATES	(~(1U << 10))

static union {
	struct nlmsghdr nlh;
	char buf[65536];
} g_diag_rx;

static void diag_parse(struct nlmsghdr const *nlh)
{
	struct inet_diag_msg const *const m = NLMSG_DATA(nlh);
	struct nlattr const *a;
	int len;

	if (nlh->nlmsg_len < NLMSG_LENGTH(sizeof(*m)))
		return;

	len = (int) (nlh->nlmsg_len - NLMSG_LENGTH(sizeof(*m)));
	a = (void const *) ((char const *) m + NLMSG_ALIGN(sizeof(*m)));

	for (; len >= NLA_HDRLEN && a->nla_len >= NLA_HDRLEN
		     && a->nla_len <= len;
	     len -= NLA_ALIGN(a->nla_len),
	     a = (void const *) ((char const *) a + NLA_ALIGN(a->nla_len))) {
		size_t const plen = a->nla_len - NLA_HDRLEN;
		struct mptcp_info info;
		struct omr_conn *c;

		// An older kernel's mptcp_info stops before the byte counters
		if ((a->nla_type & NLA_TYPE_MASK) != INET_DIAG_INFO
		    || plen < offsetof(struct mptcp_info, mptcpi_bytes_acked)
			    + sizeof(info.mptcpi_bytes_acked))
			continue;

		memset(&info, 0, sizeof(info));
		memcpy(&info, (char const *) a + NLA_HDRLEN,
		       plen < sizeof(info) ? plen : sizeof(info));

		c = l_hashmap_lookup(g_conns,
				     L_UINT_TO_PTR(info.mptcpi_token));
		if (c != NULL) {
			c->bytes = info.mptcpi_bytes_acked
				+ info.mptcpi_bytes_received;
			c->diag_gen = g_diag_gen;
		}
	}
}

/*
 * Blocking, but on a local kernel dump with a receive timeout: mptcpd's
 * netlink helpers only speak generic netlink, not sock_diag.
 */
static int diag_dump(uint8_t family)
{
	struct {
		struct nlmsghdr nlh;
		struct inet_diag_req_v2 r;
		struct nlattr proto_nla;
		uint32_t proto;
	} req;
	struct sockaddr_nl const sa = { .nl_family = AF_NETLINK };

	if (g_diag_fd < 0) {
		struct timeval const tv = { .tv_sec = 1 };

		g_diag_fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC,
				   NETLINK_SOCK_DIAG);
		if (g_diag_fd < 0)
			return -errno;
		setsockopt(g_diag_fd, SOL_SOCKET, SO_RCVTIMEO, &tv,
			   sizeof(tv));
	}

	memset(&req, 0, sizeof(req));
	req.nlh.nlmsg_len = sizeof(req);
	req.nlh.nlmsg_type = SOCK_DIAG_BY_FAMILY;
	req.nlh.nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
	req.nlh.nlmsg_seq = ++g_diag_seq;
	req.r.sdiag_family = family;
	// 262 does not fit in sdiag_protocol: the attribute overrides it
	req.r.sdiag_protocol = IPPROTO_TCP;
	req.r.idiag_ext = 1 << (INET_DIAG_INFO - 1);
	req.r.idiag_states = DIAG_STATES;
	req.proto_nla.nla_len = NLA_HDRLEN + sizeof(req.proto);
	req.proto_nla.nla_type = INET_DIAG_REQ_PROTOCOL;
	req.proto = IPPROTO_MPTCP;

	if (sendto(g_diag_fd, &req, sizeof(req), 0,
		   (struct sockaddr const *) &sa, sizeof(sa)) < 0)
		return -errno;

	for (;;) {
		int n = (int) recv(g_diag_fd, g_diag_rx.buf,
				   sizeof(g_diag_rx.buf), 0);
		struct nlmsghdr *nlh = &g_diag_rx.nlh;

		if (n < 0) {
			if (errno == EINTR)
				continue;
			return -errno;
		}

		for (; NLMSG_OK(nlh, n); nlh = NLMSG_NEXT(nlh, n)) {
			// The rest of a dump that timed out on the last tick
			if (nlh->nlmsg_seq != g_diag_seq)
				continue;

			if (nlh->nlmsg_type == NLMSG_DONE)
				return 0;

			if (nlh->nlmsg_type == NLMSG_ERROR) {
				struct nlmsgerr const *const e =
					NLMSG_DATA(nlh);

				return nlh->nlmsg_len
					>= NLMSG_LENGTH(sizeof(*e))
					? e->error : -EIO;
			}

			if (nlh->nlmsg_type == SOCK_DIAG_BY_FAMILY)
				diag_parse(nlh);
		}
	}
}

static void conn_pending_cb(void const *key, void *value, void *user_data)
{
	(void) key;

	if (conn_waits(value))
		*(bool *) user_data = true;
}

static bool conn_reap_cb(void const *key, void *value, void *user_data)
{
	struct omr_conn *const c = value;

	(void) key;

	if (c->diag_gen == g_diag_gen
	    || *(uint64_t *) user_data - c->since < REAP_AGE)
		return false;

	l_debug("%s: token 0x%08x: gone without a closed event", PLUGIN_NAME,
		c->token);
	conn_free(c);
	return true;
}

static void conn_join_cb(void const *key, void *value, void *user_data)
{
	struct omr_conn *const c = value;

	(void) key;

	if (conn_waits(c))
		conn_reconcile(c, *(uint64_t *) user_data);
}

/*
 * Every second, apart from the endpoint refresh: a bulk transfer should
 * not wait a whole interval for its joins. While every connection is
 * joined, only once a minute to reap the records of lost CLOSED events.
 */
static void join_tick(struct l_timeout *timeout, void *user_data)
{
	uint64_t now = now_s();
	bool pending = false;

	(void) user_data;

	l_hashmap_foreach(g_conns, conn_pending_cb, &pending);
	if (pending || now - g_diag_last >= 60) {
		int err;

		g_diag_gen++;
		err = diag_dump(AF_INET);

		if (err == 0)
			err = diag_dump(AF_INET6);

		// Without the sizes, joining at once is the in-kernel default
		if (err != 0 && !g_diag_failed)
			l_warn("%s: connection sizes unavailable (%s): "
			       "joining at once", PLUGIN_NAME, strerror(-err));
		else if (err == 0 && g_diag_failed)
			l_info("%s: connection sizes available again",
			       PLUGIN_NAME);
		g_diag_failed = err != 0;

		if (err == 0) {
			g_diag_last = now;
			l_hashmap_foreach_remove(g_conns, conn_reap_cb, &now);
		}

		l_hashmap_foreach(g_conns, conn_join_cb, &now);
	}

	l_timeout_modify(timeout, 1);
}

// ----------------------------------------------------------------
//                         Periodic refresh
// ----------------------------------------------------------------

static void limits_cb(struct mptcpd_limit const *limits, size_t len,
		      void *data)
{
	(void) data;

	// The "Max subflows" setting is written as the in-kernel limit;
	// the userspace path manager has none of its own
	for (size_t i = 0; i < len; i++)
		if (limits[i].type == MPTCPD_LIMIT_SUBFLOWS)
			g_subflow_limit = limits[i].limit;
}

static void dump_cb(struct mptcpd_addr_info const *info, void *data)
{
	struct sockaddr const *const sa = mptcpd_addr_info_get_addr(info);
	mptcpd_aid_t const id = mptcpd_addr_info_get_id(info);
	struct sockaddr_storage addr;
	struct omr_ep *ep;
	int index;

	(void) data;

	sa_store(&addr, sa);
	if (id == 0 || addr.ss_family == AF_UNSPEC)
		return;
	sa_set_port(&addr, 0);

	ep = l_queue_find(g_eps, ep_match_id, L_UINT_TO_PTR(id));
	if (ep != NULL && !sa_equal(&ep->addr, &addr, false)) {
		/*
		 * Same id, new address (DHCP renew): a new path. The old one
		 * goes with the removed endpoints once the dump is complete:
		 * then its subflows are closed unless its address is live
		 * under another id.
		 */
		ep->id = 0;
		ep->missing = MISSING_DUMPS;
		ep = NULL;
	}

	if (ep == NULL) {
		ep = l_new(struct omr_ep, 1);
		ep->id = id;
		ep->addr = addr;
		ep->score = SCORE_UNKNOWN;
		ep->changed = now_s();
		l_queue_push_tail(g_eps, ep);
	}

	ep->flags = mptcpd_addr_info_get_flags(info);
	index = mptcpd_addr_info_get_index(info);
	if (index <= 0 || if_indextoname(index, ep->dev) == NULL)
		ep->dev[0] = '\0';
	ep->seen = true;
}

static bool ep_gone(void *data, void *user_data)
{
	struct omr_ep *const ep = data;
	char ip[INET6_ADDRSTRLEN];

	(void) user_data;

	if (ep->missing < MISSING_DUMPS)
		return false;

	l_info("%s: endpoint %s (id %u) removed", PLUGIN_NAME,
	       sa_ntop(&ep->addr, ip, sizeof(ip)), ep->id);
	// Its address re-added under another id: the subflows are that one's
	if (ep_by_addr(&ep->addr) == NULL)
		l_hashmap_foreach(g_conns, conn_drop_ep_cb, ep);
	l_free(ep);
	return true;
}

static void dump_done(void *data)
{
	uint64_t now = now_s();
	char ip[INET6_ADDRSTRLEN];
	bool metered;

	(void) data;

	// mptcpd frees a dump still running after omr_exit and calls this
	// then (musl's dlclose keeps the code mapped)
	if (g_eps == NULL)
		return;

	g_dumping = false;
	g_metered = false;

	for (struct l_queue_entry const *e = l_queue_get_entries(g_eps);
	     e; e = e->next) {
		struct omr_ep *const ep = e->data;

		ep->missing = ep->seen ? 0 : ep->missing + 1;
		ep->score = ep_score(ep);
		metered = ep_metered(ep);
		if (metered != ep->metered)
			l_info("%s: %s %s (id %u) %s", PLUGIN_NAME, ep->dev,
			       sa_ntop(&ep->addr, ip, sizeof(ip)), ep->id,
			       metered ? "metered" : "not metered");
		ep->metered = metered;
		g_metered |= metered;
	}

	l_queue_foreach_remove(g_eps, ep_gone, NULL);
	eps_apply_states(now);
	l_hashmap_foreach(g_conns, conn_reconcile_cb, &now);
}

static void tick(struct l_timeout *timeout, void *user_data)
{
	(void) user_data;

	metrics_read();
	mptcpd_kpm_get_limits(g_pm, limits_cb, NULL);

	// A dump still running (a slow netlink reply) just skips this tick
	if (!g_dumping) {
		for (struct l_queue_entry const *e = l_queue_get_entries(g_eps);
		     e; e = e->next)
			((struct omr_ep *) e->data)->seen = false;

		if (mptcpd_kpm_dump_addrs(g_pm, dump_cb, NULL, dump_done) == 0)
			g_dumping = true;
	}

	l_timeout_modify(timeout, cfg.interval);
}

// ----------------------------------------------------------------
//                     Mptcpd Plugin Operations
// ----------------------------------------------------------------

static void omr_connection_established(mptcpd_token_t token,
				       struct sockaddr const *laddr,
				       struct sockaddr const *raddr,
				       bool server_side,
				       bool deny_join_id0,
				       struct mptcpd_pm *pm)
{
	struct omr_conn *c;
	struct omr_raddr *r;
	struct omr_sf *sf;
	struct omr_ep const *ep;

	(void) pm;

	// Only the connections the router opens: it is the client of the
	// VPS, the one creating the subflows
	if (server_side)
		return;

	// A token in use is the record of a connection whose CLOSED event
	// was lost: this one reuses its token
	c = l_hashmap_remove(g_conns, L_UINT_TO_PTR(token));
	if (c != NULL)
		conn_free(c);

	c = l_new(struct omr_conn, 1);
	c->token = token;
	c->raddrs = l_queue_new();
	c->sfs = l_queue_new();

	r = l_new(struct omr_raddr, 1);
	r->id = 0;
	sa_store(&r->addr, raddr);
	r->no_join = deny_join_id0;
	l_queue_push_tail(c->raddrs, r);

	sf = l_new(struct omr_sf, 1);
	sa_store(&sf->laddr, laddr);
	sf->raddr = r->addr;
	sf->state = SF_UP;
	sf->initial = true;
	ep = ep_by_addr(&sf->laddr);
	if (ep != NULL) {
		sf->ep_gen = ep->gen;
		c->ep_id = ep->id;
	}
	l_queue_push_tail(c->sfs, sf);

	c->laddr = sf->laddr;
	c->since = now_s();

	l_hashmap_insert(g_conns, L_UINT_TO_PTR(token), c);
	conn_reconcile(c, now_s());
}

static void omr_connection_closed(mptcpd_token_t token,
				  struct mptcpd_pm *pm)
{
	struct omr_conn *const c = l_hashmap_remove(g_conns,
						    L_UINT_TO_PTR(token));

	(void) pm;

	if (c != NULL)
		conn_free(c);
}

static void omr_new_address(mptcpd_token_t token,
			    mptcpd_aid_t id,
			    struct sockaddr const *addr,
			    struct mptcpd_pm *pm)
{
	struct omr_conn *const c = l_hashmap_lookup(g_conns,
						    L_UINT_TO_PTR(token));
	struct omr_raddr const *const r0 = c ? l_queue_peek_head(c->raddrs)
		: NULL;
	struct omr_raddr *r;

	(void) pm;

	if (c == NULL || l_queue_find(c->raddrs, raddr_match_id,
				      L_UINT_TO_PTR(id)))
		return;

	r = l_new(struct omr_raddr, 1);
	r->id = id;
	sa_store(&r->addr, addr);

	// An ADD_ADDR without a port is the port of the initial subflow
	if (sa_port(&r->addr) == 0 && r0 != NULL)
		sa_set_port(&r->addr, sa_port(&r0->addr));

	l_queue_push_tail(c->raddrs, r);
	conn_reconcile(c, now_s());
}

static void omr_address_removed(mptcpd_token_t token,
				mptcpd_aid_t id,
				struct mptcpd_pm *pm)
{
	struct omr_conn *const c = l_hashmap_lookup(g_conns,
						    L_UINT_TO_PTR(token));
	struct omr_raddr *r;

	(void) pm;

	if (c == NULL)
		return;

	r = l_queue_remove_if(c->raddrs, raddr_match_id, L_UINT_TO_PTR(id));
	l_free(r);
}

static void omr_new_subflow(mptcpd_token_t token,
			    struct sockaddr const *laddr,
			    struct sockaddr const *raddr,
			    bool backup,
			    struct mptcpd_pm *pm)
{
	struct omr_conn *const c = l_hashmap_lookup(g_conns,
						    L_UINT_TO_PTR(token));
	struct sockaddr_storage l, r;
	struct omr_sf *sf;

	// The backup flag of the events is the one the peer asked for: the
	// one this side sent is in the record, from the create
	(void) backup;
	(void) pm;

	if (c == NULL)
		return;

	sa_store(&l, laddr);
	sa_store(&r, raddr);

	sf = sf_find(c, &l, &r);
	if (sf == NULL) {
		struct omr_ep const *const ep = ep_by_addr(&l);

		sf = l_new(struct omr_sf, 1);
		sf->raddr = r;
		if (ep != NULL)
			sf->ep_gen = ep->gen;
		l_queue_push_tail(c->sfs, sf);
	}

	// With its local port: MP_PRIO and remove need the full 4-tuple
	sf->laddr = l;
	sf->state = SF_UP;
	sf->removing = false;
	sf->fails = 0;
	sf->when = now_s();

	conn_reconcile(c, sf->when);
}

static void omr_subflow_closed(mptcpd_token_t token,
			       struct sockaddr const *laddr,
			       struct sockaddr const *raddr,
			       bool backup,
			       uint8_t error,
			       struct mptcpd_pm *pm)
{
	struct omr_conn *const c = l_hashmap_lookup(g_conns,
						    L_UINT_TO_PTR(token));
	struct sockaddr_storage l, r;
	struct omr_sf *sf;
	uint64_t const now = now_s();

	(void) backup;
	(void) pm;

	if (c == NULL)
		return;

	sa_store(&l, laddr);
	sa_store(&r, raddr);

	sf = sf_find(c, &l, &r);
	if (sf == NULL)
		return;

	// Without its initial subflow the connection has none until it
	// joins: no waiting for its size or age
	if (sf->initial)
		c->joined = true;
	sf->initial = false;
	sa_set_port(&sf->laddr, 0);

	// Closed on purpose: recreated once the WAN recovers, no failure
	if (sf->removing) {
		sf->removing = false;
		sf->state = SF_WAIT;
		sf->when = now;
		return;
	}

	l_debug("%s: token 0x%08x: subflow closed, error %u", PLUGIN_NAME,
		token, error);
	sf_failed(sf, now);
	conn_reconcile(c, now);
}

// No subflow_priority: that event is an MP_PRIO the peer sent
static struct mptcpd_plugin_ops const pm_ops = {
	.connection_established = omr_connection_established,
	.connection_closed      = omr_connection_closed,
	.new_address            = omr_new_address,
	.address_removed        = omr_address_removed,
	.new_subflow            = omr_new_subflow,
	.subflow_closed         = omr_subflow_closed,
};

static int omr_init(struct mptcpd_pm *pm)
{
	unsigned int low;

	g_pm = pm;

	cfg.interval   = env_uint("OMR_MPTCPD_INTERVAL", 5, 1, 3600);
	cfg.backup     = env_uint("OMR_MPTCPD_BACKUP", 60, 0, 100);
	cfg.drop       = env_uint("OMR_MPTCPD_DROP", 0, 0, 100);
	cfg.hysteresis = env_uint("OMR_MPTCPD_HYSTERESIS", 15, 0, 100);
	cfg.hold       = env_uint("OMR_MPTCPD_HOLD", 30, 0, 86400);
	cfg.max_age    = env_uint("OMR_MPTCPD_MAX_AGE", 120, 1, 86400);
	cfg.retry      = env_uint("OMR_MPTCPD_RETRY", 30, 1, 86400);
	cfg.max_fails  = env_uint("OMR_MPTCPD_MAX_FAILS", 3, 1, 1000);
	cfg.join_kb    = env_uint("OMR_MPTCPD_JOIN_KB", 512, 0, 4194304);
	cfg.join_delay = env_uint("OMR_MPTCPD_JOIN_DELAY", 10, 0, 86400);
	cfg.metered_kb = env_uint("OMR_MPTCPD_METERED_KB", 10240, 0, 4194304);
	cfg.metered    = getenv("OMR_MPTCPD_METERED");
	cfg.metrics_dir = getenv("OMR_METRICS_DIR");
	if (cfg.metrics_dir == NULL || *cfg.metrics_dir == '\0')
		cfg.metrics_dir = "/tmp/metrics";

	// A drop threshold at or below the backup one would skip backup
	if (cfg.drop && cfg.backup && cfg.drop <= cfg.backup) {
		l_warn("%s: drop threshold %u not above backup threshold %u, "
		       "drop disabled", PLUGIN_NAME, cfg.drop, cfg.backup);
		cfg.drop = 0;
	}

	// At or above the lowest threshold, a WAN would never become active
	// again: the score would have to go below zero
	low = cfg.backup ? cfg.backup : cfg.drop;
	if (low && cfg.hysteresis >= low) {
		l_warn("%s: hysteresis %u not below threshold %u, %u used",
		       PLUGIN_NAME, cfg.hysteresis, low, low - 1);
		cfg.hysteresis = low - 1;
	}

	g_eps = l_queue_new();
	g_metrics = l_queue_new();
	g_conns = l_hashmap_new();

	if (!mptcpd_plugin_register_ops(PLUGIN_NAME, &pm_ops)) {
		l_error("%s: failed to register the path manager", PLUGIN_NAME);
		return -1;
	}

	g_tick = l_timeout_create(1, tick, NULL, NULL);
	g_join_tick = l_timeout_create(1, join_tick, NULL, NULL);

	l_info("%s: initialized: joins after %u kB or %us, metered WANs "
	       "(%s) after %u kB, backup at %u, "
	       "drop at %u, hysteresis %u, hold %us, every %us from %s",
	       PLUGIN_NAME, cfg.join_kb, cfg.join_delay,
	       cfg.metered && *cfg.metered ? cfg.metered : "none",
	       cfg.metered_kb, cfg.backup,
	       cfg.drop, cfg.hysteresis, cfg.hold, cfg.interval,
	       cfg.metrics_dir);

	return 0;
}

static void omr_exit(struct mptcpd_pm *pm)
{
	(void) pm;

	l_timeout_remove(g_tick);
	g_tick = NULL;
	l_timeout_remove(g_join_tick);
	g_join_tick = NULL;
	if (g_diag_fd >= 0)
		close(g_diag_fd);
	g_diag_fd = -1;
	l_hashmap_destroy(g_conns, conn_free);
	g_conns = NULL;
	l_queue_destroy(g_eps, l_free);
	g_eps = NULL;
	l_queue_destroy(g_metrics, l_free);
	g_metrics = NULL;

	l_info("%s: exited", PLUGIN_NAME);
}

MPTCPD_PLUGIN_DEFINE(omr_pm,
		     "OpenMPTCProuter path manager",
		     MPTCPD_PLUGIN_PRIORITY_DEFAULT,
		     omr_init,
		     omr_exit)

#
# Copyright (C) 2026 Ycarus (Yannick Chabanois) <ycarus@zugaina.org> for OpenMPTCProuter
#
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI traffic reports per device and application for OpenMPTCProuter
LUCI_DEPENDS:=+ndpid +ucode +ucode-mod-fs +ucode-mod-uci +ucode-mod-ubus

PKG_LICENSE:=GPLv3

define Package/luci-app-omr-reports/conffiles
/etc/config/omr-reports
endef

define Package/luci-app-omr-reports/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/omr-reports stop >/dev/null 2>&1
/etc/init.d/omr-reports ndpid_off >/dev/null 2>&1
sed -i '/omr-reports cron/d' /etc/crontabs/root
/etc/init.d/cron restart >/dev/null 2>&1
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature

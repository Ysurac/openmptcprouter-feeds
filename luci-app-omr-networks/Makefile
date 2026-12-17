#
# Copyright (C) 2026 Ycarus (Yannick Chabanois) <ycarus@zugaina.org> for OpenMPTCProuter
#
#

include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI isolated Wi-Fi networks by usage for OpenMPTCProuter

PKG_LICENSE:=GPLv3

define Package/luci-app-omr-networks/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
sed -i '/omr-networks-expire/d' /etc/crontabs/root
/etc/init.d/cron restart >/dev/null 2>&1
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature

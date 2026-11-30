#
# Copyright (C) 2026 Ycarus (Yannick Chabanois) <ycarus@zugaina.org>
#
# This is free software, licensed under the GNU General Public License v3.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-sms-tool
PKG_LICENSE:=GPLv3

LUCI_TITLE:=LuCI support for sms_tool
LUCI_DESCRIPTION:=Read, send and forward (email, webhook, SMS) the SMS of a modem, USSD codes and AT commands
LUCI_DEPENDS:=+luci-base +sms-tool +msmtp-mta +curl +kmod-usb-serial +kmod-usb-serial-option
LUCI_PKGARCH:=all

define Package/luci-app-sms-tool/conffiles
/etc/config/sms_tool
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature

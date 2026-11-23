#
# Copyright (C) 2026 Ycarus (Yannick Chabanois) <ycarus@zugaina.org> for OpenMPTCProuter project
#
# This is free software, licensed under the GNU General Public License v2.
# See /LICENSE for more information.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=mptcpd-omr-pm
PKG_VERSION:=0.1
PKG_RELEASE:=1
PKG_MAINTAINER:=Ycarus (Yannick Chabanois) <ycarus@zugaina.org>
PKG_LICENSE:=GPL-2.0-only

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=net
  CATEGORY:=Network
  TITLE:=OpenMPTCProuter path manager for mptcpd
  DEPENDS:=+mptcpd +libell +libjson-c
endef

define Package/$(PKG_NAME)/description
  mptcpd path manager plugin (omr_pm) for the userspace MPTCP path
  manager. It creates the subflows of the connections the router opens from
  the MPTCP endpoints, as the in-kernel path manager does, but only for the
  connections that move enough data or last: short ones (most of the web
  requests through the proxy) stay on one subflow. It also moves the
  subflows of a WAN to backup priority, or closes them, from the congestion
  score omr-metrics computes for that WAN.
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) ./src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CPPFLAGS) $(TARGET_CFLAGS) $(FPIC) \
		-Wall -Wextra -shared $(TARGET_LDFLAGS) \
		-o $(PKG_BUILD_DIR)/omr_pm.so \
		$(PKG_BUILD_DIR)/omr_pm.c \
		-lmptcpd -lell -ljson-c
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/lib/mptcpd
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/omr_pm.so $(1)/usr/lib/mptcpd/omr_pm.so
endef

$(eval $(call BuildPackage,$(PKG_NAME)))

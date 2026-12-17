#!/usr/bin/env bash
# One-time setup of the Raspberry Pi 5 controller (Raspberry Pi OS Bookworm or Trixie, 64-bit, with desktop).
#
#   1. App build: done here when Node.js is installed on the Pi (rebuilt whenever app/ changed);
#      otherwise on a PC: cd app && npm ci && npm run build, and copy app/dist with the folder
#   2. Copy the whole 404-capstone-system folder to the Pi (USB stick or scp)
#   3. On the Pi:  sudo bash ./deploy/pi-setup.sh        (add --sim to run with simulated sensors on the bench)
#
# Re-running is safe: secrets and existing data are kept; code, units and configs are refreshed.
set -euo pipefail

SIM=0
[[ "${1:-}" == "--sim" ]] && SIM=1
[[ $EUID -eq 0 ]] || { echo "run with sudo"; exit 1; }
REPO=$(cd "$(dirname "$0")/.." && pwd)
DEST=/opt/greenhouse
ETC=/etc/greenhouse
DESKTOP_USER=${SUDO_USER:-pi}
say() { printf '\n\033[1;32m== %s\033[0m\n' "$*"; }
rand() { openssl rand -hex "${1:-16}"; }

# The app (kiosk and browser pages) is served from app/dist, which git does not carry: rebuild it
# whenever its sources are newer than the last build (after every git pull that changed the app).
build_app() {
  local app="$REPO/app" owner
  owner=$(stat -c %U "$app")
  if ! command -v npm >/dev/null; then
    echo "npm not found: install Node.js on the Pi, or build on a PC and copy app/dist (see top of this file)"; return 1
  fi
  say "Building the app (kiosk and browser pages) as $owner"
  if [[ ! -d "$app/node_modules" || "$app/package-lock.json" -nt "$app/node_modules/.package-lock.json" ]]; then
    sudo -u "$owner" -H bash -c "cd '$app' && npm ci" || return 1
  fi
  sudo -u "$owner" -H bash -c "cd '$app' && npm run build" || return 1
}
if [[ ! -f "$REPO/app/dist/index.html" ]] || [[ -n "$(find "$REPO/app/src" "$REPO/app/public" "$REPO/app/index.html" \
     "$REPO/app/package.json" "$REPO/app/package-lock.json" "$REPO/contract" -newer "$REPO/app/dist/index.html" -print -quit 2>/dev/null)" ]]; then
  build_app || { echo "app build failed — the kiosk would show the old version; fix the error above and re-run"; exit 1; }
else
  echo "app/dist is up to date"
fi

say "Packages"
apt-get update
apt-get install -y python3-venv python3-dev build-essential mosquitto mosquitto-clients \
  avahi-daemon network-manager curl rsync openssl chromium-browser || \
apt-get install -y python3-venv python3-dev build-essential mosquitto mosquitto-clients \
  avahi-daemon network-manager curl rsync openssl chromium
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

say "Interfaces: I2C, UART0 (CO2), UART2 (level sensor), 1-Wire on GPIO18 (DS18B20)"
# SPI stays OFF: it would claim GPIO7-11, and GPIO8/GPIO7 drive relay inputs IN7/IN8.
# 1-Wire is NOT enabled through raspi-config, which puts it on GPIO4 (UART2 TX here).
if command -v raspi-config >/dev/null; then
  raspi-config nonint do_i2c 0 || true
  raspi-config nonint do_spi 1 || true
  raspi-config nonint do_serial_hw 0 || true
  raspi-config nonint do_serial_cons 1 || true
  raspi-config nonint do_blanking 1 || true
fi
BOOTCFG=/boot/firmware/config.txt
[[ -f $BOOTCFG ]] || BOOTCFG=/boot/config.txt
if ! grep -q "# >>> greenhouse" "$BOOTCFG"; then
  printf '%s\n' "# >>> greenhouse (added by deploy/pi-setup.sh)" "dtparam=i2c_arm=on" "dtparam=uart0=on" \
    "dtoverlay=uart2-pi5" "dtoverlay=w1-gpio,gpiopin=18" "# <<< greenhouse" >> "$BOOTCFG"
  echo "boot configuration updated: reboot before testing sensors"
fi
hostnamectl set-hostname greenhouse   # reachable as greenhouse.local via avahi

say "Service account and files"
id greenhouse >/dev/null 2>&1 || useradd --system --home "$DEST" --shell /usr/sbin/nologin greenhouse
for g in gpio i2c spi dialout systemd-journal video; do getent group $g >/dev/null && usermod -aG $g greenhouse; done   # systemd-journal, video: power log (power.py)
# Keep the system journal on the SD card: power cuts are worked out from it after the restart
# (controller/greenhouse/power.py). Found 17 Nov 2026: it held only the running boot. Capped at 200 MB.
mkdir -p /etc/systemd/journald.conf.d /var/log/journal
cat > /etc/systemd/journald.conf.d/60-greenhouse-persistent.conf <<'EOS'
# Written by deploy/pi-setup.sh: keep the journal across restarts (power-cut log, greenhouse/power.py).
[Journal]
Storage=persistent
SystemMaxUse=200M
EOS
systemctl restart systemd-journald
# Move the running boot's journal from memory to the SD card now. Without this the first run after
# set-up stayed in memory until the next restart and was lost with the 07:48 power cut (17 Nov 2026).
journalctl --flush
mkdir -p "$DEST/app" "$ETC"      # rsync creates only the last directory level
rsync -a --delete --exclude '__pycache__' --exclude '*.db' "$REPO/controller/" "$DEST/controller/"
rsync -a --delete "$REPO/contract/" "$DEST/contract/"
rsync -a --delete "$REPO/app/dist/" "$DEST/app/dist/"
rsync -a --exclude 'mysql.env' --exclude 'backup/' "$REPO/deploy/" "$DEST/deploy/"
chmod +x "$DEST"/deploy/*.sh "$DEST"/deploy/*/*.sh "$DEST"/deploy/network/greenhouse-net "$DEST"/deploy/network/greenhouse-netctl

say "Python environment"
[[ -d "$DEST/venv" ]] || python3 -m venv "$DEST/venv"
"$DEST/venv/bin/pip" install --upgrade pip wheel >/dev/null
if [[ $SIM -eq 1 ]]; then "$DEST/venv/bin/pip" install "$DEST/controller"
else
  # lgpio (GPIO on the Pi 5) builds from source on newer Python versions and needs these
  apt-get install -y swig liblgpio-dev || true
  "$DEST/venv/bin/pip" install "$DEST/controller[pi]"
fi
chown -R greenhouse:greenhouse "$DEST"

say "Secrets and settings"
if [[ ! -f "$ETC/greenhouse.env" ]]; then
  DB_PW=$(rand); MQ_PW=$(rand); APP_PW=$(rand); NODE_A=$(rand 8); NODE_B=$(rand 8)
  sed -e "s#CHANGE_ME_DB#$DB_PW#" -e "s#CHANGE_ME_MQTT#$MQ_PW#" -e "s#CHANGE_ME_APP#$APP_PW#" \
      -e "s#CHANGE_ME_64_HEX_CHARS#$(rand 32)#" "$REPO/deploy/greenhouse.env.example" > "$ETC/greenhouse.env"
  [[ $SIM -eq 1 ]] && sed -i 's#^GH_HAL=pi#GH_HAL=sim#' "$ETC/greenhouse.env"
  sed -e "s#CHANGE_ME_ROOT#$(rand)#" -e "s#CHANGE_ME_DB#$DB_PW#" "$REPO/deploy/mysql/mysql.env.example" > "$DEST/deploy/mysql/mysql.env"
  cat > "$ETC/node-credentials.txt" <<EOF
# MQTT accounts for the ESP nodes (put these in the node firmware config)
broker: greenhouse.local:1883 (or the Pi's address on the current network)
node_a / $NODE_A
node_b / $NODE_B
EOF
  install -m 600 -o mosquitto -g mosquitto /dev/null /etc/mosquitto/greenhouse.passwd
  mosquitto_passwd -b /etc/mosquitto/greenhouse.passwd greenhouse "$MQ_PW"
  mosquitto_passwd -b /etc/mosquitto/greenhouse.passwd app "$APP_PW"
  mosquitto_passwd -b /etc/mosquitto/greenhouse.passwd node_a "$NODE_A"
  mosquitto_passwd -b /etc/mosquitto/greenhouse.passwd node_b "$NODE_B"
  chown mosquitto:mosquitto /etc/mosquitto/greenhouse.passwd
  chmod 600 "$ETC/greenhouse.env" "$ETC/node-credentials.txt" "$DEST/deploy/mysql/mysql.env" /etc/mosquitto/greenhouse.passwd
  chown greenhouse:greenhouse "$ETC/greenhouse.env"
  echo "new secrets written to $ETC/greenhouse.env (node MQTT passwords in $ETC/node-credentials.txt)"
else
  echo "keeping existing $ETC/greenhouse.env"
fi
[[ -f "$ETC/network.conf" ]] || cp "$REPO/deploy/network/network.conf.example" "$ETC/network.conf"
chmod 600 "$ETC/network.conf"   # holds Wi-Fi and hotspot passwords

say "Mosquitto (1883 for nodes and services, 9001 WebSocket for the app)"
cp "$REPO/deploy/mosquitto/greenhouse.conf" /etc/mosquitto/conf.d/greenhouse.conf
cp "$REPO/deploy/mosquitto/greenhouse.acl" /etc/mosquitto/greenhouse.acl
systemctl enable mosquitto && systemctl restart mosquitto

say "MySQL 8 (Docker)"
mkdir -p /var/lib/greenhouse-mysql
cp "$REPO/deploy/systemd/greenhouse-db.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now greenhouse-db
echo -n "waiting for MySQL"
for _ in $(seq 1 60); do
  docker exec greenhouse-mysql mysqladmin ping -h 127.0.0.1 --silent >/dev/null 2>&1 && break
  echo -n "."; sleep 3
done; echo

say "Database schema and first administrator"
set -a; source "$ETC/greenhouse.env"; set +a
cd "$DEST/controller"
if [[ $SIM -eq 1 ]]; then sudo -E -u greenhouse "$DEST/venv/bin/greenhouse" init-db --sim
else sudo -E -u greenhouse "$DEST/venv/bin/greenhouse" init-db; fi
if [[ -z "$(docker exec greenhouse-mysql sh -c 'mysql -N -u root -p"$MYSQL_ROOT_PASSWORD" greenhouse -e "select count(*) from users"' 2>/dev/null | grep -v '^0$')" ]]; then
  read -rp "Administrator email: " ADMIN_EMAIL
  sudo -E -u greenhouse "$DEST/venv/bin/greenhouse" create-user "$ADMIN_EMAIL" --role admin
fi

say "Command-line helper: sudo ghctl <command>  (e.g. sudo ghctl hw list)"
cat > /usr/local/bin/ghctl <<'EOS'
#!/bin/sh
# Runs the greenhouse command line as the service account, with the service settings loaded.
# `ghctl debug on|off` stops or starts services, so it runs as root (deploy/debug/greenhouse-debug).
if [ "${1:-}" = "debug" ]; then shift; exec /usr/local/sbin/greenhouse-debug "$@"; fi
set -a; . /etc/greenhouse/greenhouse.env; set +a
cd /opt/greenhouse/controller
exec sudo -E -u greenhouse /opt/greenhouse/venv/bin/greenhouse "$@"
EOS
chmod 755 /usr/local/bin/ghctl
install -o root -g root -m 755 "$REPO/deploy/debug/greenhouse-debug" /usr/local/sbin/greenhouse-debug

say "Services"
for u in greenhouse-sensors greenhouse-control greenhouse-api greenhouse-sync greenhouse-simnodes; do
  cp "$REPO/deploy/systemd/$u.service" /etc/systemd/system/
done
cp "$REPO/deploy/network/greenhouse-net" /usr/local/sbin/greenhouse-net
cp "$REPO/deploy/network/greenhouse-net.service" /etc/systemd/system/
# Network helper for the display and the app (Wi-Fi set-up by a signed-in administrator only)
install -o root -g root -m 755 "$REPO/deploy/network/greenhouse-netctl" /usr/local/sbin/greenhouse-netctl
install -o root -g root -m 440 "$REPO/deploy/network/greenhouse-netctl.sudoers" /etc/sudoers.d/greenhouse-netctl
visudo -cf /etc/sudoers.d/greenhouse-netctl >/dev/null || { rm -f /etc/sudoers.d/greenhouse-netctl; echo "sudoers rule rejected"; }
systemctl daemon-reload
systemctl enable --now greenhouse-sensors greenhouse-control greenhouse-api
# enable --now leaves a running service on the old code: restart so the new code and unit settings load
systemctl restart greenhouse-sensors greenhouse-control greenhouse-api
# Debug mode (sudo ghctl debug on): the two units refuse to start while the flag file is there
if [[ -f "$ETC/debug-mode" ]]; then
  echo "DEBUG MODE IS ON: greenhouse-control and greenhouse-sensors stay stopped. Resume with: sudo ghctl debug off"
fi
if [[ $SIM -eq 1 ]]; then systemctl enable --now greenhouse-simnodes; else systemctl disable --now greenhouse-simnodes 2>/dev/null || true; fi
# The cloud server is required: sync always runs and raises an alert until a server is set up.
systemctl enable --now greenhouse-sync
systemctl restart greenhouse-sync

say "Cloud server (required)"
if sudo -E -u greenhouse "$DEST/venv/bin/greenhouse" cloud status | grep -q "NOT SET UP"; then
  read -rp "Cloud server address (e.g. https://greenhouse.example.com; Enter to do it later): " CLOUD_URL
  if [[ -n "$CLOUD_URL" ]]; then
    sudo -E -u greenhouse "$DEST/venv/bin/greenhouse" cloud setup "$CLOUD_URL" || echo "not saved — retry later with: sudo ghctl cloud setup $CLOUD_URL"
  else
    echo "Later: sudo ghctl cloud setup https://<server>   (or the app: More → Settings → Cloud, or the display: Network)"
  fi
else
  sudo -E -u greenhouse "$DEST/venv/bin/greenhouse" cloud status
fi

say "Network fallback (MAgSO Wi-Fi > router > hotspot)"
echo "Edit $ETC/network.conf, then run: sudo $DEST/deploy/network/setup-network.sh && sudo systemctl enable --now greenhouse-net"

say "Kiosk display"
DESK_HOME=$(getent passwd "$DESKTOP_USER" | cut -d: -f6)
if [[ -n "$DESK_HOME" ]]; then
  install -d -o "$DESKTOP_USER" -g "$DESKTOP_USER" "$DESK_HOME/.config/autostart"
  install -o "$DESKTOP_USER" -g "$DESKTOP_USER" -m 644 "$REPO/deploy/kiosk/greenhouse-kiosk.desktop" "$DESK_HOME/.config/autostart/"
  echo "kiosk starts on the next desktop login of $DESKTOP_USER (enable auto-login in raspi-config)"
  # Signs the desktop back in if it dies (an HDMI drop-out crashed labwc on 5 Nov 2026); see kiosk/session-watchdog.sh
  cp "$REPO/deploy/systemd/greenhouse-session-watchdog.service" "$REPO/deploy/systemd/greenhouse-session-watchdog.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now greenhouse-session-watchdog.timer
fi
# People sign in on the display since 14 Dec 2026: the kiosk browser must never offer to save a
# password (the display is shared). Chromium reads managed policies from either folder.
for d in /etc/chromium/policies/managed /etc/chromium-browser/policies/managed; do
  install -d -m 755 "$d"
  install -m 644 "$REPO/deploy/kiosk/chromium-policy.json" "$d/greenhouse-kiosk.json"
done
echo "kiosk browser: password saving and autofill turned off"
# A running kiosk keeps the old page in memory: close its browser so kiosk.sh reopens the new one
if pkill -f -- "--kiosk .*localhost:8000/kiosk" 2>/dev/null; then echo "kiosk browser restarted (back in about 5 s)"; fi

say "Nightly backup"
echo "15 2 * * * root $DEST/deploy/mysql/backup.sh >> /var/log/greenhouse-backup.log 2>&1" > /etc/cron.d/greenhouse-backup

say "Done"
IP=$(hostname -I | awk '{print $1}')
echo "API and app:  http://greenhouse.local:8000   (or http://$IP:8000)"
echo "Kiosk page:   http://localhost:8000/kiosk"
echo "API docs:     http://$IP:8000/docs"
echo "Check:        systemctl status 'greenhouse-*'   ·   journalctl -u greenhouse-control -f"
echo "Debug mode:   sudo ghctl debug on | off   (control and sensors stopped, also after a restart)"

#!/usr/bin/env bash
set -euo pipefail

# SAT Scrim Studio - Oracle Cloud Always Free (Ubuntu 22.04 / 24.04) 7/24 Setup
# Usage: sudo bash /tmp/oracle-setup.sh [PUBLIC_IP]

APP_DIR="/opt/sat-scrim-studio"
REPO_URL="https://github.com/orkundias-web/orkunxl-scrim-bot.git"
APP_USER="${SUDO_USER:-ubuntu}"
if ! id "$APP_USER" >/dev/null 2>&1; then
  APP_USER="ubuntu"
fi

echo "==> [1/6] Sistem paketleri hazirlaniyor..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https

# Node.js 22 LTS
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 20 ]; then
  echo "==> [2/6] Node.js 22 LTS kuruluyor..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
else
  echo "==> [2/6] Node.js mevcut: $(node -v)"
fi

# Caddy (otomatik HTTPS)
if ! command -v caddy >/dev/null 2>&1; then
  echo "==> [3/6] Caddy (HTTPS Proxy) kuruluyor..."
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
else
  echo "==> [3/6] Caddy mevcut."
fi

# Oracle Ubuntu guvenlik duvari portlari (80 & 443)
echo "==> [4/6] 80 ve 443 portlari aciliyor..."
for PORT in 80 443; do
  if ! iptables -C INPUT -p tcp --dport "$PORT" -j ACCEPT >/dev/null 2>&1; then
    iptables -I INPUT 6 -m state --state NEW -p tcp --dport "$PORT" -j ACCEPT 2>/dev/null \
      || iptables -I INPUT -p tcp --dport "$PORT" -j ACCEPT
  fi
done
if command -v netfilter-persistent >/dev/null 2>&1; then
  netfilter-persistent save >/dev/null 2>&1 || true
elif [ -d /etc/iptables ]; then
  iptables-save > /etc/iptables/rules.v4 || true
fi
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null 2>&1 || true
  ufw allow 443/tcp >/dev/null 2>&1 || true
fi

# Uygulama kodu ve veriler
echo "==> [5/6] Uygulama kodu ve veriler kuruluyor ($APP_DIR)..."
mkdir -p "$APP_DIR"
if [ -f /tmp/sat-app.tar.gz ]; then
  tar -xzf /tmp/sat-app.tar.gz -C "$APP_DIR"
  rm -f /tmp/sat-app.tar.gz
elif [ -d "$APP_DIR/.git" ]; then
  git config --global --add safe.directory "$APP_DIR" || true
  git -C "$APP_DIR" fetch origin
  git -C "$APP_DIR" reset --hard origin/master
else
  git clone "$REPO_URL" "$APP_DIR"
fi

mkdir -p "$APP_DIR/data/logos"
if [ -f /tmp/sat-env ]; then
  mv /tmp/sat-env "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
fi
if [ -f /tmp/sat-store.json ]; then
  mv /tmp/sat-store.json "$APP_DIR/data/store.json"
fi
if [ -f /tmp/sat-logos.tar.gz ]; then
  tar -xzf /tmp/sat-logos.tar.gz -C "$APP_DIR/data/logos"
  rm -f /tmp/sat-logos.tar.gz
fi
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

sudo -u "$APP_USER" bash -lc "cd '$APP_DIR' && npm install --omit=dev"

# Systemd 7/24 servis
cat >/etc/systemd/system/sat-scrim-studio.service <<EOF
[Unit]
Description=SAT Scrim Studio & Discord Bot (7/24)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm run start
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now sat-scrim-studio
systemctl restart sat-scrim-studio

# Caddy HTTPS (sslip.io)
echo "==> [6/6] HTTPS (Caddy + sslip.io) ayarlaniyor..."
PUBLIC_IP="${1:-}"
if [ -z "$PUBLIC_IP" ]; then
  PUBLIC_IP="$(curl -fsS --max-time 8 https://api.ipify.org || curl -fsS --max-time 8 https://ifconfig.me)"
fi
SSLIP_HOST="$(echo "$PUBLIC_IP" | tr '.' '-').sslip.io"

cat >/etc/caddy/Caddyfile <<EOF
$SSLIP_HOST {
    reverse_proxy 127.0.0.1:3000
}
EOF

systemctl enable caddy
systemctl reload caddy || systemctl restart caddy

echo ""
echo "========================================================="
echo "KURULUM TAMAMLANDI!"
echo "Backend HTTPS : https://$SSLIP_HOST"
echo "Servis Durumu : $(systemctl is-active sat-scrim-studio)"
echo "Loglar        : journalctl -u sat-scrim-studio -f"
echo "========================================================="

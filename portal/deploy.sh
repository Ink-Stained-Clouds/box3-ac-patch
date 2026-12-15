#!/bin/sh
# Deploy 48080 portal: login hub. Play/Creator open on 33121/33127, no iframe.
set -eu

PUBLIC_IP="${PUBLIC_IP:?set PUBLIC_IP to the server public address}"
HERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

mkdir -p /var/www/html /etc/nginx/snippets /etc/nginx/conf.d
cp -f "$HERE/index.html" /var/www/html/index.html
rm -f /var/www/html/box-chrome.css /var/www/html/box-chrome.js
cp -f "$HERE/nginx-map.conf" /etc/nginx/conf.d/box-portal-map.conf
sed "s/__PUBLIC_IP__/${PUBLIC_IP}/g" "$HERE/proxy-params.conf" > /etc/nginx/snippets/box-proxy.conf
cp -f "$HERE/nginx.conf" /etc/nginx/sites-available/default
nginx -t
nginx -s reload
echo "portal deployed: http://${PUBLIC_IP}:48080/"

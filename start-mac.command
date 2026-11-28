#!/bin/bash
cd "$(dirname "$0")"

# Double-clicked scripts don't always get your normal PATH, so add the usual Node install locations
export PATH="/usr/local/bin:/opt/homebrew/bin:/opt/local/bin:$HOME/.volta/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1; fi

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "Node.js is not installed on this Mac."
  echo ""
  echo "  1. Go to https://nodejs.org and download the LTS installer (.pkg)"
  echo "  2. Run the installer"
  echo "  3. Double-click start-mac.command again"
  echo ""
  open "https://nodejs.org/en/download" 2>/dev/null
  read -n 1 -s -r -p "Press any key to close..."
  exit 1
fi

echo "Using Node $(node --version) at $(command -v node)"
while true; do
  node server.js
  echo "Signage tool stopped - restarting in 5 seconds... (close this window to stop it)"
  sleep 5
done

#!/usr/bin/env bash
# Checks `iris service` with the real `systemctl --user` (issue #80). The
# tests of iris-service use no service manager. Runs only on a CI runner,
# because it installs and removes the service of the user.
#
# Usage: systemd-service.sh <path of the iris program>
set -euo pipefail

if [ "${GITHUB_ACTIONS:-}" != "true" ]; then
  echo "This check changes the Iris service of the user. It runs only in GitHub Actions." >&2
  exit 1
fi

XDG_RUNTIME_DIR="/run/user/$(id -u)"
export XDG_RUNTIME_DIR
bin="$HOME/.local/bin/iris"

fail() {
  echo "FAILED: $1" >&2
  systemctl --user --no-pager status iris >&2 || true
  exit 1
}
# Tries a command for 30 seconds.
wait_for() {
  for _ in $(seq 60); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  return 1
}
active() { [ "$(systemctl --user is-active iris)" = active ]; }
answers() { curl -fsS http://127.0.0.1:4800/; }
pid() { systemctl --user show -p MainPID --value iris; }

# A runner has no login session, so lingering starts the user manager.
sudo loginctl enable-linger "$USER"
wait_for systemctl --user show-environment || fail "no user manager"
install -D "$1" "$bin"

"$bin" service install
wait_for active || fail "the install did not start the service"
wait_for answers || fail "the engine does not answer"
[ "$(systemctl --user is-enabled iris)" = enabled ] || fail "the service is not enabled"

old="$(pid)"
kill -9 "$old"
restarted() { active && [ "$(pid)" != "$old" ] && [ "$(pid)" != 0 ]; }
wait_for restarted || fail "systemd did not start the engine again"
wait_for answers || fail "the engine does not answer after its new start"

"$bin" service install
wait_for active || fail "a second install did not leave the service active"
wait_for answers || fail "the engine does not answer after a second install"

"$bin" service remove
if active; then fail "the remove did not stop the service"; fi
[ ! -e "$HOME/.config/systemd/user/iris.service" ] || fail "the remove left the service file"
echo "systemd service: ok"

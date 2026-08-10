#!/bin/sh
set -eu

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
health_script="$script_dir/clamav-ready-health"
test_root=$(mktemp -d)
trap 'rm -rf "$test_root"' EXIT HUP INT TERM

cat >"$test_root/clamdscan" <<'EOF'
#!/bin/sh
if [ "${1:-}" = "--reload" ]; then
  : >"$TEST_RELOAD_MARKER"
  exit "${TEST_RELOAD_EXIT:-0}"
fi
printf '%s\n' "$TEST_DAEMON_VERSION"
EOF
cat >"$test_root/freshclam" <<'EOF'
#!/bin/sh
printf '%s\n' "$TEST_DISK_VERSION"
EOF
chmod 0555 "$test_root/clamdscan" "$test_root/freshclam"

run_case() {
  name=$1
  expected_status=$2
  expected_reload=$3
  daemon_version=$4
  disk_version=$5
  reload_exit=${6:-0}
  marker="$test_root/$name.reload"
  rm -f "$marker"

  set +e
  PATH="$test_root:$PATH" \
    TEST_DAEMON_VERSION="$daemon_version" \
    TEST_DISK_VERSION="$disk_version" \
    TEST_RELOAD_MARKER="$marker" \
    TEST_RELOAD_EXIT="$reload_exit" \
    "$health_script" >/dev/null 2>&1
  status=$?
  set -e

  if [ "$status" -ne "$expected_status" ]; then
    echo "$name: expected exit $expected_status, got $status" >&2
    exit 1
  fi
  if [ "$expected_reload" = yes ] && [ ! -f "$marker" ]; then
    echo "$name: expected a reload request" >&2
    exit 1
  fi
  if [ "$expected_reload" = no ] && [ -f "$marker" ]; then
    echo "$name: unexpected reload request" >&2
    exit 1
  fi
}

run_case equal 0 no \
  'ClamAV 1.5.3/28082/Tue Aug 4 06:24:26 2026' \
  'ClamAV 1.5.3/28082/Tue Aug 4 06:24:26 2026'
run_case daemon_behind 1 yes \
  'ClamAV 1.5.3/28080/Sun Aug 2 06:24:19 2026' \
  'ClamAV 1.5.3/28082/Tue Aug 4 06:24:26 2026'
run_case daemon_ahead 1 no \
  'ClamAV 1.5.3/28083/Wed Aug 5 06:24:26 2026' \
  'ClamAV 1.5.3/28082/Tue Aug 4 06:24:26 2026'
run_case invalid_daemon 1 no \
  'ClamAV 1.5.3/not-a-number/Tue Aug 4 06:24:26 2026' \
  'ClamAV 1.5.3/28082/Tue Aug 4 06:24:26 2026'
run_case invalid_disk 1 no \
  'ClamAV 1.5.3/28082/Tue Aug 4 06:24:26 2026' \
  'ClamAV 1.5.3/not-a-number/Tue Aug 4 06:24:26 2026'
run_case reload_failure 1 yes \
  'ClamAV 1.5.3/28080/Sun Aug 2 06:24:19 2026' \
  'ClamAV 1.5.3/28082/Tue Aug 4 06:24:26 2026' 1

echo 'clamav-ready-health: 6 cases passed'

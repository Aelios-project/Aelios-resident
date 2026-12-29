#!/usr/bin/env bash
# Every test in docs/testing.md, each Worker stage on a fresh local Worker, with a one-line result per test.
# Usage: TEST_JOBS=4 bash test/all.sh [name...]   (names as listed in the summary, e.g. main web chat-search)
# Needs `npm ci` first, and a Chrome for the *-browser tests: without one they are listed as skipped, not as passed.
# Not run: crash-1/crash-2 (watched by hand) and machine-e2e (needs the desktop runner).
cd "$(dirname "$0")/.." || exit 1

JOBS=${TEST_JOBS:-${JOBS:-4}}
if ! [[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || ! [ "$JOBS" -gt 0 ] 2>/dev/null; then
  echo 'TEST_JOBS must be a positive integer.' >&2
  exit 2
fi
WORKER_PORT_BASE=${WORKER_PORT_BASE:-18787}
MOCK_PORT_BASE=${MOCK_PORT_BASE:-19999}
INSPECTOR_PORT_BASE=${INSPECTOR_PORT_BASE:-19229}
for var in WORKER_PORT_BASE MOCK_PORT_BASE INSPECTOR_PORT_BASE; do
  if ! [[ "${!var}" =~ ^[1-9][0-9]{0,4}$ ]] || [ "${!var}" -gt 65535 ]; then
    printf '%s must be a valid TCP port.\n' "$var" >&2
    exit 2
  fi
done
DIR=$(mktemp -d "${TMPDIR:-/tmp}/resident-tests-XXXXXX") || exit 1
mkdir -p "$DIR/preflight" "$DIR/offline" "$DIR/results" || exit 1
export NO_PROXY=127.0.0.1,localhost
ONLY=" $* "

SKIPPED=()

want() { [ "$ONLY" = '  ' ] || [[ "$ONLY" == *" $1 "* ]]; }
note() {
  local status=$1 name=$2 log=$3 kind=$4
  if [ "$status" -eq 0 ] && [ "$kind" = offline ] && grep -q '^SKIP ' "$log"; then
    SKIPPED+=("$name")
    printf 'skip  %s  (%s)\n' "$name" "$(grep -m1 '^SKIP ' "$log" | cut -c6-)"
  elif [ "$status" -eq 0 ]; then
    printf 'ok    %s\n' "$name"
  else
    printf '%s\n' "$name" > "$DIR/results/$kind-$name.fail" || RUNNER_FAILED=1
    printf 'FAIL  %s  (%s)\n' "$name" "$log"
  fi
}

TIMEOUT=()
if command -v timeout >/dev/null 2>&1; then
  TIMEOUT=(timeout 900)
elif command -v gtimeout >/dev/null 2>&1; then
  TIMEOUT=(gtimeout 900)
fi

# Service and test commands have their own groups so teardown also reaches workerd and other children.
signal_tree() {
  local signal=$1 pid=$2 child
  for child in $(pgrep -P "$pid"); do
    signal_tree "$signal" "$child"
  done
  kill "-$signal" "$pid" 2>/dev/null || true
}

stop_process() {
  local pid=$1 deadline=$((SECONDS + 5))
  [ -n "$pid" ] || return 0
  kill -TERM -- -"$pid" 2>/dev/null || signal_tree TERM "$pid"
  while kill -0 -- -"$pid" 2>/dev/null || kill -0 "$pid" 2>/dev/null; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      kill -KILL -- -"$pid" 2>/dev/null || signal_tree KILL "$pid"
      break
    fi
    sleep 0.1
  done
  wait "$pid" 2>/dev/null || true
}

TEST_PID=
RUNNER_FAILED=0
ACTIVE_PIDS=()
cleanup() {
  trap '' HUP INT TERM
  local pid
  for pid in "${ACTIVE_PIDS[@]}"; do
    kill -TERM "$pid" 2>/dev/null || true
  done
  stop_process "$TEST_PID"
  for pid in "${ACTIVE_PIDS[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

run_test() {
  local log=$1 status
  shift
  set -m
  "${TIMEOUT[@]}" "$@" > "$log" 2>&1 &
  TEST_PID=$!
  set +m
  wait "$TEST_PID"
  status=$?
  if kill -0 -- -"$TEST_PID" 2>/dev/null; then stop_process "$TEST_PID"; fi
  TEST_PID=
  return "$status"
}

check() {
  local kind=$1 name=$2 log="$DIR/$1/$2.log"
  shift 2
  run_test "$log" "$@"
  note "$?" "$name" "$log" "$kind"
}

want typecheck && check preflight typecheck npm run -s typecheck
want arch-check && check preflight arch-check npm run -s arch:check
for file in test/*.mjs; do
  name=${file#test/}; name=${name%.mjs}
  case $name in run|mock-server|zip|machine-e2e|*-worker|letter-failures|native-tasks) continue ;; esac
  want "$name" && check offline "$name" node "$file"
done

# Require the launched process to announce readiness, so a busy port cannot pass the probe.
wait_for_server() {
  local pid=$1 url=$2 log=$3 ready=$4 interval=$5 deadline=$((SECONDS + $6))
  while kill -0 "$pid" 2>/dev/null && [ "$SECONDS" -lt "$deadline" ]; do
    if grep -Fq "$ready" "$log" && curl --noproxy '*' -fsS -o /dev/null -m 1 "$url" 2>/dev/null; then
      return 0
    fi
    sleep "$interval"
  done
  return 1
}

start_mock() {
  local log="$DIR/mock-$1.log"
  set -m
  node test/mock-server.mjs > "$log" 2>&1 &
  mock_pid=$!
  set +m
  wait_for_server "$mock_pid" "$MOCK_URL/__log" "$log" "mock on $MOCK_PORT" 0.1 5
}

start_worker() {
  local name=$1 log="$DIR/wrangler-$1.log"
  shift
  # The mock's address is not known where the stages are listed.
  [ "$name" != update ] || set -- "$@" --var "RESIDENT_UPSTREAM_URL:$MOCK_URL/o/resident"
  # Stage flags come last so that no-model can clear AELIOS_URL.
  set -m
  FORCE_COLOR=0 WRANGLER_LOG=info npx wrangler dev --config wrangler.test.jsonc --ip 127.0.0.1 --port "$WORKER_PORT" --inspector-port "$inspector_port" \
    --persist-to "$state" --var "AELIOS_URL:$MOCK_URL" --var "TG_API_BASE:$MOCK_URL" \
    --var "CLOUD_TASK_API_BASE:$MOCK_URL" "$@" > "$log" 2>&1 &
  wrangler_pid=$!
  set +m
  wait_for_server "$wrangler_pid" "$WORKER_URL/" "$log" "Ready on $WORKER_URL" 0.25 150
}

stop_worker() {
  stop_process "$wrangler_pid"
  wrangler_pid=
  local deadline=$((SECONDS + 10))
  while curl --noproxy '*' -s -o /dev/null -m 1 "$WORKER_URL/"; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 0.2
  done
  return 0
}

clean_stage() {
  trap '' HUP INT TERM
  stop_process "$TEST_PID"
  stop_process "$wrangler_pid"
  stop_process "$mock_pid"
}

worker_step() {
  local name=$1 command=$2 log="$DIR/$1.log" status
  shift 2
  if start_worker "$name" "$@"; then
    run_test "$log" bash -c "$command"
    status=$?
    if ! stop_worker; then
      printf 'Worker did not stop. See %s/wrangler-%s.log\n' "$DIR" "$name" >> "$log"
      note 1 "$name" "$log" worker
      return 1
    fi
  else
    printf 'Worker did not start. See %s/wrangler-%s.log\n' "$DIR" "$name" > "$log"
    stop_process "$wrangler_pid"
    wrangler_pid=
    status=1
  fi
  note "$status" "$name" "$log" worker
}

run_stage() {
  local index=$1 name=$2 first=$3 second=$4
  shift 4
  local state="$DIR/state-$name" inspector_port
  mock_pid= wrangler_pid=
  trap clean_stage EXIT
  trap 'exit 129' HUP
  trap 'exit 143' TERM
  local WORKER_PORT=$((WORKER_PORT_BASE + index)) MOCK_PORT=$((MOCK_PORT_BASE + index))
  inspector_port=$((INSPECTOR_PORT_BASE + index))
  local WORKER_URL="http://127.0.0.1:$WORKER_PORT" MOCK_URL="http://127.0.0.1:$MOCK_PORT"
  export WORKER_PORT MOCK_PORT WORKER_URL MOCK_URL
  export TEST_WORKER="$WORKER_URL" TEST_BASE_URL="$WORKER_URL"

  local label=$name log
  [ -z "$second" ] || label="$name-1"
  if ! start_mock "$name"; then
    log="$DIR/$label.log"
    printf 'Mock server did not start. See %s/mock-%s.log\n' "$DIR" "$name" > "$log"
    note 1 "$label" "$log" worker
    if [ -n "$second" ]; then
      log="$DIR/$name-2.log"
      cp "$DIR/$label.log" "$log"
      note 1 "$name-2" "$log" worker
    fi
    return "$RUNNER_FAILED"
  fi
  if worker_step "$label" "$first" "$@"; then
    [ -z "$second" ] || worker_step "$name-2" "$second" "$@"
  elif [ -n "$second" ]; then
    log="$DIR/$name-2.log"
    printf 'Previous Worker did not stop. See %s/%s.log\n' "$DIR" "$label" > "$log"
    note 1 "$name-2" "$log" worker
  fi
  return "$RUNNER_FAILED"
}

reap_stages() {
  local pid
  local running=()
  for pid in "${ACTIVE_PIDS[@]}"; do
    if kill -0 "$pid" 2>/dev/null; then
      running+=("$pid")
    else
      wait "$pid" || RUNNER_FAILED=1
    fi
  done
  ACTIVE_PIDS=("${running[@]}")
}

STAGE_INDEX=0
queue_stage() {
  local index=$STAGE_INDEX
  STAGE_INDEX=$((STAGE_INDEX + 1))
  want "$1" || return 0
  if [ "$((WORKER_PORT_BASE + index))" -gt 65535 ] || [ "$((MOCK_PORT_BASE + index))" -gt 65535 ] || [ "$((INSPECTOR_PORT_BASE + index))" -gt 65535 ]; then
    printf 'Port range exceeded for %s.\n' "$1" >&2
    exit 2
  fi
  while [ "${#ACTIVE_PIDS[@]}" -ge "$JOBS" ]; do
    reap_stages
    [ "${#ACTIVE_PIDS[@]}" -lt "$JOBS" ] || sleep 0.2
  done
  ( run_stage "$index" "$@" ) &
  if [ "$JOBS" -eq 1 ]; then
    ACTIVE_PIDS=("$!")
    wait "$!" || RUNNER_FAILED=1
    ACTIVE_PIDS=()
  else
    ACTIVE_PIDS+=("$!")
  fi
}

fresh() { local name=$1 command=$2; shift 2; queue_stage "$name" "$command" '' "$@"; }
pair() { queue_stage "$@"; }

# Start longer stages first so a short stage can fill a free slot while they run.
for stage in web tasks main; do fresh "$stage" "node test/run.mjs $stage"; done
pair mcp "node test/run.mjs mcp" "node test/run.mjs mcp-2"
fresh playground "node test/run.mjs playground"
fresh works-worker "node test/run.mjs works"
fresh proactive-call-worker "node test/proactive-call-worker.mjs" --var ALARM_MINUTE_SECONDS:0.5 --var PROACTIVE_CALL_RING_SECONDS:3 --var PROACTIVE_CALL_ONLINE_SECONDS:2
pair native-tasks "node test/native-tasks.mjs first" "node test/native-tasks.mjs restart"
for stage in voice wecom residents apply-all group stickers tasks-roles; do fresh "$stage" "node test/run.mjs $stage"; done
pair wecom-hold "node test/run.mjs wecom-hold-1" "node test/run.mjs wecom-hold-2" --var WECOM_HOLD_SECONDS:30
pair letter-restart "node test/letter-failures.mjs restart-1" "node test/letter-failures.mjs restart-2"
fresh letter-failures "node test/letter-failures.mjs"
pair voice-design-recovery "node test/run.mjs voice-design-recovery-1" "node test/run.mjs voice-design-recovery-2"
pair cache-history-worker "node test/cache-history-worker.mjs first" "node test/cache-history-worker.mjs restart"
pair gpt-aside-worker "node test/gpt-aside-worker.mjs first" "node test/gpt-aside-worker.mjs restart" --var DEBOUNCE_SECONDS:0.1
pair gpt-session-worker "node test/gpt-session-worker.mjs first" "node test/gpt-session-worker.mjs restart"
fresh heartbeat "node test/run.mjs heartbeat" --var LETTER_IDLE_MINUTES:0.05 --var LETTER_TOKEN_THRESHOLD:100000 --var ALARM_MINUTE_SECONDS:0.05
fresh checkin "node test/run.mjs checkin" --var "CHECKIN_SCHEDULE:every 1 minute"
fresh idle "node test/run.mjs idle" --var LETTER_IDLE_MINUTES:0.05
fresh alarms "node test/run.mjs alarms" --var ALARM_MINUTE_SECONDS:0.05
fresh tasks-quiet "node test/run.mjs tasks-quiet" --var CLOUD_TASK_QUIET_MINUTES:0.05
fresh alarm-activity-worker "node test/alarm-activity-worker.mjs" --var ALARM_MINUTE_SECONDS:0.5
fresh stall "node test/run.mjs stall" --var CHAT_STALL_SECONDS:2
fresh update "node test/run.mjs update"
fresh models "node test/run.mjs models"
fresh model-failure "node test/run.mjs model-failure"
fresh telegram "node test/run.mjs telegram" --var TG_BOT_TOKEN: --var TG_WEBHOOK_SECRET:
fresh menu "node test/run.mjs menu" --var TG_BOT_TOKEN: --var TG_WEBHOOK_SECRET: --local-upstream resident.test --upstream-protocol https
fresh mcp-cimd "node test/run.mjs mcp-cimd" --local-upstream resident.test --upstream-protocol https
for stage in voice-design sites; do fresh "$stage" "node test/run.mjs $stage"; done
fresh migrate "node test/run.mjs migrate" --var MODEL:fake
fresh no-model "node test/run.mjs no-model" --var AELIOS_URL:
for stage in history-worker box-worker chat-stop-worker chat-permissions-worker context-window-worker; do fresh "$stage" "node test/$stage.mjs"; done
fresh native-push-worker "node test/native-push-worker.mjs" --var FCM_SERVICE_ACCOUNT:not-json
fresh mini-app-worker "node test/mini-app.mjs worker"
fresh home-screen-worker "node test/home-screen.mjs worker"

for pid in "${ACTIVE_PIDS[@]}"; do wait "$pid" || RUNNER_FAILED=1; done
ACTIVE_PIDS=()

FAILED=()
for result in "$DIR"/results/*.fail; do
  [ -f "$result" ] || continue
  IFS= read -r name < "$result"
  FAILED+=("$name")
done
printf '\n'
if [ "$RUNNER_FAILED" -ne 0 ]; then
  echo "A test process exited unexpectedly (logs in $DIR)" >&2
fi
if [ "${#SKIPPED[@]}" -ne 0 ]; then
  echo "${#SKIPPED[@]} skipped, not tested: ${SKIPPED[*]}"
fi
if [ "${#FAILED[@]}" -ne 0 ]; then
  echo "${#FAILED[@]} failed: ${FAILED[*]} (logs in $DIR)"
  exit 1
fi
[ "$RUNNER_FAILED" -eq 0 ] || exit 1
if [ "${#SKIPPED[@]}" -ne 0 ]; then
  echo "NOT a full run: the rest passed, ${#SKIPPED[@]} skipped (logs in $DIR)"
else
  echo "all passed (logs in $DIR)"
fi

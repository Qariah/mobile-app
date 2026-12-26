# shellcheck shell=bash
# @ai
#
# scripts/lib/env.sh — the one loader for the local settings of a Qariah shell script.
# The shell twin of scripts/lib/env.mjs: read that file for the rule. In short:
#
#   1. A value that is already in the environment wins (`op-auto run`, CI, or
#      qariah_vault_load below).
#   2. Else the value comes from `.env.local` of the checkout that holds this file.
#   3. Else from `.env.local` of the main checkout.
#   4. Else from the 1Password vault (secrets phase 4, work order #1836): with the
#      default files only, qariah_load_env calls qariah_vault_load when no file
#      was read, or when a name that it was asked for is still empty.
#
# An empty value counts as no value. QARIAH_ENV_FILES (a `:`-separated list; an
# empty string = no file) replaces step 2 and step 3.
#
# Use:
#   . "$REPO_ROOT/scripts/lib/env.sh"
#   qariah_load_env                      # fill every name in the files
#   qariah_load_env NAME1 NAME2          # fill only these names
#   qariah_require_env NAME1 NAME2 || exit 1
#
# The file is PARSED, never sourced, with the same rules as env.mjs parseEnvText():
# `NAME=value`, an optional `export`, optional quotes, an optional ` # comment`,
# the last line for a name wins, a leading unquoted `~` is $HOME. So the file
# can run no command.
# It works in the macOS bash 3.2: no associative arrays.
# After a call, QARIAH_ENV_SET holds the names that the call filled (space-separated)
# and QARIAH_ENV_READ the files that it read (`:`-separated). Nothing prints a value.

_qariah_env_here="$(CDPATH="" cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The files to read, one path on each line.
qariah_env_files() {
  if [ -n "${QARIAH_ENV_FILES+x}" ]; then
    local _qe_rest="$QARIAH_ENV_FILES" _qe_f
    while [ -n "$_qe_rest" ]; do
      _qe_f="${_qe_rest%%:*}"
      [ "$_qe_f" = "$_qe_rest" ] && _qe_rest="" || _qe_rest="${_qe_rest#*:}"
      [ -n "$_qe_f" ] && printf '%s\n' "$_qe_f"
    done
    return 0
  fi
  local _qe_top _qe_common
  _qe_top="$(git -C "$_qariah_env_here" rev-parse --show-toplevel 2>/dev/null)" ||
    _qe_top="$(CDPATH="" cd "$_qariah_env_here/../.." && pwd)"
  printf '%s\n' "$_qe_top/.env.local"
  _qe_common="$(git -C "$_qariah_env_here" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || _qe_common=""
  if [ -n "$_qe_common" ] && [ "$(dirname "$_qe_common")" != "$_qe_top" ]; then
    printf '%s\n' "$(dirname "$_qe_common")/.env.local"
  fi
}

# The value part of one line (the text after `=`), as env.mjs parseEnvText() reads it.
_qariah_env_value() {
  local _qe_raw="$1"
  _qe_raw="${_qe_raw%"${_qe_raw##*[![:space:]]}"}"
  if [[ $_qe_raw =~ ^\"(.*)\"$ ]] || [[ $_qe_raw =~ ^\'(.*)\'$ ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
    return 0
  fi
  case "$_qe_raw" in
    *[[:space:]]\#*)
      _qe_raw="${_qe_raw%%[[:space:]]#*}"
      _qe_raw="${_qe_raw%"${_qe_raw##*[![:space:]]}"}"
      ;;
  esac
  if [[ $_qe_raw =~ ^\"(.*)\"$ ]] || [[ $_qe_raw =~ ^\'(.*)\'$ ]]; then
    printf '%s' "${BASH_REMATCH[1]}"
    return 0
  fi
  # The shell expands a leading `~` in an assignment; so does this parser.
  case "$_qe_raw" in
    "~" | "~/"*) _qe_raw="$HOME${_qe_raw#\~}" ;;
  esac
  printf '%s' "$_qe_raw"
}

# Print the final NAME=value pairs of one file (the last line for a name wins;
# an empty value removes the name). Used only inside this file.
_qariah_env_parse() {
  local _qe_file="$1" _qe_line _qe_name _qe_val _qe_i _qe_n=0 _qe_found
  local -a _qe_names=() _qe_vals=()
  local _qe_re='^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=[[:space:]]*(.*)$'
  while IFS= read -r _qe_line || [ -n "$_qe_line" ]; do
    _qe_line="${_qe_line%$'\r'}"
    [[ $_qe_line =~ $_qe_re ]] || continue
    _qe_name="${BASH_REMATCH[2]}"
    _qe_val="$(_qariah_env_value "${BASH_REMATCH[3]}")"
    _qe_found=-1
    _qe_i=0
    while [ "$_qe_i" -lt "$_qe_n" ]; do
      [ "${_qe_names[$_qe_i]}" = "$_qe_name" ] && _qe_found=$_qe_i
      _qe_i=$((_qe_i + 1))
    done
    if [ "$_qe_found" -ge 0 ]; then
      _qe_vals[$_qe_found]="$_qe_val"
    else
      _qe_names[$_qe_n]="$_qe_name"
      _qe_vals[$_qe_n]="$_qe_val"
      _qe_n=$((_qe_n + 1))
    fi
  done <"$_qe_file"
  _qe_i=0
  while [ "$_qe_i" -lt "$_qe_n" ]; do
    [ -n "${_qe_vals[$_qe_i]}" ] && printf '%s=%s\n' "${_qe_names[$_qe_i]}" "${_qe_vals[$_qe_i]}"
    _qe_i=$((_qe_i + 1))
  done
  return 0
}

# Fill the environment from the files. A name with a value keeps it.
qariah_load_env() {
  local _qe_file _qe_pair _qe_name _qe_val _qe_want _qe_w
  QARIAH_ENV_SET=""
  QARIAH_ENV_READ=""
  while IFS= read -r _qe_file; do
    [ -f "$_qe_file" ] && [ -r "$_qe_file" ] || continue
    QARIAH_ENV_READ="${QARIAH_ENV_READ:+$QARIAH_ENV_READ:}$_qe_file"
    while IFS= read -r _qe_pair; do
      _qe_name="${_qe_pair%%=*}"
      _qe_val="${_qe_pair#*=}"
      if [ "$#" -gt 0 ]; then
        _qe_want=0
        for _qe_w in "$@"; do [ "$_qe_w" = "$_qe_name" ] && _qe_want=1; done
        [ "$_qe_want" = 1 ] || continue
      fi
      [ -n "${!_qe_name:-}" ] && continue
      export "$_qe_name=$_qe_val"
      QARIAH_ENV_SET="${QARIAH_ENV_SET:+$QARIAH_ENV_SET }$_qe_name"
    done < <(_qariah_env_parse "$_qe_file")
  done < <(qariah_env_files)
  # Step 4: the vault, only with the default files (QARIAH_ENV_FILES unset), and in
  # a test runner only with a fake CLI (QARIAH_OP).
  if [ -z "${QARIAH_ENV_FILES+x}" ] &&
    { [ -z "${NODE_TEST_CONTEXT:-}${JEST_WORKER_ID:-}" ] || [ -n "${QARIAH_OP:-}" ]; }; then
    local _qe_ask=0
    if [ "$#" -gt 0 ]; then
      for _qe_w in "$@"; do [ -n "${!_qe_w:-}" ] || _qe_ask=1; done
    elif [ -z "$QARIAH_ENV_READ" ]; then
      _qe_ask=1
    fi
    if [ "$_qe_ask" = 1 ]; then
      qariah_vault_load || true
      [ -n "$QARIAH_VAULT_SET" ] && QARIAH_ENV_SET="${QARIAH_ENV_SET:+$QARIAH_ENV_SET }$QARIAH_VAULT_SET"
    fi
  fi
  return 0
}

# qariah_load_env NAME..., then return 1 when a name still has no value.
# The message names the settings and the files; it holds no value.
qariah_require_env() {
  qariah_load_env "$@"
  local _qe_missing="" _qe_n
  for _qe_n in "$@"; do
    [ -n "${!_qe_n:-}" ] || _qe_missing="${_qe_missing:+$_qe_missing, }$_qe_n"
  done
  if [ -n "$_qe_missing" ]; then
    local _qe_looked="${QARIAH_ENV_READ//:/, }"
    echo "Missing $_qe_missing. Looked in: the environment, ${_qe_looked:-no file}." >&2
    return 1
  fi
  return 0
}

# Fill the environment from the 1Password vault, before the files (phase 2 of the
# move off .env.local, 2026-12-04). One `op run` of the read-only service account =
# one request (the account limit is 1,000 requests a day).
#   QARIAH_ENV_OP  the map NAME=op://… (default: ~/.config/qariah/env.op)
#   QARIAH_OP      the CLI (default: op-auto on PATH, else ~/.claude/bin/op-auto)
#   QARIAH_VAULT=0 turns the vault off.
# Only the names in the map are filled, and a name with a value keeps it. A leading
# `~` is $HOME, as in the files (the vault stores the text of .env.local).
# The values go through a pipe into this shell; nothing prints a value.
#
# Return: 0 = the vault answered. 1 = no vault here (no map, no CLI, or off): a
# CI job or a cloud session. 2 = the CLI failed (no network, a bad token).
# After a call, QARIAH_VAULT_SET holds the names that the call filled.
#
#   qariah_vault_load || rc=$?        # then qariah_load_env fills the rest
qariah_vault_load() {
  QARIAH_VAULT_SET=""
  [ "${QARIAH_VAULT:-1}" = 0 ] && return 1
  # Asked already in this shell or by a parent: its values are in the environment.
  case "${QARIAH_VAULT_ASKED:-}" in 0) return 0 ;; 2) return 2 ;; esac
  local _qe_map="${QARIAH_ENV_OP:-$HOME/.config/qariah/env.op}" _qe_op="${QARIAH_OP:-}"
  [ -n "$_qe_op" ] || _qe_op="$(command -v op-auto 2>/dev/null || true)"
  [ -n "$_qe_op" ] || _qe_op="$HOME/.claude/bin/op-auto"
  _qe_op="$(command -v "$_qe_op" 2>/dev/null || true)"
  [ -n "$_qe_op" ] && [ -r "$_qe_map" ] || return 1

  local _qe_names=" " _qe_line _qe_re='^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*='
  while IFS= read -r _qe_line || [ -n "$_qe_line" ]; do
    [[ $_qe_line =~ $_qe_re ]] && _qe_names="$_qe_names${BASH_REMATCH[1]} "
  done <"$_qe_map"

  # The last record is a marker: it arrives only when `op run` started the command
  # and `env` ended well. Nothing is exported before it arrives.
  local _qe_kv _qe_name _qe_val _qe_ok=0 _qe_n=0 _qe_i=0 _qe_mark="QARIAH_VAULT_MARK_$$=ok"
  local -a _qe_vnames=() _qe_vvals=()
  while IFS= read -r -d '' _qe_kv; do
    if [ "$_qe_kv" = "$_qe_mark" ]; then
      _qe_ok=1
      continue
    fi
    _qe_name="${_qe_kv%%=*}"
    _qe_val="${_qe_kv#*=}"
    case "$_qe_names" in *" $_qe_name "*) ;; *) continue ;; esac
    [ -n "$_qe_val" ] || continue
    [ -n "${!_qe_name:-}" ] && continue
    case "$_qe_val" in
      "~" | "~/"*) _qe_val="$HOME${_qe_val#\~}" ;;
    esac
    _qe_vnames[$_qe_n]="$_qe_name"
    _qe_vvals[$_qe_n]="$_qe_val"
    _qe_n=$((_qe_n + 1))
  done < <("$_qe_op" run --no-masking --env-file="$_qe_map" -- \
    /bin/sh -c '/usr/bin/env -0 && printf "%s\0" "$1"' sh "$_qe_mark" 2>/dev/null)
  if [ "$_qe_ok" != 1 ]; then
    export QARIAH_VAULT_ASKED=2
    return 2
  fi
  export QARIAH_VAULT_ASKED=0
  while [ "$_qe_i" -lt "$_qe_n" ]; do
    export "${_qe_vnames[$_qe_i]}=${_qe_vvals[$_qe_i]}"
    QARIAH_VAULT_SET="${QARIAH_VAULT_SET:+$QARIAH_VAULT_SET }${_qe_vnames[$_qe_i]}"
    _qe_i=$((_qe_i + 1))
  done
  return 0
}

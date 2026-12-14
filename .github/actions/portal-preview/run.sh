#!/usr/bin/env bash
# Reports a preview deploy to the DD portal (Doman-Digital DOM-19537). The job's GitHub OIDC token, asked for with the
# portal's audience, proves the repository and the commit; the portal records the commit from the token, not from us.
# No secret is an input. ACTIONS_ID_TOKEN_REQUEST_* exist only when the job grants `id-token: write`.
# Advisory: nothing here may turn a successful deploy into a failed one.
set +x
set +e
AUDIENCE="dd-portal-preview-deploys"
ENDPOINT="https://portal.domandigital.co.uk/api/webhooks/preview-deploy"
summary() { [ -n "${GITHUB_STEP_SUMMARY:-}" ] && printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"; }
skip() { echo "::warning title=Portal preview::$1"; summary "### Portal preview: not recorded"; summary "$1"; exit 0; }

[[ "${PREVIEW_URL:-}" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/?#=\&%+-]*)?$ ]] || skip "The preview address is not an https address."
[ "${#PREVIEW_URL}" -le 2000 ] || skip "The preview address is too long."
[ -z "${PREVIEW_WORKER:-}" ] || [[ "$PREVIEW_WORKER" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || skip "The Worker name is not a Worker name."
command -v jq >/dev/null && command -v curl >/dev/null || skip "The portal report needs curl and jq on the runner."
if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
  skip "The job has no GitHub OIDC token. Grant it 'permissions: id-token: write'."
fi

out=$(mktemp) || skip "A response file could not be created."
trap 'rm -f "$out"' EXIT

# 1. Ask GitHub for a token with the portal's audience. The request token travels on stdin, never as an argument.
code=$(printf 'header = "Authorization: bearer %s"\n' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" |
  curl -q --silent --show-error --config - --max-time 30 \
    --output "$out" --write-out '%{http_code}' \
    "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${AUDIENCE}" 2>/dev/null) || code=000
[ "$code" = 200 ] || skip "GitHub did not issue an OIDC token (HTTP $code)."
jwt=$(jq -r '.value // empty' "$out" 2>/dev/null)
[ -n "$jwt" ] || skip "GitHub's OIDC answer had no token."
echo "::add-mask::$jwt"
printf '%s' "$jwt" | LC_ALL=C grep -Eq '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' || skip "GitHub's OIDC token has an unexpected format."

# 2. Report the preview. The token travels on stdin. Only the portal's own error message is ever printed.
body=$(jq -cn --arg url "$PREVIEW_URL" --arg worker "${PREVIEW_WORKER:-}" \
  '{url: $url} + (if $worker == "" then {} else {worker: $worker} end)') || skip "The report could not be prepared."
code=$(printf 'header = "Authorization: Bearer %s"\n' "$jwt" |
  curl -q --silent --show-error --config - --max-time 30 \
    --request POST --header 'Content-Type: application/json' --data "$body" \
    --output "$out" --write-out '%{http_code}' "$ENDPOINT" 2>/dev/null) || code=000
if [ "$code" = 201 ]; then
  project=$(jq -r '.project // "the project"' "$out" 2>/dev/null)
  summary "### Portal preview: recorded"
  summary "$PREVIEW_URL is listed on $project, ready to pin."
  echo "Preview recorded on $project."
  exit 0
fi
reason=$(jq -r '.error // empty' "$out" 2>/dev/null | tr -d '\r' | head -c 300 | tr '\n' ' ')
skip "The portal did not record the preview (HTTP $code)${reason:+: $reason}. The deploy is unaffected."

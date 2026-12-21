# Кладёт содержимое /tmp/out в ветку snapshot одним коммитом (история не копится).
set -e
br=$(git -C "$GITHUB_WORKSPACE" rev-parse HEAD:bracket.json)
rm -rf /tmp/snap && mkdir -p /tmp/snap && cp -r /tmp/out/. /tmp/snap/ && cd /tmp/snap
jq -c --arg b "$br" --arg at "$(date -u +%FT%TZ)" '. + {bracket: $b, at: $at}' index.json > snapshot.json && rm index.json
git init -q -b snapshot
git add .
git -c user.name=github-actions -c user.email=41898282+github-actions[bot]@users.noreply.github.com commit -qm "Снимок сетки"
git push -qf "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}" snapshot

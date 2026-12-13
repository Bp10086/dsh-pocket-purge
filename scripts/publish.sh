#!/usr/bin/env bash
# 一键发布 dsh-pocket-purge 到 GitHub：改版本 → 打包 → 提交 → 打 tag → 推 → 建 Release → 上传 tgz
#
# 用法：
#   GH_TOKEN=gho_xxx ./scripts/publish.sh            # 版本沿用 package.json
#   GH_TOKEN=gho_xxx ./scripts/publish.sh 14.0.8     # 顺带改版本号
#
# 不设 GH_TOKEN 时回退读 $DSH_HOME/bot/secrets.json 里 name=GITHUB_TOKEN 那条。
set -euo pipefail

REPO_OWNER="Bp10086"
REPO_NAME="dsh-pocket-purge"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

NEW_VER="${1:-}"

# ---- token ----
if [ -z "${GH_TOKEN:-}" ]; then
  SECRETS="${DSH_HOME:-$HOME/.dsh}/bot/secrets.json"
  if [ -f "$SECRETS" ]; then
    GH_TOKEN=$(node -e "
      const fs=require('fs');
      const s=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
      const it=(s.secrets||[]).find(x=>x.name==='GITHUB_TOKEN');
      process.stdout.write(it?it.value:'');
    " "$SECRETS")
  fi
fi
[ -n "${GH_TOKEN:-}" ] || { echo "缺 GH_TOKEN"; exit 1; }

# ---- 版本 ----
if [ -n "$NEW_VER" ]; then
  node -e "
    const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));
    p.version=process.argv[1];
    p.dsh.install.tarball='https://github.com/$REPO_OWNER/$REPO_NAME/releases/download/v'+p.version+'/$REPO_NAME-'+p.version+'.tgz';
    fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n');
  " "$NEW_VER"
  node -e "
    const fs=require('fs');const j=JSON.parse(fs.readFileSync('index.json','utf8'));
    const v=j.plugins[0].versions[0];
    v.version=process.argv[1]; v.source.ref='v'+process.argv[1];
    v.tarball='https://github.com/$REPO_OWNER/$REPO_NAME/releases/download/v'+v.version+'/$REPO_NAME-'+v.version+'.tgz';
    fs.writeFileSync('index.json',JSON.stringify(j,null,2)+'\n');
  " "$NEW_VER"
fi
VER=$(node -p "require('./package.json').version")
TGZ="$REPO_NAME-$VER.tgz"

# ---- 打包 ----
rm -rf /tmp/pack && mkdir -p /tmp/pack/package
for f in lib client.js cordis.patch.yml prompt-inject.md README.md COVERAGE.md MARKET.md index.json package.json LICENSE tools audit; do
  [ -e "$f" ] && cp -R "$f" /tmp/pack/package/
done
( cd /tmp/pack && tar czf "$ROOT/$TGZ" package )
echo "打包 $TGZ ($(stat -c%s "$TGZ") 字节)"

# ---- git ----
git add -A
git -c user.name="$REPO_OWNER" -c user.email="$REPO_OWNER@users.noreply.github.com" commit -m "release: v$VER" || echo "(无改动)"
git tag -f "v$VER" >/dev/null
REMOTE="https://${REPO_OWNER}:${GH_TOKEN}@github.com/${REPO_OWNER}/${REPO_NAME}.git"
git push "$REMOTE" HEAD:main
git push --force-with-lease "$REMOTE" "v$VER"

# ---- release ----
API="https://api.github.com/repos/$REPO_OWNER/$REPO_NAME"
REL=$(curl -sS -X POST -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" "$API/releases" \
  -d "{\"tag_name\":\"v$VER\",\"name\":\"v$VER\",\"body\":\"dsh-pocket-purge v$VER\"}")
REL_ID=$(echo "$REL" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);process.stdout.write(String(j.id||''))})")
if [ -z "$REL_ID" ]; then
  REL_ID=$(curl -sS -H "Authorization: Bearer $GH_TOKEN" "$API/releases/tags/v$VER" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);process.stdout.write(String(j.id||''))})")
fi
curl -sS -X POST -H "Authorization: Bearer $GH_TOKEN" -H "Content-Type: application/gzip" \
  --data-binary "@$TGZ" \
  "https://uploads.github.com/repos/$REPO_OWNER/$REPO_NAME/releases/$REL_ID/assets?name=$TGZ" \
  | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);console.log('asset:',j.state||j.message,j.browser_download_url||'')})"

echo
echo "仓库   https://github.com/$REPO_OWNER/$REPO_NAME"
echo "Release https://github.com/$REPO_OWNER/$REPO_NAME/releases/tag/v$VER"
echo "索引   https://raw.githubusercontent.com/$REPO_OWNER/$REPO_NAME/main/index.json"
echo "安装   dsh plugin --profile web add https://github.com/$REPO_OWNER/$REPO_NAME/releases/download/v$VER/$TGZ"

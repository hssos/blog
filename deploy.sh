#!/usr/bin/env bash
# 一键部署：本地构建 → 校验产物 → 部署到 Cloudflare Workers → 线上验证
# 用法：bash deploy.sh
#
# 背景：blog 的 CF 自动构建（GitHub 推送触发）多次失败，且曾在 2026-12-06 02:20
# 成功产出旧版本覆盖线上。改为只走本地部署这一条路。
# 部署必须从项目根目录跑（见下方说明），本脚本已固定在此目录执行。

set -euo pipefail

cd "$(dirname "$0")"

# Bash 的 PATH 可能是空的，显式补上。NODE_DIR 可用环境变量覆盖。
export PATH="/usr/bin:/bin:/usr/local/bin:$PATH"
NODE_DIR="${NODE_DIR:-C:/Users/chens/.workbuddy/binaries/node/versions/22.22.2-3}"
if [ -d "$NODE_DIR" ]; then
	export PATH="$NODE_DIR:$PATH"
fi

echo "==> node $(node -v) / npm $(npm -v)"

# ---------- 1. 工作区检查 ----------
if [ -n "$(git status --porcelain)" ]; then
	echo "!! 工作区有未提交改动："
	git status --short
	echo "!! 继续部署（产物以本地文件为准）"
fi
echo "==> 本地 commit: $(git log --oneline -1)"

# ---------- 2. 构建 ----------
# CF_WORKERS 必须设置，否则 cloudflare 适配器不启用，prerender=false 的路由会失效。
echo "==> 构建中..."
CF_WORKERS=1 npm run build

# ---------- 3. 产物校验 ----------
echo "==> 校验产物..."
fail=0

check() {
	local desc="$1" expect="$2" actual="$3"
	if [ "$actual" = "$expect" ]; then
		echo "    OK   $desc"
	else
		echo "    FAIL $desc (期望 $expect, 实际 $actual)"
		fail=1
	fi
}

# 站名
title=$(grep -oE "<title>[^<]*</title>" dist/client/index.html | head -1)
check "首页标题含「繁花飘落」" "yes" "$([ -n "$title" ] && echo "$title" | grep -qF "繁花飘落" && echo yes || echo no)"

# 必应壁纸路由
check "首页含 /api/bing" "yes" "$(grep -qF "api/bing" dist/client/index.html && echo yes || echo no)"

# 动态路由未被固化成静态文件
check "dist/client 无 bing 静态文件" "yes" "$([ ! -e dist/client/api/bing ] && [ ! -e dist/client/api/bing.json ] && echo yes || echo no)"

# bing chunk 编译进 server 产物且保留 prerender=false
bing_chunk=$(ls dist/server/chunks/ 2>/dev/null | grep -i "^bing_" | head -1 || true)
check "server 产物含 bing chunk" "yes" "$([ -n "$bing_chunk" ] && echo yes || echo no)"
if [ -n "$bing_chunk" ]; then
	check "bing chunk 保留 prerender=false" "yes" \
		"$(grep -qF "prerender: () => false" "dist/server/chunks/$bing_chunk" && echo yes || echo no)"
fi

# KV namespace id 已合并进 Astro 生成的配置（缺失会导致部署时报 code 10014）
check "dist/server/wrangler.json 含 SESSION id" "yes" \
	"$(grep -qF "dd5f42f961c1483594467e38806fc554" dist/server/wrangler.json && echo yes || echo no)"

if [ "$fail" -ne 0 ]; then
	echo "!! 产物校验未通过，已中止部署。"
	exit 1
fi

# ---------- 4. dry-run ----------
echo "==> dry-run 校验绑定..."
npx wrangler deploy --dry-run 2>&1 | grep -E "SESSION|ERROR|error" || true

# ---------- 5. 部署 ----------
# 必须从项目根目录跑：.wrangler/deploy/config.json 指向 dist/server/wrangler.json，
# 进 dist/server 里跑会报「两个配置文件 base path 不一致」。
echo "==> 部署中..."
npx wrangler deploy

# ---------- 6. 线上验证 ----------
echo "==> 线上验证..."
site="https://blog.hssos.com"
code=$(curl -s -o /dev/null -m 30 -w "%{http_code}" "$site/" || echo 000)
check "首页 HTTP" "200" "$code"

code=$(curl -s -o /dev/null -m 30 -w "%{http_code}" "$site/api/bing/" || echo 000)
check "/api/bing/ 返回 302" "302" "$code"

size=$(curl -s -o /dev/null -m 40 -L -w "%{size_download}" "$site/api/bing/" || echo 0)
check "跟随 302 拿到图片" "yes" "$([ "$size" -gt 50000 ] && echo yes || echo no)"

echo
echo "==> 部署完成：$site"

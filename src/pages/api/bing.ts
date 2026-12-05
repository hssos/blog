// 必应每日壁纸代理
//
// 为什么需要它：必应图片直链带日期哈希（如 OHR.SanibelMangroves_ZH-CN3894715519），
// 无法写死在配置里，必须先拉 HPImageArchive 拿 urlbase；
// 而该 JSON 接口不返回 CORS 头，浏览器端 fetch 会被拦，所以只能在服务端做。
//
// 用法：
//   /api/bing              → 302 到今日壁纸（1920x1080）
//   /api/bing?size=uhd     → 302 到 4K 原图
//   /api/bing?idx=1        → 昨天（idx 0-7）
//   /api/bing?format=json  → 返回元信息（标题 / 版权 / 日期），不重定向
//
// 缓存：Cloudflare Cache API 缓存上游 JSON 一整天，避免每次访问都打必应。

import type { APIRoute } from "astro";

// 本项目默认静态预渲染（见 astro.config.mjs，无 output 字段即 static），
// 不声明的话这条路由会在构建期被固化成静态文件，302 永远指向当天那张图。
export const prerender = false;

const BING_API = "https://www.bing.com/HPImageArchive.aspx";
const MARKET = "zh-CN";
const ALLOWED_SIZES = new Set(["1920", "uhd", "1366", "800"]);
const MAX_IDX = 7;

interface BingImage {
	urlbase: string;
	title: string;
	copyright: string;
	startdate: string;
}

interface BingResponse {
	images?: BingImage[];
}

// 把必应的 urlbase 拼成带尺寸的直链
function buildImageUrl(urlbase: string, size: string): string {
	const suffix =
		size === "uhd"
			? "_UHD.jpg"
			: size === "1366"
				? "_1366x768.jpg"
				: size === "800"
					? "_800x480.jpg"
					: "_1920x1080.jpg";
	return `https://www.bing.com${urlbase}${suffix}`;
}

// 拉取必应 JSON，优先走 Cache API（缓存一整天）
async function fetchBing(idx: number): Promise<BingImage | null> {
	const upstream = `${BING_API}?format=js&idx=${idx}&n=1&mkt=${MARKET}`;

	// Cache API 仅在 Cloudflare 运行时可用，本地 dev / Node 下没有
	const cache = (globalThis as any).caches?.default as Cache | undefined;

	if (cache) {
		try {
			const cacheKey = new Request(upstream, { method: "GET" });
			const hit = await cache.match(cacheKey);
			if (hit) {
				const cached = (await hit.json()) as BingResponse;
				return cached.images?.[0] ?? null;
			}

			const fresh = await fetch(upstream, {
				cf: { cacheTtl: 86400, cacheEverything: true },
			} as RequestInit);
			if (!fresh.ok) return null;

			const body = await fresh.clone().text();
			await cache.put(
				cacheKey,
				new Response(body, {
					headers: {
						"Content-Type": "application/json; charset=utf-8",
						"Cache-Control": "public, max-age=86400",
					},
				}),
			);

			const data = JSON.parse(body) as BingResponse;
			return data.images?.[0] ?? null;
		} catch {
			// 缓存层出错不该让整条链路失败，退回直连
		}
	}

	try {
		const res = await fetch(upstream);
		if (!res.ok) return null;
		const data = (await res.json()) as BingResponse;
		return data.images?.[0] ?? null;
	} catch {
		return null;
	}
}

export const GET: APIRoute = async ({ url, redirect }) => {
	const sizeParam = url.searchParams.get("size") ?? "1920";
	const size = ALLOWED_SIZES.has(sizeParam) ? sizeParam : "1920";

	// idx：0=今天，1=昨天……最多回溯 7 天
	const rawIdx = Number.parseInt(url.searchParams.get("idx") ?? "0", 10);
	const idx = Number.isFinite(rawIdx)
		? Math.min(Math.max(rawIdx, 0), MAX_IDX)
		: 0;

	const image = await fetchBing(idx);

	if (!image?.urlbase) {
		// 上游挂了就别 302 到一个不存在的地址，交给调用方自行降级
		return new Response("Bing wallpaper unavailable", {
			status: 502,
			headers: { "Content-Type": "text/plain; charset=utf-8" },
		});
	}

	const imageUrl = buildImageUrl(image.urlbase, size);

	if (url.searchParams.get("format") === "json") {
		return new Response(
			JSON.stringify({
				title: image.title,
				copyright: image.copyright,
				date: image.startdate,
				url: imageUrl,
			}),
			{
				headers: {
					"Content-Type": "application/json; charset=utf-8",
					"Cache-Control": "public, max-age=3600",
				},
			},
		);
	}

	// 302：浏览器跟随到必应 CDN，图片本身由必应缓存
	return redirect(imageUrl, 302);
};

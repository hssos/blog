// 服务器状态代理
//
// 为什么不直接在浏览器里跨域拉 https://zc.704878.xyz/status.json：
//   1. 直连要在下游站点开 CORS，等于为了一张展示页再去动一次线上反代配置；
//   2. 源站真实域名会原样出现在博客页面里；
//   3. 走 Worker 转发可以让失败形态统一由这里收口，页面只需要认 ok 字段。
//
// 本路由只做转发与兜底，不加工数据。
//
// 缓存策略：不用 cf.cacheTtl（它的 cacheTtl=0 并不能真正绕开缓存，点「刷新」
// 会拿到旧数据，语义不可控）。改用 Cache API + 时间桶：每 2 分钟一个 key，
// 桶内所有请求走边缘缓存，跨桶必然重新回源。源头 5 分钟采一次，
// 所以最坏也就多陈旧 2 分钟，而绝大多数访问是几十毫秒。

import type { APIRoute } from "astro";

// 本站默认静态预渲染，不声明的话这条路由会在构建期被固化成一份 JSON 快照。
export const prerender = false;

const UPSTREAM = "https://zc.704878.xyz/status.json";

// 上游在境内，CF 边缘冷启动回源见过卡到 6.4 秒的，超时给足。
const TIMEOUT_MS = 15000;
const BUCKET_MS = 120_000;

export const GET: APIRoute = async ({ url }) => {
	const headers = {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
	};

	// Cache API 只在 Cloudflare 运行时存在，本地 dev 下退回直连。
	// key 必须落在本站自己的域名下 —— 用上游域名做 key 时 cache.put 会被拒，
	// 表现为“看起来配了缓存，其实一次都没命中”。
	const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
	const bucket = Math.floor(Date.now() / BUCKET_MS);
	const cacheKey = new Request(`${url.origin}/__srvstatus/${bucket}`, {
		method: "GET",
	});

	if (cache) {
		try {
			const hit = await cache.match(cacheKey);
			if (hit) {
				return new Response(await hit.text(), { status: 200, headers });
			}
		} catch {
			// 缓存层异常不该让整条链路失败，继续回源
		}
	}

	try {
		const res = await fetch(UPSTREAM, {
			headers: { Accept: "application/json" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!res.ok) {
			throw new Error(`upstream ${res.status}`);
		}

		const body = await res.text();
		// 上游被 SPA 回退命中时会返回 index.html —— 这种“200 但内容不对”的情况
		// 必须在服务端拦住，否则页面会拿到一段 HTML 然后 parse 失败。
		const parsed = JSON.parse(body) as { ok?: boolean };
		if (parsed?.ok !== true) {
			throw new Error("upstream payload invalid");
		}

		if (cache) {
			try {
				await cache.put(
					cacheKey,
					new Response(body, {
						headers: {
							"Content-Type": "application/json; charset=utf-8",
							"Cache-Control": "public, max-age=300",
						},
					}),
				);
			} catch {
				// 写缓存失败只影响下一次是否回源，不影响本次响应
			}
		}

		return new Response(body, { status: 200, headers });
	} catch {
		return new Response(
			JSON.stringify({ version: 0, ok: false, reason: "unavailable" }),
			{ status: 200, headers },
		);
	}
};

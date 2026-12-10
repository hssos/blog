// /server/ 页面的客户端逻辑
//
// 为什么放在全局（Layout）而不是写进页面里的 <script>：
// 本站用 swup 做软导航，切页时只替换 #swup-container 里的 HTML，页面内的
// <script> 会被丢弃且不执行 —— 表现就是「从导航点进 /server/ 后一直显示
// 加载中…」，而直接打开 URL（硬加载）却正常。所以逻辑必须挂在每个页面都会
// 加载、且不会随切页消失的全局脚本上，再由下面三个信号去接管新 DOM。
//
// 三个信号：
//   1. 首次加载直接跑一次；
//   2. astro:page-load（主题里其它组件都靠它）；
//   3. MutationObserver 兜底（软导航替换 DOM 后必触发，不依赖事件命名）。

interface ServiceItem {
	label: string;
	ok: boolean;
	/** 进程是否 active；null/缺失表示状态读不到（此时以探测结果为准） */
	process?: boolean | null;
	/** 功能性探测是否通过：进程活着但调不通，这一项会是 false */
	response?: boolean;
	/** 异常原因（无响应 / 进程未运行），正常时为空串 */
	reason?: string;
}

interface CheckItem {
	label: string;
	ok: boolean;
	ms: number;
}

interface StatusPayload {
	ok: boolean;
	generated_at?: string;
	generated_at_text?: string;
	uptime?: { days?: number };
	load?: { load1?: number; load5?: number; load15?: number };
	cpu?: { cores?: number; percent?: number };
	memory?: { total_mb?: number; used_mb?: number; percent?: number };
	disk?: { total_gb?: number; used_gb?: number; percent?: number };
	services?: ServiceItem[];
	checks?: CheckItem[];
}

const PAGE_PATH = "/server";

// 采集是 cron 5 分钟一轮，漏 3 轮（15 分钟）就认为采集可能已经停了
const STALE_MS = 15 * 60 * 1000;

function pick(root: ParentNode, selector: string): HTMLElement | null {
	return root.querySelector(selector);
}

// 百分比 → 进度条 + 颜色档位（70% 起偏黄，90% 起转红）
function paintBar(bar: HTMLElement | null, percent: number): void {
	if (!bar) return;
	const value = Math.max(0, Math.min(100, percent));
	bar.style.width = `${value}%`;
	bar.dataset.level = value >= 90 ? "high" : value >= 70 ? "mid" : "low";
}

function renderRows(
	box: HTMLElement | null,
	items: Array<{ label: string; ok: boolean; value: string }>,
): void {
	if (!box) return;
	box.textContent = "";
	for (const item of items) {
		const li = document.createElement("li");
		li.className = "srv-row";

		const dot = document.createElement("span");
		dot.className = "srv-dot";
		dot.dataset.ok = item.ok ? "true" : "false";

		const label = document.createElement("span");
		label.textContent = item.label;

		const value = document.createElement("span");
		value.className = "srv-row-val";
		value.textContent = item.value;

		li.append(dot, label, value);
		box.append(li);
	}
}

function num(value: number | undefined, digits = 1): string {
	return Number.isFinite(value) ? (value as number).toFixed(digits) : "--";
}

function render(root: HTMLElement, data: StatusPayload): void {
	const uptimeDays = pick(root, "#srv-uptime-days");
	if (uptimeDays) uptimeDays.textContent = String(data.uptime?.days ?? "--");

	const cpuPercent = data.cpu?.percent ?? 0;
	const cpu = pick(root, "#srv-cpu");
	if (cpu) cpu.textContent = `${num(cpuPercent)}%`;
	paintBar(pick(root, "#srv-cpu-bar"), cpuPercent);

	const cores = pick(root, "#srv-cpu-cores");
	if (cores) cores.textContent = `${data.cpu?.cores ?? "--"} 核`;

	const load = pick(root, "#srv-load");
	if (load) {
		const l = data.load ?? {};
		load.textContent = `负载 ${num(l.load1 ?? 0, 2)} / ${num(
			l.load5 ?? 0,
			2,
		)} / ${num(l.load15 ?? 0, 2)}`;
	}

	const memPercent = data.memory?.percent ?? 0;
	const mem = pick(root, "#srv-mem");
	if (mem) mem.textContent = `${num(memPercent)}%`;
	paintBar(pick(root, "#srv-mem-bar"), memPercent);
	const memDetail = pick(root, "#srv-mem-detail");
	if (memDetail) {
		memDetail.textContent = `${data.memory?.used_mb ?? 0} / ${
			data.memory?.total_mb ?? 0
		} MB`;
	}

	const diskPercent = data.disk?.percent ?? 0;
	const disk = pick(root, "#srv-disk");
	if (disk) disk.textContent = `${num(diskPercent)}%`;
	paintBar(pick(root, "#srv-disk-bar"), diskPercent);
	const diskDetail = pick(root, "#srv-disk-detail");
	if (diskDetail) {
		diskDetail.textContent = `${num(data.disk?.used_gb ?? 0)} / ${num(
			data.disk?.total_gb ?? 0,
		)} GB`;
	}

	renderRows(
		pick(root, "#srv-services"),
		(data.services ?? []).map((s) => ({
			label: s.label,
			ok: s.ok,
			// 异常时尽量说清是「进程没起来」还是「进程在但调不通」
			value: s.ok ? "正常" : s.reason || "异常",
		})),
	);

	renderRows(
		pick(root, "#srv-checks"),
		(data.checks ?? []).map((c) => ({
			label: c.label,
			ok: c.ok,
			value: c.ok ? `${c.ms} ms` : "不可达",
		})),
	);

	const updated = pick(root, "#srv-updated");
	if (updated) {
		let text = `数据更新于 ${data.generated_at_text ?? "--"}`;
		const stamp = data.generated_at ? Date.parse(data.generated_at) : Number.NaN;
		// 采集靠 cron 跑，它挂了页面本身察觉不到 —— 只能看时间戳。
		// cron 是 5 分钟一轮，连着漏 3 轮（15 分钟）就标黄，提示可能已停更。
		const stale = Number.isFinite(stamp) && Date.now() - stamp > STALE_MS;
		if (stale) text += "（可能已停止更新）";
		updated.textContent = text;
		updated.dataset.stale = stale ? "1" : "0";
	}

	root.dataset.rendered = "1";
}

function renderError(root: HTMLElement): void {
	if (root.dataset.rendered === "1") {
		// 先用上次缓存铺过一遍了，就别把已经显示的数据擦掉，只说明一下这次没取到
		const updated = pick(root, "#srv-updated");
		if (updated) {
			updated.textContent = "本次刷新失败，显示的是上次取到的数据";
			updated.dataset.stale = "1";
		}
		return;
	}
	const fallback = [{ label: "状态数据", ok: false, value: "读取失败" }];
	renderRows(pick(root, "#srv-services"), fallback);
	renderRows(pick(root, "#srv-checks"), fallback);
	const updated = pick(root, "#srv-updated");
	if (updated) {
		updated.textContent = "暂时取不到数据，稍后再试";
		updated.dataset.stale = "1";
	}
}

// 上一次成功的结果存本地：进页面先铺出来，再去拉最新的。
// 回源在境外边缘偶尔要 1~5 秒，没有这层的话每次点进来都会先看到一片「--」。
const CACHE_KEY = "srv-status-cache";
const CACHE_MAX_AGE = 24 * 60 * 60 * 1000;

function readCache(): StatusPayload | null {
	try {
		const raw = localStorage.getItem(CACHE_KEY);
		if (!raw) return null;
		const saved = JSON.parse(raw) as { at?: number; data?: StatusPayload };
		if (!saved?.data || saved.data.ok !== true) return null;
		if (typeof saved.at !== "number" || Date.now() - saved.at > CACHE_MAX_AGE) {
			return null;
		}
		return saved.data;
	} catch {
		return null;
	}
}

function writeCache(data: StatusPayload): void {
	try {
		localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), data }));
	} catch {
		// 隐私模式 / 存储满都可能导致写入失败，不影响页面
	}
}

async function load(root: HTMLElement): Promise<void> {
	const button = pick(root, "[data-refresh]") as HTMLButtonElement | null;
	if (button) button.disabled = true;
	try {
		const res = await fetch("/api/server-status.json", {
			headers: { Accept: "application/json" },
			cache: "no-store",
		});
		const data = (await res.json()) as StatusPayload;
		if (!data || data.ok !== true) throw new Error("unavailable");
		render(root, data);
		writeCache(data);
	} catch {
		renderError(root);
	} finally {
		if (button) button.disabled = false;
	}
}

// data-booted 存在元素上：每次切页都是新 DOM，既不会漏初始化，也不会重复拉两次
function boot(): void {
	const root = document.getElementById("srv-root");
	if (!root || root.dataset.booted === "1") return;
	root.dataset.booted = "1";
	const button = pick(root, "[data-refresh]");
	if (button) {
		button.addEventListener("click", () => {
			delete root.dataset.rendered;
			void load(root);
		});
	}
	const cached = readCache();
	if (cached) render(root, cached);
	void load(root);
}

function onServerPage(): boolean {
	return location.pathname.replace(/\/+$/, "") === PAGE_PATH;
}

export function initServerStatus(): void {
	let scheduled = false;

	const attempt = () => {
		scheduled = false;
		if (!onServerPage()) return;
		boot();
	};

	attempt();
	document.addEventListener("astro:page-load", attempt);
	window.addEventListener("swup:page:view", attempt);

	// 兜底：软导航把新 DOM 塞进 #swup-container 时必然有 childList 变化，
	// 用 rAF 合并，避免连续的 DOM 变动重复触发。
	new MutationObserver(() => {
		if (scheduled) return;
		scheduled = true;
		requestAnimationFrame(attempt);
	}).observe(document.body, { childList: true, subtree: true });
}

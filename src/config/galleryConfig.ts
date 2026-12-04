import type { GalleryConfig } from "@/types/galleryConfig";

// 相册配置
export const galleryConfig: GalleryConfig = {
	// 相册列表
	albums: [
		// 暂无相册。添加时按下面的格式追加一项，并在 public/gallery/<id>/ 放入图片：
		// { id: "my-album", name: "相册名", description: "描述", location: "地点", date: "2026-01-01", tags: ["标签"] },
	],

	// 瀑布流最小列宽(px)，浏览器根据容器宽度自动计算列数，默认 240
	// 值越小列数越多，值越大列数越少
	columnWidth: 240,
};

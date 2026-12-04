# 拾页之间

个人博客，记录技术与生活。

- 站点：<https://blog.hssos.com>
- 主题：Astro + [Firefly](https://github.com/CuteLeaf/Firefly)（MIT）
- 部署：Cloudflare Workers（静态资源）

## 本地开发

```bash
npx pnpm@12.23.0 install
npx pnpm@12.23.0 run dev      # http://localhost:4321
```

> 仓库 `packageManager` 锁定 pnpm 12.23.0，直接用 `pnpm` 会因版本不符失败。

## 写文章

在 `src/content/posts/` 下新建 `.md`，或：

```bash
npx pnpm@12.23.0 run new-post -- 文章标题
```

frontmatter 常用字段：`title`、`published`、`description`、`tags`、`category`、`image`、`draft`、`pinned`。

## 构建与发布

```bash
npx pnpm@12.23.0 run build    # 产物在 dist/
git push                      # Cloudflare 自动构建并部署
```

## 动态

「动态」页直连自建 Memos（`me.hssos.com`），浏览器端实时拉取，发布即生效。
配置见 `src/config/dynamicConfig.ts`，只读取 `PUBLIC` 状态的 memo。

## 目录说明

| 路径 | 内容 |
|---|---|
| `src/content/posts/` | 文章 |
| `src/content/spec/` | 关于、友链、留言页正文 |
| `src/config/` | 站点、导航、侧栏、评论等配置 |
| `src/assets/images/CustomWallpaper/` | 首页横幅 |
| `public/` | 静态资源（favicon、字体、图标） |

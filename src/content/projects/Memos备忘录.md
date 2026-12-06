---
title: Memos 备忘录
published: 2026-08-08
description: 自建的 Memos 备忘录，跑在 Cloudflare Workers 上，数据存在 D1，图片放在 R2。
image: ./Memos备忘录.png
tags: ["备忘录", "Cloudflare", "自建"]
link:
  - label: 站点
    icon: material-symbols:link
    value: https://me.hssos.com/
  - label: 源码
    icon: simple-icons:github
    value: https://github.com/hssos/memos-on-cloudflare
status: published
---

自己搭的 Memos，平时随手记东西用。

它不是官方那个 Go 版本，而是把 Memos 搬到 Cloudflare 上的开源实现（jkjoy/memos-on-cloudflare），我在上面做了一些个人定制。运行时是 Workers，后端用 Hono，数据存在 D1，图片放在 R2。


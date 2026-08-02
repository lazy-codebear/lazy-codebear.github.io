# lazy-codebear.github.io

Lazy Codebear 的个人博客，基于 [Astro](https://astro.build/) 构建，通过 GitHub Pages 部署。

## 技术栈

- [Astro](https://astro.build/) — 静态站点框架
- Markdown / MDX — 写作格式
- GitHub Actions — 自动构建与部署

## 本地开发

```sh
npm install
npm run dev
```

然后在浏览器打开 <http://localhost:4321> 即可预览。

构建生产版本：

```sh
npm run build
npm run preview
```

## 部署到 GitHub Pages

推送到 `main` 分支后，GitHub Actions 会自动构建并部署。首次使用需要：

1. 打开仓库 **Settings → Pages**
2. 在 **Build and deployment** 的 **Source** 下拉框中选择 **GitHub Actions**
3. 完成配置后，站点会发布到 <https://lazy-codebear.github.io>

## 写新文章

在 `src/content/blog/` 目录下新建 `.md` 或 `.mdx` 文件，按下面的格式填写 frontmatter：

```md
---
title: '文章标题'
description: '文章简介'
pubDate: 'Aug 02 2026'
heroImage: '../../assets/xxx.jpg'
---

正文内容...
```

- `title`、`description`、`pubDate` 为必填项，`heroImage` 可选
- 文章配图可放在 `src/assets/`（会被优化处理）或 `public/`（原样引用）
- 博客自带 RSS（`/rss.xml`）和 sitemap（`/sitemap-index.xml`）

## 目录结构

```text
src/
├── assets/           # 文章配图、字体等静态资源
├── components/       # 页头、页脚等组件
├── content/blog/     # 博客文章（Markdown / MDX）
├── layouts/          # 页面布局
├── pages/            # 首页、博客列表、关于页等
└── consts.ts         # 站点标题、描述等全局配置
```

## 许可证

[MIT](LICENSE)

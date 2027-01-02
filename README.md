# Jellyfin CSS

为 Jellyfin 12 提供自托管的 Jellyfish 主题。CSS、字体、图片、元数据图标和网页补丁都由本仓库维护，站点通过 EdgeOne Pages 同域提供资源。

当前 CSS 内置版本为 `v1.2.73`。

## 使用

在 Jellyfin 的“控制台 → 常规 → 品牌 → 自定义 CSS”中保留这一行即可。

```css
@import url("https://css.yukari-lily.com/jellyfin.css");
```

网页补丁是可选增强。需要首页海报修正、Bangumi 信息、详情页响应式行为和自定义桌面滚动条时，在 `index.html` 的 `</body>` 前加入下面一行。

```html
<script src="https://css.yukari-lily.com/patch/boot.js" defer></script>
```

只使用 CSS 时，主题样式仍然完整生效，滚动条和网页端脚本增强不会启用。手机 App、电视端和触控设备继续使用原生滚动。

## 已完成的视觉整理

### 详情页

- 桌面端与移动端共用统一的间距、圆角、阴影和按钮基线。
- 移动端番剧页与季页使用完整的 `2:3` 竖版封面，单集页使用完整的 `16:9` 横版剧照。封面左右留白稳定，长标题换行后仍能保持底部对齐。
- 悬停时只放大裁剪框内部的图片，外框、标题和按钮保持原位。封面不会被整体抬起或裁切出边界。
- 桌面窗口缩到 `45em` 及以下时，番剧、季、单集和电影详情页的标题、评分与按钮共用一列。长标题自然换行，海报和剧照留在左侧，简介从两列下方开始。
- 播放键保留主题样式。收藏、已看和更多按钮保持透明，不再出现胶囊底或悬停位移。收藏使用红色语义色并保留空心、实心状态，已看使用绿色状态色，更多按钮悬停使用主题樱粉。
- 隐藏详情页预告片按钮。随机播放只在音乐媒体库保留，其他媒体库隐藏。

### 滚动与交互

- 横向滚动条仅用于单集详情的“更多来自本季”。列表至少有 18 集且实际溢出超过 2px 时才启用。加载占位卡和隐藏项不计入集数，演职人员、合集和相似内容区保持原生布局。
- 横条默认隐藏，鼠标靠近列表底部或轨道时显示，静止后淡出。支持拖动、点击轨道跳转和 Jellyfin 的位移式横排。
- 竖向滚动条只在季详情有可见剧集且页面实际溢出超过 2px 时启用。滚动时显示当前行的集号，离开详情页时清理轨道和行标记。
- 自定义滚动条仅用于桌面鼠标环境。触控设备、电视端和首页保留 Jellyfin 原生滚动行为。

### 网页补丁职责

- `home-poster.js` 让首页“最近添加”优先使用番剧主海报，避免显示季海报。
- `item-links.js` 添加匹配后的 Bangumi 评分以及 Bangumi、TMDB 外链。季页、单集页和未确认的条目不会替换原评分。
- `overview.js` 按实际列宽处理简介，并让键盘焦点只滚动所在横排，标题和正文保持原位。
- `scrollbars.js` 管理桌面详情页的自定义滚动条，具体范围见上文。
- `danmaku.js` 提供弹幕功能。所有补丁均由仓库自托管，不依赖 jsDelivr 的可变分支。

## 仓库结构

```text
jellyfin.css          站点实际加载的合并样式
edgeone.json          CORS 与缓存响应头
src/overrides.css     手写覆盖层
src/colors/           配色变量
src/upstream/         已固定版本的上游主题文件
src/sakura-branch.svg 详情页樱枝插画
src/build_bundle.py   构建脚本
patch/                网页端补丁，由 boot.js 统一加载
fonts/                字体文件
img/                  背景图、Logo 与元数据图标
```

## 修改与发布

编辑 `src/overrides.css`、`src/colors/*.css` 或 `patch/*.js` 后，先在临时目录构建。

配色可直接修改 `src/colors/*.css`，也可以在构建时传入 `--palette anime-matcha` 等调色板名称。

```bash
python3 src/build_bundle.py \
  --overrides src/overrides.css \
  --out /tmp/jellyfin-css-build
```

输出目录包含 `jellyfin.css`、`edgeone.json`、`fonts/`、`img/` 和 `patch/`，可直接部署。脚本只更新产物，保留同目录的其他文件。发布时建议使用空目录，避免带上过期文件。

通过仓库发布时，回拷生成文件并核对差异。

```bash
cp /tmp/jellyfin-css-build/jellyfin.css .
cp /tmp/jellyfin-css-build/edgeone.json .
git diff --check
git diff --stat
```

新增网页补丁时，在 `patch/boot.js` 接入，并更新 `src/build_bundle.py` 中的 `PATCHES`。这份名单同时决定要复制的文件和各脚本的 `no-cache` 响应头。

## 维护约定

- 上游主题文件和元数据图标保持本地 vendored，构建过程默认不依赖第三方网络。
- `/jellyfin.css` 在刷新时重新验证缓存。排查部署时可查看 `--yukari-version`，它只在 `src/overrides.css` 顶部定义一次。
- 修改图片、字体或图标时要连同对应文件一起提交，避免部署后出现 404。

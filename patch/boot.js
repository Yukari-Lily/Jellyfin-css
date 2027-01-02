/* boot.js —— 网页端补丁总入口（一个 <script> 标签搞定）
 *
 * 在 index.html 的 </body> 前加这一行即可（不需要版本参数）：
 *   <script src="https://css.yukari-lily.com/patch/boot.js" defer></script>
 *
 * 它并行加载：
 *   1) danmaku 弹幕（原来手写在 index.html 里那条 jsDelivr 脚本，现由这里统一带上）
 *   2) home-poster.js（首页「最近添加」用番剧海报而不是季海报）
 *   3) item-links.js（详情页外链胶囊与可关闭的 Bangumi 番剧评分）
 *   4) overview.js（更新番剧和季简介的展开键，让桌面详情页的横排跟随键盘焦点）
 *   5) scrollbars.js（桌面悬浮滚动条与横排鼠标拖动）
 *
 * 并内联两个轻量网页端默认行为补丁（无需额外请求，随 boot.js 同步生效）：
 *   6) 默认开启「背景图」（Jellyfin 读取的是 <userId>-enableBackdrops 纯 localStorage 键，
 *      拦截未设置（null）的读取返回 'true'，不覆盖用户手动关闭保存的 'false'）
 *   7) 首页「最近添加的 XX」标题链接去掉硬编码的 &tab=1，改按用户设置的默认分页进入「节目 / 电影」
 *
 * 已存在同源标记的脚本会跳过，所以新旧写法混用也不会重复执行。
 *
 * 这个文件不属于主题（主题只有一个 CSS 入口），只负责网页端补丁，路径与 CSS 分开。
 */
(() => {
  'use strict';

  if (window.__jfPatchBooted) return;
  window.__jfPatchBooted = true;

  // 6) 默认开启「背景图」（UserSettings.get('enableBackdrops', false) 实际读 localStorage 的
  //    `<userId>-enableBackdrops`，未登录/无前缀时读 `enableBackdrops`，服务端默认值 false）。
  //    仅当原值为 null（从未设置）时返回 'true'；用户主动关掉并保存为 'false' 后严格尊重用户选择。
  try {
    const BACKDROP_KEY_RE = /(?:^|-)enableBackdrops$/;
    const localStore = window.localStorage;
    const origGetItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      const val = origGetItem.call(this, key);
      if (val === null && this === localStore && typeof key === 'string' && BACKDROP_KEY_RE.test(key)) {
        return 'true';
      }
      return val;
    };
  } catch (e) { /* 禁用 storage 时忽略 */ }

  // 7) 首页「最近添加的 XX」标题（a.sectionTitleTextButton）上游写死了 &tab=1（建议页），
  //    去掉该参数即可跟随用户自己的 landing-* 默认分页（节目 / 电影）。
  const LATEST_LINK_SEL = 'a.sectionTitleTextButton[href*="collectionType=tvshows"][href*="tab=1"],a.sectionTitleTextButton[href*="collectionType=movies"][href*="tab=1"]';
  function stripLatestTab1(a) {
    if (!a || !a.getAttribute) return;
    const href = a.getAttribute('href');
    if (!href) return;
    const next = href
      .replace(/([?&])tab=1(&|$)/, (_, sep, end) => (end === '&' ? sep : ''))
      .replace(/[?&]$/, '');
    if (next !== href) a.setAttribute('href', next);
  }
  function scanLatestLinks(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches && root.matches(LATEST_LINK_SEL)) stripLatestTab1(root);
    if (root.querySelectorAll) root.querySelectorAll(LATEST_LINK_SEL).forEach(stripLatestTab1);
  }
  document.addEventListener('click', (ev) => {
    const a = ev.target && ev.target.closest ? ev.target.closest(LATEST_LINK_SEL) : null;
    if (a) stripLatestTab1(a);
  }, true);
  if (document.documentElement) {
    scanLatestLinks(document.documentElement);
    new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes') {
          if (m.target && m.target.matches && m.target.matches(LATEST_LINK_SEL)) stripLatestTab1(m.target);
        } else {
          for (const node of m.addedNodes) scanLatestLinks(node);
        }
      }
    }).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href'],
    });
  }

  const self = document.currentScript;
  const here = self && self.src ? self.src.replace(/[^/]*$/, '') : 'https://css.yukari-lily.com/patch/';
  // 若有人给 boot.js 加了 ?v=（排查缓存时临时用），把同样的查询串传给同目录的补丁；
  // 平时不需要：/patch/* 是 no-cache，改完刷新即生效
  const qs = self && self.src && self.src.includes('?') ? self.src.slice(self.src.indexOf('?')).split('#')[0] : '';

  // danmaku 自托管在 /patch/danmaku.js（原样取自 Izumiko/jellyfin-danmaku@05b7d05 的 ede.user.js），
  // 不再从 jsDelivr 的可变分支加载：那等于让第三方随时往你的 Jellyfin 页面里推代码。
  const DANMAKU = here + 'danmaku.js' + qs;
  const HOME_POSTER = here + 'home-poster.js' + qs;
  const ITEM_LINKS = here + 'item-links.js' + qs;
  const OVERVIEW = here + 'overview.js' + qs;
  const SCROLLBARS = here + 'scrollbars.js' + qs;

  function load(url, marker) {
    if (document.querySelector(`script[src*="${marker}"]`)) return; // 页面里已经手写过同一条，跳过
    const el = document.createElement('script');
    el.src = url;
    el.async = true;
    el.dataset.jfPatch = marker;
    el.onerror = () => {
      // 带查询串的地址挂掉时，退回不带查询串的地址再试一次（部署滞后/边缘 504 的常见表现）
      const bare = url.split('?')[0];
      if (bare !== url) {
        const retry = el.cloneNode();
        retry.dataset.jfRetry = marker;
        retry.src = bare;
        document.head.appendChild(retry);
      }
      if (window.console) console.warn('[jf-patch] failed to load', url);
    };
    document.head.appendChild(el);
  }

  load(DANMAKU, 'jellyfin-danmaku');
  load(HOME_POSTER, 'home-poster.js');
  load(ITEM_LINKS, 'item-links.js');
  load(OVERVIEW, 'overview.js');
  load(SCROLLBARS, 'scrollbars.js');
})();

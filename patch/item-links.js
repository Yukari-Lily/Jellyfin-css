/* 详情页的 Bangumi / TMDB 链接。番剧匹配可信时默认显示 Bangumi 分数，仅改网页文字。
 * 在 boot.js 前配置 window.__jfItemLinksConfig：
 *   bgmRating: false  保留链接和 Jellyfin 原评分
 *   bgm: false        停止 Bangumi 查询
 *   debug: true       输出解析到的公开条目号
 */
(() => {
  'use strict';

  if (window.__jfItemLinks) return;
  window.__jfItemLinks = true;

  const CFG = window.__jfItemLinksConfig || (window.__jfItemLinksConfig = {});
  const bgmEnabled = () => CFG.bgm !== false;

  const PILL_CLASS = 'mediaInfoItem mediaInfoItem-link';
  const CACHE_KEY = 'jl.bgm.v1';
  const SCORE_KEY = 'jl.bgm.rating.v1';
  const TTL_SCORE = 5 * 864e5;
  const SUBJECT_API = 'https://api.bgm.tv/v0/subjects/';
  const EXACT_URL = 'https://bgm.tv/subject/';
  const SEARCH_URL = 'https://bgm.tv/subject_search/';
  const API_URL = 'https://api.bgm.tv/v0/search/subjects?limit=6';
  const TTL_HIT = 90 * 864e5;    // 查到的 subject id 缓存 90 天
  const TTL_MISS = 7 * 864e5;    // 没查到的也记一笔，7 天内不再问
  const TIMEOUT = 4000;          // 接口最多等 4s，超时就退回搜索链接
  const GAP = 1200;              // 两次查询的最小间隔（Bangumi 建议低频访问）
  const MAX_TITLE = 80;
  const MAX_ENTRIES = 400;

  const BGM_HOST = /(^|\.)(bgm\.tv|bangumi\.tv)$/i;
  const TMDB_HOST = /(^|\.)themoviedb\.org$/i;
  const ROUTE = /^#\/details/i;

  const TIP = {
    search: '\u5728 Bangumi \u641c\u7d22\u8be5\u756a\u5267', // 在 Bangumi 搜索该番剧
    bgm: '\u5728 Bangumi \u6253\u5f00\u6761\u76ee',          // 在 Bangumi 打开条目
    tmdb: '\u5728 TMDB \u6253\u5f00\u6761\u76ee'             // 在 TMDB 打开条目
  };
  const PLATFORM_MOVIE = '\u5267\u573a\u7248';                // 剧场版

  const log = (...args) => { if (CFG.debug) console.log('[item-links]', ...args); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ------------------------------------------------------------------ 缓存

  // 两组缓存分别计时。浏览器禁止持久存储时，本页内仍可去重。
  const memory = new Map();

  function cacheRead(name) {
    if (!memory.has(name)) {
      let map;
      try { map = JSON.parse(localStorage.getItem(name)); } catch (e) { /* 隐私模式 */ }
      memory.set(name, map && typeof map === 'object' && !Array.isArray(map) ? map : {});
    }
    return memory.get(name);
  }

  const validId = id => Number.isSafeInteger(id) && id > 0;
  const validScore = score => Number.isFinite(score) && score > 0 && score <= 10 && +score.toFixed(1) > 0;

  function cacheGet(name, key) {
    const entry = cacheRead(name)[key];
    if (!entry || !Number.isFinite(entry.t) || !(entry.id === 0 || validId(entry.id))) return;
    const ttl = name === SCORE_KEY ? TTL_SCORE : entry.id ? TTL_HIT : TTL_MISS;
    const age = Date.now() - entry.t;
    return age >= 0 && age < ttl ? entry : undefined;
  }

  function cacheSet(name, key, value) {
    const map = cacheRead(name);
    map[key] = { ...value, t: Date.now() };
    const keys = Object.keys(map);
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => (map[a]?.t || 0) - (map[b]?.t || 0));
      keys.slice(0, keys.length - MAX_ENTRIES + 50).forEach(k => delete map[k]);
    }
    try { localStorage.setItem(name, JSON.stringify(map)); } catch (e) { /* 只用内存 */ }
  }

  // ------------------------------------------------------------------ 查询

  let chain = Promise.resolve();
  let lastAt = 0;
  let retryAt = 0;
  const inflight = new Set();
  const failed = new Map();

  function enqueue(task) {
    const run = chain.then(async () => {
      const deadline = lastAt + GAP;
      while (Date.now() >= lastAt && Date.now() < deadline) await sleep(deadline - Date.now());
      if (Date.now() < retryAt) return null;
      lastAt = Date.now();
      return task();
    }).catch(() => null);
    chain = run;
    return run;
  }

  // 只消除排版差异，保留数字、季序、篇名等可能区分作品的内容。
  function normal(text) {
    return (typeof text === 'string' ? text : '').normalize('NFKC').toLowerCase()
      .replace(/[\s·・:：﹣‐‑–—「」『』【】《》"“”'’]/g, '');
  }

  function anime(page) {
    const labels = page.querySelectorAll('.itemGenres, .itemTags, .genres, [data-type="Genre"]');
    for (const label of labels) {
      const tags = label.textContent.split(/[,，、/:：;；|\n]/);
      if (tags.some(t => /^(?:anime|animation|动画|動畫|动漫|動漫|アニメ)$/i.test(t.trim()))) return true;
    }
    return false;
  }

  function exactSeries(s, w) {
    if (s.type !== 2 || !['TV', 'WEB'].includes(s.platform) || !w.year ||
        typeof s.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.date) || Number(s.date.slice(0, 4)) !== w.year) return false;
    const original = normal(s.name);
    const translated = normal(s.name_cn);
    const name = normal(w.query);
    if (!name || (w.original && w.original !== original)) return false;
    return name === translated || name === original;
  }

  // 现有胶囊可以沿用平台优先的搜索结果。评分必须唯一命中，即使另一条候选没有分数。
  function choose(list, w) {
    const items = list.filter(s => s && validId(s.id) && (!w.directId || s.id === w.directId));
    const exact = w.kind === 'series' ? items.filter(s => exactSeries(s, w)) : [];
    const match = exact.length === 1 ? exact[0] : null;
    const prefer = w.kind === 'movie' ? [PLATFORM_MOVIE] : ['TV', 'WEB'];
    const hit = match || items.find(s => prefer.includes(s.platform)) || items[0];
    const score = match?.rating?.score;
    return { id: hit?.id || 0, score: validScore(score) ? score : 0 };
  }

  async function search(w) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT);
    try {
      const filter = { type: [2] };
      if (w.year) filter.air_date = ['>=' + (w.year - 1) + '-01-01', '<' + (w.year + 1) + '-12-31'];
      // 搜索结果已含 rating.score。有明确的外链时才直接读取该条目。
      const res = await fetch(w.directId ? SUBJECT_API + w.directId : API_URL, {
        mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal,
        ...(w.directId ? { method: 'GET' } : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ keyword: w.query, filter })
        })
      });
      if (!res.ok) {
        if (res.status === 429) retryAt = Date.now() + 60_000;
        return null;
      }
      const data = await res.json();
      if (ctl.signal.aborted || !data || (!w.directId && !Array.isArray(data.data))) return null;
      return choose(w.directId ? [data] : data.data, w);
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ------------------------------------------------------------------ 主评分

  let applied, leaving;

  function restoreRating() {
    if (!applied) return;
    const { star, node, before, after, title } = applied;
    if (node.nodeValue === after) node.nodeValue = before;
    if (title !== null && !star.hasAttribute('title')) star.setAttribute('title', title);
    applied = null;
  }

  function displayRating(star, key, rating) {
    const score = rating?.score;
    const ready = star && key && validId(rating?.id) && validScore(score);
    if (applied && ready && applied.key === key && applied.star === star &&
        star.contains(applied.node) && applied.node.nodeValue === applied.after && applied.score === score) return;
    restoreRating();
    if (!ready) return;
    // 只改分数字符节点，保留星标、事件处理、已有结构和原始精度。
    const walker = document.createTreeWalker(star, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement.closest('.material-icons, .starIcon, [aria-hidden="true"]')) continue;
      if (/^\s*(?:10(?:[.,]0+)?|[0-9](?:[.,][0-9]+)?)\s*$/.test(node.nodeValue)) break;
    }
    if (!node) return;
    const before = node.nodeValue;
    const value = score.toFixed(1);
    const after = before.replace(before.trim(), value);
    // 不给替换后的分数添加提示。若站点自带提示，恢复原评分时一并还原。
    const title = star.getAttribute('title');
    applied = { star, key, node, before, after, score, title };
    if (title !== null) star.removeAttribute('title');
    if (after !== before) node.nodeValue = after;
  }

  // ------------------------------------------------------------------ DOM

  function page$() {
    const list = document.querySelectorAll('#itemDetailPage');
    if (!list.length) return null;
    // 从一个详情页点进另一个详情页时，客户端会再建一个 #itemDetailPage（同 id 两份），
    // 旧的留在 DOM 里并加 .hide。所以取「可见且已布局」的最后一个，而不是 getElementById。
    for (let i = list.length - 1; i >= 0; i--) {
      const el = list[i];
      if (el === leaving || el.classList.contains('hide')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return el;
    }
    return null;
  }

  function titleOf(page) {
    const el = page && page.querySelector('.nameContainer .itemName:not(.originalTitle)');
    const text = el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    return Array.from(text).slice(0, MAX_TITLE).join('');
  }

  function yearOf(page) {
    const el = page && page.querySelector('.itemMiscInfo-primary .mediaInfoItem');
    const m = el ? /(?:19|20)\d{2}/.exec(el.textContent) : null;
    return m ? Number(m[0]) : 0;
  }

  function anchorLabel(a, fallback) {
    const text = a ? a.textContent.replace(/\s+/g, ' ').trim() : '';
    return text && Array.from(text).length <= 12 ? text : fallback;
  }

  // 想要哪几个胶囊：先看外链，Bangumi 没有精确链接时退化成本页标题的搜索
  function wantPills(page) {
    const links = page ? Array.from(page.querySelectorAll('.itemExternalLinks a[href]')) : [];
    let bgm = null;
    let tmdb = null;
    let kind = '';

    for (const a of links) {
      let url;
      try { url = new URL(a.getAttribute('href'), location.origin); } catch (e) { continue; }
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;

      if (!bgm && BGM_HOST.test(url.hostname)) bgm = { a, url };

      // 只在「番剧 / 电影」的主详情页加胶囊：
      //   番剧  /tv/N          电影 /movie/N      -> 加
      //   季    /tv/N/season/S  集 …/episode/E    -> 不加（主详情页上已经能点到）
      //   人物 /person/…       合集 /collection/… -> 不加
      if (!tmdb && TMDB_HOST.test(url.hostname)) {
        const k = /^\/tv\/\d+\/?$/.test(url.pathname) ? 'series'
          : /^\/movie\/\d+\/?$/.test(url.pathname) ? 'movie' : '';
        if (k) {
          tmdb = { a, url };
          kind = k;
        }
      }
    }

    const out = [];

    const query = titleOf(page);
    const year = yearOf(page);
    const original = normal(page.querySelector('.nameContainer .originalTitle')?.textContent);
    const directId = bgm ? Number(/^\/subject\/(\d+)\/?$/.exec(bgm.url.pathname)?.[1]) : 0;
    const source = validId(directId) ? 'bgm:' + directId : tmdb?.url.pathname;
    const info = { key: 'bangumi', query, original, year, source, kind };
    if (bgm) {
      out.push({ ...info, href: bgm.url.href, label: anchorLabel(bgm.a, 'Bangumi'), tip: TIP.bgm, icon: 'open_in_new',
        kind: validId(directId) ? kind || 'series' : '', directId });
    } else if (bgmEnabled() && kind && query) {
      out.push({
        ...info, href: SEARCH_URL + encodeURIComponent(query), label: 'Bangumi', tip: TIP.search, icon: 'search',
        cacheKey: query.toLowerCase() + '|' + year + '|' + kind
      });
    }

    if (tmdb) {
      out.push({ key: 'tmdb', href: tmdb.url.href, label: anchorLabel(tmdb.a, 'TMDB'), tip: TIP.tmdb, icon: 'open_in_new' });
    }

    return out;
  }

  function create(w) {
    const el = document.createElement('a');
    el.className = PILL_CLASS;
    el.target = '_blank';
    el.rel = 'noopener noreferrer';
    el.dataset.jlPill = w.key;
    const icon = document.createElement('span');
    icon.className = 'material-icons';
    icon.setAttribute('aria-hidden', 'true');
    el.appendChild(icon);
    el.appendChild(document.createTextNode(w.label));
    el.dataset.jlLabel = w.label;
    return el;
  }

  // 只在值真的不同时才写，避免自己的写入再次触发 MutationObserver 造成空转
  function paint(el, w) {
    const resolved = el.dataset.jlResolved;
    const href = resolved ? EXACT_URL + resolved : w.href;
    const tip = resolved ? TIP.bgm : w.tip;
    const icon = resolved || w.icon === 'open_in_new' ? 'open_in_new' : 'search';

    if (el.getAttribute('href') !== href) el.setAttribute('href', href);
    if (el.getAttribute('title') !== tip) el.setAttribute('title', tip);

    const span = el.querySelector('.material-icons');
    if (span && span.textContent !== icon) span.textContent = icon;

    if (el.dataset.jlLabel !== w.label) {
      el.dataset.jlLabel = w.label;
      if (el.lastChild && el.lastChild.nodeType === 3) el.lastChild.nodeValue = w.label;
    }
  }

  function upgrade(el, w, page, row) {
    const star = row.querySelector('.starRatingContainer');
    const type = page.querySelector('.mainDetailButtons .btnPlaystate')?.dataset.type;
    const series = type === 'Series' && w.kind === 'series' && w.year && w.query;
    const rate = bgmEnabled() && CFG.bgmRating !== false &&
      series && star && anime(page);
    // 原名、外链 ID 均进入评分键。旧版的 90 天链接缓存本身不能证明评分可信。
    const identity = JSON.stringify([w.source, w.query, w.original, w.year, w.kind]);
    const link = w.cacheKey && cacheGet(CACHE_KEY, w.cacheKey);
    const rating = rate && cacheGet(SCORE_KEY, identity);
    const id = w.directId || (validScore(rating?.score) && rating.id) || link?.id;
    if (w.cacheKey && validId(id) && el.dataset.jlResolved !== String(id)) {
      el.dataset.jlResolved = String(id);
      paint(el, w);
    }
    displayRating(star, rate && identity, rating);
    if (!(w.cacheKey && !link) && !(rate && !rating)) return;
    if (inflight.has(identity) || Date.now() < retryAt || Date.now() < failed.get(identity)) return;
    inflight.add(identity);
    enqueue(() => search(w)).then(result => {
      inflight.delete(identity);
      if (!result) {
        // 网络错误不写入 7 天未命中缓存，也不在 DOM 变化时反复重试。
        if (failed.size >= MAX_ENTRIES) failed.delete(failed.keys().next().value);
        failed.set(identity, Date.now() + 30_000);
        return;
      }
      failed.delete(identity);
      if (w.cacheKey && (!link || (result.score && result.id !== link.id))) {
        cacheSet(CACHE_KEY, w.cacheKey, { id: result.id });
      }
      if (rate) cacheSet(SCORE_KEY, identity, result);
      log('resolved', result.id);
      // 回包只更新缓存。当前可见页每次按自身信息取值，永远不向上次的节点写入。
      schedule();
    });
  }

  function clearAll() {
    restoreRating();
    document.querySelectorAll('[data-jl-pill]').forEach((el) => el.remove());
  }

  function sync() {
    if (!ROUTE.test(location.hash)) { clearAll(); return; }

    const page = page$();
    const row = page?.querySelector('.itemMiscInfo-primary');
    const itemId = page?.querySelector('.mainDetailButtons .btnPlaystate')?.dataset.id;
    const routeId = new URLSearchParams(location.hash.split('?')[1]).get('id');
    if (!row || (itemId && routeId && itemId !== routeId)) { clearAll(); return; }

    // 同 id 的旧详情页（已被 .hide 藏起来）里不留上次的胶囊：万一客户端把它重新显示出来，
    // 不会先闪一帧别的条目的链接。
    document.querySelectorAll('#itemDetailPage').forEach((p) => {
      if (p === page) return;
      p.querySelectorAll('[data-jl-pill]').forEach((el) => el.remove());
    });

    const want = wantPills(page);
    if (!want.some(w => w.key === 'bangumi')) restoreRating();

    // 1) 不需要的摘掉（换条目、外链变了、离开详情页）
    row.querySelectorAll('[data-jl-pill]').forEach((el) => {
      if (!want.some((w) => w.key === el.dataset.jlPill)) el.remove();
    });

    // 2) 需要的补上 / 更新
    const nodes = want.map((w) => {
      let el = row.querySelector('[data-jl-pill="' + w.key + '"]');
      if (!el) el = create(w);
      const wantKey = w.cacheKey || w.source || '';
      if (el.dataset.jlWantKey !== wantKey) {
        // 换了番剧：上一条的解析结果作废
        delete el.dataset.jlResolved;
        el.dataset.jlWantKey = wantKey;
      }
      paint(el, w);
      return el;
    });

    // 3) 位置：紧跟在原有信息后面，顺序 Bangumi → TMDB（已就位就不动 DOM）
    const tail = Array.prototype.slice.call(row.children, -nodes.length || row.children.length);
    const inPlace = nodes.length > 0 && tail.length === nodes.length && tail.every((n, i) => n === nodes[i]);
    if (!inPlace) nodes.forEach((n) => row.appendChild(n));

    // 4) Bangumi 走查询：命中后原地升级成条目页地址
    want.forEach((w, i) => { if (w.key === 'bangumi') upgrade(nodes[i], w, page, row); });
  }

  // ------------------------------------------------------------------ 触发

  let raf = 0;
  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; sync(); });
  }

  function onRouteChange() {
    restoreRating();
    schedule();
    [0, 400, 1200, 2500].forEach((ms) => setTimeout(sync, ms));
  }

  function boot() {
    const root = document.body || document.documentElement;
    try {
      new MutationObserver(records => {
        if (!applied && !ROUTE.test(location.hash)) return;
        if (records.some(r => r.type !== 'attributes' || r.target.matches(
          '#itemDetailPage, .btnPlaystate, .itemExternalLinks a'
        ))) schedule();
      }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['class', 'data-id', 'data-type', 'href'] });
    } catch (e) { /* 老浏览器没有 MutationObserver：还有下面的定时复查 */ }

    document.addEventListener('viewshow', () => { leaving = null; schedule(); }, true);
    for (const name of ['viewbeforehide', 'viewdestroy']) {
      document.addEventListener(name, event => {
        if (event.target?.id !== 'itemDetailPage') return;
        leaving = event.target;
        if (applied && leaving.contains(applied.star)) restoreRating();
      }, true);
    }
    window.addEventListener('hashchange', onRouteChange);
    window.addEventListener('popstate', onRouteChange);

    schedule();
    [0, 300, 1000].forEach((ms) => setTimeout(sync, ms));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

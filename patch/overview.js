/* 番剧和季简介的展开键，以及桌面详情页的横排焦点。沿用 Jellyfin 的展开和滚动功能。 */
(() => {
  'use strict';

  if (window.__jfOverview) return;
  window.__jfOverview = true;

  let active;
  let frame = 0;

  function measure() {
    frame = 0;
    if (!active) return;
    const { text, button, item } = active;
    const type = item.dataset.type;
    const series = type === 'Series' || type === 'Season';
    const layout = document.documentElement.classList;
    const rails = layout.contains('layout-desktop') && (series || type === 'Movie' || type === 'Episode');
    active.page.toggleAttribute('data-jf-rails', rails);

    // 电影和分集只处理横排，简介仍由 Jellyfin 管理。
    if (!text || !button) return;
    const enabled = series && !button.hidden && !layout.contains('layout-tv');
    text.toggleAttribute('data-jf-overview', enabled);
    if (!enabled) {
      if (active.describe) button.removeAttribute('aria-expanded');
      return;
    }

    // 同一个详情页可能先有简介，随后加载了没有简介的季。
    if (text.hidden || text.classList.contains('hide') || !text.hasChildNodes()) {
      button.classList.add('hide');
      return;
    }

    // 用户展开后保持全文可读。收起时再检查是否还需要按钮。
    const expanded = !text.classList.contains('detail-clamp-text');
    if (active.describe && button.getAttribute('aria-expanded') !== String(expanded)) {
      button.setAttribute('aria-expanded', String(expanded));
    }
    if (expanded) return;
    // 与 Jellyfin renderOverview 的 2px 舍入容差一致。
    const height = text.clientHeight;
    if (height) button.classList.toggle('hide', text.scrollHeight - height <= 2);
  }

  // 桌面端的横排靠位移滚动。键盘切到屏外时只移动这一排，保持标题和正文位置不变。
  function revealCard(e) {
    if (!e.currentTarget.hasAttribute('data-jf-rails')) return;
    const card = e.target.closest('.detailPageSecondaryContainer .animatedScrollX > .card');
    const scroller = card?.closest('.emby-scroller');
    if (typeof scroller?.scrollToPosition !== 'function' || !e.target.matches(':focus-visible')) return;

    const item = card.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    if (item.left >= bounds.left - 1 && item.right <= bounds.right + 1) return;
    // 相对滑轨计算中心差，兼容从右向左的布局和进行中的过渡。
    const track = card.parentElement.getBoundingClientRect();
    scroller.scrollToPosition(item.left - track.left + (item.width - bounds.width) / 2, true);
  }

  function schedule() {
    if (active && !frame) frame = requestAnimationFrame(measure);
  }

  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  const changes = new MutationObserver(schedule);

  function detach() {
    if (!active) return;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    active.page.removeEventListener('focusin', revealCard);
    changes.disconnect();
    resize?.disconnect();
    active.page.removeAttribute('data-jf-rails');
    active.text?.removeAttribute('data-jf-overview');
    if (active.describe) active.button.removeAttribute('aria-expanded');
    active = null;
  }

  function attach(page) {
    detach();
    const text = page.querySelector('.detailSectionContent > .overview');
    const button = page.querySelector('.detailSectionContent > .overview + .overview-controls .overview-expand');
    const item = page.querySelector('.mainDetailButtons .btnPlaystate');
    if (!item) return;

    // viewshow 可能早于简介和条目类型写入。只观察当前页，不扫描整棵文档树。
    active = { page, text, button, item, describe: button && !button.hasAttribute('aria-expanded') };
    page.addEventListener('focusin', revealCard);
    changes.observe(item, { attributes: true, attributeFilter: ['data-type'] });
    schedule();
    if (!text || !button) return;
    changes.observe(button, { attributes: true, attributeFilter: ['hidden'] });
    changes.observe(text, {
      attributes: true, attributeFilter: ['class', 'hidden'],
      childList: true, subtree: true, characterData: true
    });
    resize?.observe(text);
  }

  document.addEventListener('viewshow', e => {
    if (e.target.id === 'itemDetailPage') attach(e.target);
  }, true);
  for (const name of ['viewbeforehide', 'viewdestroy']) {
    document.addEventListener(name, e => {
      if (active?.page === e.target) detach();
    }, true);
  }
  window.addEventListener('resize', schedule);
  document.fonts?.addEventListener('loadingdone', schedule);

  // boot.js 异步加载，打开详情直链时页面可能已经显示。
  const current = Array.from(document.querySelectorAll('#itemDetailPage'))
    .find(page => page.getClientRects().length);
  if (current) attach(current);
})();

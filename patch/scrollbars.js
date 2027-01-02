/* 桌面端悬浮滚动条。复用页面和 Jellyfin 横排的滚动位置，不创建新的滚动容器。 */
(() => {
  'use strict';

  if (window.__jfScrollbars || !window.ResizeObserver || !window.PointerEvent) return;
  window.__jfScrollbars = true;

  const root = document.documentElement;
  const bars = new Map();
  const tracked = new Set();
  const tolerance = 2;
  const minEpisodes = 18;
  const episodeRow = '.listItem[data-type="Episode"]';
  const clamp = n => Math.max(0, Math.min(1, n));
  const resize = new ResizeObserver(schedule);
  const touch = matchMedia('(hover: none) and (pointer: coarse)');
  const contrast = matchMedia('(forced-colors: active)');
  let scan = 0;
  let departing;

  function schedule() {
    if (!scan) scan = requestAnimationFrame(measure);
  }

  // 只接管已有横向行程的鼠标手势。触摸、键盘和纵向页面继续走 Jellyfin 的事件。
  function enableDrag(frame, slider, listeners, position, moveTo, show, isTransform) {
    const controls = 'button, input, textarea, select, label, summary, [role="button"], [role="slider"], [role="textbox"], [contenteditable], .cardOverlayButton';
    const text = '.cardText, .listItemBody, .listItemBodyText, .overview, .listItem-overview, p, pre, [data-jf-selectable]';
    const { signal } = listeners;
    let gesture;
    let clickGuard;

    function clearGuard() {
      if (!clickGuard) return;
      clearTimeout(clickGuard.timer);
      window.removeEventListener('click', clickGuard.block, true);
      clickGuard = null;
    }

    // 只吞掉同一次抬手产生的鼠标点击。键盘点击或下一次按下不受影响。
    function suppressClick(id) {
      const block = event => {
        if (!event.detail || !frame.contains(event.target) ||
            (event.pointerId > 0 && event.pointerId !== id)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        clearGuard();
      };
      window.addEventListener('click', block, true);
      clickGuard = { block, timer: setTimeout(clearGuard, 0) };
    }

    function end(event) {
      const g = gesture;
      if (!g || (event?.pointerId != null && g.id !== event.pointerId)) return;
      gesture = null;
      g.events.abort();
      if (!g.dragging) return;
      if (event?.type === 'pointerup') suppressClick(g.id);
      if (frame.hasPointerCapture(g.id)) frame.releasePointerCapture(g.id);
      frame.removeAttribute('data-jf-dragging');
      if (!signal.aborted) show();
    }

    function move(event) {
      const g = gesture;
      if (!g || event.pointerId !== g.id) return;
      if (!(event.buttons & 1)) { end(event); return; }
      const dx = event.clientX - g.x;
      if (!g.dragging) {
        const dy = Math.abs(event.clientY - g.y);
        if (Math.max(Math.abs(dx), dy) < 7) return;
        if (dy >= Math.abs(dx)) { end(event); return; }
        g.dragging = true;
        frame.setPointerCapture(g.id);
        frame.setAttribute('data-jf-dragging', '');
      }
      event.preventDefault();
      // 两种方向均使用物理坐标。RTL 行的有效位置是 [-range, 0]。
      moveTo(g.start - dx);
    }

    frame.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'mouse' || !event.isPrimary || event.button !== 0 || gesture) return;
      clearGuard();
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
          event.target.closest(controls + ', ' + text) || event.target.isContentEditable) return;
      const events = new AbortController();
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, start: position(), events };
      const options = { capture: true, signal: events.signal };
      window.addEventListener('pointermove', move, options);
      window.addEventListener('blur', end, { signal: events.signal });
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        window.addEventListener(name, end, options);
      }
    }, { signal });

    // Jellyfin 在外框的 mousedown 上也装了拖动器。保留子元素的按下事件和浏览器默认选字。
    slider.addEventListener('mousedown', event => {
      if (isTransform() && event.button === 0) event.stopPropagation();
    }, { signal });
    frame.addEventListener('mousedown', event => {
      if (gesture && isTransform() && !slider.contains(event.target)) event.stopPropagation();
    }, { capture: true, signal });
    frame.addEventListener('dragstart', event => {
      if (gesture) event.preventDefault();
    }, { signal });
    signal.addEventListener('abort', () => { end(); clearGuard(); }, { once: true });
  }

  function create(frame, slider) {
    const vertical = !slider;
    const host = vertical ? document.body : frame.parentElement;
    const rail = document.createElement('div');
    const thumb = document.createElement('span');
    const label = document.createElement('span');
    // 键盘与读屏继续使用原有页面和卡片，滚动条不插入 Tab 顺序。
    rail.className = 'jf-scroll jf-scroll-' + (vertical ? 'y' : 'x');
    rail.setAttribute('aria-hidden', 'true');
    thumb.className = 'jf-scroll-thumb';
    label.className = 'jf-scroll-number';
    if (vertical) thumb.append(label);
    rail.append(thumb);
    if (!vertical && getComputedStyle(host).position === 'static') host.setAttribute('data-jf-scroll-host', '');
    host.append(rail);
    if (vertical) root.setAttribute('data-jf-scroll-page', '');

    let range, travel, size, rtl, custom, pointer, grab, timer, paint, current;
    let moving = false;
    let focusedRow;
    const listeners = new AbortController();
    const on = (target, type, fn) => target.addEventListener(type, fn, { signal: listeners.signal });

    function mark(row) {
      if (current !== row) {
        current?.removeAttribute('data-jf-reading');
        current = row;
        row?.setAttribute('data-jf-reading', '');
      }
      const title = row?.querySelector('.listItemBodyText:not(.secondary)')?.textContent || '';
      // 沿用站点的集号，不按列表下标推算。复用行节点或异步补全标题时也能更新。
      const number = title.trim().match(/^\d{1,4}(?!\d)/)?.[0] || '';
      if (label.textContent !== number) label.textContent = number;
    }

    function fade() {
      if (pointer != null || rail.matches(':hover') || frame.hasAttribute('data-jf-dragging')) return;
      rail.classList.remove('jf-scroll-active');
      if (vertical) {
        focusedRow = null;
        mark(null);
      }
    }

    function reveal() {
      clearTimeout(timer);
      rail.classList.add('jf-scroll-active');
      timer = setTimeout(fade, 1350);
    }

    function position() {
      if (vertical) return frame.scrollTop;
      if (!custom) return frame.scrollLeft;
      // 过渡中按实际位移更新，不提前跳到动画终点。
      if (!moving && typeof frame.getScrollPosition === 'function') return frame.getScrollPosition() || 0;
      const value = getComputedStyle(slider).transform;
      return value === 'none' ? 0 : -new DOMMatrixReadOnly(value).m41;
    }

    function draw() {
      paint = 0;
      const reversed = rtl && !vertical;
      const fraction = clamp(position() / (reversed ? -range : range));
      const offset = (reversed ? 1 - fraction : fraction) * travel;
      thumb.style.transform = (vertical ? 'translateY(' : 'translateX(') + offset + 'px)';
      if (vertical && rail.classList.contains('jf-scroll-active')) {
        const x = root.clientWidth * .58;
        const y = root.clientHeight * .46;
        const rowAt = h => document.elementFromPoint(x, h)?.closest('#childrenContent .listItem[data-type="Episode"]');
        mark(focusedRow?.isConnected ? focusedRow : rowAt(y) || rowAt(y + 18) || rowAt(root.clientHeight * .67));
      }
      if (moving) update();
    }

    function update() {
      if (!paint) paint = requestAnimationFrame(draw);
    }

    function show() {
      focusedRow = null;
      reveal();
      update();
    }

    function seek(event) {
      const rect = rail.getBoundingClientRect();
      const offset = vertical ? event.clientY - rect.top : event.clientX - rect.left;
      const fraction = clamp((offset - grab) / travel);
      const value = Math.round(range * (rtl && !vertical ? fraction - 1 : fraction));
      moveTo(value);
    }

    function moveTo(target) {
      const value = rtl && !vertical ? Math.min(0, Math.max(-range, target)) : Math.min(range, Math.max(0, target));
      if (vertical) window.scrollTo({ top: value, behavior: 'instant' });
      else if (!custom) frame.scrollTo({ left: value, behavior: 'instant' });
      else if (typeof frame.scrollToPosition === 'function') frame.scrollToPosition(value, true);
      else {
        // React 横排只暴露横向滚轮事件。其滚动引擎每 100 单位滚动 200px。
        frame.dispatchEvent(new WheelEvent('wheel', { deltaX: (value - position()) / 2, cancelable: true }));
      }
      show();
    }

    function release(event) {
      if (pointer == null || event.pointerId !== pointer) return;
      pointer = null;
      rail.classList.remove('jf-scroll-drag');
      frame.removeAttribute('data-jf-dragging');
      show();
    }

    on(rail, 'pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || pointer != null) return;
      event.preventDefault();
      event.stopPropagation();
      pointer = event.pointerId;
      rail.setPointerCapture(pointer);
      const rect = thumb.getBoundingClientRect();
      const offset = vertical ? event.clientY - rect.top : event.clientX - rect.left;
      grab = offset >= 0 && offset <= size ? offset : size / 2;
      rail.classList.add('jf-scroll-drag');
      frame.setAttribute('data-jf-dragging', '');
      seek(event);
    });
    on(rail, 'pointermove', event => {
      if (event.pointerId === pointer) seek(event);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(rail, type, release);
    on(rail, 'pointerenter', show);
    on(rail, 'pointerleave', reveal);
    on(rail, 'click', event => event.stopPropagation());
    on(vertical ? window : frame, 'scroll', show);
    if (vertical) {
      on(document, 'focusin', event => {
        const row = event.target.closest?.('#childrenContent .listItem[data-type="Episode"]');
        if (!row || !event.target.matches(':focus-visible')) return;
        focusedRow = row;
        reveal();
        update();
      });
    } else {
      enableDrag(frame, slider, listeners, position, moveTo, show, () => custom);
      on(frame, 'scrollanimate', show);
      // 轨道本身仍是命中区域。鼠标靠近列表底部时显示，避免进入整行就出现。
      on(frame, 'pointermove', event => {
        const rect = frame.getBoundingClientRect();
        if (event.clientY >= rect.bottom - 24) show();
      });
      // 键盘选集的位置由 overview.js 管理，轨道只显示当前进度。
      on(frame, 'focusin', show);
      for (const type of ['transitionrun', 'transitioncancel', 'transitionend']) {
        on(slider, type, event => {
          if (event.target !== slider || event.propertyName !== 'transform') return;
          moving = type === 'transitionrun';
          if (moving) show();
          else update();
        });
      }
    }

    function layout(view, max, transform) {
      custom = transform;
      range = max;
      rtl = getComputedStyle(frame).direction === 'rtl';
      let length;
      if (vertical) {
        const header = Array.from(document.querySelectorAll('.MuiAppBar-root, .skinHeader'))
          .find(el => el.getClientRects().length);
        const top = Math.min(view * .34, Math.max(12, (header?.getBoundingClientRect().bottom || 0) + 10));
        length = Math.max(16, view - top - 14);
        rail.style.top = top + 'px';
        rail.style.height = length + 'px';
      } else {
        frame.setAttribute('data-jf-scroll-row', custom ? 'transform' : 'native');
        const inset = Math.min(48, frame.clientWidth * .045);
        length = frame.clientWidth - 2 * inset;
        rail.style.left = frame.offsetLeft + inset + 'px';
        rail.style.top = frame.offsetTop + frame.offsetHeight - 9 + 'px';
        rail.style.width = length + 'px';
      }
      size = Math.min(length - 5, Math.max(34, length * view / (max + view)));
      travel = length - size;
      thumb.style[vertical ? 'height' : 'width'] = size + 'px';
      update();
    }

    function destroy() {
      listeners.abort();
      clearTimeout(timer);
      cancelAnimationFrame(paint);
      mark(null);
      if (pointer != null && rail.hasPointerCapture(pointer)) rail.releasePointerCapture(pointer);
      frame.removeAttribute('data-jf-dragging');
      rail.remove();
      if (vertical) root.removeAttribute('data-jf-scroll-page');
      else {
        frame.removeAttribute('data-jf-scroll-row');
        if (!host.querySelector(':scope > .jf-scroll-x')) host.removeAttribute('data-jf-scroll-host');
      }
    }

    if (vertical) reveal();
    return { slider, rail, layout, destroy };
  }

  function measure() {
    scan = 0;
    const next = new Set();
    const watch = new Set();
    const page = document.scrollingElement;
    function attach(frame, slider, view, max, custom) {
      if (max <= tolerance || view < 1) return;
      let bar = bars.get(frame);
      if (!bar || !bar.rail.isConnected || bar.slider !== slider || (slider && bar.rail.parentElement !== frame.parentElement)) {
        bar?.destroy();
        bar = create(frame, slider);
        bars.set(frame, bar);
      }
      bar.layout(view, max, custom);
      next.add(frame);
    }

    function measureRow(frame, slider) {
      watch.add(frame);
      watch.add(slider);
      if (!frame.clientWidth || !frame.clientHeight) return;
      // 加载占位卡片和隐藏项不参与计数，短横排保留 Jellyfin 自身的交互。
      const episodes = slider.querySelectorAll(':is(.listItem, .card)[data-type="Episode"]:not(.hide, [hidden])');
      if (episodes.length < minEpisodes) return;
      // 固定宽度的横排可能只改变卡片尺寸，外框和滑轨本身都不会触发 ResizeObserver。
      for (const card of slider.children) watch.add(card);
      const mode = frame.getScrollEventName?.();
      const custom = mode ? mode === 'scrollanimate' : slider.classList.contains('animatedScrollX');
      // translateX 会改变外框的 scrollWidth。必须用未平移的滑轨自身计算行程。
      const viewport = custom ? slider : frame;
      if (!custom && !/^(auto|scroll)$/.test(getComputedStyle(frame).overflowX)) return;
      attach(frame, slider, viewport.clientWidth, viewport.scrollWidth - viewport.clientWidth, custom);
    }

    if (page && document.body && !document.querySelector('#indexPage:not(.hide, [hidden], [aria-hidden="true"])') &&
        !(departing?.isConnected && departing.getClientRects().length) &&
        !touch.matches && !contrast.matches && getComputedStyle(root).getPropertyValue('--jf-scrollbars').trim() === '1') {
      // Jellyfin 会缓存上一页。只观察可见详情，切页时由下方的统一清理逻辑撤销旧轨道。
      for (const detail of document.querySelectorAll('#itemDetailPage:not(.hide, [hidden])')) {
        watch.add(detail);
        if (!detail.getClientRects().length || detail.closest('[aria-hidden="true"]')) continue;
        const type = detail.querySelector('.mainDetailButtons .btnPlaystate')?.dataset.type;
        const section = detail.querySelector('#listChildrenCollapsible');
        if (section && (!type || type === 'Season')) {
          watch.add(section);
          const row = section.querySelector(episodeRow + ':not(.hide, [hidden])');
          if (row && row.offsetHeight && row.offsetWidth) {
            watch.add(document.body);
            const wrapper = detail.querySelector('.detailPageWrapperContainer');
            if (wrapper) watch.add(wrapper);
            attach(page, null, page.clientHeight, page.scrollHeight - page.clientHeight, false);
          }
        }
        if (type && type !== 'Episode') continue;
        for (const slider of detail.querySelectorAll('.moreFromSeasonSection .scrollSlider')) {
          const frame = slider.closest('.emby-scroller, [is="emby-scroller"]') || slider.parentElement;
          if (frame.dataset.horizontal === 'false') continue;
          measureRow(frame, slider);
        }
      }
    }

    for (const [frame, bar] of bars) if (!next.has(frame)) {
      bar.destroy();
      bars.delete(frame);
    }
    for (const el of tracked) if (!watch.has(el)) {
      resize.unobserve(el);
      tracked.delete(el);
    }
    for (const el of watch) if (!tracked.has(el)) {
      resize.observe(el);
      tracked.add(el);
    }
  }

  const changes = new MutationObserver(records => {
    for (const r of records) {
      if (r.target.closest?.('.jf-scroll')) continue;
      if (r.type === 'attributes' && r.attributeName === 'class' &&
          !r.target.matches('html, body, .page, .scrollSlider, .emby-scroller, .itemsContainer, .hide, ' +
            '#listChildrenCollapsible, #childrenContent, .moreFromSeasonSection, .moreFromSeasonSection .card')) continue;
      if (r.attributeName === 'aria-hidden' && !r.target.matches('.page, .mainAnimatedPage')) continue;
      if (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(n => n.classList?.contains('jf-scroll'))) continue;
      schedule();
      break;
    }
  });
  changes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'dir', 'hidden', 'aria-hidden', 'data-type'] });
  for (const media of [touch, contrast]) media.addEventListener('change', schedule);
  for (const name of ['resize', 'pageshow', 'load']) window.addEventListener(name, schedule);
  // 路由事件早于详情内容切换完成，补一次延迟扫描，清理上一页遗留的页面滚动条。
  let routeScanTimer = 0;
  function scheduleRouteScan() {
    schedule();
    clearTimeout(routeScanTimer);
    routeScanTimer = setTimeout(() => {
      routeScanTimer = 0;
      schedule();
    }, 300);
  }
  window.addEventListener('hashchange', scheduleRouteScan);
  // 异步加载样式，或图片的固有尺寸改变了定宽横排的可滚动内容。
  document.addEventListener('load', event => {
    const el = event.target;
    if (el.matches?.('link[rel="stylesheet"]') || (tracked.size && el.matches?.('img') && el.closest('.scrollSlider'))) schedule();
  }, true);
  document.fonts?.addEventListener('loadingdone', schedule);
  document.addEventListener('viewshow', () => {
    departing = null;
    scheduleRouteScan();
  }, true);
  for (const name of ['viewbeforehide', 'viewdestroy']) {
    document.addEventListener(name, event => {
      if (event.target.getClientRects?.().length) departing = event.target;
      schedule();
    }, true);
  }
  schedule();
})();

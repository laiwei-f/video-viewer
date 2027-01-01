// ==UserScript==
// @name         映月（PureReel）一键发送视频
// @namespace    https://purereel.local/
// @version      1.0.0
// @description  在 B 站页面右下角提供「发送到映月」悬浮按钮，并支持在任意网页通过油猴菜单一键把视频发送到桌面版「映月」播放或加入媒体库。
// @author       PureReel
// @match        *://www.bilibili.com/video/*
// @match        *://www.bilibili.com/list/*
// @match        *://b23.tv/*
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const BRIDGE_ADD_URL = 'http://127.0.0.1:47821/api/add';
  const TRACKING_PARAMS = [
    'spm_id_from',
    'vd_source',
    'from_source',
    'from_spmid',
    'share_source',
    'share_medium',
    'share_plat',
    'share_session_id',
    'share_tag',
    'share_times',
    'unique_k',
    'buvid',
    'is_story_h5',
    'mid',
    'plat_id',
    'ts',
    'timestamp',
    'bbid',
    'seid',
    'search_source',
  ];

  function isBilibiliVideoPage(href) {
    try {
      const u = new URL(href || location.href);
      const host = u.hostname.toLowerCase();
      if (host === 'b23.tv') return true;
      if (host.endsWith('bilibili.com')) {
        return u.pathname.startsWith('/video/') || u.pathname.startsWith('/list/');
      }
      return false;
    } catch {
      return false;
    }
  }

  function cleanVideoUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.hostname.toLowerCase().endsWith('bilibili.com')) {
        for (const key of TRACKING_PARAMS) {
          u.searchParams.delete(key);
        }
        u.hash = '';
      }
      return u.toString();
    } catch {
      return rawUrl;
    }
  }

  function detectBestUrl() {
    if (isBilibiliVideoPage(location.href)) {
      return cleanVideoUrl(location.href);
    }
    // On non-Bilibili pages, prefer a direct playable video URL if exposed on <video>
    const videos = Array.from(document.querySelectorAll('video'));
    for (const v of videos) {
      const candidate = v.currentSrc || v.getAttribute('src') || '';
      if (candidate && /^https?:\/\//i.test(candidate) && !candidate.startsWith('blob:')) {
        return candidate;
      }
    }
    return cleanVideoUrl(location.href);
  }

  function detectTitle() {
    const h1 =
      document.querySelector('h1.video-title') ||
      document.querySelector('h1[data-title]') ||
      document.querySelector('h1');
    const raw = (h1 && h1.textContent ? h1.textContent : document.title || '').trim();
    return raw.replace(/_哔哩哔哩_bilibili$/i, '').replace(/\s*-\s*bilibili$/i, '').trim();
  }

  let toastTimer = null;
  function showToast(text, isError) {
    let el = document.getElementById('purereel-bridge-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'purereel-bridge-toast';
      el.style.cssText = [
        'position:fixed',
        'right:20px',
        'bottom:72px',
        'z-index:2147483647',
        'padding:9px 14px',
        'border-radius:10px',
        'font:500 13px/1.4 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
        'color:#F1F2F4',
        'background:rgba(18,20,24,0.95)',
        'border:1px solid rgba(255,255,255,0.14)',
        'box-shadow:0 8px 24px rgba(0,0,0,0.35)',
        'transition:opacity .2s ease',
        'pointer-events:none',
        'max-width:300px',
      ].join(';');
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.borderColor = isError ? 'rgba(248,113,113,0.45)' : 'rgba(229,169,60,0.5)';
    el.style.opacity = '1';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.opacity = '0';
    }, 2800);
  }

  function sendToPureReel(autoPlay) {
    const url = detectBestUrl();
    const title = detectTitle();
    if (!/^https?:\/\//i.test(url)) {
      showToast('当前页面不是有效的 HTTP/HTTPS 视频地址', true);
      return;
    }

    showToast(autoPlay ? '正在发送到「映月」播放…' : '正在添加到「映月」…', false);

    GM_xmlhttpRequest({
      method: 'POST',
      url: BRIDGE_ADD_URL,
      headers: {'Content-Type': 'application/json'},
      timeout: 5000,
      data: JSON.stringify({url, title, autoPlay: Boolean(autoPlay)}),
      onload(res) {
        if (res.status >= 200 && res.status < 300) {
          showToast(autoPlay ? '已发送到「映月」开始播放' : '已添加到「映月」媒体库', false);
        } else {
          showToast('发送失败：请检查「映月」是否为最新版本', true);
        }
      },
      onerror() {
        showToast('未检测到「映月」运行，请先打开 PureReel.exe', true);
      },
      ontimeout() {
        showToast('连接「映月」超时，请确认软件已打开', true);
      },
    });
  }

  // Register Tampermonkey menu commands on all pages (no DOM clutter on non-Bilibili sites)
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('发送到「映月」媒体库', () => sendToPureReel(false));
    GM_registerMenuCommand('在「映月」中立即播放', () => sendToPureReel(true));
  }

  // Floating subtle quick-send bar on Bilibili video pages only
  function removeBar() {
    const existing = document.getElementById('purereel-bridge-bar');
    if (existing) existing.remove();
  }

  function ensureBar() {
    if (!isBilibiliVideoPage(location.href)) {
      removeBar();
      return;
    }
    if (document.getElementById('purereel-bridge-bar') || !document.body) return;

    const bar = document.createElement('div');
    bar.id = 'purereel-bridge-bar';
    bar.style.cssText = [
      'position:fixed',
      'right:20px',
      'bottom:24px',
      'z-index:2147483646',
      'display:inline-flex',
      'align-items:center',
      'gap:4px',
      'padding:4px',
      'border-radius:12px',
      'background:rgba(18,20,24,0.88)',
      'border:1px solid rgba(255,255,255,0.14)',
      'box-shadow:0 8px 24px rgba(0,0,0,0.32)',
      'font:500 12px/1 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
      'color:#F1F2F4',
      'opacity:0.86',
      'transition:opacity .15s ease',
    ].join(';');
    bar.addEventListener('mouseenter', () => {
      bar.style.opacity = '1';
    });
    bar.addEventListener('mouseleave', () => {
      bar.style.opacity = '0.86';
    });

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.textContent = '发送到映月';
    addBtn.title = '静默添加到「映月」媒体库（不打断当前播放）';
    addBtn.style.cssText = [
      'border:0',
      'background:transparent',
      'color:#F1F2F4',
      'padding:7px 10px',
      'border-radius:8px',
      'cursor:pointer',
      'font:inherit',
      'white-space:nowrap',
    ].join(';');
    addBtn.addEventListener('mouseenter', () => {
      addBtn.style.background = 'rgba(255,255,255,0.1)';
    });
    addBtn.addEventListener('mouseleave', () => {
      addBtn.style.background = 'transparent';
    });
    addBtn.addEventListener('click', () => sendToPureReel(false));

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.textContent = '播放';
    playBtn.title = '发送到「映月」并立即播放';
    playBtn.style.cssText = [
      'border:0',
      'background:#E5A93C',
      'color:#0A0B0D',
      'padding:7px 10px',
      'border-radius:8px',
      'cursor:pointer',
      'font:600 12px/1 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
      'white-space:nowrap',
    ].join(';');
    playBtn.addEventListener('mouseenter', () => {
      playBtn.style.background = '#F0B951';
    });
    playBtn.addEventListener('mouseleave', () => {
      playBtn.style.background = '#E5A93C';
    });
    playBtn.addEventListener('click', () => sendToPureReel(true));

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = '本次页面隐藏';
    closeBtn.style.cssText = [
      'border:0',
      'background:transparent',
      'color:#9CA3AF',
      'padding:6px 7px',
      'border-radius:8px',
      'cursor:pointer',
      'font:400 14px/1 system-ui,sans-serif',
    ].join(';');
    closeBtn.addEventListener('click', () => {
      bar.remove();
      dismissedHref = location.href;
    });

    bar.appendChild(addBtn);
    bar.appendChild(playBtn);
    bar.appendChild(closeBtn);
    document.body.appendChild(bar);
  }

  let dismissedHref = '';
  let lastHref = location.href;
  ensureBar();

  // Keep synced with Bilibili SPA route transitions
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      if (lastHref !== dismissedHref) {
        ensureBar();
      }
    } else if (isBilibiliVideoPage(location.href) && location.href !== dismissedHref) {
      ensureBar();
    }
  }, 1200);
})();

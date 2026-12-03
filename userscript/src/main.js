/* ShunQR 油猴版主体：GM API 适配 + 右键菜单 + 框选 + 历史 + 生成。
   全码制版与轻量 QR 版共用本文件，仅解码器不同（由构建脚本注入）。 */
(() => {
  'use strict';

  const EDITION = '/*__EDITION__*/';
  const APP = '__SHUNQR_USER_SCRIPT__';
  if (globalThis[APP]) return;
  globalThis[APP] = true;

  const SHOW_FAB = false; // 右下角悬浮球暂时隐藏；改回 true 即可恢复入口
  const HISTORY_KEY = 'shunqr_history_v1';
  const MAX_HISTORY = 500;
  const MAX_STACK = 60;
  const MIN_SIZE = 14;
  const ACCENT = '#4169e1';

  /* ==================== 依赖库（构建时注入） ==================== */
  /*__LIBS__*/

  /* ==================== GM API 适配 ==================== */
  const gm = {
    get(key, fallback) {
      try {
        const raw = GM_getValue(key, undefined);
        if (raw === undefined || raw === null) return fallback;
        if (typeof raw === 'string') return JSON.parse(raw);
        return raw;
      } catch (err) {
        return fallback;
      }
    },
    set(key, value) {
      try { GM_setValue(key, JSON.stringify(value)); } catch (err) { /* ignore */ }
    },
    async clipboard(text) {
      try { await GM_setClipboard(text, 'text'); return true; } catch (err) { /* fall through */ }
      try { await navigator.clipboard.writeText(text); return true; } catch (err2) { /* fall through */ }
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch (err3) { return false; }
    },
    openTab(url) {
      try { GM_openInTab(url, { active: true }); } catch (err) { window.open(url, '_blank', 'noopener,noreferrer'); }
    },
    fetchBinary(url) {
      // 用 GM_xmlhttpRequest 绕过 CORS 拿原图（扩展无此能力，油猴反而更强）
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: 'GET',
          url,
          responseType: 'arraybuffer',
          timeout: 15000,
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) resolve(res.response);
            else reject(new Error('http-' + res.status));
          },
          onerror: (err) => reject(new Error('network-error')),
          ontimeout: () => reject(new Error('timeout'))
        });
      });
    }
  };

  /* ==================== 全局状态 ==================== */
  let history = [];
  let decodeEngine = 'init';
  let engineReady = false;
  let scanActive = false;
  let stackMode = false;
  let stack = [];
  let currentResults = [];
  let ctxTarget = null;

  /* ==================== 通用工具 ==================== */
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        default: return '&#39;';
      }
    });
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function formatTime(ts) {
    const date = new Date(Number(ts) || Date.now());
    const now = new Date();
    const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    if (date.toDateString() === now.toDateString()) return hm;
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
  }

  function isoTime(ts) {
    const date = new Date(Number(ts) || Date.now());
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  }

  function safeUrl(value) {
    const raw = String(value || '').trim();
    if (!/^(https?|file|ftp):\/\//i.test(raw)) return '';
    try { return new URL(raw).href; } catch (err) { return ''; }
  }

  function hostOf(url) {
    try { return new URL(url).hostname || ''; } catch (err) { return ''; }
  }

  function bytesToBase64(bytes) {
    const chunk = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function sniffMime(bytes) {
    const b = bytes;
    if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
    if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    if (b.length > 2 && b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
    return 'image/png';
  }

  function download(filename, content, mime) {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  /* ==================== 历史 ==================== */
  function loadHistory() {
    const data = gm.get(HISTORY_KEY, []);
    history = Array.isArray(data) ? data : [];
  }

  function saveHistory(results) {
    const now = Date.now();
    const pageUrl = location.href;
    let pageTitle = '';
    try { pageTitle = document.title || ''; } catch (err) { /* ignore */ }

    for (const item of results) {
      const text = String(item.text || '').trim();
      if (!text) continue;
      const duplicate = history.find((entry) => entry.text === text);
      if (duplicate) {
        duplicate.count = (duplicate.count || 1) + 1;
        duplicate.ts = now;
      } else {
        history.unshift({
          id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
          text,
          format: String(item.format || 'QRCode'),
          ts: now,
          count: 1,
          pageUrl,
          pageTitle
        });
      }
    }
    history = history.slice(0, MAX_HISTORY);
    gm.set(HISTORY_KEY, history);
  }

  /* ==================== 解码调度 ==================== */
  async function ensureEngine() {
    if (!engineReady) {
      await window.ShunQRDecoder.preload();
      engineReady = true;
      decodeEngine = window.ShunQRDecoder.name;
    }
  }

  // 从字节数组解码，返回统一结果
  async function decodeBytes(bytes) {
    await ensureEngine();
    const blob = new Blob([bytes], { type: sniffMime(bytes) });
    let bitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch (err) {
      // 兜底：用 <img> + canvas
      bitmap = await bitmapViaImage(blob);
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const results = await window.ShunQRDecoder.decode(imageData);
      return Array.isArray(results) ? results : [];
    } finally {
      if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    }
  }

  function bitmapViaImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image-decode-failed')); };
      img.src = url;
    });
  }

  // 从 URL 取原图并解码（右键图片 / 框内 img）
  async function decodeUrl(url) {
    const bytes = await gm.fetchBinary(url);
    if (!bytes || bytes.byteLength === 0) throw new Error('empty-image');
    return decodeBytes(new Uint8Array(bytes));
  }

  // 从 File 解码（粘贴 / 拖入）
  async function decodeFile(file) {
    if (!file || !/^image\//i.test(file.type || '')) throw new Error('not-image');
    if (file.size > 12 * 1024 * 1024) throw new Error('image-too-large');
    const buffer = await file.arrayBuffer();
    return decodeBytes(new Uint8Array(buffer));
  }

  function handleResults(results, opts) {
    opts = opts || {};
    if (!Array.isArray(results) || results.length === 0) {
      showNotice('没识别到二维码', '常见原因：码太小/模糊、没框住完整区域。试试放大一点，四角留白再扫。也可以直接右键原图识别。');
      return;
    }
    saveHistory(results);
    if (stackMode) {
      pushStack(results);
      enterScan();
      return;
    }
    currentResults = results;
    showResults(results);
    refreshHistoryView();
  }

  /* ==================== Shadow DOM 构建 ==================== */
  let host = null;
  let shadow = null;
  let els = {};

  function buildUI() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = 'shunqr-userscript-root';
    const base = {
      all: 'initial',
      position: 'static',
      margin: '0',
      padding: '0',
      border: '0',
      'font-family': 'system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif',
      'font-size': '13px',
      'line-height': '1.5',
      'color-scheme': 'light dark'
    };
    for (const [key, value] of Object.entries(base)) host.style.setProperty(key, value, 'important');

    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>/*__CSS__*/</style>
      <div class="host">
        <div class="stage" style="display:none">
          <div class="sel"><div class="sel-size"></div></div>
          <div class="hint"></div>
        </div>
        <button class="fab" title="顺手码：打开面板">码</button>
        <div class="panel">
          <div class="tabs">
            <button class="tab on" data-view="scan">扫码</button>
            <button class="tab" data-view="gen">生成</button>
          </div>
          <div class="phead">
            <span class="ttl">顺手码</span>
            <span class="total"></span>
            <span class="spacer"></span>
            <button class="x" data-act="close" title="关闭">×</button>
          </div>
          <div class="pbody">
            <div data-view-body="scan">
              <button class="primary scan-btn" data-act="scan">框选扫码</button>
              <div class="tools">
                <button data-act="export-csv">导出 CSV</button>
                <button data-act="export-tsv">导出 TSV</button>
                <button data-act="export-json">JSON</button>
                <button class="danger" data-act="clear">清空</button>
              </div>
              <div class="search"><input type="search" placeholder="搜索内容或来源页面…"></div>
              <div class="list"></div>
            </div>
            <div data-view-body="gen" style="display:none">
              <div class="gen">
                <div class="gen-label">内容类型</div>
                <div class="chips" id="gen-types">
                  <button class="chip on" data-type="text">文本</button>
                  <button class="chip" data-type="url">网址</button>
                  <button class="chip" data-type="vcard">名片</button>
                  <button class="chip" data-type="wifi">WiFi</button>
                </div>
                <div class="fields" id="gen-fields" style="margin-top:8px">
                  <div data-panel="text">
                    <textarea id="f-text" rows="4" placeholder="输入任意文字，也可以是长句、编号、备注…" spellcheck="false"></textarea>
                  </div>
                  <div data-panel="url" hidden>
                    <input id="f-url" type="text" placeholder="example.com 或 https://example.com/page" spellcheck="false">
                  </div>
                  <div class="fields grid2" data-panel="vcard" hidden>
                    <input id="f-vc-name" placeholder="姓名">
                    <input id="f-vc-org" placeholder="公司 / 部门">
                    <input id="f-vc-tel" placeholder="手机 / 电话">
                    <input id="f-vc-email" placeholder="邮箱">
                    <input id="f-vc-url" placeholder="网址">
                    <input id="f-vc-addr" placeholder="地址">
                  </div>
                  <div data-panel="wifi" hidden>
                    <input id="f-wf-ssid" placeholder="WiFi 名称（SSID）" spellcheck="false">
                    <input id="f-wf-pass" placeholder="密码（无密码可留空）" spellcheck="false" style="margin-top:6px">
                    <div class="inline-row" style="margin-top:6px">
                      <select id="f-wf-sec">
                        <option value="WPA">WPA / WPA2</option>
                        <option value="WEP">WEP</option>
                        <option value="nopass">无密码</option>
                      </select>
                      <label class="check"><input type="checkbox" id="f-wf-hidden"> 隐藏网络</label>
                    </div>
                  </div>
                </div>
                <p class="gen-hint" id="gen-hint"></p>
                <div class="preview">
                  <canvas id="gen-canvas" width="0" height="0" hidden></canvas>
                  <div id="gen-empty">输入内容后自动生成</div>
                </div>
                <div class="gen-meta" id="gen-meta"></div>
                <details class="style-box">
                  <summary>样式设置</summary>
                  <div class="style-row"><span class="set-label">尺寸</span><select id="st-size"><option value="256">256 px</option><option value="512" selected>512 px</option><option value="1024">1024 px</option></select></div>
                  <div class="style-row"><span class="set-label">容错</span><select id="st-ecc"><option value="L">L 低（约 7%）</option><option value="M" selected>M 中（约 15%）</option><option value="Q">Q 较高（约 25%）</option><option value="H">H 高（约 30%）</option></select></div>
                  <div class="style-row">
                    <span class="set-label">颜色</span>
                    <input type="color" id="st-fg" value="#111111" title="码点颜色">
                    <span class="set-label">码</span>
                    <input type="color" id="st-bg" value="#ffffff" title="背景颜色">
                    <span class="set-label">底</span>
                    <span class="spacer"></span>
                    <button id="st-reset">还原</button>
                  </div>
                </details>
                <div class="gen-actions">
                  <button class="primary" id="gen-png" disabled>下载 PNG</button>
                  <button id="gen-svg" disabled>下载 SVG</button>
                  <button id="gen-copy-img" disabled>复制图片</button>
                  <button id="gen-copy-text" disabled>复制内容</button>
                </div>
              </div>
            </div>
          </div>
          <div class="status">全部数据只存在本机，不上传。</div>
        </div>
        <div class="ctxmenu">
          <div class="cap">ShunQR · ${esc(EDITION)} 版 · Shift+右键呼出</div>
          <button data-ctx="scan-image">扫描这张图片里的二维码</button>
          <div class="sep"></div>
          <button data-ctx="scan">框选扫码</button>
          <button data-ctx="paste">粘贴 / 选择图片识别</button>
          <button data-ctx="open">打开顺手码面板</button>
        </div>
        <div class="result-wrap">
          <div class="result-card">
            <div class="phead"><span class="ttl"></span><span class="spacer"></span><button class="x" data-act="close-result" title="关闭">×</button></div>
            <div class="bd"></div>
            <div class="pfoot">
              <button class="primary" data-act="copy">复制</button>
              <button data-act="open-result">打开链接</button>
              <button data-act="stack">连续扫</button>
              <button data-act="again">再扫一次</button>
            </div>
          </div>
        </div>
        <div class="stack"></div>
        <input type="file" accept="image/*" style="display:none">
      </div>`;

    const q = (sel) => shadow.querySelector(sel);
    els = {
      stage: q('.stage'),
      sel: q('.sel'),
      sizeLabel: q('.sel-size'),
      hint: q('.hint'),
      fab: q('.fab'),
      panel: q('.panel'),
      total: q('.phead .total'),
      list: q('.list'),
      search: q('.search input'),
      status: q('.status'),
      ctxmenu: q('.ctxmenu'),
      resultWrap: q('.result-wrap'),
      resultCard: q('.result-card'),
      resultTitle: q('.result-card .ttl'),
      resultBody: q('.result-card .bd'),
      stack: q('.stack'),
      fileInput: q('input[type=file]'),
      genCanvas: q('#gen-canvas')
    };

    (document.documentElement || document.body).appendChild(host);

    // 悬浮球按需隐藏（保留 DOM 与事件，改 SHOW_FAB 即可恢复）
    if (!SHOW_FAB) els.fab.classList.add('hide');

    // 事件绑定
    els.fab.addEventListener('click', () => togglePanel());
    q('.panel').addEventListener('click', onPanelClick);
    setupPanelDrag(q('.panel .phead'));
    els.search.addEventListener('input', renderHistory);
    q('.tabs').addEventListener('click', onTabClick);
    q('.ctxmenu').addEventListener('click', onCtxClick);
    q('.result-card').addEventListener('click', onResultClick);
    els.stack.addEventListener('click', onStackClick);
    els.fileInput.addEventListener('change', onFileInput);

    els.stage.addEventListener('pointerdown', onPointerDown);
    els.stage.addEventListener('pointermove', onPointerMove);
    els.stage.addEventListener('pointerup', onPointerUp);
    els.stage.addEventListener('pointercancel', onPointerCancel);

    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('click', (e) => {
      if (els.ctxmenu.classList.contains('show') && !els.ctxmenu.contains(e.target)) hideCtxMenu();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (els.ctxmenu.classList.contains('show')) return hideCtxMenu();
        if (els.resultWrap.classList.contains('show')) return closeResult();
        if (scanActive) return exitScan();
        if (els.panel.classList.contains('show')) togglePanel(false);
      }
      if (e.key === 'v' && (e.ctrlKey || e.metaKey)) handlePasteEvent(e);
    }, true);
    document.addEventListener('paste', handlePasteEvent, true);
    document.addEventListener('dragover', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) e.preventDefault(); }, true);
    document.addEventListener('drop', onDrop, true);

    initGen();
    loadHistory();
    renderHistory();
  }

  /* ==================== 面板拖动 ==================== */
  const POS_KEY = 'shunqr_panel_pos_v1';

  function setupPanelDrag(handle) {
    if (!handle) return;
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    // 恢复上次位置
    const saved = gm.get(POS_KEY, null);
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      els.panel.style.left = `${saved.left}px`;
      els.panel.style.top = `${saved.top}px`;
      els.panel.style.right = 'auto';
      els.panel.style.bottom = 'auto';
    }

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      // 点关闭按钮不触发拖动
      if (e.target.closest('[data-act="close"]')) return;
      const rect = els.panel.getBoundingClientRect();
      dragging = true;
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      // 从 right/bottom 切到 left/top，避免拖动跳动
      els.panel.style.left = `${rect.left}px`;
      els.panel.style.top = `${rect.top}px`;
      els.panel.style.right = 'auto';
      els.panel.style.bottom = 'auto';
      els.panel.classList.add('dragging');
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxLeft = window.innerWidth - els.panel.offsetWidth - 4;
      const maxTop = window.innerHeight - els.panel.offsetHeight - 4;
      const left = clamp(e.clientX - offsetX, 4, Math.max(4, maxLeft));
      const top = clamp(e.clientY - offsetY, 4, Math.max(4, maxTop));
      els.panel.style.left = `${left}px`;
      els.panel.style.top = `${top}px`;
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      els.panel.classList.remove('dragging');
      try { handle.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      const rect = els.panel.getBoundingClientRect();
      gm.set(POS_KEY, { left: Math.round(rect.left), top: Math.round(rect.top) });
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /* ==================== 面板开关 / Tab ==================== */
  function togglePanel(force) {
    const show = typeof force === 'boolean' ? force : !els.panel.classList.contains('show');
    els.panel.classList.toggle('show', show);
    if (show) { refreshHistoryView(); if (genState.model) genRefresh(); }
  }

  function onTabClick(e) {
    const tab = e.target.closest('.tab');
    if (!tab) return;
    const view = tab.getAttribute('data-view');
    shadow.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t === tab));
    shadow.querySelectorAll('[data-view-body]').forEach((body) => {
      body.style.display = body.getAttribute('data-view-body') === view ? '' : 'none';
    });
    if (view === 'gen' && genState.model) genRefresh();
  }

  function status(message, warn) {
    els.status.textContent = message;
    els.status.classList.toggle('warn', Boolean(warn));
    clearTimeout(status.timer);
    status.timer = setTimeout(() => { els.status.textContent = '全部数据只存在本机，不上传。'; els.status.classList.remove('warn'); }, 2600);
  }

  /* ==================== 右键菜单 ==================== */
  function onContextMenu(e) {
    // 默认完全放行浏览器原生右键菜单，不 preventDefault、不 stopPropagation。
    // 只有按住 Shift（或 Alt）右键时才弹出顺手码自定义菜单，作为附加入口。
    if (!(e.shiftKey || e.altKey)) return;

    const target = e.target instanceof Element ? e.target : null;
    // 只在我们注入的 UI 之外接管
    if (target && (host.contains(target) || (target.getRootNode && target.getRootNode() === shadow))) return;

    const img = target && target.closest ? target.closest('img') : null;
    ctxTarget = img || null;
    const scanImageBtn = els.ctxmenu.querySelector('[data-ctx="scan-image"]');
    scanImageBtn.style.display = img ? '' : 'none';

    e.preventDefault();
    e.stopPropagation();
    showCtxMenu(e.clientX, e.clientY);
  }

  function showCtxMenu(x, y) {
    els.ctxmenu.classList.add('show');
    const rect = els.ctxmenu.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - rect.width - 8);
    const top = Math.min(y, window.innerHeight - rect.height - 8);
    els.ctxmenu.style.left = Math.max(4, left) + 'px';
    els.ctxmenu.style.top = Math.max(4, top) + 'px';
  }

  function hideCtxMenu() {
    els.ctxmenu.classList.remove('show');
    ctxTarget = null;
  }

  async function onCtxClick(e) {
    const btn = e.target.closest('[data-ctx]');
    if (!btn) return;
    const act = btn.getAttribute('data-ctx');
    const target = ctxTarget; // 先缓存菜单关闭会清空的右键目标
    hideCtxMenu();
    if (act === 'scan-image') {
      if (target) {
        const src = target.currentSrc || target.src;
        if (src) await scanImageUrl(src);
      }
    } else if (act === 'scan') {
      enterScan();
    } else if (act === 'paste') {
      togglePanel(true);
      status('按 Ctrl+V 粘贴图片，或点下面的按钮选择文件');
      els.fileInput.click();
    } else if (act === 'open') {
      togglePanel(true);
    }
  }

  async function scanImageUrl(url) {
    status('正在识别原图…');
    try {
      const results = await decodeUrl(url);
      handleResults(results);
      status('识别完成');
    } catch (err) {
      showNotice('识别失败', translateError(err));
    }
  }

  /* ==================== 框选遮罩 ==================== */
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let keyBound = false;
  let scanToken = 0;

  function applyShade() {
    let lum = null;
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const m = /^rgba?\(([^)]+)\)$/i.exec(String(getComputedStyle(el).backgroundColor || '').replace(/\s+/g, ' ').trim());
      if (!m) continue;
      const parts = m[1].split(/[,/]/).map((p) => parseFloat(p));
      if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
        lum = (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255;
        break;
      }
    }
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const dark = lum === null ? prefersDark : lum < 0.42;
    els.stage.style.setProperty('--qr-shade', dark ? 'rgba(255,255,255,.66)' : 'rgba(15,23,42,.58)');
    els.stage.style.setProperty('--qr-edge', dark ? 'rgba(15,23,42,.38)' : 'rgba(255,255,255,.45)');
  }

  function enterScan() {
    hideCtxMenu();
    closeResult();
    scanToken += 1;
    scanActive = true;
    dragging = false;
    applyShade();
    els.stage.style.display = 'block';
    els.sel.style.display = 'block';
    els.hint.style.display = '';
    els.hint.innerHTML = stackMode
      ? '继续框选下一个 &nbsp;·&nbsp; <em>Esc 结束</em>'
      : '拖动框选二维码区域 &nbsp;·&nbsp; <em>Esc 取消</em>';
    applySel(0, 0, 0, 0);
    syncStack();
    bindKeys();
  }

  function exitScan() {
    scanToken += 1;
    scanActive = false;
    dragging = false;
    els.stage.style.display = 'none';
    els.sel.style.display = 'none';
    unbindKeys();
  }

  function bindKeys() {
    if (keyBound) return;
    keyBound = true;
    window.addEventListener('keydown', onScanKey, true);
  }

  function unbindKeys() {
    if (!keyBound) return;
    keyBound = false;
    window.removeEventListener('keydown', onScanKey, true);
  }

  function onScanKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (stackMode) quitStack();
    else exitScan();
  }

  function applySel(x, y, w, h) {
    const empty = w <= 0 || h <= 0;
    els.sel.style.left = `${x}px`;
    els.sel.style.top = `${y}px`;
    els.sel.style.width = `${w}px`;
    els.sel.style.height = `${h}px`;
    els.sel.style.borderColor = empty ? 'transparent' : '';
    els.sel.classList.toggle('is-empty', empty);
    els.sizeLabel.textContent = empty ? '' : `${Math.round(w)} × ${Math.round(h)}`;
  }

  function onPointerDown(e) {
    if (!scanActive || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    try { els.stage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    els.sel.style.display = 'block';
    applySel(startX, startY, 0, 0);
  }

  function onPointerMove(e) {
    if (!dragging) return;
    e.preventDefault();
    const x = Math.min(startX, e.clientX);
    const y = Math.min(startY, e.clientY);
    applySel(x, y, Math.abs(e.clientX - startX), Math.abs(e.clientY - startY));
  }

  function onPointerCancel() {
    dragging = false;
    applySel(0, 0, 0, 0);
  }

  async function onPointerUp(e) {
    if (!dragging) return;
    dragging = false;
    try { els.stage.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const rect = {
      x: Math.min(startX, e.clientX),
      y: Math.min(startY, e.clientY),
      width: Math.abs(e.clientX - startX),
      height: Math.abs(e.clientY - startY)
    };
    if (rect.width < MIN_SIZE || rect.height < MIN_SIZE) {
      applySel(0, 0, 0, 0);
      els.hint.innerHTML = '选区太小了，再框一次 &nbsp;·&nbsp; <em>Esc 取消</em>';
      return;
    }
    await runScan(rect);
  }

  // 框选后：找框内覆盖的图片元素，取原图解码（油猴无截图 API，这是等价替代）
  async function runScan(rect) {
    const token = scanToken;
    scanActive = false;
    els.hint.style.display = 'none';
    els.sel.style.display = 'none';
    els.stage.style.display = 'none';
    unbindKeys();
    await new Promise((r) => setTimeout(r, 80));
    if (token !== scanToken) return;

    const sources = findImagesInRect(rect);
    if (sources.length === 0) {
      showNotice('框内没有可识别的图片', '油猴脚本无法截取屏幕像素，只能识别网页里的图片元素。请直接右键图片识别，或按 Ctrl+V 粘贴二维码图片。');
      return;
    }

    status(`正在识别 ${sources.length} 张图片…`);
    const allResults = [];
    const seen = new Set();
    for (const src of sources) {
      try {
        const results = src.kind === 'canvas'
          ? await decodeBytes(dataUrlToBytes(src.url))
          : await decodeUrl(src.url);
        for (const item of results) {
          const text = String(item.text || '').trim();
          if (text && !seen.has(text)) { seen.add(text); allResults.push(item); }
        }
      } catch (err) { /* 单张失败不影响其他 */ }
      if (token !== scanToken) return;
    }
    handleResults(allResults);
  }

  function findImagesInRect(rect) {
    const out = [];
    const rx = rect.x;
    const ry = rect.y;
    const rex = rect.x + rect.width;
    const rey = rect.y + rect.height;

    const consider = (url, box, kind) => {
      if (!url) return;
      const ix = Math.max(rx, box.left);
      const iy = Math.max(ry, box.top);
      const ix2 = Math.min(rex, box.right);
      const iy2 = Math.min(rey, box.bottom);
      const area = Math.max(0, ix2 - ix) * Math.max(0, iy2 - iy);
      if (area >= 100) out.push({ url, kind, area });
    };

    document.querySelectorAll('img').forEach((img) => {
      consider(img.currentSrc || img.src, img.getBoundingClientRect(), 'url');
    });
    document.querySelectorAll('canvas').forEach((canvas) => {
      if (canvas === els.genCanvas || canvas.closest('#shunqr-userscript-root')) return;
      consider(canvas.toDataURL('image/png'), canvas.getBoundingClientRect(), 'canvas');
    });
    // CSS background-image
    document.querySelectorAll('*').forEach((el) => {
      const bg = getComputedStyle(el).backgroundImage;
      if (!bg || bg === 'none') return;
      const m = /url\(["']?([^"')]+)["']?\)/.exec(bg);
      if (m) consider(m[1], el.getBoundingClientRect(), 'url');
    });

    out.sort((a, b) => b.area - a.area);
    return out.slice(0, 12);
  }

  function dataUrlToBytes(dataUrl) {
    const comma = dataUrl.indexOf(',');
    return base64ToBytes(dataUrl.slice(comma + 1));
  }

  function translateError(err) {
    const text = String((err && err.message) || err || '');
    if (/timeout|network-error/i.test(text)) return '图片加载超时，可能是网络问题，可改用粘贴图片。';
    if (/http-\d+/.test(text)) return '图片服务器拒绝了请求，可改用粘贴图片。';
    if (/wasm|WebAssembly/i.test(text)) return '解码引擎加载失败，请刷新页面重试。';
    if (/image-too-large/.test(text)) return '图片太大，换一张小于 12MB 的。';
    return `出了点问题：${text || '未知错误'}`;
  }

  /* ==================== 结果展示 ==================== */
  function showResults(results) {
    const single = results.length === 1;
    // 恢复可能被 showNotice 隐藏的按钮
    els.resultCard.querySelectorAll('.pfoot button').forEach((b) => { b.style.display = ''; });
    els.resultTitle.textContent = single ? '识别成功' : `识别到 ${results.length} 个码`;
    const html = results.map((item, index) => `
      <div class="result-item">
        <div class="hd"><span class="badge">${esc(item.format || 'QRCode')}</span>${single ? '' : `<span style="font-size:11px;color:var(--muted)">${index + 1} / ${results.length}</span>`}</div>
        <div class="txt"></div>
      </div>`).join('');
    els.resultBody.innerHTML = html;
    els.resultBody.querySelectorAll('.txt').forEach((node, i) => { node.textContent = String(results[i].text || ''); });

    const urlText = results.find((item) => /^https?:\/\//i.test(String(item.text || '').trim()));
    const openBtn = els.resultCard.querySelector('[data-act="open-result"]');
    openBtn.style.display = urlText ? '' : 'none';
    els.resultWrap.classList.add('show');
  }

  function closeResult() {
    els.resultWrap.classList.remove('show');
  }

  async function onResultClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    if (act === 'close-result') closeResult();
    else if (act === 'again') { closeResult(); enterScan(); }
    else if (act === 'stack') { stackMode = true; stack = []; pushStack(currentResults); closeResult(); enterScan(); }
    else if (act === 'copy') {
      const payload = currentResults.length === 1 ? String(currentResults[0].text || '') : currentResults.map((i) => String(i.text || '')).join('\n');
      const ok = await gm.clipboard(payload);
      btn.textContent = ok ? '已复制' : '失败';
      setTimeout(() => { btn.textContent = '复制'; }, 1400);
    } else if (act === 'open-result') {
      const urlText = currentResults.find((item) => /^https?:\/\//i.test(String(item.text || '').trim()));
      if (urlText) gm.openTab(String(urlText.text).trim());
    }
  }

  function showNotice(title, message) {
    els.resultTitle.textContent = title;
    els.resultBody.innerHTML = '<div class="note"></div>';
    els.resultBody.querySelector('.note').textContent = message;
    els.resultCard.querySelectorAll('.pfoot button').forEach((b) => { b.style.display = ''; });
    els.resultCard.querySelector('[data-act="open-result"]').style.display = 'none';
    els.resultCard.querySelector('[data-act="stack"]').style.display = 'none';
    els.resultCard.querySelector('[data-act="copy"]').style.display = 'none';
    els.resultWrap.classList.add('show');
  }

  /* ==================== 连续扫 ==================== */
  function pushStack(results) {
    const items = results
      .filter((item) => item && String(item.text || '').trim())
      .map((item) => ({ text: String(item.text).trim(), format: String(item.format || 'QRCode') }));
    if (items.length === 0) return;
    stack = [...items, ...stack].slice(0, MAX_STACK);
    syncStack();
  }

  function syncStack() {
    if (!stackMode || stack.length === 0) {
      els.stack.classList.remove('show');
      els.stack.innerHTML = '';
      return;
    }
    els.stack.classList.add('show');
    const rows = stack.map((item, i) => `
      <div class="st-item">
        <span class="badge">${esc(item.format)}</span>
        <span class="st-text"></span>
        <button data-act="copy" data-i="${i}">复制</button>
      </div>`).join('');
    els.stack.innerHTML = `
      <div class="st-hd"><span class="st-title">连续扫码</span><span class="st-count">已扫 ${stack.length} 个</span><button class="x" data-act="quit" title="结束">×</button></div>
      <div class="st-body">${rows}</div>
      <div class="st-ft"><button class="primary" data-act="copyAll">复制全部</button><button data-act="quit">完成</button></div>`;
    els.stack.querySelectorAll('.st-text').forEach((node, i) => { node.textContent = stack[i].text; });
  }

  async function onStackClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    if (act === 'quit') quitStack();
    else if (act === 'copyAll') {
      const ok = await gm.clipboard(stack.map((i) => i.text).join('\n'));
      btn.textContent = ok ? '已复制' : '失败';
      setTimeout(() => { btn.textContent = '复制全部'; }, 1400);
    } else if (act === 'copy') {
      const i = Number(btn.getAttribute('data-i'));
      if (!stack[i]) return;
      const ok = await gm.clipboard(stack[i].text);
      btn.textContent = ok ? '已复制' : '失败';
      setTimeout(() => { btn.textContent = '复制'; }, 1200);
    }
  }

  function quitStack() {
    stackMode = false;
    stack = [];
    syncStack();
    exitScan();
    togglePanel(true);
  }

  /* ==================== 历史面板 ==================== */
  function refreshHistoryView() {
    loadHistory();
    renderHistory();
  }

  function renderHistory() {
    const query = els.search.value.trim().toLowerCase();
    const filtered = query ? history.filter((item) => {
      return String(item.text || '').toLowerCase().includes(query)
        || String(item.pageTitle || '').toLowerCase().includes(query)
        || String(item.pageUrl || '').toLowerCase().includes(query);
    }) : history;

    els.total.textContent = history.length ? `共 ${history.length} 条` : '';
    if (filtered.length === 0) {
      els.list.innerHTML = `<div class="empty">${history.length ? '没有匹配的记录' : '还没有扫描记录<br><span>右键图片即可识别<br>框选扫码 · Ctrl+V 粘贴 · 拖入图片<br>右侧「生成」页可本地生成二维码</span>'}</div>`;
      return;
    }
    els.list.innerHTML = filtered.map((item) => {
      const dup = (item.count || 1) > 1 ? `<span class="dup">×${item.count}</span>` : '';
      const title = String(item.pageTitle || '').trim() || hostOf(item.pageUrl) || '未知页面';
      const url = safeUrl(item.pageUrl);
      const isUrl = /^https?:\/\//i.test(String(item.text || '').trim());
      return `<div class="row">
        <div class="row-hd"><span class="badge">${esc(item.format || 'QRCode')}</span><time>${esc(formatTime(item.ts))}</time>${dup}</div>
        <div class="row-text"></div>
        <div class="row-src">来源：${url ? `<a data-href="${esc(url)}">${esc(title)}</a>` : esc(title)}</div>
        <div class="row-ft">
          <button data-act="h-copy" data-id="${esc(item.id)}">复制</button>
          ${isUrl ? `<button data-act="h-open" data-id="${esc(item.id)}">打开</button>` : ''}
          <button class="danger" data-act="h-del" data-id="${esc(item.id)}">删除</button>
        </div>
      </div>`;
    }).join('');
    els.list.querySelectorAll('.row-text').forEach((node, i) => { node.textContent = String(filtered[i].text || ''); });
  }

  async function onPanelClick(e) {
    const link = e.target.closest('a[data-href]');
    if (link) {
      e.preventDefault();
      gm.openTab(link.getAttribute('data-href'));
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.getAttribute('data-act');

    if (act === 'close') togglePanel(false);
    else if (act === 'scan') enterScan();
    else if (act === 'export-csv') exportAs('csv');
    else if (act === 'export-tsv') exportAs('tsv');
    else if (act === 'export-json') exportAs('json');
    else if (act === 'clear') {
      if (history.length === 0) return status('已经是空的了');
      if (!window.confirm(`确定清空全部 ${history.length} 条记录吗？此操作不可撤销。`)) return;
      history = [];
      gm.set(HISTORY_KEY, history);
      renderHistory();
      status('已清空');
    } else if (act === 'h-copy') {
      const item = history.find((x) => x.id === btn.getAttribute('data-id'));
      if (!item) return;
      const ok = await gm.clipboard(String(item.text || ''));
      btn.textContent = ok ? '已复制' : '失败';
      setTimeout(() => { btn.textContent = '复制'; }, 1300);
    } else if (act === 'h-open') {
      const item = history.find((x) => x.id === btn.getAttribute('data-id'));
      if (item) gm.openTab(String(item.text).trim());
    } else if (act === 'h-del') {
      const id = btn.getAttribute('data-id');
      history = history.filter((x) => x.id !== id);
      gm.set(HISTORY_KEY, history);
      renderHistory();
    }
  }

  function exportAs(kind) {
    loadHistory();
    const query = els.search.value.trim();
    const rows = query ? history.filter((item) => String(item.text || '').toLowerCase().includes(query.toLowerCase())) : history;
    if (rows.length === 0) return status(query ? '当前筛选没有记录' : '没有可导出的记录', true);
    const now = new Date();
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`;
    const base = `二维码扫描-${stamp}`;
    if (kind === 'json') {
      const payload = rows.map((item) => ({ time: isoTime(item.ts), text: item.text, format: item.format || '', count: item.count || 1, sourceTitle: item.pageTitle || '', sourceUrl: item.pageUrl || '' }));
      download(`${base}.json`, JSON.stringify(payload, null, 2), 'application/json');
    } else {
      const csvCell = (v) => { const t = String(v == null ? '' : v); return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const tsvCell = (v) => String(v == null ? '' : v).replace(/\t/g, ' ').replace(/\r?\n/g, ' / ');
      const header = ['时间', '内容', '格式', '重复次数', '来源标题', '来源地址'];
      const body = rows.map((item) => [isoTime(item.ts), item.text, item.format || '', item.count || 1, item.pageTitle || '', item.pageUrl || '']);
      const lines = [header, ...body];
      if (kind === 'csv') download(`${base}.csv`, '\ufeff' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n'), 'text/csv');
      else download(`${base}.tsv`, lines.map((l) => l.map(tsvCell).join('\t')).join('\r\n'), 'text/tab-separated-values');
    }
    status(`已导出 ${rows.length} 条`);
  }

  /* ==================== 粘贴 / 拖入 / 选文件 ==================== */
  function handlePasteEvent(e) {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file' && /^image\//i.test(item.type || '')) {
        const file = item.getAsFile();
        if (file) { e.preventDefault(); ingestFile(file); return; }
      }
    }
  }

  function onDrop(e) {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      ingestFile(files[0]);
    }
  }

  function onFileInput() {
    const file = els.fileInput.files && els.fileInput.files[0];
    if (file) ingestFile(file);
    els.fileInput.value = '';
  }

  async function ingestFile(file) {
    status('正在识别…');
    try {
      const results = await decodeFile(file);
      handleResults(results);
      status('识别完成');
    } catch (err) {
      showNotice('识别失败', translateError(err));
    }
  }

  /* ==================== 生成面板 ==================== */
  const genState = {
    type: 'text',
    style: Object.assign({}, window.QRGen ? window.QRGen.DEFAULT_STYLE : { size: 512, fg: '#111111', bg: '#ffffff', ecc: 'M' }),
    fields: {
      text: { text: '' },
      url: { url: '' },
      vcard: { name: '', org: '', tel: '', email: '', url: '', address: '' },
      wifi: { ssid: '', password: '', security: 'WPA', hidden: false }
    },
    model: null,
    payload: ''
  };
  let genTimer = null;
  const gq = (id) => shadow.getElementById ? shadow.getElementById(id) : shadow.querySelector('#' + id);

  function genFlash(message, warn) {
    els.status.textContent = message;
    els.status.classList.toggle('warn', Boolean(warn));
    clearTimeout(genFlash.timer);
    genFlash.timer = setTimeout(() => { els.status.textContent = '全部数据只存在本机，不上传。'; els.status.classList.remove('warn'); }, 2600);
  }

  function genSyncFields() {
    const data = genState.fields[genState.type];
    if (genState.type === 'url') data.url = gq('f-url').value;
    else if (genState.type === 'vcard') {
      data.name = gq('f-vc-name').value;
      data.org = gq('f-vc-org').value;
      data.tel = gq('f-vc-tel').value;
      data.email = gq('f-vc-email').value;
      data.url = gq('f-vc-url').value;
      data.address = gq('f-vc-addr').value;
    } else if (genState.type === 'wifi') {
      data.ssid = gq('f-wf-ssid').value;
      data.password = gq('f-wf-pass').value;
      data.security = gq('f-wf-sec').value;
      data.hidden = gq('f-wf-hidden').checked;
    } else data.text = gq('f-text').value;
  }

  function genRefresh() {
    const canvas = els.genCanvas;
    if (!canvas || !window.QRGen || !window.QRPayload) return;
    genSyncFields();
    const built = window.QRPayload.build(genState.type, genState.fields[genState.type]);
    if (!built.ok) return genPlaceholder(built.error === 'empty' ? '输入内容后自动生成' : genErrorText(built));
    const model = window.QRGen.build(built.text, genState.style);
    if (!model.ok) return genPlaceholder(genErrorText(model));
    genState.model = model;
    genState.payload = built.text;
    gq('gen-empty').hidden = true;
    canvas.hidden = false;
    window.QRGen.draw(canvas, model, genState.style);
    gq('gen-meta').textContent = `版本 ${model.version} · ${model.moduleCount}×${model.moduleCount} 模块 · 容错 ${model.ecc}`;
    gq('gen-hint').textContent = built.hint || '';
    ['gen-png', 'gen-svg', 'gen-copy-img', 'gen-copy-text'].forEach((id) => { gq(id).disabled = false; });
  }

  function genPlaceholder(message) {
    genState.model = null;
    genState.payload = '';
    els.genCanvas.hidden = true;
    gq('gen-empty').hidden = false;
    gq('gen-empty').textContent = message;
    gq('gen-meta').textContent = '';
    ['gen-png', 'gen-svg', 'gen-copy-img', 'gen-copy-text'].forEach((id) => { gq(id).disabled = true; });
  }

  function genErrorText(result) {
    if (!result) return '生成失败';
    switch (result.error) {
      case 'url-space': return '网址里不要带空格';
      case 'too-long': return `内容太长：${result.bytes} 字节，容错 ${result.ecc} 上限 ${result.limit} 字节`;
      case 'encode-failed': return '生成失败：' + (result.message || '未知错误');
      default: return '生成失败';
    }
  }

  function genDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function genStamp() {
    const now = new Date();
    return `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`;
  }

  function canvasBlob() {
    return new Promise((resolve, reject) => {
      els.genCanvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('toBlob-failed')), 'image/png');
    });
  }

  function initGen() {
    const types = gq('gen-types');
    const fields = gq('gen-fields');
    types.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      genState.type = chip.getAttribute('data-type');
      types.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === chip));
      fields.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.getAttribute('data-panel') !== genState.type; });
      genRefresh();
    });
    fields.addEventListener('input', () => { clearTimeout(genTimer); genTimer = setTimeout(genRefresh, 140); });
    fields.addEventListener('change', () => genRefresh());
    gq('st-size').addEventListener('change', readStyle);
    gq('st-ecc').addEventListener('change', readStyle);
    gq('st-fg').addEventListener('input', readStyle);
    gq('st-bg').addEventListener('input', readStyle);
    gq('st-reset').addEventListener('click', () => {
      genState.style = Object.assign({}, window.QRGen.DEFAULT_STYLE);
      gq('st-size').value = String(genState.style.size);
      gq('st-ecc').value = genState.style.ecc;
      gq('st-fg').value = genState.style.fg;
      gq('st-bg').value = genState.style.bg;
      genRefresh();
    });

    gq('gen-png').addEventListener('click', async () => {
      if (!genState.model) return;
      try { genDownload(await canvasBlob(), `二维码-${genStamp()}.png`); genFlash('已保存 PNG'); }
      catch (err) { genFlash('保存失败', true); }
    });
    gq('gen-svg').addEventListener('click', () => {
      if (!genState.model) return;
      try {
        genDownload(new Blob([window.QRGen.toSVG(genState.model, genState.style)], { type: 'image/svg+xml;charset=utf-8' }), `二维码-${genStamp()}.svg`);
        genFlash('已保存 SVG');
      } catch (err) { genFlash('保存失败', true); }
    });
    gq('gen-copy-img').addEventListener('click', async () => {
      if (!genState.model) return;
      try {
        const blob = await canvasBlob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        genFlash('二维码图片已复制');
      } catch (err) { genFlash('复制图片失败，可改用下载 PNG', true); }
    });
    gq('gen-copy-text').addEventListener('click', async () => {
      if (!genState.payload) return;
      genFlash((await gm.clipboard(genState.payload)) ? '内容已复制' : '复制失败');
    });

    genRefresh();
  }

  function readStyle() {
    genState.style.size = Number(gq('st-size').value) || 512;
    genState.style.ecc = gq('st-ecc').value;
    genState.style.fg = gq('st-fg').value;
    genState.style.bg = gq('st-bg').value;
    genRefresh();
  }

  /* ==================== 油猴菜单 ==================== */
  try {
    GM_registerMenuCommand('框选扫码', () => enterScan());
    GM_registerMenuCommand('打开顺手码面板', () => togglePanel(true));
    GM_registerMenuCommand('识别剪贴板图片（粘贴）', () => { togglePanel(true); status('按 Ctrl+V 粘贴二维码图片'); });
  } catch (err) { /* 某些脚本管理器不支持 */ }

  /* ==================== 启动 ==================== */
  function boot() {
    buildUI();
    // 预热解码引擎（不阻塞 UI）
    ensureEngine().catch(() => {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();

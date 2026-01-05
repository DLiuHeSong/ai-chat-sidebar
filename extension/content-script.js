(function () {
  function isNavigationHomePage() {
    const { hostname, pathname, search } = window.location;
    if (hostname === "www.google.com" && (pathname === "/" || pathname === "/webhp")) {
      return true;
    }
    if (hostname === "www.baidu.com" && pathname === "/" && !search) {
      return true;
    }
    if (hostname === "www.bing.com" && pathname === "/" && !search) {
      return true;
    }
    return false;
  }

  if (isNavigationHomePage()) {
    // Allow content script to respond to future messages if needed.
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.type === "COLLECT_PAGE") {
        sendResponse({ page: null, skipped: true });
      }
    });
    console.log("[AI Page Assistant] skip navigation homepage");
    return;
  }

  const DEFAULT_SETTINGS = {
    enabled: true,
    autoAnalyze: true,
    backendBaseUrl: "http://localhost:8080"
  };

  const state = {
    settings: null,
    sessionId: null,
    isAnalyzing: false,
    analysis: null,
    chatMessages: [],
    anchorFromFab: false
  };

  const dom = {};
  const FAB_POS_KEY = "ai_fab_position";
  const PANEL_POS_KEY = "ai_panel_position";

  const api = {
    getSettings() {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "GET_SETTINGS" }, resolve);
      });
    },
    setSetting(key, value) {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "SET_SETTING", key, value }, resolve);
      });
    },
    registerSession(url) {
      return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: "REGISTER_SESSION", url }, resolve);
      });
    }
  };

  function collectPageContent() {
    const content = extractCleanText();
    return {
      url: location.href,
      title: document.title,
      content
    };
  }

  function setStatus(text, muted) {
    if (!dom.statusPill) return;
    dom.statusPill.textContent = text;
    dom.statusPill.classList.toggle("ai-muted", !!muted);
  }

  function removeFloatingButton() {
    dom.fab?.remove();
    dom.fab = null;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function loadFabPos() {
    try {
      const raw = localStorage.getItem(FAB_POS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (typeof parsed.top === "number" && typeof parsed.left === "number") {
        return parsed;
      }
    } catch (e) {
      // ignore
    }
    return null;
  }

  function loadPanelPos() {
    try {
      const raw = localStorage.getItem(PANEL_POS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (typeof parsed.top === "number" && typeof parsed.left === "number") {
        return parsed;
      }
    } catch (e) {
      // ignore
    }
    return null;
  }

  function savePanelPos(pos) {
    try {
      localStorage.setItem(PANEL_POS_KEY, JSON.stringify(pos));
    } catch (e) {
      // ignore
    }
  }

  function saveFabPos(pos) {
    try {
      localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos));
    } catch (e) {
      // ignore
    }
  }

  function createFloatingButton() {
    if (dom.fab) return;
    const fab = document.createElement("div");
    fab.className = "ai-fab";
    fab.textContent = "AI";
    fab.title = "打开助手";
    const saved = loadFabPos();
    const defaultLeft = Math.max(12, window.innerWidth - 60);
    const defaultTop = 120;
    const pos = saved || { top: defaultTop, left: defaultLeft };
    fab.style.top = `${pos.top}px`;
    fab.style.left = `${pos.left}px`;
    fab.addEventListener("click", () => {
      if (fab.dataset.dragging === "true") {
        fab.dataset.dragging = "false";
        return;
      }
      state.anchorFromFab = true;
      removeFloatingButton();
      mountPanel();
    });
    makeFabDraggable(fab);
    document.body.appendChild(fab);
    dom.fab = fab;
  }

  function hidePanel() {
    if (dom.root) {
      const rect = dom.root.getBoundingClientRect();
      const left = clamp(rect.left + rect.width - 52, 4, window.innerWidth - 52);
      const top = clamp(rect.top + 12, 4, window.innerHeight - 52);
      saveFabPos({ left, top });
    }
    dom.root?.remove();
    dom.root = null;
    removeTranslateBubble();
    removeTranslateCard();
    createFloatingButton();
  }

  function positionPanel() {
    if (!dom.root) return;
    const stored = loadPanelPos();
    const fabPos = loadFabPos();
    const panelWidth = 340;
    const anchorLeft = fabPos ? fabPos.left - panelWidth - 12 : Math.max(8, window.innerWidth - panelWidth - 20);
    const anchorTop = fabPos ? fabPos.top - 20 : 80;
    const useStored = !state.anchorFromFab && stored;
    const left = clamp((useStored ? stored.left : anchorLeft), 8, Math.max(8, window.innerWidth - panelWidth - 8));
    const top = clamp((useStored ? stored.top : anchorTop), 8, Math.max(8, window.innerHeight - 200));
    dom.root.style.left = `${left}px`;
    dom.root.style.top = `${top}px`;
    state.anchorFromFab = false;
  }

  function makePanelDraggable(handle) {
    let startX = 0;
    let startY = 0;
    let startTop = 0;
    let startLeft = 0;
    let dragging = false;
    const onMove = (e) => {
      if (!dragging || !dom.root) return;
      const deltaX = e.clientX - startX;
      const deltaY = e.clientY - startY;
      const nextLeft = clamp(startLeft + deltaX, 4, window.innerWidth - 200);
      const nextTop = clamp(startTop + deltaY, 4, window.innerHeight - 200);
      dom.root.style.left = `${nextLeft}px`;
      dom.root.style.top = `${nextTop}px`;
    };
    const onUp = () => {
      if (!dragging || !dom.root) return;
      dragging = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      const left = parseInt(dom.root.style.left || "0", 10);
      const top = parseInt(dom.root.style.top || "0", 10);
      savePanelPos({ left, top });
    };
    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (!dom.root) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = parseInt(dom.root.style.left || "0", 10);
      startTop = parseInt(dom.root.style.top || "0", 10);
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
  }

  function makeFabDraggable(fab) {
    let startX = 0;
    let startY = 0;
    let startTop = 0;
    let startLeft = 0;
    let pressed = false;
    let moved = false;

    const onMouseMove = (e) => {
      if (!pressed) return;
      const deltaX = e.clientX - startX;
      const deltaY = e.clientY - startY;
      if (!moved && Math.abs(deltaX) < 3 && Math.abs(deltaY) < 3) return;
      moved = true;
      const nextLeft = clamp(startLeft + deltaX, 4, window.innerWidth - 52);
      const nextTop = clamp(startTop + deltaY, 4, window.innerHeight - 52);
      fab.style.left = `${nextLeft}px`;
      fab.style.top = `${nextTop}px`;
    };

    const onMouseUp = (e) => {
      if (!pressed) return;
      pressed = false;
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      if (moved) {
        const left = parseInt(fab.style.left, 10);
        const top = parseInt(fab.style.top, 10);
        saveFabPos({ left, top });
        fab.dataset.dragging = "true";
        setTimeout(() => {
          fab.dataset.dragging = "false";
        }, 50);
      }
      moved = false;
    };

    fab.addEventListener("mousedown", (e) => {
      e.preventDefault();
      pressed = true;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = parseInt(fab.style.left || "0", 10);
      startTop = parseInt(fab.style.top || "0", 10);
      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
    });
  }

  function ensureRoot() {
    if (dom.root) return;
    const root = document.createElement("div");
    root.id = "ai-sidebar-root";
    const shadow = root.attachShadow({ mode: "open" });
    const styleLink = document.createElement("link");
    styleLink.rel = "stylesheet";
    styleLink.href = chrome.runtime.getURL("sidebar.css");
    shadow.appendChild(styleLink);

    const container = document.createElement("div");
    container.id = "ai-sidebar";
    shadow.appendChild(container);

    const header = document.createElement("div");
    header.className = "ai-sidebar-header";
    header.innerHTML = `
      <div class="ai-header-left">
        <div class="ai-logo">AI</div>
        <h1>AI Page Assistant</h1>
      </div>
      <div class="ai-inline">
        <div class="ai-pill" id="ai-status-pill">Idle</div>
        <div class="ai-close-btn" id="ai-close-btn" title="关闭侧边栏">✕</div>
      </div>
    `;
    container.appendChild(header);

    dom.statusPill = header.querySelector("#ai-status-pill");
    const closeBtn = header.querySelector("#ai-close-btn");
    closeBtn.addEventListener("click", hidePanel);
    makePanelDraggable(header);

    const body = document.createElement("div");
    body.className = "ai-body";
    container.appendChild(body);

    const controls = document.createElement("div");
    controls.className = "ai-section";
    controls.innerHTML = `
      <div class="ai-ask-bar">
        <button class="ai-btn ai-ask-btn" id="ai-btn-analyze">询问本页</button>
        <div class="ai-close-btn" id="ai-mini-close" title="关闭">✕</div>
      </div>
      <div class="ai-subtext">提炼页面核心内容与观点。</div>
    `;
    body.appendChild(controls);

    dom.analyzeBtn = controls.querySelector("#ai-btn-analyze");
    const miniClose = controls.querySelector("#ai-mini-close");
    miniClose.addEventListener("click", hidePanel);

    const summary = document.createElement("div");
    summary.className = "ai-section";
    summary.innerHTML = `
      <div class="ai-row">
        <h2>页面摘要</h2>
        <span class="ai-tag" id="ai-session-tag">未开始</span>
      </div>
      <div class="ai-subtext" id="ai-summary">点击“询问本页”获取摘要</div>
    `;
    body.appendChild(summary);
    dom.summary = summary.querySelector("#ai-summary");
    dom.sessionTag = summary.querySelector("#ai-session-tag");

    const suggestions = document.createElement("div");
    suggestions.className = "ai-section";
    suggestions.innerHTML = `
      <h2>观点 / 看法</h2>
      <div id="ai-suggestions" class="ai-list ai-subtext">等待分析</div>
    `;
    body.appendChild(suggestions);
    dom.suggestions = suggestions.querySelector("#ai-suggestions");

    const chat = document.createElement("div");
    chat.className = "ai-section ai-chat";
    chat.innerHTML = `
      <h2>页面对话</h2>
      <div class="ai-chat-messages" id="ai-chat-messages"></div>
      <div class="ai-chat-input">
        <textarea id="ai-chat-input" placeholder="围绕当前页面提问..." rows="3"></textarea>
        <button class="ai-btn secondary" id="ai-chat-send">发送</button>
      </div>
    `;
    body.appendChild(chat);
    dom.chatMessages = chat.querySelector("#ai-chat-messages");
    dom.chatInput = chat.querySelector("#ai-chat-input");
    dom.chatSend = chat.querySelector("#ai-chat-send");

    document.documentElement.appendChild(root);
    dom.root = root;
  }

  function renderList(container, items) {
    if (!items || !items.length) {
      container.innerHTML = `<div class="ai-empty">暂无内容</div>`;
      return;
    }
    const list = document.createElement("ul");
    list.className = "ai-list";
    items.forEach((item) => {
      const li = document.createElement("li");
      li.textContent = item;
      list.appendChild(li);
    });
    container.innerHTML = "";
    container.appendChild(list);
  }

  function renderCredibility(data) {
    // 只保留摘要和观点，可信度模块移除
  }

  function renderAnalysis(result) {
    dom.summary.textContent = result.summary || "暂无摘要";
    const opinions = result.suggestions?.length ? result.suggestions : (result.key_points || result.highlights || []);
    renderList(dom.suggestions, opinions);
    dom.sessionTag.textContent = `会话 ${state.sessionId?.slice(0, 6) || ""}`;
    renderChatHistory();
  }

  async function runAnalysis(reason) {
    if (state.isAnalyzing) return;
    state.page = collectPageContent();
    if (!state.page.content) {
      setStatus("未获取有效正文", true);
      return;
    }
    setStatus(reason === "manual" ? "重新分析中" : "分析中");
    dom.analyzeBtn.textContent = "生成中...";
    dom.analyzeBtn.disabled = true;
    dom.summary.textContent = "正在提炼页面内容...";
    dom.suggestions.innerHTML = `<div class="ai-empty">分析中...</div>`;
    state.isAnalyzing = true;
    if (!state.settings?.enabled) {
      setStatus("助手已关闭", true);
      resetAnalyzeBtn();
      state.isAnalyzing = false;
      return;
    }
    const payload = {
      session_id: state.sessionId,
      ...state.page,
      allow_news_check: true
    };
    try {
      const res = await fetch(`${state.settings.backendBaseUrl}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.analysis = data;
      renderAnalysis(data);
      setStatus("就绪");
    } catch (err) {
      console.warn("analysis failed", err);
      setStatus("分析失败", true);
      dom.summary.textContent = "分析请求失败，请检查后端服务或网络权限。";
    } finally {
      state.isAnalyzing = false;
      resetAnalyzeBtn();
    }
  }

  function resetAnalyzeBtn() {
    dom.analyzeBtn.textContent = "询问本页";
    dom.analyzeBtn.disabled = false;
  }

  function appendChatMessage(role, content) {
    state.chatMessages.push({ role, content });
    renderChatMessage({ role, content });
  }

  function renderChatMessage(msg) {
    if (!dom.chatMessages) return;
    const div = document.createElement("div");
    div.className = `ai-chat-message ${msg.role}`;
    div.textContent = msg.content;
    dom.chatMessages.appendChild(div);
    dom.chatMessages.scrollTop = dom.chatMessages.scrollHeight;
  }

  function renderChatHistory() {
    if (!dom.chatMessages) return;
    dom.chatMessages.innerHTML = "";
    state.chatMessages.forEach((m) => renderChatMessage(m));
  }

  async function sendChat() {
    const text = dom.chatInput.value.trim();
    if (!text) return;
    if (!state.page || !state.page.content) {
      state.page = collectPageContent();
    }
    if (!state.page || !state.page.content) {
      appendChatMessage("assistant", "未获取到页面内容，稍后再试。");
      return;
    }
    appendChatMessage("user", text);
    dom.chatInput.value = "";
    setStatus("对话中");
    try {
      const res = await fetch(`${state.settings.backendBaseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: state.sessionId,
          message: text,
          page: state.page
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      appendChatMessage("assistant", data.reply || "暂无回复");
      setStatus("就绪");
    } catch (err) {
      console.warn("chat failed", err);
      appendChatMessage("assistant", "对话失败，请检查后端服务。");
      setStatus("对话失败", true);
    }
  }

  function detectLanguage(text) {
    const hasNonAscii = /[^\x00-\x7F]/.test(text);
    return hasNonAscii ? "zh" : "en";
  }

  function extractCleanText() {
    const container = document.querySelector("#content_left") || document.body;
    const lines = [];
    const skipSelectors = "script,style,noscript,iframe,canvas,svg,video,audio,nav,footer,header,form,button,input,textarea,select,option";
    const isGarbage = (text) => {
      const t = text.trim();
      if (!t) return true;
      if (t.length < 6) return true;
      if (!/[A-Za-z\u4e00-\u9fa5]/.test(t)) return true;
      const noise = ["图片", "视频", "广告", "网页", "咨询", "笔记", "更多", "登录", "注册"];
      if (noise.includes(t) || noise.some((n) => t.startsWith(n))) return true;
      return false;
    };
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest(skipSelectors)) return NodeFilter.FILTER_REJECT;
        const style = window.getComputedStyle(parent);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) {
      const text = walker.currentNode.nodeValue || "";
      const parts = text.split(/\s+/).map((p) => p.trim()).filter(Boolean);
      parts.forEach((part) => {
        if (!isGarbage(part)) {
          lines.push(part);
        }
      });
    }
    const joined = lines.join(" ");
    return joined.split(/\s+/).slice(0, 2000).join(" ");
  }

  function buildTranslateCard(text, translated, rect) {
    removeTranslateCard();
    const card = document.createElement("div");
    card.className = "ai-translate-card";
    card.innerHTML = `
      <div class="ai-card-top">
        <h3>翻译结果</h3>
        <div class="ai-card-close" id="ai-card-close">✕</div>
      </div>
      <div class="ai-original">${text}</div>
      <div class="ai-result" style="margin-top:8px;">${translated}</div>
    `;
    positionElement(card, rect);
    document.body.appendChild(card);
    dom.translateCard = card;
    const close = card.querySelector("#ai-card-close");
    close?.addEventListener("click", () => removeTranslateCard());
  }

  function removeTranslateCard() {
    dom.translateCard?.remove();
    dom.translateCard = null;
  }

  function positionElement(el, rect) {
    const top = window.scrollY + rect.bottom + 8;
    const left = Math.min(
      window.scrollX + rect.left,
      window.innerWidth - 380
    );
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
  }

  function removeTranslateBubble() {
    dom.translateBubble?.remove();
    dom.translateBubble = null;
  }

  async function translateSelection(text, rect) {
    const source = detectLanguage(text);
    const target = source === "zh" ? "en" : "zh";
    buildTranslateCard(text, "翻译中...", rect);
    try {
      const res = await fetch(`${state.settings.backendBaseUrl}/api/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, source_lang: source, target_lang: target })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      buildTranslateCard(text, data.translated || "翻译失败", rect);
    } catch (err) {
      console.warn("translate failed", err);
      buildTranslateCard(text, "翻译失败，请检查后端服务", rect);
    }
  }

  function handleSelection() {
    if (!state.settings?.enabled) return;
    removeTranslateBubble();
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const text = selection.toString().trim();
    if (!text || text.length < 1) return;
    let range;
    try {
      range = selection.getRangeAt(0);
    } catch (e) {
      return;
    }
    const rect = range.getBoundingClientRect();
    const bubble = document.createElement("div");
    bubble.className = "ai-translate-bubble";
    bubble.textContent = "Translate";
    positionElement(bubble, rect);
    bubble.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      translateSelection(text, rect);
      removeTranslateBubble();
    });
    document.body.appendChild(bubble);
    dom.translateBubble = bubble;
  }

  function setupTranslation() {
    document.addEventListener("mouseup", (e) => {
      const el = e.target instanceof Element ? e.target : e.target?.parentElement;
      if (el && (el.closest(".ai-translate-bubble") || el.closest(".ai-translate-card"))) {
        return;
      }
      handleSelection();
    }, true);
    document.addEventListener("mousedown", (e) => {
      const el = e.target instanceof Element ? e.target : e.target?.parentElement;
      if (el && (el.closest(".ai-translate-bubble") || el.closest(".ai-translate-card"))) {
        return;
      }
    });
    // 不再因滚动或点击外部自动关闭卡片，交给用户手动关闭
  }

  function bindEvents() {
    if (dom.analyzeBtn && !dom.analyzeBtn.dataset.bound) {
      dom.analyzeBtn.dataset.bound = "true";
      dom.analyzeBtn.addEventListener("click", () => runAnalysis("manual"));
    }
    if (dom.chatSend && !dom.chatSend.dataset.bound) {
      dom.chatSend.dataset.bound = "true";
      dom.chatSend.addEventListener("click", sendChat);
    }
  }

  function bindRuntimeMessages() {
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.type === "TRIGGER_ANALYZE") {
        if (!dom.root) mountPanel();
        runAnalysis("manual");
      }
      if (message.type === "COLLECT_PAGE") {
        sendResponse({ page: collectPageContent() });
      }
    });
  }

  function mountPanel() {
    ensureRoot();
    positionPanel();
    bindEvents();
    removeFloatingButton();
    if (state.analysis) {
      renderAnalysis(state.analysis);
    } else {
      dom.summary.textContent = "点击“询问本页”获取摘要";
      dom.suggestions.innerHTML = `<div class="ai-empty">等待分析</div>`;
    }
    renderChatHistory();
    setStatus(state.settings?.enabled ? "就绪" : "助手已关闭", !state.settings?.enabled);
    // safety: if panel somehow removed later (extensions reload), keep FAB available
    if (!dom.fab) {
      createFloatingButton();
      removeFloatingButton(); // ensure only one; panel is visible now
    }
  }

  async function bootstrap() {
    try {
      const s = await api.getSettings();
      state.settings = { ...DEFAULT_SETTINGS, ...(s || {}) };
    } catch (e) {
      console.warn("use default settings because GET_SETTINGS failed", e);
      state.settings = { ...DEFAULT_SETTINGS };
    }
    try {
      const session = await api.registerSession(location.href);
      state.sessionId = session.sessionId || crypto.randomUUID();
    } catch (e) {
      console.warn("register session failed, use local uuid", e);
      state.sessionId = crypto.randomUUID();
    }
    state.page = collectPageContent();
    try {
      // 默认仅展示悬浮小球，点击后再展开面板
      createFloatingButton();
    } catch (e) {
      console.error("init fab failed, fallback to mount panel", e);
      createFloatingButton();
    }
    bindRuntimeMessages();
    setupTranslation();
  }

  bootstrap().catch((err) => {
    console.error("AI sidebar init failed", err);
    createFloatingButton();
  });
})();

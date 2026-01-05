const state = {
  settings: null,
  sessionId: null,
  tabId: null,
  page: null,
  analyzing: false
};

const dom = {};

function shouldSkipAutoAnalyze(url) {
  try {
    const u = new URL(url);
    const host = u.hostname;
    const path = u.pathname;
    const isSearchHome =
      (host.includes("google.") && (path === "/" || path === "/webhp")) ||
      (host.includes("baidu.com") && (path === "/" || path.startsWith("/s"))) ||
      (host.includes("bing.com") && path === "/");
    return isSearchHome;
  } catch (e) {
    return false;
  }
}

function setStatus(text, muted) {
  if (!dom.statusPill) return;
  dom.statusPill.textContent = text;
  dom.statusPill.classList.toggle("ai-muted", !!muted);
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
  if (!data) {
    dom.credibility.innerHTML = `<div class="ai-empty">等待检测</div>`;
    return;
  }
  const frag = document.createElement("div");
  frag.innerHTML = `
      <div class="ai-inline">
        <span class="ai-badge">可信度：${data.confidence || "未知"}</span>
        <span class="ai-badge">立场：${data.bias || "未识别"}</span>
      </div>
      <div class="ai-subtext" style="margin-top:6px;">${data.fact_vs_opinion || ""}</div>
    `;
  if (data.potential_issues?.length) {
    const issues = document.createElement("div");
    issues.className = "ai-list";
    data.potential_issues.forEach((issue) => {
      const li = document.createElement("div");
      li.textContent = `⚠️ ${issue}`;
      issues.appendChild(li);
    });
    frag.appendChild(issues);
  }
  dom.credibility.innerHTML = "";
  dom.credibility.appendChild(frag);
}

function renderAnalysis(result) {
  dom.summary.textContent = result.summary || "暂无摘要";
  renderList(dom.points, result.key_points || result.highlights || []);
  renderList(dom.suggestions, result.suggestions || []);
  renderCredibility(result.credibility);
  dom.sessionTag.textContent = `会话 ${state.sessionId?.slice(0, 8) || ""}`;
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

async function fetchSettings() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "GET_SETTINGS" }, resolve);
  });
}

async function requestPage(tabId) {
  return chrome.tabs.sendMessage(tabId, { type: "COLLECT_PAGE" });
}

async function registerSession(tabId, url) {
  return chrome.runtime.sendMessage({ type: "REGISTER_SESSION", tabId, url });
}

async function resetSession(tabId, url) {
  return chrome.runtime.sendMessage({ type: "RESET_SESSION", tabId, url });
}

async function runAnalysis(reason) {
  if (state.analyzing) return;
  if (!state.settings?.enabled) {
    setStatus("助手已关闭", true);
    return;
  }
  if (!state.page) {
    setStatus("未获取到页面内容", true);
    return;
  }
  state.analyzing = true;
  setStatus(reason === "manual" ? "重新分析中" : "分析中");
  dom.analyzeBtn.disabled = true;
  dom.resetBtn.disabled = true;
  try {
    const res = await fetch(`${state.settings.backendBaseUrl}/api/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: state.sessionId,
        url: state.page.url,
        title: state.page.title,
        content: state.page.content,
        allow_news_check: true
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    renderAnalysis(data);
    setStatus("就绪");
  } catch (err) {
    console.warn("sidepanel analysis failed", err);
    dom.summary.textContent = "分析失败，请检查后端服务。";
    setStatus("分析失败", true);
  } finally {
    state.analyzing = false;
    dom.analyzeBtn.disabled = false;
    dom.resetBtn.disabled = false;
  }
}

function appendChatMessage(role, content) {
  const div = document.createElement("div");
  div.className = `ai-chat-message ${role}`;
  div.textContent = content;
  dom.chatMessages.appendChild(div);
  dom.chatMessages.scrollTop = dom.chatMessages.scrollHeight;
}

async function sendChat() {
  const text = dom.chatInput.value.trim();
  if (!text || !state.page) return;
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
    console.warn("sidepanel chat failed", err);
    appendChatMessage("assistant", "对话失败，请检查后端。");
    setStatus("对话失败", true);
  }
}

function renderUnavailable(reason) {
  dom.app.innerHTML = `
    <div class="ai-section">
      <h2>无法获取页面内容</h2>
      <div class="ai-subtext">${reason}</div>
    </div>
  `;
}

async function bootstrap() {
  dom.app = document.getElementById("sidepanel-app");
  dom.app.innerHTML = `
    <div class="ai-sidebar-header">
      <h1>AI Page Assistant</h1>
      <div class="ai-pill" id="ai-status-pill">初始化</div>
    </div>
    <div class="ai-body">
      <div class="ai-section">
        <div class="ai-controls">
          <label class="ai-toggle">
            <input type="checkbox" id="ai-toggle-enabled" />
            <span>启用助手</span>
          </label>
          <label class="ai-toggle">
            <input type="checkbox" id="ai-toggle-auto" />
            <span>自动分析</span>
          </label>
          <button class="ai-btn" id="ai-btn-analyze">开始总结</button>
          <button class="ai-btn secondary" id="ai-btn-reset">重新分析</button>
        </div>
        <div class="ai-subtext">侧边栏聚焦当前活动标签页。</div>
      </div>
      <div class="ai-section">
        <div class="ai-row">
          <h2>页面摘要</h2>
          <span class="ai-tag" id="ai-session-tag">会话中</span>
        </div>
        <div class="ai-subtext" id="ai-summary">尚未生成</div>
      </div>
      <div class="ai-section">
        <h2>核心要点</h2>
        <div id="ai-points" class="ai-list ai-subtext">等待分析</div>
      </div>
      <div class="ai-section">
        <h2>分析建议</h2>
        <div id="ai-suggestions" class="ai-list ai-subtext">等待分析</div>
      </div>
      <div class="ai-section">
        <h2>真实性分析</h2>
        <div id="ai-credibility" class="ai-subtext">适用于新闻 / 资讯内容</div>
      </div>
      <div class="ai-section ai-chat">
        <h2>页面对话</h2>
        <div class="ai-chat-messages" id="ai-chat-messages"></div>
        <div class="ai-chat-input">
          <textarea id="ai-chat-input" placeholder="围绕当前页面提问..."></textarea>
          <button class="ai-btn" id="ai-chat-send">发送</button>
        </div>
      </div>
    </div>
  `;

  dom.statusPill = document.getElementById("ai-status-pill");
  dom.enabledToggle = document.getElementById("ai-toggle-enabled");
  dom.autoToggle = document.getElementById("ai-toggle-auto");
  dom.analyzeBtn = document.getElementById("ai-btn-analyze");
  dom.resetBtn = document.getElementById("ai-btn-reset");
  dom.summary = document.getElementById("ai-summary");
  dom.points = document.getElementById("ai-points");
  dom.suggestions = document.getElementById("ai-suggestions");
  dom.credibility = document.getElementById("ai-credibility");
  dom.chatMessages = document.getElementById("ai-chat-messages");
  dom.chatInput = document.getElementById("ai-chat-input");
  dom.chatSend = document.getElementById("ai-chat-send");
  dom.sessionTag = document.getElementById("ai-session-tag");

  state.settings = await fetchSettings();
  dom.enabledToggle.checked = !!state.settings.enabled;
  dom.autoToggle.checked = !!state.settings.autoAnalyze;

  const activeTab = await getActiveTab();
  if (!activeTab || !activeTab.id) {
    renderUnavailable("未找到活动标签页。");
    return;
  }
  state.tabId = activeTab.id;

  try {
    const result = await requestPage(activeTab.id);
    state.page = result?.page;
  } catch (err) {
    renderUnavailable("此页面未注入内容脚本或被排除（如搜索主页）。");
    return;
  }

  const session = await registerSession(state.tabId, state.page.url);
  state.sessionId = session.sessionId;

  dom.analyzeBtn.addEventListener("click", () => runAnalysis("manual"));
  dom.resetBtn.addEventListener("click", async () => {
    await resetSession(state.tabId, state.page.url);
    const res = await registerSession(state.tabId, state.page.url);
    state.sessionId = res.sessionId;
    runAnalysis("manual");
  });
  dom.enabledToggle.addEventListener("change", async (e) => {
    await chrome.runtime.sendMessage({ type: "SET_SETTING", key: "enabled", value: e.target.checked });
    state.settings.enabled = e.target.checked;
    setStatus(e.target.checked ? "已开启" : "助手已关闭", !e.target.checked);
  });
  dom.autoToggle.addEventListener("change", async (e) => {
    await chrome.runtime.sendMessage({ type: "SET_SETTING", key: "autoAnalyze", value: e.target.checked });
    state.settings.autoAnalyze = e.target.checked;
  });
  dom.chatSend.addEventListener("click", sendChat);

  if (state.settings.enabled && state.settings.autoAnalyze && !shouldSkipAutoAnalyze(state.page.url)) {
    runAnalysis("auto");
  } else if (shouldSkipAutoAnalyze(state.page.url)) {
    setStatus("搜索页自动关闭", true);
  } else if (!state.settings.enabled) {
    setStatus("助手已关闭", true);
  } else {
    setStatus("就绪");
  }
}

bootstrap().catch((err) => {
  console.error("sidepanel init failed", err);
  renderUnavailable("初始化失败，请重试。");
});

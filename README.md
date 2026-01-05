# AI Page Assistant

本项目实现浏览器侧边栏 AI 助手（Manifest V3）与 Go 后端，支持页面级摘要、观点/看法、多轮对话及选中文本翻译（中英互译）。默认只展示悬浮小球，点击小球展开可拖动的对话窗。

## 结构
- `extension/`：Chrome 插件（侧边栏 UI、内容脚本、后台 service worker）
- `server/`：Go 后端 API，负责调用 DeepSeek 并管理会话
- `CLAUDE.md`：需求 / PRD 文档

## 使用步骤
1) **配置环境变量（server/.env 或直接导出）**
   ```bash
   cd server
   cp .env.example .env    # 将示例复制为正式配置
   # 编辑 .env 设置：
   # DEEPSEEK_API_KEY=your_key
   # DEEPSEEK_MODEL=deepseek-chat
   # PORT=8080
   ```
2) **启动后端**
   ```bash
   cd server
   export DEEPSEEK_API_KEY=你的密钥   # 无密钥将使用占位结果
   export PORT=8080                   # 可选，默认 8080
   go run .
   ```
3) **加载插件**
   - Chrome 打开 `chrome://extensions`
   - 开启开发者模式 → “加载已解压的扩展程序” → 选择 `extension/` 目录
4) **体验功能**
   - 默认只显示悬浮小球（可拖动、记住位置）；点击小球展开可拖动的小窗，关闭后小球跟随位置出现
   - 小窗内“询问本页”生成摘要和观点，可在“页面对话”区域做多轮问答
   - 选中文本出现 “Translate” 气泡，点击后弹出带关闭按钮的翻译卡片

## API 对接
- `POST /api/analyze`：`{session_id,url,title,content,allow_news_check}` → 返回摘要、要点、建议、credibility
- `POST /api/chat`：`{session_id,message,page{url,title,content}}` → 返回 `{reply}`
- `POST /api/translate`：`{text,source_lang?,target_lang?}` → 返回译文

> 无 `DEEPSEEK_API_KEY` 时，后端返回占位/简易结果，便于本地联调。

## 其他说明
- 会话以 `tab + URL` 维度隔离，“单页面即单会话”，后台清理在标签关闭时完成
- 性能：内容截断、异步请求，前端 UI 响应轻量（<200ms）
- 隐私：仅在插件启用时读取当前页文本，不持久化原文；会话历史仅存内存

## 界面预览
- 悬浮小球：![AI Button](picture/ai-button.png)
- 小窗摘要/观点：![AI Sidebar](picture/ai-side-bar.png)
- 翻译气泡：![Translate Bubble](picture/translate.png)
- 翻译结果卡片：![Translate Result](picture/translate-2.png)

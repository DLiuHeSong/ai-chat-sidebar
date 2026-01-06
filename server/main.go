package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

type analyzeRequest struct {
	SessionID      string `json:"session_id"`
	URL            string `json:"url"`
	Title          string `json:"title"`
	Content        string `json:"content"`
	AllowNewsCheck bool   `json:"allow_news_check"`
}

type credibilityResult struct {
	Confidence      string   `json:"confidence"`
	Bias            string   `json:"bias"`
	FactVsOpinion   string   `json:"fact_vs_opinion"`
	PotentialIssues []string `json:"potential_issues"`
}

type analysisResult struct {
	Summary     string             `json:"summary"`
	KeyPoints   []string           `json:"key_points"`
	Suggestions []string           `json:"suggestions"`
	Credibility *credibilityResult `json:"credibility,omitempty"`
}

type chatRequest struct {
	SessionID string      `json:"session_id"`
	Message   string      `json:"message"`
	Page      pagePayload `json:"page"`
}

type chatResponse struct {
	Reply string `json:"reply"`
}

type pagePayload struct {
	URL     string `json:"url"`
	Title   string `json:"title"`
	Content string `json:"content"`
}

type translateRequest struct {
	Text       string `json:"text"`
	SourceLang string `json:"source_lang"`
	TargetLang string `json:"target_lang"`
}

type translateResponse struct {
	Translated string `json:"translated"`
	SourceLang string `json:"source_lang"`
	TargetLang string `json:"target_lang"`
}

type llmMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type deepSeekPayload struct {
	Model       string       `json:"model"`
	Messages    []llmMessage `json:"messages"`
	Temperature float64      `json:"temperature"`
	MaxTokens   int          `json:"max_tokens,omitempty"`
}

type deepSeekResponse struct {
	Choices []struct {
		Message llmMessage `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

type llmClient struct {
	apiKey  string
	model   string
	client  *http.Client
	baseURL string
}

type memoryStore struct {
	mu       sync.RWMutex
	messages map[string][]llmMessage
}

func newMemoryStore() *memoryStore {
	return &memoryStore{
		messages: make(map[string][]llmMessage),
	}
}

func (s *memoryStore) append(session string, msgs ...llmMessage) []llmMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.messages[session] = append(s.messages[session], msgs...)
	return s.messages[session]
}

func (s *memoryStore) get(session string) []llmMessage {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return append([]llmMessage{}, s.messages[session]...)
}

func (s *memoryStore) reset(session string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.messages, session)
}

func newLLMClient() *llmClient {
	apiKey := os.Getenv("DEEPSEEK_API_KEY")
	model := os.Getenv("DEEPSEEK_MODEL")
	if model == "" {
		model = "deepseek-chat"
	}
	return &llmClient{
		apiKey: apiKey,
		model:  model,
		// 增加超时时间，避免长文本请求时过早超时
		client:  &http.Client{Timeout: 30 * time.Second},
		baseURL: "https://api.deepseek.com/v1/chat/completions",
	}
}

func (c *llmClient) chat(ctx context.Context, messages []llmMessage) (string, error) {
	if c.apiKey == "" {
		return "", errors.New("DEEPSEEK_API_KEY not set")
	}
	payload := deepSeekPayload{
		Model:       c.model,
		Messages:    messages,
		Temperature: 0.3,
	}
	body, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", "application/json")

	res, err := c.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		return "", fmt.Errorf("deepseek error: %s", res.Status)
	}
	var resp deepSeekResponse
	if err := json.NewDecoder(res.Body).Decode(&resp); err != nil {
		return "", err
	}
	if resp.Error != nil {
		return "", errors.New(resp.Error.Message)
	}
	if len(resp.Choices) == 0 {
		return "", errors.New("no choices returned")
	}
	return resp.Choices[0].Message.Content, nil
}

func parseJSONFromText(text string) ([]byte, error) {
	start := strings.Index(text, "{")
	end := strings.LastIndex(text, "}")
	if start == -1 || end == -1 || start >= end {
		return nil, errors.New("no json block found")
	}
	return []byte(text[start : end+1]), nil
}

func truncateText(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit])
}

func fallbackAnalysis(req analyzeRequest) analysisResult {
	summary := truncateText(req.Content, 320)
	keyPoints := []string{}
	for _, part := range strings.Split(summary, "\n") {
		part = strings.TrimSpace(part)
		if part != "" {
			keyPoints = append(keyPoints, part)
		}
		if len(keyPoints) >= 4 {
			break
		}
	}
	if len(keyPoints) == 0 && summary != "" {
		keyPoints = append(keyPoints, summary)
	}
	return analysisResult{
		Summary:     "（离线占位）" + summary,
		KeyPoints:   keyPoints,
		Suggestions: []string{"后端未连接到 DeepSeek，当前返回示例结果。"},
		Credibility: &credibilityResult{
			Confidence:    "未知",
			Bias:          "未知",
			FactVsOpinion: "无法判断事实 / 观点，请连接大模型以获取可信度分析。",
		},
	}
}

func handleAnalyze(llm *llmClient) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req analyzeRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}

		ctx := r.Context()
		contentPreview := truncateText(req.Content, 3200)
		messages := []llmMessage{
			{
				Role: "system",
				Content: "你是浏览器侧边栏的页面分析助手。只关注当前页面，不要引入外部信息。" +
					"用简体中文返回 JSON，包含 summary、key_points（数组）、suggestions（数组）、credibility（对象字段：confidence, bias, fact_vs_opinion, potential_issues 数组）。",
			},
			{
				Role:    "user",
				Content: fmt.Sprintf("页面标题: %s\nURL: %s\n正文: %s\n请给出结构化分析结果。", req.Title, req.URL, contentPreview),
			},
		}

		result := analysisResult{}
		raw, err := llm.chat(ctx, messages)
		if err != nil {
			log.Printf("analysis fallback (deepseek error): %v", err)
			result = fallbackAnalysis(req)
		} else {
			jsonBlock, jsonErr := parseJSONFromText(raw)
			if jsonErr != nil {
				log.Printf("analysis json parse failed: %v", jsonErr)
				result = fallbackAnalysis(req)
			} else if err := json.Unmarshal(jsonBlock, &result); err != nil {
				log.Printf("analysis unmarshal failed: %v", err)
				result = fallbackAnalysis(req)
			}
		}

		writeJSON(w, result)
	}
}

func handleChat(llm *llmClient, store *memoryStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req chatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if req.SessionID == "" || req.Message == "" {
			http.Error(w, "session_id and message required", http.StatusBadRequest)
			return
		}
		ctx := r.Context()
		history := store.get(req.SessionID)
		system := llmMessage{
			Role:    "system",
			Content: "你是页面限定的对话助手。只使用当前页面的上下文回答，避免编造。保持简洁。",
		}
		contextMsg := llmMessage{
			Role:    "user",
			Content: fmt.Sprintf("页面标题: %s\nURL: %s\n内容摘要:\n%s", req.Page.Title, req.Page.URL, truncateText(req.Page.Content, 1500)),
		}
		thread := append([]llmMessage{system, contextMsg}, history...)
		thread = append(thread, llmMessage{Role: "user", Content: req.Message})

		reply, err := llm.chat(ctx, thread)
		if err != nil {
			reply = "对话服务暂不可用，请稍后重试。"
			log.Printf("chat error (deepseek): %v", err)
		}
		store.append(req.SessionID, llmMessage{Role: "user", Content: req.Message}, llmMessage{Role: "assistant", Content: reply})
		writeJSON(w, chatResponse{Reply: reply})
	}
}

func handleTranslate(llm *llmClient) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req translateRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		if req.Text == "" {
			http.Error(w, "text required", http.StatusBadRequest)
			return
		}
		source := req.SourceLang
		target := req.TargetLang
		if source == "" {
			source = detectLang(req.Text)
		}
		if target == "" {
			if source == "zh" {
				target = "en"
			} else {
				target = "zh"
			}
		}
		prompt := fmt.Sprintf("翻译成 %s，不要添加解释，只返回译文：%s", target, req.Text)
		ctx := r.Context()
		reply, err := llm.chat(ctx, []llmMessage{
			{Role: "system", Content: "你是翻译助手，保持语义准确，输出译文。"},
			{Role: "user", Content: prompt},
		})
		if err != nil {
			log.Printf("translate fallback (deepseek): %v", err)
			reply = quickFallbackTranslate(req.Text, target)
		}
		writeJSON(w, translateResponse{
			Translated: reply,
			SourceLang: source,
			TargetLang: target,
		})
	}
}

func detectLang(text string) string {
	for _, r := range text {
		if r > 255 {
			return "zh"
		}
	}
	return "en"
}

func quickFallbackTranslate(text, target string) string {
	if target == "en" {
		return "[offline translation] " + text
	}
	return "【离线占位翻译】" + text
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		http.Error(w, "encode error", http.StatusInternalServerError)
	}
}

func loadEnv() {
	file, err := os.Open(".env")
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("cannot open .env: %v", err)
		}
		return
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		key := strings.TrimSpace(parts[0])
		val := strings.TrimSpace(parts[1])
		_ = os.Setenv(key, val)
	}
	if err := scanner.Err(); err != nil {
		log.Printf("read .env error: %v", err)
	}
}

func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	loadEnv()
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	llm := newLLMClient()
	store := newMemoryStore()

	mux := http.NewServeMux()
	mux.Handle("/api/analyze", withCORS(handleAnalyze(llm)))
	mux.Handle("/api/chat", withCORS(handleChat(llm, store)))
	mux.Handle("/api/translate", withCORS(handleTranslate(llm)))
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))
	})

	server := &http.Server{
		Addr:              ":" + port,
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	log.Printf("AI assistant backend running on http://localhost:%s", port)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("server error: %v", err)
	}
}

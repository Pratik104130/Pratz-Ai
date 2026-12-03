// Default app settings. The admin panel (admin.html) saves overrides to Firestore (config/app);
// anything the admin has not set falls back to the value here. Shared by index.html and admin.html.
window.ORBIT_DEFAULTS = {
  branding: {
    appName: "Orbit AI",
    creator: "Pratik",
    eyebrow: "Your AI workspace",
    welcomeLine1: "What can I help",
    welcomeLine2: "you with today?",
    welcomeSub: "Choose a model and ask anything. Switch models whenever you like.",
    disclaimer: "AI can make mistakes. Verify important information. API usage may be subject to provider limits or charges.",
    suggestions: [
      "Explain a difficult topic simply",
      "Help me write Python code",
      "Solve a maths problem step by step",
      "/image a cozy cabin in snowy mountains at sunset"
    ]
  },
  maintenance: { enabled: false, message: "Orbit AI is being updated. Please check back soon." },
  announcement: { enabled: false, text: "", level: "info" },
  models: {
    groq:       { enabled: true, label: "Quin", modelId: "openai/gpt-oss-120b" },
    gemini:     { enabled: true, label: "Winz", modelId: "gemini-flash-latest" },
    openrouter: { enabled: true, label: "Broz", modelId: "openrouter/free" },
    coda:       { enabled: true, label: "Coda" },
    pixo:       { enabled: true, label: "Pixo", modelId: "flux" }
  },
  defaultModel: "groq",
  features: { attachments: true, voice: true, improvePrompt: true, customCommands: true, autoFallback: true, autoCode: true, accounts: true, feedback: true },
  // requireLogin: nobody can chat without signing in (needed for bans, per-user limits and usage statistics)
  access: { requireLogin: false, allowGoogle: true, allowEmail: true },
  // daily limits are messages per person per day. 0 = unlimited.
  limits: { maxAttachments: 5, maxMessageChars: 0, dailyMessages: 0, guestDailyMessages: 0 },
  ai: { systemPromptExtra: "", forcePersona: "" },
  safety: { harassment: "default", hate: "default", sexual: "default", dangerous: "default" },
  images: { engine: "auto" },
  // pictures shown inside answers: the model adds [[image: query]] markers, answer-images.js finds the photos
  answerImages: { enabled: true, source: "auto", perFigure: 3, maxPerAnswer: 2, googleCx: "", safeSearch: true }
};
// API keys are stored separately in Firestore (config/keys). These are the field names.
window.ORBIT_KEY_FIELDS = ["groq", "gemini", "openrouter", "hf", "pollinations", "horde", "googleimg"];

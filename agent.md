# InveXa AI Voice Agent — Architecture & Tech Stack

The **InveXa** voice agent uses a **3-tier hybrid architecture** (Browser Frontend → Node.js Auth Proxy → Python AI & Speech Service) running locally with zero extra paid speech/voice APIs.

---

## 1. End-to-End Architecture

```text
[Browser: public/voice-agent.js]
   ├─ Always-On Pre-Roll VAD (AudioContext + ScriptProcessorNode, ~500ms ring buffer)
   ├─ 16kHz Mono PCM WAV Encoder (encodeWav16k)
   ├─ SkyDive Live UI Choreography (navigation, modal pre-fill, spotlight)
   └─ Dual Confirmation Popup (Voice "Confirm"/"Cancel" + Manual Click / Enter / Esc)
          │
          ▼  JWT-Authenticated REST (/api/invexa-agent/*)
[Node.js Backend: routes/invexaAgent.js + server.js]
   ├─ Enforces multi-store tenant isolation & RBAC via storeDb middleware
   └─ Spawns, health-checks & hot-reloads Python worker on 127.0.0.1:5055
          │
          ▼  Local HTTP (127.0.0.1:5055)
[Python Service: python_agent/app.py + python_agent/tools.py]
   ├─ POST /transcribe → In-memory WAV decode + Faster-Whisper (base.en, int8 CPU) + Wake normalization
   ├─ POST /chat       → Gemini function-calling loop (17 tools) + PyMongo live store DB access
   └─ POST /tts        → Edge-TTS neural voice synthesis (en-IN-NeerjaExpressiveNeural)
```

### Layer Breakdown

1. **Browser Audio Capture & Live UI (`public/voice-agent.js`, `public/voice-agent.css`)**
   - **Always-On Pre-Roll VAD (`startAlwaysOnMic` / `handleAudioFrame`)**: Continuously captures microphone audio via Web Audio API (`AudioContext` + `ScriptProcessorNode`) into a `~500ms` pre-roll ring buffer, tracks ambient noise floor, and automatically slices complete spoken utterances after silence, encoding them in-browser as `16kHz` mono PCM WAV (`encodeWav16k`).
   - **SkyDive-Style Live UI Choreography (`applyUIAction`, `spotlight`, `showBanner`)**: Switches sections, updates filters, triggers forecasts, pre-fills modals (`#stockAdjustModal`, `#saleModal`, `#productModal`), and highlights active elements on screen.
   - **Dual Confirmation Gate (`openConfirmationModal` / `resolveConfirmation`)**: For state-changing or external actions, opens an on-screen confirmation modal that accepts either **voice** (`"Confirm"` / `"Yes"` / `"Cancel"`) or **manual click / keyboard (`Enter` / `Escape`)** before calling Express REST APIs.

2. **Node.js Auth & Process Orchestrator (`routes/invexaAgent.js`, `server.js`)**
   - Mounted behind `storeDb` JWT middleware at `/api/invexa-agent/*` (`chat`, `transcribe`, `tts`, `health`).
   - Automatically spawns, version-checks, and hot-reloads the Python FastAPI worker on `127.0.0.1:5055` (`ensurePythonAgentRunning`).
   - Injects the authenticated user's `storeDbName`, `storeName`, `role`, and `fullName` from the JWT into every Python agent call so multi-store isolation and RBAC stay enforced.

3. **Python AI, Speech & Database Tool Service (`python_agent/app.py`, `python_agent/tools.py`)**
   - **Speech-to-Text (`POST /transcribe`)**: Decodes the `16kHz` WAV directly in memory (`wave` + `numpy`, with `ffmpeg` fallback for non-WAV formats), runs **Faster-Whisper** (`base.en`, `int8` CPU, VAD filter), and normalizes wake-word phonetic variants (`normalize_transcript` → `"Hey InveXa"`).
   - **Agent Loop (`POST /chat`)**: Runs a multi-turn Gemini function-calling loop (`gemini-3.5-flash-lite` with `gemini-2.5-flash` fallback) across **17 declared tools** (`TOOL_DECLARATIONS` / `execute_tool`) backed directly by **PyMongo** against the store's MongoDB Atlas database.
   - **Text-to-Speech (`POST /tts`)**: Synthesizes neural speech via **Edge-TTS** (`en-IN-NeerjaExpressiveNeural`, with `en-US-AriaNeural` and browser `speechSynthesis` fallbacks).

---

## 2. Tech Stack Summary

| Layer | Technology / Library | Purpose |
| :--- | :--- | :--- |
| **Frontend Capture & UI** | Vanilla JS (`InveXaVoiceAgent`), Web Audio API (`AudioContext`, `ScriptProcessorNode`), CSS3 | Always-on pre-roll VAD, `16kHz` PCM WAV encoding, HUD, confirmation modal, spotlight |
| **Backend Gateway** | Node.js `v24.5.0`, Express `4.19.2`, JWT (`storeDb` middleware) | Auth/tenant routing (`/api/invexa-agent/*`) & Python child-process lifecycle |
| **Python Runtime & API** | Python `3.13.3` (`python_agent/.venv`), FastAPI `0.168.3`, Uvicorn `0.58.0` | Async HTTP microservice on `127.0.0.1:5055` |
| **Speech-to-Text (STT)** | `faster-whisper` `1.2.1` (`base.en`, `ctranslate2`), `numpy`, `wave`, `ffmpeg` | Local offline transcription + VAD + `"Hey InveXa"` wake normalization |
| **AI Reasoning & Tools** | Gemini REST API (`gemini-3.5-flash-lite` / `gemini-2.5-flash`) via `requests` | Natural-language intent understanding & multi-step function calling (17 tools) |
| **Database Access** | `pymongo` `4.20.3` → MongoDB Atlas | Live reads (products, low stock, expiry, sales analytics, suppliers, categories, reorder logs) |
| **Text-to-Speech (TTS)** | `edge-tts` `7.4.2` (`en-IN-NeerjaExpressiveNeural`), Web `speechSynthesis` fallback | Free neural voice responses |

---

## 3. Tool Capabilities (17 Tools in `python_agent/tools.py`)

- **Live DB Read (8):**
  - `get_store_overview` — total products, inventory cost & retail value, low/out/expiring counts, 7d & 30d revenue
  - `search_products` — keyword, category, stock status, price range, and sorting
  - `get_low_stock_products` — items at/below minimum stock with recommended reorder quantities
  - `get_expiring_products` — items expiring within a configurable day window
  - `get_sales_analytics` — revenue, estimated cost & profit, units sold, and top products over N days
  - `get_suppliers` — supplier contacts, phone, email, reliability, and lead times
  - `get_categories` — category product counts, stock units, and inventory value
  - `get_reorder_logs` — recent email & AI voice call reorder logs

- **Live UI Control (4):**
  - `ui_navigate` — navigate to any dashboard section and highlight it
  - `ui_filter_products` — update Real-time Stock search, category, and stock status filters live
  - `ui_set_theme` — switch between dark, light, or toggle mode
  - `ui_run_forecast` — open Prediction Window, configure horizon/model, and trigger AI predictions

- **Confirmation-Gated Actions (5):**
  - `propose_adjust_stock` — pre-fills Stock Adjustment modal (`admin`/`owner`)
  - `propose_record_sale` — pre-fills Sale modal with multi-item support and stock validation
  - `propose_reorder_supplier` — sends supplier email or triggers Bland AI voice call + email (`manager`/`admin`/`owner`)
  - `propose_create_product` — pre-fills Add Product modal (`admin`/`owner`)
  - `propose_delete_product` — spotlights product with danger confirmation modal (`admin`/`owner`)

import os
from dataclasses import dataclass, field
from typing import List


@dataclass
class AgentSettings:
    port: int = int(os.getenv("INVEXA_PYTHON_PORT", "5055"))
    internal_secret: str = os.getenv("INVEXA_INTERNAL_SECRET", "")
    debug_logs: bool = os.getenv("INVEXA_DEBUG_LOGS", "false").lower() == "true"

    # Faster-Whisper STT configuration (benchmarked: small.en beam=2 achieves 6/6 corpus accuracy in ~1.4s vs base.en 5/6 in ~0.55s)
    whisper_model: str = os.getenv("INVEXA_WHISPER_MODEL", "small.en")
    whisper_device: str = os.getenv("INVEXA_WHISPER_DEVICE", "cpu")
    whisper_compute_type: str = os.getenv("INVEXA_WHISPER_COMPUTE", "int8")
    whisper_beam_size: int = max(1, min(10, int(os.getenv("INVEXA_WHISPER_BEAM_SIZE", "2"))))
    whisper_cpu_threads: int = max(1, min(6, int(os.getenv("INVEXA_WHISPER_THREADS", str(max(1, (os.cpu_count() or 4) // 2))))))
    language_mode: str = os.getenv("INVEXA_LANGUAGE_MODE", "en")  # "en" or "multi"
    language_code: str = os.getenv("INVEXA_LANGUAGE", "en")
    vad_min_silence_ms: int = max(300, int(os.getenv("INVEXA_VAD_MIN_SILENCE_MS", "1400")))
    vad_speech_pad_ms: int = max(100, int(os.getenv("INVEXA_VAD_SPEECH_PAD_MS", "450")))
    max_audio_bytes: int = 10 * 1024 * 1024
    max_audio_seconds: float = 30.0
    domain_vocab: List[str] = field(
        default_factory=lambda: [
            "InveXa",
            "Hey InveXa",
            "Confirm",
            "Cancel",
            "Yes",
            "No",
            "low stock",
            "out of stock",
            "record sale",
            "delete product",
            "SKU",
            "stock adjustment",
            "reorder quantity",
            "supplier",
            "expiry",
            "inventory",
            "LightGBM",
            "valuation",
            "Groceries",
            "Clothing",
            "Electronics",
            "Furniture",
            "Toys",
        ]
    )

    # Gemini API configuration
    gemini_primary_model: str = os.getenv("INVEXA_GEMINI_PRIMARY", "gemini-3.5-flash-lite")
    gemini_fallback_model: str = os.getenv("INVEXA_GEMINI_FALLBACK", "gemini-2.5-flash")
    gemini_temperature: float = float(os.getenv("INVEXA_GEMINI_TEMPERATURE", "0.2"))
    gemini_max_tokens: int = int(os.getenv("INVEXA_GEMINI_MAX_TOKENS", "900"))
    gemini_timeout_sec: float = float(os.getenv("INVEXA_GEMINI_TIMEOUT", "25.0"))
    gemini_retries: int = max(0, min(4, int(os.getenv("INVEXA_GEMINI_RETRIES", "2"))))
    max_tool_iterations: int = max(1, min(8, int(os.getenv("INVEXA_MAX_TOOL_ITERATIONS", "5"))))
    per_tool_timeout_sec: float = float(os.getenv("INVEXA_TOOL_TIMEOUT", "8.0"))

    # Edge-TTS configuration
    tts_primary_voice: str = os.getenv("INVEXA_TTS_PRIMARY", "en-IN-NeerjaExpressiveNeural")
    tts_fallback_voice: str = os.getenv("INVEXA_TTS_FALLBACK", "en-US-AriaNeural")
    tts_rate: str = os.getenv("INVEXA_TTS_RATE", "+0%")
    tts_pitch: str = os.getenv("INVEXA_TTS_PITCH", "+0Hz")
    tts_volume: str = os.getenv("INVEXA_TTS_VOLUME", "+0%")
    tts_timeout_sec: float = float(os.getenv("INVEXA_TTS_TIMEOUT", "12.0"))
    tts_max_chars: int = int(os.getenv("INVEXA_TTS_MAX_CHARS", "1500"))


def load_settings() -> AgentSettings:
    return AgentSettings()

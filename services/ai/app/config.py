"""Central configuration for the AI service, loaded from the monorepo root .env."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

SERVICE_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = SERVICE_DIR.parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(ROOT_DIR / ".env"), env_file_encoding="utf-8", extra="ignore"
    )

    ai_host: str = "127.0.0.1"
    ai_port: int = 8000
    internal_service_token: str = ""

    ollama_url: str = "http://127.0.0.1:11434"
    llm_model: str = "llama3.1:latest"
    llm_fallback_model: str = "qwen3.5:4b"
    llm_num_ctx: int = 4096
    llm_keep_alive: str = "5m"
    llm_max_answer_tokens: int = 700

    embed_model: str = "bhavyagiri/InLegal-Sbert"
    embed_device: str = "cpu"
    embed_batch_size: int = 16
    rerank_model: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"
    rerank_enabled: bool = True

    chroma_dir: str = "../../data/chroma"
    ner_service_url: str = "http://127.0.0.1:8010"
    ner_timeout_s: float = 240.0

    tesseract_cmd: str = "C:/Program Files/Tesseract-OCR/tesseract.exe"
    tessdata_prefix: str = ""
    ocr_min_chars_per_page: int = 60
    ocr_dpi: int = 300

    chunk_target_words: int = 260
    chunk_max_words: int = 380
    rag_context_token_budget: int = 2600
    rag_top_k: int = 6
    rag_candidate_k: int = 30

    @property
    def chroma_path(self) -> Path:
        p = Path(self.chroma_dir)
        return p if p.is_absolute() else (SERVICE_DIR / p).resolve()


@lru_cache
def get_settings() -> Settings:
    return Settings()

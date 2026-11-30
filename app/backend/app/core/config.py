"""Typed runtime settings loaded from environment variables."""

from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

_ROOT_ENV_PATH = Path(__file__).resolve().parents[4] / ".env"


class Settings(BaseSettings):
    app_env: str = "development"
    app_port: int = 8000
    log_level: str = "INFO"
    cors_origins: str = (
        "http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000"
    )

    database_url: str = "postgresql+asyncpg://stopra:stopra_dev_password@127.0.0.1:15432/stopra"
    redis_url: str = "redis://127.0.0.1:16379/0"
    geocode_cache_ttl_seconds: int = 86400
    route_cache_ttl_seconds: int = 3600

    osrm_base_url: str = "http://127.0.0.1:5000"
    osrm_timeout_seconds: float = 3.0

    llm_total_timeout_seconds: float = 15.0

    elevenlabs_api_key: SecretStr = SecretStr("")
    elevenlabs_voice_id: str = ""
    elevenlabs_stt_model: str = "scribe_v2"
    elevenlabs_tts_model: str = "eleven_flash_v2_5"
    elevenlabs_timeout_seconds: float = Field(default=15.0, gt=0)
    voice_max_audio_bytes: int = Field(default=5 * 1024 * 1024, gt=0)
    voice_max_tts_chars: int = Field(default=250, gt=0)
    voice_rate_limit_requests: int = Field(default=6, gt=0)
    voice_tts_cache_ttl_seconds: int = Field(default=300, gt=0)

    rate_limit_requests: int = 60
    rate_limit_window_seconds: int = 60
    trusted_proxy_ips: str = "127.0.0.1,::1,172.30.14.2"

    admin_username: str = ""
    admin_password: str = ""
    admin_session_secret: str = ""
    admin_session_ttl_seconds: int = 28800

    model_config = SettingsConfigDict(
        env_file=(str(_ROOT_ENV_PATH), ".env"),
        extra="ignore",
    )


settings = Settings()

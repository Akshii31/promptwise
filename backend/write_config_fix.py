from pathlib import Path

p = Path("app/core/config.py")
src = p.read_text(encoding="utf-8")

# Remove the classmethod block (lines 194-204 area) from inside the class.
# Find the classmethod and its preceding blank, remove them.
cls_method = '''
    @classmethod
    def validate_provider_config(cls, settings: "Settings") -> None:
        """Fail fast at startup if the optimization provider is unusable."""
        if settings.environment == "test":
            return
        if not settings.openai_api_key:
            raise ConfigurationError(
                "OPENAI_API_KEY must be set for the optimization endpoint."
            )
        if not settings.openai_model:
            raise ConfigurationError("OPENAI_MODEL must be set for the optimization endpoint.")
'''
assert cls_method in src, "classmethod block not found"
src = src.replace(cls_method, "", 1)

# Add a module-level validate_provider_config function before lru_cache get_settings.
anchor = "    return Settings.from_env()"
assert anchor in src
func = '''
def validate_provider_config(settings: Settings) -> None:
    """Fail fast at startup when the optimization provider is unusable.

    The optimizer is backend-only and must keep its credentials out of the
    browser. A missing API key is a deploy-time error, not a per-request
    failure.
    """
    if settings.environment == "test":
        return
    if not settings.openai_api_key:
        raise ConfigurationError(
            "OPENAI_API_KEY must be set for the optimization endpoint."
        )
    if not settings.openai_model:
        raise ConfigurationError("OPENAI_MODEL must be set for the optimization endpoint.")


@lru_cache(maxsize=1)
def get_settings() -> Settings:
'''
src = src.replace(anchor, func, 1)

p.write_text(src, encoding="utf-8")
print("config.py fixed")

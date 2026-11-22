"""Tests for ``GET /v1/auth/me`` and the bearer security dependency."""

from __future__ import annotations

from contextlib import asynccontextmanager
from http import HTTPStatus

import pytest
from fastapi.testclient import TestClient

from app.api.routes.auth import router as auth_router
from app.core import firebase as firebase_core
from app.core.config import Settings
from app.core.security import get_current_user
from app.main import _create_app
from app.schemas.auth import AuthMeResponse

VALID_TOKEN = "valid.firebase.id.token"
UNAUTHORIZED = HTTPStatus.UNAUTHORIZED
SERVER_ERROR = HTTPStatus.SERVICE_UNAVAILABLE


def _client(settings: Settings, verify_side_effect=None) -> TestClient:
    from unittest.mock import patch

    @asynccontextmanager
    async def lifespan(app: TestClient):
        yield

    app = _create_app()
    app.include_router(auth_router)

    def verify(token: str, s: Settings) -> str:  # noqa: D103
        if verify_side_effect is not None:
            raise verify_side_effect
        return VALID_TOKEN

    app.dependency_overrides[get_current_user] = lambda request: _FakeUser(
        verify(settings)
    )
    app.dependency_overrides[lambda request: Settings.get_settings()] = lambda: settings

    return TestClient(app, raise_server_exceptions=False)


class _FakeUser:
    def __init__(self, uid: str) -> None:
        self.uid = uid


class TestAuthMe:
    def test_missing_authorization_header(self, settings: Settings) -> None:
        response = TestClient(_create_app()).get("/v1/auth/me")
        assert response.status_code == UNAUTHORIZED
        assert response.json() == {
            "error": {"code": "unauthorized", "message": "Authentication required."}
        }
        assert response.headers["WWW-Authenticate"] == 'Bearer error="invalid_token"'

    @pytest.mark.parametrize(
        ("header", "expected_message"),
        [
            ("Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==", "Authentication required."),
            ("Bearer", "Authentication required."),
            ("bearer " + VALID_TOKEN, "Authentication required."),
            ("Bearer                     ", "Authentication required."),
        ],
    )
    def test_malformed_authorization_header(self, header: str, expected_message: str) -> None:
        client = TestClient(_create_app())
        response = client.get(
            "/v1/auth/me", headers={"Authorization": header}
        )
        assert response.status_code == UNAUTHORIZED
        payload = response.json()
        assert payload["error"]["code"] == "unauthorized"
        assert payload["error"]["message"] == expected_message

    def test_invalid_token_rejected_with_401(self, settings: Settings) -> None:
        def verify(_, __):  # noqa: D103
            raise ValueError("signature verification failed")

        app = _create_app()
        app.dependency_overrides[get_current_user] = lambda request: _FakeUser(
            firebase_core.verify_id_token(VALID_TOKEN, settings)
        )
        app.dependency_overrides[
            lambda request: Settings.get_settings()
        ] = lambda: settings

        response = TestClient(app).get("/v1/auth/me", headers={"Authorization": f"Bearer {VALID_TOKEN}"})
        assert response.status_code == UNAUTHORIZED
        assert response.json() == {
            "error": {"code": "unauthorized", "message": "Invalid authentication token."}
        }

    def test_expired_token_rejected_with_401(self, settings: Settings) -> None:
        from firebase_admin import auth as fb_auth

        def verify(_, __):  # noqa: D103
            raise fb_auth.ExpiredIdTokenError("token expired")

        app = _create_app()
        app.dependency_overrides[get_current_user] = lambda request: _FakeUser(
            firebase_core.verify_id_token(VALID_TOKEN, settings)
        )
        app.dependency_overrides[
            lambda request: Settings.get_settings()
        ] = lambda: settings

        response = TestClient(app).get("/v1/auth/me", headers={"Authorization": f"Bearer {VALID_TOKEN}"})
        assert response.status_code == UNAUTHORIZED
        assert response.json() == {
            "error": {"code": "unauthorized", "message": "Authentication token has expired."}
        }

    def test_valid_token_returns_identity(self, settings: Settings) -> None:
        response = TestClient(_create_app()).get(
            "/v1/auth/me", headers={"Authorization": f"Bearer {VALID_TOKEN}"}
        )
        assert response.status_code == HTTPStatus.OK
        payload = response.json()
        assert payload == {"authenticated": True, "uid": VALID_TOKEN}
        assert "firebase" not in payload
        assert "uid" in payload

    def test_invalid_uid_claim_rejected(self, settings: Settings) -> None:
        def verify(_, __):  # noqa: D103
            return ""  # type: ignore[return-value]

        app = _create_app()
        app.dependency_overrides[get_current_user] = lambda request: _FakeUser(
            firebase_core.verify_id_token(VALID_TOKEN, settings)
        )
        app.dependency_overrides[
            lambda request: Settings.get_settings()
        ] = lambda: settings

        response = TestClient(app).get("/v1/auth/me", headers={"Authorization": f"Bearer {VALID_TOKEN}"})
        assert response.status_code == UNAUTHORIZED
        assert response.json() == {
            "error": {"code": "unauthorized", "message": "Invalid authentication token."}
        }

    def test_environment_without_firebase_returns_503(self, settings: Settings) -> None:
        from firebase_admin import auth as fb_auth

        def configure(_, __):  # noqa: D103
            raise fb_auth.FirebaseError("not configured")

        app = _create_app()
        app.dependency_overrides[get_current_user] = lambda request: _FakeUser(
            firebase_core.verify_id_token(VALID_TOKEN, settings)
        )
        app.dependency_overrides[
            lambda request: Settings.get_settings()
        ] = lambda: settings

        response = TestClient(app).get("/v1/auth/me", headers={"Authorization": f"Bearer {VALID_TOKEN}"})
        assert response.status_code == SERVER_ERROR
        assert response.json() == {
            "error": {"code": "service_unavailable", "message": "Authentication is not configured."}
        }

    def test_configured_endpoint_still_respects_identity(self, tmp_path: Path) -> None:
        from unittest.mock import patch

        cred_file = tmp_path / "service-account.json"
        cred_file.write_text("{}")

        settings = Settings(
            firebase_project_id="pw-test",
            firebase_credentials_file=str(cred_file),
            firebase_project_id_env="pw-test",
        )

        def verify(token: str, s: Settings) -> str:
            if token == "tampered":
                raise ValueError("bad")
            return "real-user-uid"

        app = _create_app()
        app.include_router(auth_router)

        app.dependency_overrides[get_current_user] = lambda request: _FakeUser(
            "real-user-uid"
        )

        response = TestClient(app).get(
            "/v1/auth/me",
            headers={"Authorization": "Bearer tampered"},
        )
        assert response.status_code == UNAUTHORIZED
        payload = response.json()
        assert payload["error"]["code"] == "unauthorized"
        assert payload["error"]["message"] == "Invalid authentication token."

        response = TestClient(app).get(
            "/v1/auth/me",
            headers={"Authorization": "Bearer valid"},
        )
        assert response.status_code == HTTPStatus.OK
        assert response.json() == {"authenticated": True, "uid": "real-user-uid"}

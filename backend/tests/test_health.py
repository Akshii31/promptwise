"""Tests for health, routing errors, startup, and CORS."""

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def test_health_returns_200(client: TestClient) -> None:
    response = client.get("/health")

    assert response.status_code == 200


def test_health_reports_application_name(client: TestClient) -> None:
    payload = client.get("/health").json()

    assert payload["application"] == "PromptWise"


def test_health_reports_healthy_status(client: TestClient) -> None:
    payload = client.get("/health").json()

    assert payload["status"] == "healthy"
    assert payload == {"status": "healthy", "application": "PromptWise"}


def test_invalid_route_returns_404_with_error_envelope(client: TestClient) -> None:
    response = client.get("/does-not-exist")

    assert response.status_code == 404
    body = response.json()
    assert body["error"]["code"] == "not_found"
    assert body["error"]["message"] == "Not Found"


def test_wrong_method_returns_405_with_error_envelope(client: TestClient) -> None:
    response = client.post("/health")

    assert response.status_code == 405
    assert response.json()["error"]["code"] == "method_not_allowed"


def test_application_starts_and_serves_docs(settings: Settings) -> None:
    # Entering TestClient runs the lifespan startup hook.
    with TestClient(create_app(settings)) as client:
        assert client.get("/health").status_code == 200
        assert client.get("/docs").status_code == 200

        openapi = client.get("/openapi.json").json()
        assert openapi["info"]["title"] == "PromptWise API"
        assert openapi["info"]["version"] == "1.0.0"
        assert "/health" in openapi["paths"]


def test_extension_origin_is_allowed_by_cors(client: TestClient) -> None:
    origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"

    response = client.options(
        "/health",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_unknown_origin_is_rejected_by_cors(client: TestClient) -> None:
    response = client.options(
        "/health",
        headers={
            "Origin": "https://example.com",
            "Access-Control-Request-Method": "GET",
        },
    )

    assert "access-control-allow-origin" not in response.headers

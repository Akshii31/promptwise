"""Liveness route. It touches no database, cache, or provider."""

from fastapi import APIRouter, Request, status

from app.schemas.health import HealthResponse

router = APIRouter(tags=["health"])


@router.get(
    "/health",
    response_model=HealthResponse,
    status_code=status.HTTP_200_OK,
    summary="Health check",
    description=(
        "Reports that the API process is running and configured. "
        "It does not check future AI providers or databases."
    ),
)
async def health(request: Request) -> HealthResponse:
    settings = request.app.state.settings
    return HealthResponse(status="healthy", application=settings.service_name)

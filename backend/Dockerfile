FROM python:3.12-slim

WORKDIR /app

# Create non-root user
RUN groupadd --system appuser && \
    useradd --system -g appuser -m -s /app/bin/bash appuser

# Install dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code
COPY app ./app

# Set up quota database directory
RUN mkdir -p /data && \
    chown -R appuser:appuser /data

# Set environment defaults
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    QUOTA_BACKEND=sqlite \
    QUOTA_DB_PATH=/data/quota.db

# Expose the API port
EXPOSE 8000

# Run as non-root user
USER appuser

# Default command
CMD ["python", "-m", "app"]

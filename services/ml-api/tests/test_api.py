from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def test_health_endpoint() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_analyze_endpoint() -> None:
    payload = {
        "content": "Invoice from Nova Labs. Total Amount: 5600. Due Date: 2025-01-18"
    }

    response = client.post("/v1/documents/analyze", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert body["documentType"] == "invoice"
    normalized_amount = body["extractedFields"]["amount"].rstrip(".")
    assert normalized_amount == "5600"


def test_analyze_upload_with_text_file() -> None:
    sample_file = Path(__file__).resolve().parents[3] / "examples" / "sample-invoice.txt"
    file_data = sample_file.read_text(encoding="utf-8")

    response = client.post(
        "/v1/documents/analyze-upload",
        files={"file": ("sample-invoice.txt", file_data, "text/plain")}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["documentType"] == "invoice"
    assert "amount" in body["extractedFields"]

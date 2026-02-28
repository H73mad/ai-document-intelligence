import re
from typing import Any


def infer_document_type(content: str) -> tuple[str, float]:
    lowered = content.lower()

    if any(word in lowered for word in ["invoice", "due date", "total amount"]):
        return "invoice", 0.91
    if any(word in lowered for word in ["agreement", "party", "termination"]):
        return "contract", 0.88
    if any(word in lowered for word in ["application", "applicant", "signature"]):
        return "form", 0.84
    return "unknown", 0.55


def extract_fields(content: str, doc_type: str) -> dict[str, str]:
    fields: dict[str, str] = {}

    amount_match = re.search(r"(?:total|amount)\s*[:$]?\s*(\d+[\.,]?\d*)", content, re.IGNORECASE)
    if amount_match:
        fields["amount"] = amount_match.group(1)

    date_match = re.search(r"(\d{4}-\d{2}-\d{2}|\d{2}/\d{2}/\d{4})", content)
    if date_match:
        fields["date"] = date_match.group(1)

    entity_match = re.search(r"(?:from|vendor|company|party)\s*[:]?\s*([A-Za-z0-9 .,&-]+)", content, re.IGNORECASE)
    if entity_match:
        fields["entity"] = entity_match.group(1).strip()

    if doc_type == "contract":
        clause_match = re.search(r"termination\s*(?:clause|terms)?\s*[:]?\s*([^\.\n]+)", content, re.IGNORECASE)
        if clause_match:
            fields["termination_terms"] = clause_match.group(1).strip()

    return fields


def detect_risks(content: str, extracted_fields: dict[str, str]) -> list[str]:
    risks: list[str] = []
    lowered = content.lower()

    if "auto-renew" in lowered or "automatic renewal" in lowered:
        risks.append("Contains auto-renewal clause")

    amount_value = extracted_fields.get("amount")
    if amount_value:
        try:
            normalized = float(amount_value.replace(",", ""))
            if normalized > 100000:
                risks.append("High-value document")
        except ValueError:
            risks.append("Could not normalize extracted amount")

    if "unlimited liability" in lowered:
        risks.append("Potential unlimited liability language")

    return risks


def analyze(content: str) -> dict[str, Any]:
    doc_type, confidence = infer_document_type(content)
    fields = extract_fields(content, doc_type)
    risks = detect_risks(content, fields)

    return {
        "documentType": doc_type,
        "confidence": confidence,
        "extractedFields": fields,
        "riskFlags": risks,
    }

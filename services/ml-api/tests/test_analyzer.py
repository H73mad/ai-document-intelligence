from app.core.analyzer import analyze


def test_analyze_invoice_extracts_key_fields_and_risks() -> None:
    content = """
    Invoice
    Vendor: ACME Corp
    Total Amount: 125000
    Due Date: 2025-03-10
    Includes automatic renewal and unlimited liability.
    """

    result = analyze(content)

    assert result["documentType"] == "invoice"
    assert result["confidence"] > 0.8
    assert result["extractedFields"]["amount"] == "125000"
    assert result["extractedFields"]["date"] == "2025-03-10"
    assert "High-value document" in result["riskFlags"]
    assert "Potential unlimited liability language" in result["riskFlags"]


def test_analyze_contract_extracts_termination_terms() -> None:
    content = """
    Agreement between Party A and Party B.
    Termination clause: Either party may terminate with 30 days notice.
    """

    result = analyze(content)

    assert result["documentType"] == "contract"
    assert result["extractedFields"]["termination_terms"].startswith("Either party may terminate")

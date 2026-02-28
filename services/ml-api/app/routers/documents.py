from fastapi import APIRouter, File, UploadFile
from pydantic import BaseModel, Field

from app.core.analyzer import analyze
from app.core.ocr import extract_content_from_upload

router = APIRouter()


class AnalyzeRequest(BaseModel):
    content: str = Field(min_length=1)


class AnalyzeResponse(BaseModel):
    documentType: str
    confidence: float
    extractedFields: dict[str, str]
    riskFlags: list[str]


@router.post("/analyze", response_model=AnalyzeResponse)
def analyze_document(payload: AnalyzeRequest) -> AnalyzeResponse:
    result = analyze(payload.content)
    return AnalyzeResponse(**result)


@router.post("/analyze-upload", response_model=AnalyzeResponse)
async def analyze_uploaded_document(file: UploadFile = File(...)) -> AnalyzeResponse:
    content = await extract_content_from_upload(file)
    result = analyze(content)
    return AnalyzeResponse(**result)

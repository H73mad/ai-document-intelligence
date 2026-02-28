from io import BytesIO

from fastapi import HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError
from pypdf import PdfReader
import pytesseract


SUPPORTED_IMAGE_CONTENT_TYPES = {
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
    "image/bmp",
    "image/tiff",
}

SUPPORTED_TEXT_CONTENT_TYPES = {
    "text/plain",
    "application/json",
}

SUPPORTED_PDF_CONTENT_TYPES = {
    "application/pdf",
}


def _decode_text(raw_bytes: bytes) -> str:
    try:
        return raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return raw_bytes.decode("latin-1", errors="ignore")


def _extract_pdf_text(raw_bytes: bytes) -> str:
    reader = PdfReader(BytesIO(raw_bytes))
    page_texts: list[str] = []

    for page in reader.pages:
        page_texts.append(page.extract_text() or "")

    return "\n".join(page_texts).strip()


def _extract_image_text(raw_bytes: bytes) -> str:
    try:
        image = Image.open(BytesIO(raw_bytes))
    except UnidentifiedImageError as exc:
        raise HTTPException(status_code=400, detail="Invalid image file") from exc

    return pytesseract.image_to_string(image).strip()


async def extract_content_from_upload(file: UploadFile) -> str:
    if not file.filename:
        raise HTTPException(status_code=400, detail="File name is required")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")

    content_type = (file.content_type or "").lower()

    if content_type in SUPPORTED_TEXT_CONTENT_TYPES:
        content = _decode_text(raw_bytes)
    elif content_type in SUPPORTED_PDF_CONTENT_TYPES:
        content = _extract_pdf_text(raw_bytes)
    elif content_type in SUPPORTED_IMAGE_CONTENT_TYPES:
        content = _extract_image_text(raw_bytes)
    else:
        if file.filename.lower().endswith(".txt"):
            content = _decode_text(raw_bytes)
        elif file.filename.lower().endswith(".pdf"):
            content = _extract_pdf_text(raw_bytes)
        else:
            raise HTTPException(
                status_code=415,
                detail="Unsupported file type. Use txt, pdf, png, jpg, jpeg, webp, bmp, or tiff.",
            )

    if not content.strip():
        raise HTTPException(status_code=422, detail="No text could be extracted from document")

    return content

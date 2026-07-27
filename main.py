"""
================================================================
 UDYAMI VOICE AI — FASTAPI PRODUCTION BACKEND
 main.py
================================================================
 This module is the complete server-side runtime for the
 Udyami Voice AI platform.  It owns four responsibilities:

 1. ENVIRONMENT GUARD
    Loads a local .env file via python-dotenv and reads the
    GEMINI_API_KEY variable through os.getenv().  The key is
    never forwarded to the client — it stays locked inside the
    server process at all times.

 2. SQLITE PERSISTENCE LAYER
    On startup the lifespan hook calls init_db(), which opens
    (or creates) udyami_catalog.db and ensures the `products`
    table exists with columns for id, product_name,
    english_description, category, price, artisan, location,
    quantity, and created_at.

 3. AI TRANSLATION PIPELINE  (POST /api/process-audio)
    Accepts a regional-language text string, passes it to the
    Google Gemini Flash model with a strict JSON-only system
    prompt, parses the structured response, then streams the
    extraction back to the browser as a real Server-Sent
    Events (SSE) flow — native characters one at a time,
    English field tokens word by word.

 4. CATALOG CRUD  (GET /api/products · POST /api/products)
    Reads the full product ledger from SQLite and writes
    client-approved product rows into it.

----------------------------------------------------------------
 SETUP INSTRUCTIONS
 ──────────────────
 1. Create a .env file in the same folder as this file:
       GEMINI_API_KEY=your_google_gemini_api_key_here

 2. Install dependencies:
       pip install fastapi uvicorn python-dotenv \
                   google-generativeai pydantic

 3. Start the server:
       uvicorn main:app --host 0.0.0.0 --port 8000 --reload

 4. Open index.html in a browser (via VS Code Live Server or
    python -m http.server 5500 in the project folder).
================================================================
"""

import os
import json
import sqlite3
import asyncio
import logging
from contextlib import asynccontextmanager
from typing import AsyncGenerator

from dotenv import load_dotenv
import google.generativeai as genai
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel, Field


# ================================================================
#  LOGGING
# ================================================================
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  [%(levelname)s]  %(name)s: %(message)s",
)
log = logging.getLogger("udyami")


# ================================================================
#  ENVIRONMENT — .env KEY GUARDIAN
#  python-dotenv reads the .env file from the current working
#  directory.  GEMINI_API_KEY is extracted server-side only and
#  is never serialised into any HTTP response body.
# ================================================================
load_dotenv()

GEMINI_API_KEY: str | None = os.getenv("GEMINI_API_KEY")

if GEMINI_API_KEY:
    genai.configure(api_key=GEMINI_API_KEY)
    _gemini_model = genai.GenerativeModel("gemini-1.5-flash")
    log.info("Gemini Flash model configured and ready.")
else:
    _gemini_model = None
    log.warning(
        "GEMINI_API_KEY is missing from the .env file. "
        "The /api/process-audio endpoint will return HTTP 503 "
        "until a valid key is provided."
    )


# ================================================================
#  DATABASE CONFIGURATION
# ================================================================
DB_PATH: str = os.path.join(os.path.dirname(os.path.abspath(__file__)), "udyami_catalog.db")


def get_db() -> sqlite3.Connection:
    """
    Open a new SQLite connection to the catalog database file.
    row_factory is set to sqlite3.Row so that cursor results
    behave like dictionaries, simplifying JSON serialisation.
    check_same_thread=False is safe here because each request
    handler opens and closes its own connection.
    """
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    """
    Bootstrap the SQLite products table on first run.
    Called once from the FastAPI lifespan startup hook.

    Table schema — products
    ───────────────────────
    id                  INTEGER  PRIMARY KEY AUTOINCREMENT
    product_name        TEXT     NOT NULL
    english_description TEXT     NOT NULL  DEFAULT ''
    category            TEXT     NOT NULL  DEFAULT 'Uncategorized'
    price               REAL     NOT NULL  DEFAULT 0.0
    artisan             TEXT              DEFAULT 'Local Artisan'
    location            TEXT              DEFAULT 'India'
    quantity            INTEGER           DEFAULT 1
    created_at          TIMESTAMP         DEFAULT CURRENT_TIMESTAMP
    """
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS products (
                id                  INTEGER  PRIMARY KEY AUTOINCREMENT,
                product_name        TEXT     NOT NULL,
                english_description TEXT     NOT NULL DEFAULT '',
                category            TEXT     NOT NULL DEFAULT 'Uncategorized',
                price               REAL     NOT NULL DEFAULT 0.0,
                artisan             TEXT              DEFAULT 'Local Artisan',
                location            TEXT              DEFAULT 'India',
                quantity            INTEGER           DEFAULT 1,
                created_at          TIMESTAMP         DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        conn.commit()
        log.info("SQLite products table verified at: %s", DB_PATH)
    finally:
        conn.close()


# ================================================================
#  FASTAPI LIFESPAN — startup / shutdown hooks
# ================================================================
@asynccontextmanager
async def lifespan(app: FastAPI):
    """Run startup tasks before the server accepts requests."""
    init_db()
    log.info("Udyami Voice AI backend is online.")
    yield
    log.info("Udyami Voice AI backend is shutting down.")


# ================================================================
#  FASTAPI APPLICATION INSTANCE
# ================================================================
app = FastAPI(
    title="Udyami Voice AI API",
    description=(
        "Backend service for the Udyami Voice AI artisan digital "
        "storefront bridge. Provides Gemini-powered product extraction "
        "via SSE and persistent catalog management via SQLite."
    ),
    version="1.0.0",
    lifespan=lifespan,
)


# ================================================================
#  CORS MIDDLEWARE
#  Permits cross-origin fetch() calls from the locally-served
#  frontend (file://, localhost:5500, or any origin during
#  development).  In a production deployment replace "*" with
#  the specific frontend domain.
# ================================================================
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ================================================================
#  PYDANTIC REQUEST / RESPONSE MODELS
# ================================================================
class AudioRequest(BaseModel):
    """Payload sent by the client to the /api/process-audio endpoint."""
    text: str = Field(
        ...,
        min_length=1,
        max_length=2000,
        description="Regional language text extracted from the voice / lab-input textarea",
        examples=["मेरे पास पांच नीली सूती साड़ियाँ हैं"],
    )


class ProductRequest(BaseModel):
    """Payload sent by the client to the POST /api/products endpoint."""
    product_name:        str   = Field(..., min_length=1, max_length=300)
    english_description: str   = Field(default="", max_length=1000)
    category:            str   = Field(default="Uncategorized", max_length=100)
    price:               float = Field(default=0.0, ge=0)
    artisan:             str   = Field(default="Local Artisan", max_length=200)
    location:            str   = Field(default="India", max_length=100)
    quantity:            int   = Field(default=1, ge=1)


# ================================================================
#  GEMINI PROMPT BUILDER
# ================================================================
def build_prompt(regional_text: str) -> str:
    """
    Constructs the instruction sent to Google Gemini Flash.

    Design decisions
    ────────────────
    • System role: the model acts as an automated e-commerce
      clerk who translates rural artisan voice notes to clean,
      professional product listings.
    • Hard constraint on output format: pure JSON object only —
      no markdown, no code fences, no preamble, no commentary.
    • Explicit numeric price extraction from Hindi number words
      (e.g. "पंद्रह सौ" → 1500, "दो हजार" → 2000).
    • Category constrained to a fixed valid set so the frontend
      category-to-emoji mapping always finds a match.
    """
    return (
        "You are an automated e-commerce product-listing AI for Udyami Voice AI, "
        "a platform that helps rural Indian women artisans sell their handmade goods "
        "online without needing to know English.\n\n"
        "TASK:\n"
        "Analyse the following regional-language text (most likely Hindi or a closely "
        "related Indian language spoken by artisans) and extract structured product "
        "listing data suitable for an e-commerce store.\n\n"
        f"INPUT TEXT:\n\"{regional_text}\"\n\n"
        "STRICT RULES:\n"
        "1. Return ONLY a single valid JSON object — no markdown, no code fences "
        "   (no ``` or ```json), no explanation text before or after.\n"
        "2. The JSON object must contain exactly these five keys:\n"
        "   \"product_name\"        — A concise, professional English product title "
        "                             (e.g. \"Handmade Blue Cotton Saree\").\n"
        "   \"native_description\"  — The original input text reproduced exactly as "
        "                             provided, character for character.\n"
        "   \"english_description\" — A detailed, compelling English product description "
        "                             suitable for an e-commerce listing page.\n"
        "   \"category\"            — Exactly one string from this allowed set: "
        "                             Clothing, Home Decor, Accessories, Jewelry, "
        "                             Art, Food, Textile, Pottery.\n"
        "   \"price\"               — A JSON number (integer or float) representing "
        "                             the unit price in Indian Rupees (INR). "
        "                             Translate number words: "
        "                             पंद्रह सौ = 1500, दो हजार = 2000, "
        "                             पाँच सौ = 500, एक हजार = 1000. "
        "                             Use 0 if no price is mentioned.\n"
        "3. \"price\" MUST be a JSON number, never a string.\n"
        "4. Filter out all filler words, greetings, and conversational phrases — "
        "   extract only product-relevant information.\n"
        "5. Do not add any text before or after the JSON object.\n\n"
        "JSON OUTPUT:"
    )


# ================================================================
#  GEMINI RESPONSE CLEANER
# ================================================================
def clean_gemini_response(raw: str) -> str:
    """
    Strip accidental markdown code fences and surrounding
    whitespace from the Gemini model output before JSON parsing.
    Handles both ```json ... ``` and ``` ... ``` variants.
    """
    text = raw.strip()
    if text.startswith("```"):
        lines = text.split("\n")
        start = 1
        end   = len(lines)
        if lines[-1].strip() == "```":
            end = len(lines) - 1
        text = "\n".join(lines[start:end]).strip()
    return text


# ================================================================
#  PRIVATE SSE FRAME HELPER
# ================================================================
def _sse(payload: dict) -> str:
    """
    Serialise a dictionary into a properly formatted SSE data frame.
    ensure_ascii=False preserves Hindi / Devanagari characters in
    their native Unicode form rather than \\uXXXX escape sequences.
    """
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


# ================================================================
#  ENDPOINT — GET /health
# ================================================================
@app.get("/health", tags=["System"])
async def health_check() -> JSONResponse:
    """
    Simple liveness probe used by the frontend header status pill.
    Returns HTTP 200 with a JSON body confirming the server is up,
    the Gemini API key availability, and the database file path.
    """
    return JSONResponse(
        content={
            "status":       "ok",
            "gemini_ready": _gemini_model is not None,
            "db_path":      DB_PATH,
        }
    )


# ================================================================
#  ENDPOINT — POST /api/process-audio
#  The core AI translation pipeline delivered as an SSE stream.
# ================================================================
@app.post("/api/process-audio", tags=["AI"])
async def process_audio(request: AudioRequest) -> StreamingResponse:
    """
    Receives a regional-language text string from the frontend,
    passes it to Google Gemini Flash with a structured extraction
    prompt, parses the JSON response, and streams the result back
    to the client as a text/event-stream Server-Sent Events flow.

    SSE event types emitted in order
    ─────────────────────────────────
    { "type": "status",      "message": "..."   }
        — Informational status update for the UI status alert.

    { "type": "native_char", "char": "X"         }
        — One character of the native/regional input text,
          streamed at ~55 chars/sec to the #hindi-out display.

    { "type": "field_token", "field": "...", "token": "word " }
        — One whitespace-delimited word from an extracted English
          field (title / category / material / price), streamed
          at ~18 tokens/sec simultaneously to the English card
          and the matching form input field.

    { "type": "complete",    "data": { ...full JSON... }      }
        — The full parsed Gemini output as a single event,
          used by the client to back-fill any fields the token
          stream may not have completed before rendering.

    { "type": "error",       "message": "..."   }
        — Emitted if the Gemini call or JSON parse fails.

    data: [DONE]
        — Terminal SSE frame signalling the stream is finished.
    """
    if _gemini_model is None:
        raise HTTPException(
            status_code=503,
            detail=(
                "GEMINI_API_KEY is not configured. "
                "Add GEMINI_API_KEY=<your-key> to a .env file in the "
                "project root and restart the server."
            ),
        )

    async def generate() -> AsyncGenerator[str, None]:

        yield _sse({"type": "status", "message": "🧠 Sending to Gemini AI..."})
        await asyncio.sleep(0.05)

        prompt = build_prompt(request.text)
        loop   = asyncio.get_running_loop()

        try:
            response = await loop.run_in_executor(
                None,
                lambda: _gemini_model.generate_content(prompt),
            )
            raw_text = response.text
        except Exception as gemini_err:
            log.error("Gemini API call failed: %s", gemini_err)
            yield _sse({"type": "error", "message": "Gemini API error: " + str(gemini_err)})
            yield "data: [DONE]\n\n"
            return

        cleaned = clean_gemini_response(raw_text)
        try:
            data = json.loads(cleaned)
        except json.JSONDecodeError as json_err:
            log.error(
                "JSON parse error. Raw Gemini output (first 300 chars): %r",
                raw_text[:300],
            )
            yield _sse({
                "type":    "error",
                "message": (
                    "Failed to parse AI response as JSON. "
                    "Raw output (truncated): " + cleaned[:200]
                ),
            })
            yield "data: [DONE]\n\n"
            return

        native_text = data.get("native_description", request.text)
        for char in native_text:
            yield _sse({"type": "native_char", "char": char})
            await asyncio.sleep(0.018)

        await asyncio.sleep(0.22)

        fields_sequence = [
            ("title",    data.get("product_name",        "")),
            ("category", data.get("category",            "")),
            ("material", data.get("english_description", "")),
            ("price",    str(int(data.get("price", 0)))),
        ]

        for field_key, field_value in fields_sequence:
            tokens = field_value.split()
            for token in tokens:
                yield _sse({
                    "type":  "field_token",
                    "field": field_key,
                    "token": token + " ",
                })
                await asyncio.sleep(0.055)
            await asyncio.sleep(0.14)

        yield _sse({"type": "complete", "data": data})
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control":     "no-cache",
            "Connection":        "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# ================================================================
#  ENDPOINT — GET /api/products
#  Returns all saved products ordered newest first.
# ================================================================
@app.get("/api/products", tags=["Catalog"])
def get_products() -> JSONResponse:
    """
    Retrieves every row from the SQLite products table and returns
    the list as a JSON array inside a `products` envelope key.
    Results are ordered by id DESC so the most recently added
    product appears first in the right-panel catalog grid.
    """
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            SELECT
                id,
                product_name,
                english_description,
                category,
                price,
                artisan,
                location,
                quantity,
                created_at
            FROM products
            ORDER BY id DESC
            """
        )
        rows = [dict(row) for row in cursor.fetchall()]
        return JSONResponse(content={"products": rows, "total": len(rows)})
    except sqlite3.Error as db_err:
        log.error("Database read error: %s", db_err)
        raise HTTPException(
            status_code=500,
            detail="Database read failed: " + str(db_err),
        )
    finally:
        conn.close()


# ================================================================
#  ENDPOINT — POST /api/products
#  Persists a single approved product row into the SQLite ledger.
# ================================================================
@app.post("/api/products", status_code=201, tags=["Catalog"])
def create_product(product: ProductRequest) -> JSONResponse:
    """
    Inserts one validated product record into the products table.
    Returns HTTP 201 with the auto-generated `id` and a
    human-readable confirmation message.

    The client uses the returned `id` to attach to the in-memory
    card object so that future operations can reference the row.
    """
    conn = get_db()
    try:
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO products
                (product_name, english_description, category,
                 price, artisan, location, quantity)
            VALUES
                (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                product.product_name,
                product.english_description,
                product.category,
                product.price,
                product.artisan,
                product.location,
                product.quantity,
            ),
        )
        conn.commit()
        new_id = cursor.lastrowid
        log.info(
            "Product saved — id: %d | \"%s\" | ₹%.2f | %s",
            new_id,
            product.product_name,
            product.price,
            product.category,
        )
        return JSONResponse(
            status_code=201,
            content={
                "id":      new_id,
                "message": "Product saved successfully to the Udyami catalog ledger.",
            },
        )
    except sqlite3.Error as db_err:
        conn.rollback()
        log.error("Database write error: %s", db_err)
        raise HTTPException(
            status_code=500,
            detail="Database write failed: " + str(db_err),
        )
    finally:
        conn.close()


# ================================================================
#  DEVELOPMENT ENTRY POINT
#  Run directly with:  python main.py
#  Or via uvicorn:     uvicorn main:app --reload --port 8000
# ================================================================
if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)

import os
import json
import sqlite3
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from dotenv import load_dotenv
import google.generativeai as genai

load_dotenv()

app = FastAPI()

# Enable CORS for cross-origin requests
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize SQLite database
DB_NAME = "udyami_catalog.db"

def init_db():
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_name TEXT,
            english_description TEXT,
            category TEXT,
            price REAL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    ''')
    conn.commit()
    conn.close()

init_db()

# Configure Google Gemini AI
api_key = os.getenv("GEMINI_API_KEY")
if api_key:
    genai.configure(api_key=api_key)

@app.post("/api/process-audio")
async def process_audio(request: Request):
    data = await request.json()
    text = data.get("text", "")
    
    if not text:
        raise HTTPException(status_code=400, detail="No text provided")

    prompt = f"""
    You are an automated e-commerce assistant for rural artisans. 
    Analyze the following product description in regional Indian language/English: "{text}"
    
    Extract and translate the details into a structured JSON with these exact keys:
    - product_name
    - native_description
    - english_description
    - category
    - price
    - quantity

    Return ONLY valid JSON.
    """

    async def event_generator():
        try:
            model = genai.GenerativeModel("gemini-1.5-flash")
            response = model.generate_content(prompt)
            result_text = response.text.strip()
            
            if result_text.startswith("```json"):
                result_text = result_text[7:]
            if result_text.startswith("```"):
                result_text = result_text[3:]
            if result_text.endswith("```"):
                result_text = result_text[:-3]
            result_text = result_text.strip()

            yield f"data: {result_text}\n\n"
        except Exception as e:
            error_data = json.dumps({"error": str(e)})
            yield f"data: {error_data}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")

@app.get("/api/products")
def get_products():
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute("SELECT id, product_name, english_description, category, price FROM products ORDER BY id DESC")
    rows = cursor.fetchall()
    conn.close()
    
    products = []
    for row in rows:
        products.append({
            "id": row[0],
            "product_name": row[1],
            "english_description": row[2],
            "category": row[3],
            "price": row[4]
        })
    return products

@app.post("/api/products")
async def add_product(request: Request):
    data = await request.json()
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(
        "INSERT INTO products (product_name, english_description, category, price) VALUES (?, ?, ?, ?)",
        (data.get("product_name"), data.get("english_description"), data.get("category"), data.get("price"))
    )
    conn.commit()
    new_id = cursor.lastrowid
    conn.close()
    return {"status": "success", "id": new_id}

# Route to serve index.html when visiting the homepage
@app.get("/")
async def read_index():
    return FileResponse("index.html")

# Serve static frontend files (style.css, script.js)
app.mount("/", StaticFiles(directory=".", html=True), name="static")

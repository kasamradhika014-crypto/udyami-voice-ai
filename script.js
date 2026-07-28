// Dynamic API Base URL (works both locally and live on Render)
const API_BASE = window.location.origin;

document.addEventListener("DOMContentLoaded", () => {
    fetchProducts();
    checkApiHealth();
});

// Check API Health
async function checkApiHealth() {
    const statusDot = document.getElementById("api-status-dot");
    const statusText = document.getElementById("api-status-text");
    try {
        const res = await fetch(`${API_BASE}/api/products`);
        if (res.ok) {
            if (statusDot) statusDot.style.backgroundColor = "#10B981"; // Green
            if (statusText) statusText.innerText = "API Online";
        } else {
            throw new Error();
        }
    } catch (e) {
        if (statusDot) statusDot.style.backgroundColor = "#EF4444"; // Red
        if (statusText) statusText.innerText = "API Offline";
    }
}

// Fetch and display catalog items
async function fetchProducts() {
    const errorBox = document.getElementById("db-error-box");
    const catalogGrid = document.getElementById("catalog-grid");
    const itemCounter = document.getElementById("item-counter");

    try {
        const res = await fetch(`${API_BASE}/api/products`);
        if (!res.ok) throw new Error("Failed to fetch");
        const products = await res.json();

        if (errorBox) errorBox.style.display = "none";
        if (itemCounter) itemCounter.innerText = products.length;

        if (catalogGrid) {
            if (products.length === 0) {
                catalogGrid.innerHTML = `<p class="text-gray-500 text-sm col-span-full text-center py-8">No items listed yet. Be the first artisan to add one above!</p>`;
            } else {
                catalogGrid.innerHTML = products.map(p => `
                    <div class="border rounded-xl p-4 bg-white shadow-sm hover:shadow-md transition">
                        <span class="text-xs font-semibold uppercase tracking-wider text-amber-700 bg-amber-50 px-2 py-1 rounded">${p.category || 'Craft'}</span>
                        <h3 class="font-bold text-lg text-gray-800 mt-2">${p.product_name}</h3>
                        <p class="text-sm text-gray-600 mt-1">${p.english_description || ''}</p>
                        <div class="mt-3 flex justify-between items-center border-t pt-2">
                            <span class="text-xl font-extrabold text-emerald-600">₹${p.price}</span>
                            <span class="text-xs text-gray-400">Verified Listing</span>
                        </div>
                    </div>
                `).join('');
            }
        }
    } catch (err) {
        if (errorBox) errorBox.style.display = "block";
    }
} 

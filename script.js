/**
 * ============================================================
 *  UDYAMI VOICE AI — CLIENT INTERFACE CONTROLLER
 *  script.js
 * ============================================================
 *  Responsibilities
 *  ─────────────────
 *  1. Boot: resolve all DOM references, wire event listeners,
 *     run API health check, load the product catalog from the
 *     backend SQLite database via GET /api/products.
 *
 *  2. Voice flow: toggle the recording state on mic-button
 *     clicks; on second click extract the lab-textarea payload
 *     and POST it to POST /api/process-audio.
 *
 *  3. SSE streaming: read the fetch ReadableStream response
 *     as a real-time Server-Sent Events flow; dispatch each
 *     event to the correct UI handler (native char, field
 *     token, complete, error).
 *
 *  4. Catalog: render product cards from the database; prepend
 *     a new card instantly after a successful POST /api/products.
 *
 *  5. Call modal: open the overlay dialog with artisan details
 *     and a live tel: action link when a buyer taps a call button.
 * ============================================================
 */

'use strict';


/* ============================================================
   API ENDPOINT CONSTANTS
============================================================ */
const API_BASE       = 'http://localhost:8000';
const EP_HEALTH      = API_BASE + '/health';
const EP_AUDIO       = API_BASE + '/api/process-audio';
const EP_PRODUCTS_R  = API_BASE + '/api/products';
const EP_PRODUCTS_W  = API_BASE + '/api/products';


/* ============================================================
   DEFAULT DEMO TEXT
   Used when the lab textarea is left empty.
============================================================ */
const DEFAULT_HINDI =
  'मेरे पास पांच नीली सूती साड़ियाँ हैं हाथ की कढ़ाई वाली, ' +
  'प्रत्येक पंद्रह सौ रुपये में बेच रही हूँ';


/* ============================================================
   CATEGORY → VISUAL STYLE MAP
   Maps lowercase category keywords to an emoji and accent colour
   used to generate the product card image area gradient.
============================================================ */
const CATEGORY_STYLES = {
  'clothing':    { emoji: '👗', color: '#7c3aed' },
  'textile':     { emoji: '🧵', color: '#4338ca' },
  'home decor':  { emoji: '🏺', color: '#c2410c' },
  'accessories': { emoji: '👜', color: '#15803d' },
  'jewelry':     { emoji: '💍', color: '#b45309' },
  'art':         { emoji: '🎨', color: '#be185d' },
  'pottery':     { emoji: '🫙', color: '#92400e' },
  'food':        { emoji: '🥘', color: '#d97706' }
};


/* ============================================================
   SSE FIELD CONFIG
   Maps the field keys sent by the server to the matching
   form input element IDs and the English card label text.
============================================================ */
const FIELD_CONFIG = {
  title:    { inputId: 'f-title', label: '📌 Title:' },
  category: { inputId: 'f-cat',   label: '🏷️ Category:' },
  material: { inputId: 'f-mat',   label: '🧶 Material:' },
  price:    { inputId: 'f-price', label: '💰 Price (₹):' }
};


/* ============================================================
   APPLICATION STATE
============================================================ */
let isRecording     = false;   // true while recording simulation is active
let pendingTimeouts = [];      // collects all setTimeout IDs for bulk cancellation
let fieldSpanRefs   = {};      // { fieldKey: <span element in #eng-out> }
let activeReader    = null;    // the current fetch ReadableStreamDefaultReader


/* ============================================================
   DOM REFERENCE CACHE
   Resolved once in boot(); never re-queried after that.
============================================================ */
let D = {};

function resolveDOM() {
  D.micBtn         = document.getElementById('mic-btn');
  D.ring1          = document.getElementById('ring1');
  D.ring2          = document.getElementById('ring2');
  D.ring3          = document.getElementById('ring3');
  D.statusAlert    = document.getElementById('status-alert');
  D.labTA          = document.getElementById('lab-ta');
  D.hindiOut       = document.getElementById('hindi-out');
  D.engOut         = document.getElementById('eng-out');
  D.fTitle         = document.getElementById('f-title');
  D.fCat           = document.getElementById('f-cat');
  D.fMat           = document.getElementById('f-mat');
  D.fQty           = document.getElementById('f-qty');
  D.fPrice         = document.getElementById('f-price');
  D.fArt           = document.getElementById('f-art');
  D.formErr        = document.getElementById('form-err');
  D.saveBtn        = document.getElementById('save-btn');
  D.itemCount      = document.getElementById('item-count');
  D.catalogGrid    = document.getElementById('catalog-grid');
  D.newBanner      = document.getElementById('new-banner');
  D.catalogLoading = document.getElementById('catalog-loading');
  D.callModal      = document.getElementById('call-modal');
  D.modalProduct   = document.getElementById('modal-product');
  D.modalArtisan   = document.getElementById('modal-artisan');
  D.modalPhone     = document.getElementById('modal-phone');
  D.modalTelLink   = document.getElementById('modal-tel-link');
  D.modalCloseBtn  = document.getElementById('modal-close-btn');
  D.apiStatusDot   = document.getElementById('api-status-dot');
  D.apiStatusText  = document.getElementById('api-status-text');
}


/* ============================================================
   BOOT — DOMContentLoaded
============================================================ */
document.addEventListener('DOMContentLoaded', function () {
  resolveDOM();

  D.micBtn.addEventListener('click', handleMicClick);
  D.saveBtn.addEventListener('click', handleSaveToCatalog);
  D.modalCloseBtn.addEventListener('click', closeCallModal);

  D.callModal.addEventListener('click', function (evt) {
    if (evt.target === D.callModal) {
      closeCallModal();
    }
  });

  checkAPIHealth();
  loadProductsFromDB();
});


/* ============================================================
   API HEALTH CHECK
   Pings GET /health and updates the status dot in the header.
============================================================ */
function checkAPIHealth() {
  var controller = new AbortController();
  var timeoutId  = setTimeout(function () { controller.abort(); }, 5000);

  fetch(EP_HEALTH, { signal: controller.signal })
    .then(function (res) {
      clearTimeout(timeoutId);
      if (res.ok) {
        setAPIOnline(true);
      } else {
        setAPIOnline(false);
      }
    })
    .catch(function () {
      clearTimeout(timeoutId);
      setAPIOnline(false);
    });
}

function setAPIOnline(online) {
  if (online) {
    D.apiStatusDot.classList.remove('offline');
    D.apiStatusText.textContent = 'API Connected';
  } else {
    D.apiStatusDot.classList.add('offline');
    D.apiStatusText.textContent = 'API Offline — start server';
  }
}


/* ============================================================
   LOAD PRODUCTS FROM DATABASE
   GET /api/products → renderCatalog()
============================================================ */
function loadProductsFromDB() {
  D.catalogLoading.classList.remove('hidden');
  D.catalogGrid.innerHTML = '';

  fetch(EP_PRODUCTS_R)
    .then(function (res) {
      if (!res.ok) {
        throw new Error('HTTP ' + res.status);
      }
      return res.json();
    })
    .then(function (body) {
      var products = body.products || [];
      renderCatalog(products, false);
    })
    .catch(function (err) {
      D.catalogGrid.innerHTML =
        '<p style="color:#94a3b8;font-size:12px;padding:16px 0;' +
        'grid-column:1/-1;text-align:center;">' +
        '⚠️ Could not reach the backend database. ' +
        'Please start the FastAPI server with: ' +
        '<code style="background:#e2e8f0;padding:2px 6px;border-radius:4px;">' +
        'uvicorn main:app --reload</code> — then refresh this page. ' +
        '(Error: ' + err.message + ')</p>';
      D.itemCount.textContent = '0';
    })
    .finally(function () {
      D.catalogLoading.classList.add('hidden');
    });
}


/* ============================================================
   MIC BUTTON CLICK HANDLER
   First click → startRecording()
   Second click → stopAndProcess()
============================================================ */
function handleMicClick() {
  if (isRecording) {
    stopAndProcess();
  } else {
    startRecording();
  }
}


/* ============================================================
   START RECORDING
   Activates the @keyframes ripple rings, swaps the mic icon
   to a stop square, and updates the status alert.
============================================================ */
function startRecording() {
  isRecording = true;

  D.ring1.classList.add('active');
  D.ring2.classList.add('active');
  D.ring3.classList.add('active');

  D.micBtn.classList.add('rec');
  D.micBtn.innerHTML =
    '<svg width="28" height="28" viewBox="0 0 24 24" fill="white" aria-hidden="true">' +
    '<rect x="6" y="6" width="12" height="12" rx="2.5"/>' +
    '</svg>';

  setStatus('rec', '🔴 Simulating voice capture...');

  D.hindiOut.innerHTML =
    '<span style="color:rgba(245,158,11,0.5);font-family:Poppins,sans-serif;' +
    'font-size:11.5px;font-style:italic;">● Recording in progress...</span>';
  D.engOut.innerHTML = '<span class="ph">AI translation pending...</span>';
}


/* ============================================================
   STOP RECORDING AND TRIGGER AI PROCESSING
   Deactivates rings, restores the mic icon, reads the textarea,
   clears the form, then calls the FastAPI SSE endpoint.
============================================================ */
function stopAndProcess() {
  isRecording = false;
  cancelAllPending();

  D.ring1.classList.remove('active');
  D.ring2.classList.remove('active');
  D.ring3.classList.remove('active');

  D.micBtn.classList.remove('rec');
  D.micBtn.innerHTML =
    '<svg width="34" height="34" viewBox="0 0 24 24" fill="white" aria-hidden="true">' +
    '<path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/>' +
    '<path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V20h2v-2.08c3.39-.49 6-3.39 6-6.92h-2z"/>' +
    '</svg>';

  var rawText   = D.labTA.value.trim();
  var textToSend = rawText.length > 0 ? rawText : DEFAULT_HINDI;

  setStatus('think', '🧠 AI Brain is translating...');
  clearFormFields();
  fieldSpanRefs = {};
  D.hindiOut.innerHTML = '';
  D.engOut.innerHTML   = '';

  processAudioViaAPI(textToSend);
}


/* ============================================================
   PROCESS AUDIO VIA FASTAPI — FETCH + SSE STREAM
   ─────────────────────────────────────────────────────────
   Sends a POST request to /api/process-audio with the regional
   text payload as JSON. Reads the response body as a
   ReadableStream and parses incoming chunks as SSE events
   (separated by double newline delimiters). Each complete
   event is dispatched to dispatchSSEEvent() for UI updates.
============================================================ */
function processAudioViaAPI(text) {
  D.saveBtn.disabled = true;

  fetch(EP_AUDIO, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: text })
  })
    .then(function (response) {
      if (!response.ok) {
        return response.text().then(function (body) {
          throw new Error('Server ' + response.status + ': ' + body);
        });
      }

      var reader  = response.body.getReader();
      var decoder = new TextDecoder('utf-8');
      activeReader = reader;
      var sseBuffer = '';

      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) {
            activeReader = null;
            D.saveBtn.disabled = false;
            return;
          }

          sseBuffer += decoder.decode(chunk.value, { stream: true });

          var rawParts = sseBuffer.split('\n\n');
          sseBuffer = rawParts.pop();

          for (var i = 0; i < rawParts.length; i++) {
            var part = rawParts[i].trim();
            if (!part) { continue; }

            var dataLines = part
              .split('\n')
              .filter(function (line) { return line.indexOf('data: ') === 0; })
              .map(function (line) { return line.slice(6); });

            if (dataLines.length === 0) { continue; }

            var dataStr = dataLines.join('');

            if (dataStr === '[DONE]') {
              activeReader = null;
              D.saveBtn.disabled = false;
              return;
            }

            try {
              var event = JSON.parse(dataStr);
              dispatchSSEEvent(event);
            } catch (parseErr) {
              /* silently skip malformed frames */
            }
          }

          return pump();
        });
      }

      return pump();
    })
    .catch(function (fetchErr) {
      setStatus('err',
        '⚠️ Connection failed. Is FastAPI running on :8000? — ' + fetchErr.message
      );
      D.hindiOut.innerHTML =
        '<span class="ph" style="color:rgba(239,68,68,0.55);">' +
        'Network error: ' + escapeHTML(fetchErr.message) + '</span>';
      D.saveBtn.disabled = false;
      activeReader = null;
    });
}


/* ============================================================
   SSE EVENT DISPATCHER
   Routes each parsed event object to the matching handler.
============================================================ */
function dispatchSSEEvent(event) {
  switch (event.type) {
    case 'status':
      setStatus('think', event.message || '🧠 AI is processing...');
      break;

    case 'native_char':
      handleNativeChar(event.char);
      break;

    case 'field_token':
      handleFieldToken(event.field, event.token);
      break;

    case 'complete':
      handleStreamComplete(event.data);
      break;

    case 'error':
      handleStreamError(event.message);
      break;

    default:
      break;
  }
}


/* ============================================================
   SSE HANDLER — native_char
   Appends one character to the Hindi (#hindi-out) display.
============================================================ */
function handleNativeChar(char) {
  if (!char) { return; }
  var ph = D.hindiOut.querySelector('.ph');
  if (ph) { ph.remove(); }
  D.hindiOut.textContent += char;
}


/* ============================================================
   SSE HANDLER — field_token
   Appends one word token to both:
   (a) the structured English translation card (#eng-out)
   (b) the matching form input field
============================================================ */
function handleFieldToken(fieldKey, token) {
  if (!token) { return; }

  var config = FIELD_CONFIG[fieldKey];
  if (!config) { return; }

  if (!fieldSpanRefs[fieldKey]) {
    var row  = document.createElement('div');
    row.style.cssText =
      'margin-bottom:5px;font-size:11px;line-height:1.65;';

    var lbl  = document.createElement('span');
    lbl.style.cssText =
      'color:rgba(245,158,11,0.82);font-weight:700;font-size:9.5px;margin-right:4px;';
    lbl.textContent = config.label;

    var val  = document.createElement('span');
    val.style.color = '#dde8f4';

    row.appendChild(lbl);
    row.appendChild(val);
    D.engOut.appendChild(row);

    fieldSpanRefs[fieldKey] = val;
  }

  fieldSpanRefs[fieldKey].textContent += token;

  var inputEl = document.getElementById(config.inputId);
  if (inputEl) {
    inputEl.value += token;
  }
}


/* ============================================================
   SSE HANDLER — complete
   Called when the server has sent all field tokens and the
   full structured data payload. Back-fills any form fields
   that the streaming may not have fully populated.
============================================================ */
function handleStreamComplete(data) {
  if (!data) {
    setStatus('ok', '✨ Stream complete. Review the fields and save.');
    return;
  }

  var title    = data.product_name        || '';
  var category = data.category            || '';
  var material = data.english_description || '';
  var price    = data.price != null ? String(Math.round(data.price)) : '';

  if (D.fTitle.value.trim() === '')  { D.fTitle.value = title;    }
  if (D.fCat.value.trim()   === '')  { D.fCat.value   = category; }
  if (D.fMat.value.trim()   === '')  { D.fMat.value   = material; }
  if (D.fPrice.value.trim() === '')  { D.fPrice.value = price;    }

  setStatus('ok', '✨ Verified! Edit the fields if needed, then save to catalog.');
}


/* ============================================================
   SSE HANDLER — error
============================================================ */
function handleStreamError(message) {
  setStatus('err', '⚠️ ' + (message || 'AI processing failed. Please try again.'));
}


/* ============================================================
   RENDER CATALOG
   Clears the grid and rebuilds it from an array of product
   objects. Passes highlightFirst=true to animate the newest
   card when it has just been saved.
============================================================ */
function renderCatalog(products, highlightFirst) {
  D.catalogGrid.innerHTML  = '';
  D.itemCount.textContent  = String(products.length);

  if (products.length === 0) {
    D.catalogGrid.innerHTML =
      '<p style="color:#94a3b8;font-size:13px;padding:24px 0;' +
      'grid-column:1/-1;text-align:center;">' +
      '🛍️ The bazaar is empty. Add your first product using the Artisan Studio on the left.</p>';
    return;
  }

  for (var i = 0; i < products.length; i++) {
    var isNew = highlightFirst && i === 0;
    D.catalogGrid.appendChild(buildProductCard(products[i], isNew));
  }
}


/* ============================================================
   BUILD PRODUCT CARD DOM ELEMENT
   Constructs a fully wired .pcard element from a product data
   object. The call-btn event listener is attached here so that
   no inline JS appears in dynamically generated HTML.
============================================================ */
function buildProductCard(item, isNew) {
  var card = document.createElement('div');
  card.className = 'pcard' + (isNew ? ' card-new' : '');

  var catKey    = ((item.category || item.cat) || '').toLowerCase();
  var style     = { emoji: '🎁', color: '#0891b2' };

  for (var key in CATEGORY_STYLES) {
    if (CATEGORY_STYLES.hasOwnProperty(key) && catKey.indexOf(key) !== -1) {
      style = CATEGORY_STYLES[key];
      break;
    }
  }

  var displayTitle   = item.product_name        || item.title   || 'Artisan Product';
  var displayCat     = item.category            || item.cat     || 'Artisan';
  var displayMat     = item.english_description || item.mat     || '';
  var displayArt     = item.artisan             || item.art     || 'Local Artisan';
  var displayLoc     = item.location            || item.loc     || 'India';
  var displayPhone   = item.phone                               || '+91 XXXXX XXXXX';
  var rawPrice       = Number(item.price || 0);
  var displayPrice   = rawPrice.toLocaleString('en-IN');

  card.innerHTML =
    '<div class="card-img" style="background:linear-gradient(135deg,' +
      style.color + '18,' + style.color + '38);">' +
      '<span style="font-size:38px;">' + style.emoji + '</span>' +
      '<span class="cat-badge">' + escapeHTML(displayCat) + '</span>' +
    '</div>' +
    '<div class="card-body">' +
      '<div class="ctitle">'    + escapeHTML(displayTitle) + '</div>' +
      '<div class="cmaterial">' + escapeHTML(displayMat)   + '</div>' +
      '<div class="cmeta">' +
        '<span>👩&#x200D;🎨 ' + escapeHTML(displayArt) + '</span>' +
        '<span style="color:#d1d5db;"> · </span>' +
        '<span>📍 ' + escapeHTML(displayLoc) + '</span>' +
      '</div>' +
      '<div class="price-row">' +
        '<span class="price-pill">₹' + displayPrice + '</span>' +
        '<span class="per-unit">per piece</span>' +
      '</div>' +
      '<button class="call-btn" type="button">📞 Call &amp; Order Instantly</button>' +
    '</div>';

  var callBtn = card.querySelector('.call-btn');
  callBtn.addEventListener('click', (function (title, artisan, phone) {
    return function () {
      openCallModal(title, artisan, phone);
    };
  }(displayTitle, displayArt, displayPhone)));

  return card;
}


/* ============================================================
   SAVE TO CATALOG
   Validates the form, POSTs to POST /api/products, then
   prepends the new product card to the top of the grid
   without reloading the page.
============================================================ */
function handleSaveToCatalog() {
  var title    = D.fTitle.value.trim();
  var category = D.fCat.value.trim();
  var material = D.fMat.value.trim();
  var qty      = D.fQty.value.trim();
  var price    = D.fPrice.value.trim();
  var artisan  = D.fArt.value.trim();

  var errors = [];
  if (!title)                                 { errors.push('Product Title is required.'); }
  if (!category)                              { errors.push('Category is required.'); }
  if (!material)                              { errors.push('Material / Description is required.'); }
  if (!price || isNaN(+price) || +price < 1) { errors.push('A valid Price (₹) is required.'); }

  if (errors.length > 0) {
    D.formErr.style.display = 'block';
    D.formErr.textContent   = '⚠️ ' + errors.join('  ');
    return;
  }

  D.formErr.style.display  = 'none';
  D.saveBtn.disabled        = true;
  D.saveBtn.textContent     = '⏳ Saving to database...';

  var payload = {
    product_name:        title,
    english_description: material,
    category:            category,
    price:               parseFloat(price),
    artisan:             artisan || 'Local Artisan',
    location:            'India',
    quantity:            parseInt(qty, 10) || 1
  };

  fetch(EP_PRODUCTS_W, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(payload)
  })
    .then(function (res) {
      if (!res.ok) {
        return res.text().then(function (body) {
          throw new Error('HTTP ' + res.status + ': ' + body);
        });
      }
      return res.json();
    })
    .then(function (saved) {
      var newItem = Object.assign({}, payload, {
        id:    saved.id,
        phone: '+91 XXXXX XXXXX'
      });

      var newCard = buildProductCard(newItem, true);
      D.catalogGrid.insertBefore(newCard, D.catalogGrid.firstChild);

      var currentCount = parseInt(D.itemCount.textContent, 10) || 0;
      D.itemCount.textContent = String(currentCount + 1);

      D.newBanner.classList.add('visible');
      var bannerTimeout = setTimeout(function () {
        D.newBanner.classList.remove('visible');
      }, 5500);
      pendingTimeouts.push(bannerTimeout);

      cancelAllPending();
      clearFormFields();
      fieldSpanRefs = {};
      D.labTA.value = '';

      D.hindiOut.innerHTML =
        '<span class="ph" style="font-family:Poppins,sans-serif;">' +
        'Awaiting next voice input...</span>';
      D.engOut.innerHTML =
        '<span class="ph">Ready for the next listing session...</span>';

      setStatus('idle', '🎙️ Tap the mic to start voice simulation');

      document.getElementById('panel-right').scrollTo({ top: 0, behavior: 'smooth' });

      showToast('🎉 Product listed! Now live on Artisan Bazaar ↗');
    })
    .catch(function (saveErr) {
      D.formErr.style.display = 'block';
      D.formErr.textContent   = '⚠️ Save failed: ' + saveErr.message;
    })
    .finally(function () {
      D.saveBtn.disabled    = false;
      D.saveBtn.textContent = '✅ Confirm & Save to Catalog';
    });
}


/* ============================================================
   CALL ORDER MODAL — OPEN
   Populates the modal with artisan details and sets the
   tel: href on the action link, then makes the overlay visible.
============================================================ */
function openCallModal(title, artisan, phone) {
  D.modalProduct.textContent = title;
  D.modalArtisan.textContent = artisan;
  D.modalPhone.textContent   = phone;

  var telNumber = phone.replace(/\s+/g, '');
  D.modalTelLink.href = 'tel:' + telNumber;

  D.callModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}


/* ============================================================
   CALL ORDER MODAL — CLOSE
============================================================ */
function closeCallModal() {
  D.callModal.classList.add('hidden');
  document.body.style.overflow = '';
}


/* ============================================================
   SET STATUS ALERT
   Replaces the className on #status-alert; the CSS rules for
   .idle / .rec / .think / .ok / .err apply the correct colours.
============================================================ */
function setStatus(type, message) {
  D.statusAlert.className   = type;
  D.statusAlert.textContent = message;
}


/* ============================================================
   CLEAR FORM FIELDS
============================================================ */
function clearFormFields() {
  D.fTitle.value = '';
  D.fCat.value   = '';
  D.fMat.value   = '';
  D.fQty.value   = '';
  D.fPrice.value = '';
  D.fArt.value   = '';
  D.formErr.style.display = 'none';
}


/* ============================================================
   CANCEL ALL PENDING TIMEOUTS AND ACTIVE READER
============================================================ */
function cancelAllPending() {
  for (var i = 0; i < pendingTimeouts.length; i++) {
    clearTimeout(pendingTimeouts[i]);
  }
  pendingTimeouts = [];

  if (activeReader) {
    activeReader.cancel().catch(function () {});
    activeReader = null;
  }
}


/* ============================================================
   SHOW TOAST NOTIFICATION
============================================================ */
function showToast(message) {
  var existing = document.getElementById('toast');
  if (existing) { existing.remove(); }

  var toast = document.createElement('div');
  toast.id          = 'toast';
  toast.textContent = message;
  document.body.appendChild(toast);

  var fadeTimeout = setTimeout(function () {
    toast.style.transition = 'opacity 0.40s ease';
    toast.style.opacity    = '0';
    var removeTimeout = setTimeout(function () {
      if (toast.parentNode) { toast.remove(); }
    }, 420);
    pendingTimeouts.push(removeTimeout);
  }, 3500);

  pendingTimeouts.push(fadeTimeout);
}


/* ============================================================
   HTML ESCAPE UTILITY
   Prevents XSS when injecting user or API data into innerHTML.
============================================================ */
function escapeHTML(str) {
  return String(str || '')
    .replace(/&/g,  '&amp;')
    .replace(/</g,  '&lt;')
    .replace(/>/g,  '&gt;')
    .replace(/"/g,  '&quot;')
    .replace(/'/g,  '&#39;');
}

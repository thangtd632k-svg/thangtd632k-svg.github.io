'use strict';
/*
 * Dịch Tài Liệu – dịch tài liệu kỹ thuật từ ảnh chụp bằng Gemini API.
 * Chạy hoàn toàn trên thiết bị: ảnh, bản dịch và API key lưu trong trình duyệt/app,
 * chỉ gửi ảnh tới Google Gemini khi dịch.
 */

const APP_VERSION = '1.2.0';
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/* =========================================================================
 * Tiện ích chung
 * ========================================================================= */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const fmtNum = n => (n >= 1e6 ? (n / 1e6).toFixed(2) + ' tr' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n || 0));
const fmtDate = t => new Date(t).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const safeName = s => String(s || 'tai-lieu').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || 'tai-lieu';

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function showBusy(text) { $('#busyText').textContent = text || 'Đang xử lý...'; $('#busy').hidden = false; }
function hideBusy() { $('#busy').hidden = true; }

/* =========================================================================
 * Cài đặt
 * ========================================================================= */
const DEFAULT_GLOSSARY = `Vibrator / Vibratory hammer = Búa rung
Power pack / Power unit = Bộ nguồn (trạm nguồn thủy lực)
Exciter / Vibrator gearbox = Hộp rung
Eccentric / Eccentric weight = Quả lệch tâm
Static moment / Eccentric moment = Mômen lệch tâm
Centrifugal force = Lực ly tâm
Frequency = Tần số
Amplitude = Biên độ
Clamp / Clamping device = Kẹp hàm
Clamping cylinder = Xi lanh kẹp
Suspension / Damper = Bộ treo giảm chấn
Rubber buffer = Cao su giảm chấn
Hydraulic motor = Mô tơ thủy lực
Hydraulic pump = Bơm thủy lực
Pressure relief valve / Relief valve = Van an toàn (van giới hạn áp suất)
Check valve / Non-return valve = Van một chiều
Directional control valve = Van phân phối (van đảo chiều)
Proportional valve = Van tỉ lệ
Throttle valve = Van tiết lưu
Pressure line = Đường áp (đường cao áp)
Return line = Đường hồi
Leakage line / Drain line = Đường dầu rò
Hose = Ống mềm thủy lực
Quick coupling = Khớp nối nhanh
Filter = Lọc
Hydraulic oil = Dầu thủy lực
Oil tank / Reservoir = Thùng dầu
Oil cooler = Bộ làm mát dầu
Remote control = Tay điều khiển từ xa
Control panel = Bảng điều khiển
Potentiometer = Biến trở (chiết áp)
Pile = Cọc
Sheet pile = Cọc ván thép (cừ Larsen)
Pile driving = Đóng cọc
Pile extraction = Nhổ cọc
Maintenance = Bảo dưỡng
Service manual = Sách hướng dẫn bảo dưỡng
Spare parts list = Danh mục phụ tùng
Tightening torque = Mômen siết
Operating hours = Giờ vận hành
Danger = Nguy hiểm
Warning = Cảnh báo
Caution = Chú ý
Note = Ghi chú`;

const DEFAULTS = {
  apiKey: '',
  model: 'gemini-flash-latest',
  qaModel: '',
  targetLang: 'Tiếng Việt',
  domain: 'Máy thi công cọc, búa rung thủy lực, bộ nguồn diesel-thủy lực, hệ thống điện điều khiển',
  glossary: DEFAULT_GLOSSARY,
  maxSide: 2000,
  concurrency: 3,
  // ---- xử lý ảnh trên máy (0 token) ----
  autoCrop: true,     // tự nhận khung trang + nắn phẳng trang chụp nghiêng
  enhance: true,      // khử bóng, làm rõ chữ
  // ---- nội dung ----
  skipBoilerplate: true, // bỏ đầu trang/chân trang lặp lại (tên hãng, địa chỉ, điện thoại, "Subject to technical modifications"...)
  // ---- tối ưu token ----
  eco: true,          // chỉ trả bản dịch, không chép lại bản gốc (giảm ~50% token đầu ra)
  lowThinking: true,  // giảm/tắt "suy luận" của model (token suy luận tính như token đầu ra)
  mediaRes: '',       // '' = mặc định của model; MEDIA_RESOLUTION_MEDIUM = ít token ảnh hơn
};
const SETTINGS_KEY = 'dtl.settings';
let S = loadSettings();
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S)); }

/* =========================================================================
 * IndexedDB: docs (bộ tài liệu) + pages (trang)
 * ========================================================================= */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('dich-tai-lieu', 2);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
        const ps = d.objectStoreNames.contains('pages') ? r.transaction.objectStore('pages') : d.createObjectStore('pages', { keyPath: 'id' });
        if (!ps.indexNames.contains('docId')) ps.createIndex('docId', 'docId');
        // Chỉ mục theo trạng thái: tìm trang chờ dịch nhanh, không phải đọc cả kho
        if (!ps.indexNames.contains('status')) ps.createIndex('status', 'status');
      };
      r.onsuccess = () => { DB.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  req(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = DB.db.transaction(store, mode);
      let out;
      const r = fn(t.objectStore(store));
      if (r) r.onsuccess = () => (out = r.result);
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('Lỗi lưu dữ liệu (bộ nhớ đầy?)'));
    });
  },
  get: (s, id) => DB.req(s, 'readonly', st => st.get(id)),
  put: (s, v) => DB.req(s, 'readwrite', st => st.put(v)),
  del: (s, id) => DB.req(s, 'readwrite', st => st.delete(id)),
  all: s => DB.req(s, 'readonly', st => st.getAll()),
  byStatus: s => DB.req('pages', 'readonly', st => st.index('status').getAll(s)),
  countStatus: s => DB.req('pages', 'readonly', st => st.index('status').count(s)),
  async pagesOf(docId) {
    const a = await DB.req('pages', 'readonly', st => st.index('docId').getAll(docId));
    return (a || []).sort((x, y) => x.order - y.order);
  },
};

async function touchDoc(docId, patch = {}) {
  const d = await DB.get('docs', docId);
  if (!d) return;
  Object.assign(d, patch, { updatedAt: Date.now() });
  await DB.put('docs', d);
}

/* =========================================================================
 * Xử lý ảnh
 * ========================================================================= */
/* Xử lý ảnh nặng (nhận khung, nắn trang, khử bóng) chạy trong Web Worker – xem imgproc.js.
 * Nhiều worker chạy song song; trình duyệt không hỗ trợ thì tự chạy trên luồng chính. */
const ORIG_MAX = 2600; // bản gốc giữ lại để cắt/nắn lại về sau
const imgOpts = () => ({ origMax: ORIG_MAX, maxSide: Number(S.maxSide) || 2000, autoCrop: S.autoCrop !== false, enhance: S.enhance !== false });
const ImgProc = {
  workers: [], rr: 0, seq: 0, waits: new Map(),
  init() {
    if (!window.Worker || typeof OffscreenCanvas === 'undefined' || location.protocol === 'file:') return;
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
    for (let i = 0; i < n; i++) {
      try {
        const w = new Worker('imgworker.js');
        w.onmessage = e => {
          const p = this.waits.get(e.data.id);
          if (!p) return;
          this.waits.delete(e.data.id);
          if (e.data.ok) p.res(e.data.r); else p.rej(new Error(e.data.err));
        };
        w.onerror = () => this.disable();
        this.workers.push(w);
      } catch { /* bỏ qua */ }
    }
  },
  disable() {
    this.workers.forEach(w => w.terminate());
    this.workers = [];
    for (const [, p] of this.waits) p.rej(Object.assign(new Error('worker'), { retryLocal: true }));
    this.waits.clear();
  },
  async run(op, ...args) {
    if (this.workers.length) {
      try {
        return await new Promise((res, rej) => {
          const id = ++this.seq;
          this.waits.set(id, { res, rej, op });
          this.workers[this.rr++ % this.workers.length].postMessage({ id, op, args });
        });
      } catch (e) {
        if (!e.retryLocal && !/OffscreenCanvas|getContext|convertToBlob/i.test(e.message)) throw e;
        this.disable();
      }
    }
    return IMG[op](...args); // dự phòng: luồng chính
  },
};
async function processedPage(r) {
  // thumb trả về dạng Blob -> đổi sang dataURL để hiển thị nhanh trong lưới
  return { ...r, thumb: await blobToDataURL(r.thumb) };
}
const blobToDataURL = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
const blobToBase64 = async b => (await blobToDataURL(b)).split(',')[1];
async function hashBlob(b) {
  const d = await crypto.subtle.digest('SHA-256', await b.arrayBuffer());
  return [...new Uint8Array(d)].map(x => x.toString(16).padStart(2, '0')).join('');
}

/* =========================================================================
 * Gemini API
 * ========================================================================= */
function cleanModel(m) { return String(m || '').trim().replace(/^models\//, ''); }

async function apiError(res) {
  const txt = await res.text().catch(() => '');
  let msg = txt;
  try { msg = JSON.parse(txt).error.message || txt; } catch { /* giữ nguyên */ }
  const e = new Error(`Gemini báo lỗi ${res.status}: ${String(msg).slice(0, 400)}`);
  e.status = res.status;
  const rd = txt.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/); // Google cho biết cần chờ bao lâu
  if (rd) e.retryMs = Math.ceil(parseFloat(rd[1]) * 1000) + 500;
  if (res.status === 401 || res.status === 403 || (res.status === 400 && /api.?key/i.test(msg))) {
    e.fatal = true; e.message = 'API key không hợp lệ hoặc chưa được cấp quyền. Kiểm tra lại trong Cài đặt.\n' + e.message;
  } else if (res.status === 404) {
    e.fatal = true; e.message = 'Model không tồn tại hoặc không dùng được với key này. Chọn model khác trong Cài đặt.\n' + e.message;
  }
  return e;
}

async function gemini(model, body, apiKey = S.apiKey) {
  if (!apiKey) { const e = new Error('Chưa nhập API key Gemini (vào Cài đặt).'); e.fatal = true; throw e; }
  const url = `${API_BASE}/models/${cleanModel(model)}:generateContent`;
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
      });
    } catch {
      if (attempt < 3) { await sleep(3000 * 2 ** attempt); continue; }
      throw new Error('Không kết nối được tới Gemini. Kiểm tra mạng rồi bấm Dịch lại.');
    }
    if (res.ok) return res.json();
    const err = await apiError(res);
    // 429 = vượt hạn mức tạm thời, 5xx = máy chủ bận: chờ rồi thử lại
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      if (res.status === 429) Queue.onRateLimit();
      await sleep(err.retryMs || (res.status === 429 ? 10000 : 3000) * (attempt + 1));
      continue;
    }
    throw err;
  }
}

function extractText(j) {
  if (j.promptFeedback && j.promptFeedback.blockReason) throw new Error('Gemini từ chối xử lý: ' + j.promptFeedback.blockReason);
  const cand = (j.candidates || [])[0];
  if (!cand) throw new Error('Gemini không trả kết quả.');
  const text = ((cand.content && cand.content.parts) || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
  if (!text.trim()) throw new Error(`Gemini không trả nội dung (lý do: ${cand.finishReason || 'không rõ'}).`);
  return { text, finish: cand.finishReason };
}
function usageOf(j) {
  const u = j.usageMetadata || {};
  return {
    in: u.promptTokenCount || 0,
    out: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
    think: u.thoughtsTokenCount || 0,
    cached: u.cachedContentTokenCount || 0, // phần đầu vào Gemini dùng lại từ cache (tính giá thấp hơn)
  };
}
function addUsage(target, u) {
  const t = target || {};
  return { in: (t.in || 0) + u.in, out: (t.out || 0) + u.out, think: (t.think || 0) + (u.think || 0), cached: (t.cached || 0) + (u.cached || 0) };
}

/* ---- Tiết kiệm token suy luận (thinking) ----
 * Mỗi đời model dùng tham số khác nhau (thinkingLevel ở Gemini 3, thinkingBudget ở 2.5),
 * gửi sai tham số sẽ bị lỗi 400. Tool thử lần lượt từ mức tiết kiệm nhất, nhớ lại mức
 * dùng được cho từng model để những lần sau không phải thử lại. */
const THINK_KEY = 'dtl.thinkCfg';
function thinkingChain(model) {
  if (!S.lowThinking) return [null];
  return /flash/i.test(cleanModel(model))
    ? [{ thinkingLevel: 'minimal' }, { thinkingBudget: 0 }, { thinkingLevel: 'low' }, { thinkingBudget: 512 }, null]
    : [{ thinkingLevel: 'low' }, { thinkingBudget: 128 }, null];
}
async function geminiLean(model, body) {
  const key = cleanModel(model) + (S.lowThinking ? '' : ':default');
  const chain = thinkingChain(model);
  let memo = {};
  try { memo = JSON.parse(localStorage.getItem(THINK_KEY) || '{}'); } catch { /* bỏ qua */ }
  for (let i = Math.min(memo[key] || 0, chain.length - 1); i < chain.length; i++) {
    const gc = { ...(body.generationConfig || {}) };
    if (chain[i]) gc.thinkingConfig = chain[i];
    if (S.mediaRes) gc.mediaResolution = S.mediaRes;
    try {
      const j = await gemini(model, { ...body, generationConfig: gc });
      if (memo[key] !== i) { memo[key] = i; localStorage.setItem(THINK_KEY, JSON.stringify(memo)); }
      return j;
    } catch (e) {
      if (e.status === 400 && /think|budget|level/i.test(e.message) && i < chain.length - 1) continue;
      if (e.status === 400 && S.mediaRes && /media/i.test(e.message)) {
        e.message = 'Model này không hỗ trợ tuỳ chọn "Độ phân giải ảnh cho AI". Chọn "Mặc định" trong Cài đặt.\n' + e.message;
      }
      throw e;
    }
  }
  throw new Error('Không gọi được model.');
}

async function listModels(apiKey) {
  const res = await fetch(`${API_BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': apiKey } });
  if (!res.ok) throw await apiError(res);
  const j = await res.json();
  return (j.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .filter(m => /gemini/i.test(m.name) && !/(embedding|tts|image|live|audio|robotics|computer-use)/i.test(m.name))
    .map(m => ({ id: cleanModel(m.name), label: m.displayName || cleanModel(m.name) }));
}

const BLOCK_TYPES = ['heading', 'paragraph', 'list', 'table', 'warning', 'figure', 'formula', 'caption', 'note'];
const TABLE_T = { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } } };
// box của hình: [ymin, xmin, ymax, xmax] thang 0–1000 (định dạng toạ độ gốc của Gemini) – chỉ vài token mỗi hình
const BOX_T = { type: 'ARRAY', items: { type: 'INTEGER' } };
// eco = true: không yêu cầu chép lại bản gốc -> đầu ra ngắn khoảng một nửa
function pageSchema(eco) {
  const T = { type: 'STRING', format: 'enum', enum: BLOCK_TYPES };
  const props = eco
    ? { type: T, box: BOX_T, latex: { type: 'STRING' }, translated: { type: 'STRING' }, table_translated: TABLE_T }
    : { type: T, box: BOX_T, latex: { type: 'STRING' }, original: { type: 'STRING' }, translated: { type: 'STRING' }, table_original: TABLE_T, table_translated: TABLE_T };
  return {
    type: 'OBJECT',
    properties: {
      page_title: { type: 'STRING', description: 'Tiêu đề/mục chính của trang, đã dịch, ngắn (rỗng nếu không có)' },
      blocks: {
        type: 'ARRAY',
        items: { type: 'OBJECT', properties: props, required: eco ? ['type', 'translated'] : ['type', 'original', 'translated'], propertyOrdering: Object.keys(props) },
      },
      summary: { type: 'STRING', description: 'Tóm tắt nội dung trang, tối đa 25 từ, bằng ngôn ngữ đích' },
    },
    required: ['blocks', 'summary'],
    propertyOrdering: ['page_title', 'blocks', 'summary'],
  };
}

function glossaryLines() {
  return String(S.glossary || '').split('\n').map(l => l.trim()).filter(l => l && l.includes('=') && !l.startsWith('#'));
}

// Lời dặn hệ thống chỉ phụ thuộc cài đặt (không đổi giữa các trang) -> Gemini tự dùng lại
// cache cho phần này (implicit caching), token đầu vào lặp lại được tính giá thấp hơn.
function buildSystemPrompt(eco = S.eco) {
  const g = glossaryLines();
  const tableRule = eco
    ? 'table: bảng; điền table_translated (mảng hàng, mỗi hàng mảng ô, ô trống ""); translated ghi tiêu đề bảng hoặc "".'
    : 'table: bảng; điền table_original và table_translated (mảng hàng, mỗi hàng mảng ô, cùng số hàng/cột, ô trống ""); original/translated ghi tiêu đề bảng hoặc "".';
  const outRule = eco
    ? '3. Chỉ trả bản dịch trong "translated". KHÔNG chép lại văn bản gốc.'
    : '3. "original" chép nguyên văn chữ gốc; "translated" là bản dịch.';
  const skipRule = S.skipBoilerplate !== false
    ? `\n   BỎ QUA HOÀN TOÀN (không tạo khối, không tạo figure) phần đầu trang/chân trang lặp lại ở mọi trang: tên/logo hãng ở đầu trang, tab tên hãng ở mép trang, khối chân trang gồm "Technische Änderungen vorbehalten / Subject to technical modifications / Salvo modificaciones técnicas", tên công ty, địa chỉ, Phone/Fax/e-mail/Internet, "edit.: ...", logo nhà sản xuất, số trang. Số mục của trang (ví dụ "3.2.3") đưa vào đầu page_title.`
    : '';
  return `Bạn là biên dịch viên kỹ thuật. Lĩnh vực: ${S.domain || 'kỹ thuật'}.
Nhiệm vụ: đọc ảnh chụp MỘT trang tài liệu (thường tiếng Anh/Đức), dịch sang ${S.targetLang}.
QUY TẮC:
1. Đọc hết chữ của trang chính theo thứ tự đọc (trang chia cột: hết cột trái rồi sang cột phải). Bỏ qua chữ của vật khác lọt vào ảnh, và chữ mờ in hằn từ mặt sau tờ giấy.${skipRule}
2. Chia khối theo thứ tự: heading (tiêu đề); paragraph; list (mỗi mục một dòng, giữ ký hiệu/số thứ tự); ${tableRule} warning (Danger/Warning/Caution/Achtung/Vorsicht/Gefahr, lưu ý an toàn); figure; formula; caption (chú thích hình); note.
   formula = công thức toán đứng riêng một dòng: KHÔNG làm figure, KHÔNG có box; latex = công thức viết bằng LaTeX, chép đúng từng ký hiệu của bản gốc (giữ dấu * nếu gốc dùng *; phân số \\frac{}{}; mũ ^{}; chỉ số _{}; ngoặc bao phân số dùng \\left( \\right); đơn vị và chữ đứng dùng \\mathrm{}, ví dụ f\\,[\\mathrm{Hz}]); translated = "". Công thức/ký hiệu nằm trong câu: viết trong translated dạng \\( … \\), ví dụ \\(M_{stat}\\).
   figure = hình vẽ, ảnh chụp, sơ đồ, biểu đồ, bản vẽ (không phải bảng chữ, không phải công thức): đặt đúng vị trí trong thứ tự đọc; box = [ymin, xmin, ymax, xmax] thang 0–1000 theo ảnh, bao trọn hình kể cả số chú dẫn nằm trong hình, không gồm dòng chú thích bên dưới; translated = "". Nhãn chữ trong hình: gộp thành MỘT khối caption ngay sau hình (dạng "1 – van an toàn"). Chỉ khối figure mới có box.
${outRule}
4. GIỮ NGUYÊN, không quy đổi: mã máy, mã linh kiện, số bản vẽ, số liệu, đơn vị, ký hiệu, tên hãng.
5. Chỗ không đọc rõ ghi [?]. Không đoán, không thêm thông tin.
6. Bắt buộc dùng bảng thuật ngữ. Thuật ngữ chưa có: dùng từ chuyên ngành phổ biến ở Việt Nam, lần đầu trên trang ghi kèm gốc trong ngoặc, ví dụ "van tiết lưu (throttle valve)".
7. Văn phong kỹ thuật ngắn gọn; câu mệnh lệnh giữ dạng mệnh lệnh.
8. Trang không có chữ: blocks rỗng, mô tả ngắn trong summary.${g.length ? `\nTHUẬT NGỮ (gốc = dịch):\n${g.join('\n')}` : ''}`;
}

function normalizeResult(r) {
  const str = v => (v == null ? '' : String(v));
  const tbl = t => (Array.isArray(t) ? t.filter(Array.isArray).map(row => row.map(str)) : []);
  const blocks = [];
  for (const b of Array.isArray(r && r.blocks) ? r.blocks : []) {
    const nb = {
      type: BLOCK_TYPES.includes(b && b.type) ? b.type : 'paragraph',
      original: str(b && b.original),
      translated: str(b && b.translated),
      table_original: tbl(b && b.table_original),
      table_translated: tbl(b && b.table_translated),
    };
    if (nb.type === 'formula') {
      nb.latex = str(b && b.latex).trim() || nb.translated.trim() || nb.original.trim();
      nb.translated = nb.original = '';
      if (!nb.latex) continue;
    } else if (nb.type === 'figure') {
      const box = cleanBox(b && b.box);
      if (box) nb.box = box;
      else if (nb.translated || nb.original) nb.type = 'caption'; // không có toạ độ: giữ phần chữ
      else continue;
    }
    blocks.push(nb);
  }
  if (S.skipBoilerplate !== false) dropFooterBlocks(blocks);
  return { page_title: str(r && r.page_title), summary: str(r && r.summary), blocks };
}

// Lưới an toàn: nếu AI vẫn trả khối chân trang (liên hệ, "Subject to technical modifications"...) ở cuối trang thì bỏ.
// Chỉ xét 4 khối cuối và cần ≥2 dấu hiệu, để không xoá nhầm trang "Liên hệ" thật sự trong tài liệu.
const FOOTER_SIGNS = [
  /technical modifications|technische änderungen|modificaciones técnicas|thay đổi kỹ thuật|bảo lưu.*thay đổi/i,
  /(?:\b(?:phone|tel|telefon)|điện thoại)\s*[:.]/i, /\bfax\s*[:.]/i, /e-?mail\s*[:.]|@[\w-]+\.\w/i,
  /\binternet\s*[:.]|www\.|https?:\/\//i, /\bedit\.?\s*:|ấn bản\s*:|phiên bản\s*:\s*\d/i,
  /\+\d{2}\s*\(0\)/, /gmbh|herstellung und verkauf|ramm-? u\. ziehtechnik/i,
];
function dropFooterBlocks(blocks) {
  const score = b => {
    const t = [b.translated, b.original, ...(b.table_translated || []).flat(), ...(b.table_original || []).flat()].join(' ');
    return FOOTER_SIGNS.reduce((n, re) => n + (re.test(t) ? 1 : 0), 0);
  };
  for (let i = blocks.length - 1, seen = 0; i >= 0 && seen < 4; i--) {
    if (blocks[i].type === 'figure') continue;
    seen++;
    if (score(blocks[i]) >= 2) blocks.splice(i, 1);
  }
}

// Chuẩn hoá toạ độ hình [ymin, xmin, ymax, xmax] (0–1000); loại khung quá nhỏ hoặc sai
function cleanBox(b) {
  if (!Array.isArray(b) || b.length !== 4 || !b.every(v => Number.isFinite(Number(v)))) return null;
  let [y0, x0, y1, x1] = b.map(v => Math.max(0, Math.min(1000, Math.round(Number(v)))));
  if (y0 > y1) [y0, y1] = [y1, y0];
  if (x0 > x1) [x0, x1] = [x1, x0];
  if (y1 - y0 < 25 || x1 - x0 < 25) return null;
  return [y0, x0, y1, x1];
}

function parseJsonLoose(text) {
  let t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* thử cắt phần thừa */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('bad json');
}

async function translatePage(page, doc, pageNo, prev) {
  // Ngữ cảnh trang trước giữ thật ngắn (tóm tắt + đuôi câu cuối) để không tốn token
  let ctx = `Tài liệu: "${doc.name}", trang ${pageNo}.`;
  if (prev && prev.status === 'done' && prev.result) {
    const r = prev.result;
    if (r.summary) ctx += `\nTrang trước: ${r.summary.slice(0, 200)}`;
    const last = (r.blocks || []).filter(b => b.type !== 'table').slice(-1)[0];
    if (last && last.translated) ctx += `\nĐuôi trang trước (câu có thể nối sang trang này): "…${last.translated.slice(-160)}"`;
  }
  const body = {
    systemInstruction: { parts: [{ text: buildSystemPrompt(S.eco) }] },
    contents: [{
      role: 'user',
      parts: [
        { inlineData: { mimeType: 'image/jpeg', data: await blobToBase64(page.image) } },
        { text: ctx },
      ],
    }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: pageSchema(S.eco) },
  };
  const j = await geminiLean(S.model, body);
  const { text, finish } = extractText(j);
  let parsed;
  try { parsed = parseJsonLoose(text); }
  catch {
    throw new Error(finish === 'MAX_TOKENS'
      ? 'Trang quá dài, kết quả bị cắt. Thử chọn model khác hoặc chụp chia trang làm hai nửa.'
      : 'Kết quả trả về không đúng định dạng. Bấm Dịch lại.');
  }
  return { result: normalizeResult(parsed), usage: usageOf(j) };
}

/* =========================================================================
 * Hàng đợi dịch (chạy nền trong lúc app mở)
 * ========================================================================= */
const Queue = {
  running: new Map(), // id trang -> thời điểm bắt đầu
  blocked: '',
  kicking: false,
  again: false,
  wakeLock: null,
  limit: 0,            // số luồng hiện dùng (tự giảm khi Google báo quá tải, tự tăng lại sau đó)
  limitAt: 0,
  docRuns: new Map(),  // docId -> { start, count } để báo "dịch xong N trang trong X phút"

  maxLimit() { return Math.max(1, Number(S.concurrency) || 1); },
  currentLimit() {
    if (!this.limit) this.limit = this.maxLimit();
    if (this.limit > this.maxLimit()) this.limit = this.maxLimit();
    if (this.limit < this.maxLimit() && Date.now() - this.limitAt > 45000) { this.limit++; this.limitAt = Date.now(); }
    return this.limit;
  },
  onRateLimit() {
    if (Date.now() - this.limitAt < 5000) return; // nhiều luồng cùng báo một lần quá tải
    this.limit = Math.max(1, this.currentLimit() - 1);
    this.limitAt = Date.now();
  },

  async kick() {
    if (this.kicking) { this.again = true; return; }
    this.kicking = true;
    try {
      while (!this.blocked && S.apiKey && navigator.onLine !== false && this.running.size < this.currentLimit()) {
        const next = await this.pickNext();
        if (!next) break;
        this.running.set(next.id, Date.now());
        const run = this.docRuns.get(next.docId) || { start: Date.now(), ids: new Set() };
        run.ids.add(next.id);
        this.docRuns.set(next.docId, run);
        next.status = 'working'; next.error = '';
        await DB.put('pages', next);
        onPageChanged(next);
        this.process(next.id).finally(() => {
          this.running.delete(next.id);
          this.updateWake();
          this.finishDocRun(next.docId);
          this.kick();
        });
      }
    } finally {
      this.kicking = false;
      this.updateWake();
      updateQueuePill();
      if (this.again) { this.again = false; this.kick(); }
    }
  },

  async pickNext() {
    const pages = (await DB.byStatus('pending')).filter(p => !this.running.has(p.id));
    pages.sort((a, b) =>
      (a.docId === state.docId ? 0 : 1) - (b.docId === state.docId ? 0 : 1) ||
      String(a.docId).localeCompare(String(b.docId)) || a.order - b.order);
    return pages[0] || null;
  },

  async finishDocRun(docId) {
    if (!this.docRuns.has(docId)) return;
    const [pend, work] = await Promise.all([DB.byStatus('pending'), DB.byStatus('working')]);
    if (pend.some(p => p.docId === docId) || work.some(p => p.docId === docId)) return;
    const run = this.docRuns.get(docId);
    if (!run) return; // lượt khác đã báo
    this.docRuns.delete(docId);
    const ms = Date.now() - run.start;
    const n = run.ids.size;
    await touchDoc(docId, { lastRun: { pages: n, ms, at: Date.now() } });
    if (n > 1) toast(`Đã dịch xong ${n} trang trong ${fmtDur(ms)}.`, 5000);
    if (state.docId === docId) scheduleRender();
  },

  async process(id) {
    const page = await DB.get('pages', id);
    if (!page) return;
    try {
      const doc = await DB.get('docs', page.docId);
      if (!doc) return;
      // Ảnh trùng với trang đã dịch (chụp lại, nhập lại): dùng lại kết quả, không tốn token
      if (page.srcHash && !page.force) {
        const twin = (await DB.byStatus('done')).find(p => p.id !== id && p.srcHash === page.srcHash && p.result && !!p.eco === !!S.eco);
        if (twin) {
          const fresh = await DB.get('pages', id);
          if (!fresh) return;
          Object.assign(fresh, { status: 'done', result: JSON.parse(JSON.stringify(twin.result)), error: '', edited: false, eco: twin.eco, translatedAt: Date.now(), model: twin.model, usage: { in: 0, out: 0 }, reused: true });
          await DB.put('pages', fresh);
          onPageChanged(fresh);
          return;
        }
      }
      const pages = await DB.pagesOf(page.docId);
      const idx = pages.findIndex(p => p.id === id);
      const t0 = Date.now();
      const { result, usage } = await translatePage(page, doc, idx + 1, idx > 0 ? pages[idx - 1] : null);
      const ms = Date.now() - t0;
      Timing.add(ms);
      const fresh = await DB.get('pages', id);
      if (!fresh) return; // trang đã bị xoá trong lúc dịch
      Object.assign(fresh, { status: 'done', result, error: '', edited: false, force: false, reused: false, eco: !!S.eco, translatedAt: Date.now(), model: cleanModel(S.model), usage, ms });
      await DB.put('pages', fresh);
      const d = await DB.get('docs', page.docId);
      if (d) {
        d.usage = addUsage(d.usage, usage);
        d.updatedAt = Date.now();
        await DB.put('docs', d);
      }
      onPageChanged(fresh);
    } catch (e) {
      const fresh = await DB.get('pages', id);
      if (!fresh) return;
      fresh.status = 'error'; fresh.error = e.message || String(e);
      await DB.put('pages', fresh);
      if (e.fatal) { this.blocked = e.message; toast('Đã tạm dừng dịch: ' + e.message.split('\n')[0], 6000); }
      onPageChanged(fresh);
    }
  },

  async updateWake() {
    // Giữ màn hình sáng khi đang dịch để điện thoại không ngủ giữa chừng
    try {
      if (this.running.size && !this.wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => (this.wakeLock = null));
      } else if (!this.running.size && this.wakeLock) {
        await this.wakeLock.release(); this.wakeLock = null;
      }
    } catch { /* không hỗ trợ */ }
  },
};

/* ---- Thời gian dịch & ước tính thời gian còn lại ----
 * Lấy trung vị thời gian dịch của các trang gần nhất (lưu lại giữa các lần mở app),
 * chia cho số luồng đang chạy song song. */
const Timing = {
  durs: null,
  load() { if (!this.durs) { try { this.durs = JSON.parse(localStorage.getItem('dtl.durs') || '[]'); } catch { this.durs = []; } } return this.durs; },
  add(ms) { const d = this.load(); d.push(ms); if (d.length > 15) d.shift(); localStorage.setItem('dtl.durs', JSON.stringify(d)); },
  perPage() { const d = [...this.load()].sort((a, b) => a - b); return d.length ? d[d.length >> 1] : 20000; },
  known() { return this.load().length > 0; },
  // pending: số trang chờ; runningStarts: thời điểm bắt đầu của các trang đang dịch
  eta(pending, runningStarts) {
    const avg = this.perPage(), c = Math.max(1, Queue.currentLimit()), now = Date.now();
    const runLeft = runningStarts.reduce((s, t) => s + Math.max(avg * 0.15, avg - (now - t)), 0);
    return Math.round((pending * avg + runLeft) / c);
  },
};
function fmtDur(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r && m < 10 ? `${m} phút ${r} giây` : `${m} phút`;
  return `${Math.floor(m / 60)} giờ ${m % 60} phút`;
}
async function queueSnapshot(docId) {
  const [pend, work] = await Promise.all([DB.byStatus('pending'), DB.byStatus('working')]);
  const f = a => (docId ? a.filter(p => p.docId === docId) : a);
  const pending = f(pend), working = f(work);
  const starts = working.map(p => Queue.running.get(p.id) || Date.now());
  return { pending: pending.length, working: working.length, eta: Timing.eta(pending.length, starts) };
}
function etaText(q) {
  if (!q.pending && !q.working) return '';
  return `Còn khoảng ${fmtDur(q.eta)}${Timing.known() ? '' : ' (ước tính ban đầu)'} · ${Timing.known() ? `~${fmtDur(Timing.perPage())}/trang · ` : ''}${Queue.currentLimit()} trang song song`;
}

async function updateQueuePill() {
  const pill = $('#queuePill');
  const q = await queueSnapshot();
  const n = q.pending + q.working;
  if (Queue.blocked && n) { pill.textContent = 'Tạm dừng'; pill.hidden = false; }
  else if (n) { pill.textContent = `Đang dịch ${n} · ~${fmtDur(q.eta)}`; pill.hidden = false; }
  else pill.hidden = true;
  // Cập nhật dòng thời gian còn lại trên màn hình tài liệu mà không vẽ lại cả trang
  const el = document.getElementById('eta');
  if (el && state.view === 'doc') el.textContent = Queue.blocked ? '' : etaText(await queueSnapshot(state.docId));
  const pe = document.getElementById('pvElapsed');
  if (pe && Queue.running.has(state.pageId)) pe.textContent = `Đã ${fmtDur(Date.now() - Queue.running.get(state.pageId))}, thường mất ~${fmtDur(Timing.perPage())}.`;
}
setInterval(() => { if (Queue.running.size) updateQueuePill(); }, 3000);

let renderTimer;
function scheduleRender() { clearTimeout(renderTimer); renderTimer = setTimeout(() => render(), 250); }
function onPageChanged(p) {
  updateQueuePill();
  const editing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.pv-text');
  if (state.view === 'page' && state.pageId === p.id && editing) return; // đang sửa: không vẽ lại
  if (state.view === 'home' || (state.view === 'doc' && state.docId === p.docId) || (state.view === 'page' && state.pageId === p.id)) scheduleRender();
}

/* =========================================================================
 * Văn bản từ kết quả dịch
 * ========================================================================= */
function tableToText(rows) { return (rows || []).map(r => r.join(' | ')).join('\n'); }
const hasOriginal = r => !!(r && r.blocks.some(b => b.original || b.table_original.length));
function pageToText(r, mode = 'translated') {
  if (!r) return '';
  return r.blocks.map(b => {
    if (b.type === 'formula') return `\\[ ${b.latex || ''} \\]`;
    const tr = b.type === 'table' ? [b.translated, tableToText(b.table_translated.length ? b.table_translated : b.table_original)].filter(Boolean).join('\n') : b.translated;
    const og = b.type === 'table' ? [b.original, tableToText(b.table_original)].filter(Boolean).join('\n') : b.original;
    if (mode !== 'both' || !og) return (b.type === 'warning' ? '⚠ ' : '') + tr;
    return `[Gốc] ${og}\n[Dịch] ${tr}`;
  }).join('\n\n');
}

// Bỏ dấu tiếng Việt để so khớp từ khoá
const normVi = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd').toLowerCase();
const STOP_WORDS = new Set('la va cua cac nhung co khong bao nhieu gi nao the cho trong duoc mot nay do de khi voi tai lieu trang hay ra vao thi phai can nhu sao o tu den bi lam theo nen hoac neu'.split(' '));

/* Chọn trang gửi kèm câu hỏi.
 * Tài liệu ngắn: gửi toàn bộ (giữ phần đầu yêu cầu cố định -> Gemini dùng lại cache giữa các câu hỏi).
 * Tài liệu dài: chỉ gửi các trang khớp từ khoá nhất trong giới hạn ký tự -> tiết kiệm token. */
const QA_BUDGET_CHARS = 90000; // ~25–30 nghìn token
// Tách từ (tiếng Việt: mỗi âm tiết một từ) + ghép cặp hai từ liền nhau ("ap suat", "an toan")
function termsOf(text, dropStop) {
  const w = normVi(text).split(/[^a-z0-9]+/).filter(t => t.length >= 2);
  const uni = dropStop ? w.filter(t => !STOP_WORDS.has(t)) : w;
  const bi = [];
  for (let i = 0; i + 1 < w.length; i++) if (!(STOP_WORDS.has(w[i]) && STOP_WORDS.has(w[i + 1]))) bi.push(w[i] + ' ' + w[i + 1]);
  return { uni, bi };
}
function selectPagesForQA(items, question) {
  const total = items.reduce((s, x) => s + x.text.length, 0);
  if (total <= QA_BUDGET_CHARS) return { picked: items, partial: false };
  const q = termsOf(question, true);
  const qTerms = [...new Set(q.uni)].map(t => [t, 1]).concat([...new Set(q.bi)].map(t => [t, 3])); // cụm 2 từ nặng ký hơn
  const tf = items.map(x => {
    const { uni, bi } = termsOf(x.text, false);
    const m = new Map();
    for (const t of uni.concat(bi)) m.set(t, (m.get(t) || 0) + 1);
    return m;
  });
  const N = items.length;
  const df = new Map(qTerms.map(([t]) => [t, tf.filter(m => m.has(t)).length]));
  const scored = items.map((x, i) => ({
    x,
    score: qTerms.reduce((s, [t, wgt]) => {
      const f = tf[i].get(t) || 0;
      return f ? s + wgt * (1 + Math.log(f)) * Math.log(N / df.get(t)) : s; // từ có ở mọi trang -> 0 điểm
    }, 0),
  }));
  scored.sort((a, b) => b.score - a.score || a.x.no - b.x.no);
  const top = scored.length ? scored[0].score : 0;
  const picked = [];
  let used = 0;
  for (const { x, score } of scored) {
    // Có trang khớp: chỉ lấy trang điểm đủ cao. Không trang nào khớp: lấy từ đầu trong giới hạn.
    if (top > 0 && score < top * 0.25) break;
    if (used + x.text.length > QA_BUDGET_CHARS) continue;
    picked.push(x); used += x.text.length;
  }
  return { picked: picked.sort((a, b) => a.no - b.no), partial: true };
}

/* =========================================================================
 * Hỏi đáp trên tài liệu đã dịch
 * ========================================================================= */
async function askDoc(docId, question) {
  const doc = await DB.get('docs', docId);
  const pages = await DB.pagesOf(docId);
  const done = pages.map((p, i) => ({ p, no: i + 1 })).filter(x => x.p.status === 'done' && x.p.result && x.p.result.blocks.length);
  if (!done.length) throw new Error('Chưa có trang nào được dịch.');
  // Chỉ gửi bản dịch (số liệu, mã hiệu đã được giữ nguyên khi dịch) -> ít token hơn gửi song ngữ
  const items = done.map(x => ({ no: x.no, text: `=== TRANG ${x.no} ===\n${pageToText(x.p.result)}` }));
  const { picked, partial } = selectPagesForQA(items, question);
  const corpus = picked.map(x => x.text).join('\n\n');
  const body = {
    systemInstruction: { parts: [{ text:
`Bạn là kỹ sư hỗ trợ tra cứu tài liệu kỹ thuật. Chỉ trả lời dựa trên các trang tài liệu được cung cấp.
- Trả lời bằng ${S.targetLang}, ngắn gọn, chính xác, có thể dùng gạch đầu dòng.
- Giữ nguyên số liệu, đơn vị, mã hiệu.
- Mỗi ý ghi nguồn dạng (Trang N).
- Không có thông tin: trả lời "Không tìm thấy trong các trang đã dịch." Không suy đoán.` }] },
    // Phần tài liệu đặt trước, câu hỏi đặt sau cùng: các câu hỏi liên tiếp có chung phần đầu -> dùng lại cache
    contents: [{ role: 'user', parts: [
      { text: `TÀI LIỆU "${doc.name}"${partial ? ` (trích ${picked.length}/${done.length} trang liên quan nhất)` : ''}:\n\n${corpus}` },
      { text: `CÂU HỎI: ${question}` },
    ] }],
  };
  const j = await geminiLean(S.qaModel || S.model, body);
  const { text } = extractText(j);
  const u = usageOf(j);
  const d = await DB.get('docs', docId);
  d.qa = [...(d.qa || []), { q: question, a: text, at: Date.now(), pages: picked.length, partial, tokens: u.in + u.out }];
  d.usage = addUsage(d.usage, u);
  await DB.put('docs', d);
}

function md(s) {
  const inline = x => x.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  let html = '', inList = false;
  for (const l of esc(s).split('\n')) {
    const m = l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (m) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(m[1])}</li>`;
      continue;
    }
    if (inList) { html += '</ul>'; inList = false; }
    if (/^#{1,6}\s/.test(l)) html += `<h4>${inline(l.replace(/^#+\s/, ''))}</h4>`;
    else if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  if (inList) html += '</ul>';
  return html;
}

/* =========================================================================
 * Xuất Word (.docx)
 * ========================================================================= */
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Không tải được ' + src));
    document.head.appendChild(s);
  });
}
async function ensureDocx() { if (!window.docx) await loadScript('vendor/docx.umd.js'); return window.docx; }

/* Bố cục Word. Mặc định theo chuẩn trình bày văn bản Việt Nam (Nghị định 30/2020/NĐ-CP):
 * khổ A4; lề trên 20–25 mm, dưới 20–25 mm, trái 30–35 mm, phải 15–20 mm; Times New Roman 13–14;
 * giãn dòng từ 1 đến 1,5; cách đoạn tối thiểu 6pt. */
const MM = 56.6929; // twip trên mỗi mm
const DOC_LAYOUTS = {
  vn: { label: 'Chuẩn văn bản Việt Nam (NĐ 30/2020) – trên 2 cm, dưới 2 cm, trái 3 cm, phải 1,5 cm', top: 20, bottom: 20, left: 30, right: 15 },
  even: { label: 'Lề đều 2 cm', top: 20, bottom: 20, left: 20, right: 20 },
  narrow: { label: 'Lề hẹp 1,5 cm (in tiết kiệm giấy)', top: 15, bottom: 15, left: 15, right: 15 },
};
const DOC_FONTS = {
  tnr: { label: 'Times New Roman 13 (chuẩn văn bản hành chính)', name: 'Times New Roman', size: 13 },
  arial: { label: 'Arial 11 (dễ đọc trên màn hình)', name: 'Arial', size: 11 },
};
const EXPORT_DEFAULTS = { bilingual: false, figures: true, pageImages: false, layout: 'vn', font: 'tnr', breakPerPage: true };

// Cắt hình minh hoạ từ ảnh trang theo box [ymin, xmin, ymax, xmax] (0–1000), nới thêm 1% để không mất mép
async function cropFigure(bmp, box, pad = 10) {
  const [y0, x0, y1, x1] = box;
  const sx = Math.max(0, (x0 - pad) / 1000 * bmp.width), sy = Math.max(0, (y0 - pad) / 1000 * bmp.height);
  const ex = Math.min(bmp.width, (x1 + pad) / 1000 * bmp.width), ey = Math.min(bmp.height, (y1 + pad) / 1000 * bmp.height);
  const w = Math.max(1, Math.round(ex - sx)), h = Math.max(1, Math.round(ey - sy));
  const c = IMG.mk(w, h);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.drawImage(bmp, sx, sy, ex - sx, ey - sy, 0, 0, w, h);
  return { blob: await IMG.toBlob(c, 0.9), w, h };
}

async function buildDocx(docId, opts = {}) {
  const o = { ...EXPORT_DEFAULTS, ...opts };
  const D = await ensureDocx();
  const doc = await DB.get('docs', docId);
  const pages = await DB.pagesOf(docId);
  const L = DOC_LAYOUTS[o.layout] || DOC_LAYOUTS.vn, F = DOC_FONTS[o.font] || DOC_FONTS.tnr;

  // Khổ A4 (twip) và vùng chữ
  const PAGE_W = 11906, PAGE_H = 16838;
  const mL = Math.round(L.left * MM), mR = Math.round(L.right * MM), mT = Math.round(L.top * MM), mB = Math.round(L.bottom * MM);
  const contentTw = PAGE_W - mL - mR;
  const contentPx = Math.floor(contentTw / 1440 * 96);               // ảnh trong docx tính theo px ở 96 dpi
  const bodyHpx = Math.floor((PAGE_H - mT - mB) / 1440 * 96) - 70;   // chừa chỗ cho tiêu đề/chú thích
  const sz = F.size * 2;                                             // cỡ chữ theo nửa point
  const J = D.AlignmentType.JUSTIFIED, C = D.AlignmentType.CENTER;

  // Đoạn chữ; công thức trong câu dạng \( … \) thành phương trình Word nằm trong dòng
  const runs = (text, ropts = {}) => String(text || '').split('\n').flatMap((line, i) => {
    const br = i > 0 ? { break: 1 } : {};
    if (!TEX.hasInline(line)) return [new D.TextRun({ text: line, ...ropts, ...br })];
    const out = i > 0 ? [new D.TextRun({ text: '', ...ropts, ...br })] : [];
    for (const part of TEX.split(line)) {
      if (!part.math) out.push(new D.TextRun({ text: part.v, ...ropts }));
      else { try { out.push(TEX.docxMath(part.v, D)); } catch { out.push(new D.TextRun({ text: part.v, ...ropts })); } }
    }
    return out;
  });
  const formulaPara = latex => {
    let m;
    try { m = TEX.docxMath(latex, D); } catch { m = new D.TextRun({ text: latex }); }
    return new D.Paragraph({ alignment: C, children: [m], spacing: { before: 120, after: 120 } });
  };
  const para = (text, ropts = {}, popts = {}) => new D.Paragraph({ children: runs(text, ropts), ...popts });
  const cell = (children, shade, extra = {}) => new D.TableCell({
    children: children.length ? children : [new D.Paragraph('')],
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    ...(shade ? { shading: { type: D.ShadingType.CLEAR, fill: shade, color: 'auto' } } : {}),
    ...extra,
  });
  const makeTable = rows => {
    rows = (rows || []).filter(r => r.some(c => String(c).trim()));
    if (!rows.length) return null;
    const cols = Math.max(...rows.map(r => r.length));
    return new D.Table({
      width: { size: contentTw, type: D.WidthType.DXA },
      columnWidths: Array(cols).fill(Math.floor(contentTw / cols)),
      rows: rows.map((r, ri) => new D.TableRow({
        tableHeader: ri === 0,
        cantSplit: true,
        children: Array.from({ length: cols }, (_, ci) =>
          cell([para(r[ci] || '', ri === 0 ? { bold: true, size: sz - 2 } : { size: sz - 2 }, { spacing: { after: 0, line: 252 } })], ri === 0 ? 'E8EDF3' : null)),
      })),
    });
  };
  const warnStyle = {
    shading: { type: D.ShadingType.CLEAR, fill: 'FEF3C7', color: 'auto' },
    border: { left: { style: D.BorderStyle.SINGLE, size: 18, color: 'D97706', space: 6 } },
  };

  // Ảnh hình minh hoạ: giữ tỉ lệ kích thước so với trang gốc, gói trong vùng chữ
  const figureRun = (fig, pageWpx, maxW = contentPx) => {
    let w = fig.w * (maxW / Math.max(1, pageWpx));
    w = Math.max(maxW * 0.4, Math.min(maxW, w));
    let h = w * fig.h / fig.w;
    const maxH = Math.min(bodyHpx * 0.75, 640);
    if (h > maxH) { w = w * maxH / h; h = maxH; }
    return new D.ImageRun({ type: 'jpg', data: fig.data, transformation: { width: Math.round(w), height: Math.round(h) } });
  };
  const figurePara = (fig, pageWpx, maxW) => new D.Paragraph({
    alignment: C, keepNext: true, spacing: { before: 120, after: 60 },
    children: [figureRun(fig, pageWpx, maxW)],
  });

  const blockParas = (b, which, figs, pageWpx) => {
    const t = which === 'orig' ? b.original : b.translated;
    switch (b.type) {
      case 'heading': return [para(t, {}, { heading: D.HeadingLevel.HEADING_2 })];
      case 'list': return String(t).split('\n').filter(x => x.trim()).map(x =>
        para(x.replace(/^\s*[-*•]\s+/, '• '), {}, { alignment: J, indent: { left: Math.round(10 * MM), hanging: Math.round(5 * MM) }, spacing: { after: 60 } }));
      case 'warning': return !t ? [] : [new D.Paragraph({ alignment: J, children: [new D.TextRun({ text: '⚠ ', bold: true, color: 'B45309' }), ...runs(t, { bold: true })], spacing: { before: 120, after: 120 }, ...warnStyle })];
      case 'figure': {
        const fig = figs && figs.get(b);
        return fig ? [figurePara(fig, pageWpx)] : [];
      }
      case 'formula': return b.latex ? [formulaPara(b.latex)] : [];
      case 'caption': return [para(t, { italics: true, size: sz - 2, color: '333333' }, { alignment: C, spacing: { after: 160 } })];
      case 'note': return [para(t, { italics: true }, { alignment: J, spacing: { after: 120 } })];
      case 'table': {
        const rows = which === 'orig' ? b.table_original : (b.table_translated.length ? b.table_translated : b.table_original);
        const out = [];
        if (t) out.push(para(t, { bold: true }, { keepNext: true, spacing: { before: 120, after: 60 } }));
        const tb = makeTable(rows);
        if (tb) out.push(tb, new D.Paragraph({ spacing: { after: 60 } }));
        return out;
      }
      default: return [para(t, {}, { alignment: J, indent: { firstLine: Math.round(10 * MM) }, spacing: { after: 120 } })];
    }
  };
  // Song ngữ: bảng 2 cột (gốc | dịch); hình minh hoạ chiếm cả hàng
  const bilingualTable = (blocks, figs, pageWpx) => {
    const half = Math.floor(contentTw / 2);
    const cellParas = (b, which) => {
      if (b.type !== 'table') return blockParas(b, which, figs, pageWpx);
      const rows = which === 'orig' ? b.table_original : (b.table_translated.length ? b.table_translated : b.table_original);
      const title = which === 'orig' ? b.original : b.translated;
      return [title ? para(title, { bold: true }) : null, ...rows.map(r => para(r.join('  |  '), { size: sz - 4 }, { spacing: { after: 0 } }))].filter(Boolean);
    };
    const rows = [new D.TableRow({ tableHeader: true, children: [cell([para('Bản gốc', { bold: true })], 'DCE4EE'), cell([para(`Bản dịch (${S.targetLang})`, { bold: true })], 'DCE4EE')] })];
    for (const b of blocks) {
      if (b.type === 'figure') {
        const fig = figs && figs.get(b);
        if (fig) rows.push(new D.TableRow({ cantSplit: true, children: [cell([figurePara(fig, pageWpx, contentPx - 16)], null, { columnSpan: 2 })] }));
        continue;
      }
      if (b.type === 'formula') {
        if (b.latex) rows.push(new D.TableRow({ cantSplit: true, children: [cell([formulaPara(b.latex)], null, { columnSpan: 2 })] }));
        continue;
      }
      rows.push(new D.TableRow({ children: [cell(cellParas(b, 'orig')), cell(cellParas(b, 'tr'))] }));
    }
    return new D.Table({ width: { size: contentTw, type: D.WidthType.DXA }, columnWidths: [half, contentTw - half], rows });
  };

  const children = [
    new D.Paragraph({ heading: D.HeadingLevel.TITLE, children: [new D.TextRun(doc.name)] }),
    para(`Bản dịch ${S.targetLang} · ${pages.length} trang · xuất ngày ${new Date().toLocaleDateString('vi-VN')}`, { color: '555555', size: sz - 2 }, { alignment: C }),
    para('Bản dịch máy (Gemini). Luôn đối chiếu số liệu, thông số kỹ thuật với tài liệu gốc trước khi áp dụng.', { italics: true, size: sz - 4, color: '888888' }, { alignment: C, spacing: { after: 240 } }),
  ];
  for (const [i, p] of pages.entries()) {
    const r = p.result;
    children.push(new D.Paragraph({
      heading: D.HeadingLevel.HEADING_1, pageBreakBefore: o.breakPerPage && i > 0, keepNext: true,
      children: [new D.TextRun(`Trang ${i + 1}${r && r.page_title ? ' – ' + r.page_title : ''}`)],
    }));
    if (o.pageImages) {
      const w = p.w || 1500, h = p.h || 2000, k = Math.min(contentPx / w, bodyHpx / h, 1);
      children.push(new D.Paragraph({
        alignment: C,
        children: [new D.ImageRun({ type: 'jpg', data: new Uint8Array(await p.image.arrayBuffer()), transformation: { width: Math.round(w * k), height: Math.round(h * k) } })],
      }));
      children.push(new D.Paragraph({ children: [new D.PageBreak()] }));
    }
    if (p.status !== 'done' || !r) { children.push(para('(Trang này chưa được dịch)', { italics: true, color: '999999' })); continue; }
    if (!r.blocks.length) { children.push(para(r.summary || '(Trang không có chữ)', { italics: true })); continue; }
    // Cắt sẵn các hình minh hoạ của trang (chạy trên máy, không tốn token)
    let figs = null;
    if (o.figures && r.blocks.some(b => b.type === 'figure' && b.box)) {
      figs = new Map();
      const bmp = await IMG.decode(p.image);
      try {
        for (const b of r.blocks) if (b.type === 'figure' && b.box) {
          const f = await cropFigure(bmp, b.box);
          figs.set(b, { data: new Uint8Array(await f.blob.arrayBuffer()), w: f.w, h: f.h });
        }
      } finally { if (bmp.close) bmp.close(); }
    }
    const pageWpx = p.w || 2000;
    // Trang dịch ở chế độ Tiết kiệm không có chữ gốc: trình bày dạng chỉ bản dịch thay vì để trống cột trái
    if (o.bilingual && hasOriginal(r)) children.push(bilingualTable(r.blocks, figs, pageWpx), new D.Paragraph(''));
    else for (const b of r.blocks) children.push(...blockParas(b, 'tr', figs, pageWpx));
  }

  const file = new D.Document({
    creator: 'Dịch Tài Liệu', title: doc.name,
    styles: {
      default: {
        document: { run: { font: F.name, size: sz }, paragraph: { spacing: { line: 288, after: 120 } } },
        title: { run: { font: F.name, size: sz + 12, bold: true, color: '1F3A5F' }, paragraph: { alignment: C, spacing: { after: 120 } } },
        heading1: { run: { font: F.name, size: sz + 4, bold: true, color: '1F3A5F' }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } },
        heading2: { run: { font: F.name, size: sz + 2, bold: true, color: '000000' }, paragraph: { spacing: { before: 180, after: 100 }, keepNext: true } },
      },
    },
    sections: [{
      properties: {
        page: {
          size: { width: PAGE_W, height: PAGE_H, orientation: D.PageOrientation.PORTRAIT },
          margin: { top: mT, bottom: mB, left: mL, right: mR, header: Math.round(10 * MM), footer: Math.round(10 * MM) },
        },
      },
      headers: { default: new D.Header({ children: [new D.Paragraph({ alignment: D.AlignmentType.RIGHT, children: [new D.TextRun({ text: doc.name, italics: true, size: sz - 6, color: '777777' })] })] }) },
      footers: { default: new D.Footer({ children: [new D.Paragraph({ alignment: C, children: [new D.TextRun({ children: ['Trang ', D.PageNumber.CURRENT, ' / ', D.PageNumber.TOTAL_PAGES], size: sz - 4 })] })] }) },
      children,
    }],
  });
  return D.Packer.toBlob(file);
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function shareBlob(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return true; }
    catch (e) { if (e.name === 'AbortError') return true; }
  }
  return false;
}

/* =========================================================================
 * Sao lưu / khôi phục (chuyển dữ liệu giữa điện thoại và PC)
 * ========================================================================= */
async function backupDoc(docId) {
  const doc = await DB.get('docs', docId);
  const pages = await DB.pagesOf(docId);
  const out = { format: 'dich-tai-lieu-backup', version: 1, app: APP_VERSION, doc, pages: [] };
  for (const p of pages) out.pages.push({ ...p, image: await blobToDataURL(p.image), orig: p.orig ? await blobToDataURL(p.orig) : null });
  return new Blob([JSON.stringify(out)], { type: 'application/json' });
}
async function restoreBackup(file) {
  const data = JSON.parse(await file.text());
  if (data.format !== 'dich-tai-lieu-backup' || !data.doc || !Array.isArray(data.pages)) throw new Error('File không phải bản sao lưu của Dịch Tài Liệu.');
  const newId = uid();
  const names = (await DB.all('docs')).map(d => d.name);
  let name = data.doc.name;
  if (names.includes(name)) name += ' (bản nhập)';
  await DB.put('docs', { ...data.doc, id: newId, name, updatedAt: Date.now() });
  for (const p of data.pages) {
    const image = await (await fetch(p.image)).blob();
    const orig = p.orig ? await (await fetch(p.orig)).blob() : null;
    await DB.put('pages', { ...p, id: uid(), docId: newId, image, orig, status: p.status === 'working' ? 'pending' : p.status });
  }
  return newId;
}

/* =========================================================================
 * Thao tác dữ liệu
 * ========================================================================= */
async function createDoc(name) {
  const d = { id: uid(), name, createdAt: Date.now(), updatedAt: Date.now(), usage: { in: 0, out: 0 }, qa: [] };
  await DB.put('docs', d);
  return d;
}

async function addFiles(docId, files) {
  const list = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name));
  if (!list.length) { toast('Không có ảnh hợp lệ.'); return; }
  list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const pages = await DB.pagesOf(docId);
  const known = new Set((await DB.all('pages')).map(p => p.srcHash).filter(Boolean));
  const base = pages.length ? pages[pages.length - 1].order + 1 : 1;
  let added = 0, dup = 0, cropped = 0, done = 0, next = 0;
  showBusy(`Đang xử lý ảnh 0/${list.length}...`);
  // Xử lý song song nhiều ảnh (mỗi worker một ảnh); ảnh nào xong thì đưa vào hàng đợi dịch ngay
  const worker = async () => {
    while (next < list.length) {
      const i = next++, f = list[i];
      try {
        const srcHash = await hashBlob(f);
        if (known.has(srcHash)) dup++;
        known.add(srcHash);
        const im = await processedPage(await ImgProc.run('ingest', f, imgOpts()));
        if (im.quad) cropped++;
        await DB.put('pages', { id: uid(), docId, order: base + i, ...im, srcHash, status: 'pending', result: null, error: '', addedAt: Date.now() });
        added++;
        Queue.kick();
      } catch (e) { toast(`Bỏ qua ${f.name}: ${e.message}`, 5000); }
      showBusy(`Đang xử lý ảnh ${++done}/${list.length}...`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(list.length, Math.max(1, ImgProc.workers.length)) }, worker));
  hideBusy();
  await touchDoc(docId);
  if (added) toast(`Đã thêm ${added} trang (tổng ${pages.length + added}).`
    + (cropped ? ` Tự cắt & nắn ${cropped} trang – kiểm tra bằng nút "Cắt & nắn" nếu cần.` : '')
    + (dup ? ` ${dup} ảnh trùng ảnh đã có – dùng lại bản dịch, không tốn token.` : '')
    + (S.apiKey ? '' : ' Nhập API key để bắt đầu dịch.'), cropped || dup ? 6000 : 3200);
  await render();
  Queue.kick();
}

// force = true: người dùng chủ động dịch lại -> không dùng lại bản dịch của ảnh trùng
async function requeue(pages, force = false) {
  for (const p of pages) { p.status = 'pending'; p.error = ''; p.force = force; await DB.put('pages', p); }
  Queue.blocked = '';
  Queue.kick();
}

/* =========================================================================
 * Điều hướng (hỗ trợ nút Back của Android)
 * ========================================================================= */
let state = { view: 'home' };
let modalHandler = null;
let pageImgUrl = null;
let viewerZoom = 1;

function nav(next) { state = { ...next }; history.pushState(state, ''); render(); window.scrollTo(0, 0); }
function closeOverlaysUI() { $('#modal').hidden = true; $('#viewer').hidden = true; modalHandler = null; Cropper.finish(null); }
const overlayOpen = () => !$('#modal').hidden || !$('#viewer').hidden || !$('#cropper').hidden;
function dismiss() { if (history.state && history.state.overlay) history.back(); else closeOverlaysUI(); }

window.addEventListener('popstate', e => {
  const hadOverlay = overlayOpen();
  closeOverlaysUI();
  const s = e.state || { view: 'home' };
  if (s.overlay) { history.back(); return; } // tiến vào trạng thái lớp phủ cũ: bỏ qua
  const same = s.view === state.view && s.docId === state.docId && s.pageId === state.pageId;
  state = s;
  if (!same || !hadOverlay) render();
});

function openModal(html, handler) {
  $('#modalCard').innerHTML = html;
  $('#modal').hidden = false;
  modalHandler = handler;
  history.pushState({ ...state, overlay: 'modal' }, '');
}
$('#modal').addEventListener('click', e => {
  if (e.target.id === 'modal') return dismiss();
  const b = e.target.closest('[data-m]');
  if (!b) return;
  if (b.dataset.m === 'close') return dismiss();
  if (modalHandler) modalHandler(b.dataset.m, b, $('#modalCard'));
});

function openViewer(url) {
  const img = $('#viewerImg');
  img.src = url; viewerZoom = 1; applyZoom();
  $('#viewer').hidden = false;
  history.pushState({ ...state, overlay: 'viewer' }, '');
}
function applyZoom() {
  const sc = $('#viewerScroll'), img = $('#viewerImg');
  const fit = () => {
    const k = Math.min(sc.clientWidth / (img.naturalWidth || 1), sc.clientHeight / (img.naturalHeight || 1));
    img.style.width = Math.round((img.naturalWidth || sc.clientWidth) * k * viewerZoom) + 'px';
  };
  if (img.complete) fit(); else img.onload = fit;
}
$('#viewer').addEventListener('click', e => {
  const z = e.target.closest('[data-z]');
  if (!z) return;
  const v = z.dataset.z;
  if (v === 'close') return dismiss();
  viewerZoom = v === 'fit' ? 1 : v === '+' ? Math.min(6, viewerZoom * 1.5) : Math.max(0.5, viewerZoom / 1.5);
  applyZoom();
});

/* ---------- Màn hình cắt: kéo 4 góc ----------
 * mode 'quad': khung trang (4 góc tự do, để nắn phối cảnh); mode 'rect': khung chữ nhật cho hình minh hoạ.
 * Toạ độ trả về chuẩn hoá 0..1, thứ tự [trên-trái, trên-phải, dưới-phải, dưới-trái]. */
const Cropper = {
  st: null,
  async open({ blob, quad, mode = 'quad', title = '' }) {
    const bmp = await IMG.decode(blob);
    this.st = { bmp, mode, pts: (quad || IMG.FULL).map(p => [p[0], p[1]]), drag: -1, resolve: null };
    $('#cropTitle').textContent = title;
    $('#cropper [data-c=auto]').hidden = mode !== 'quad';
    $('#cropper').hidden = false;
    history.pushState({ ...state, overlay: 'cropper' }, '');
    this.layout();
    return new Promise(res => { if (this.st) this.st.resolve = res; else res(null); });
  },
  finish(result) {
    const st = this.st;
    if (!st) return;
    this.st = null;
    $('#cropper').hidden = true; $('#cropLoupe').hidden = true;
    if (st.bmp.close) st.bmp.close();
    if (st.resolve) st.resolve(result);
  },
  layout() {
    const st = this.st;
    if (!st) return;
    const stage = $('#cropStage'), cv = $('#cropCanvas');
    const k = Math.min((stage.clientWidth - 36) / st.bmp.width, (stage.clientHeight - 36) / st.bmp.height);
    st.dw = Math.max(1, Math.round(st.bmp.width * k)); st.dh = Math.max(1, Math.round(st.bmp.height * k));
    st.dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(st.dw * st.dpr); cv.height = Math.round(st.dh * st.dpr);
    cv.style.width = st.dw + 'px'; cv.style.height = st.dh + 'px';
    this.draw();
  },
  draw() {
    const st = this.st, cv = $('#cropCanvas'), g = cv.getContext('2d');
    g.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
    g.drawImage(st.bmp, 0, 0, st.dw, st.dh);
    const P = st.pts.map(([x, y]) => [x * st.dw, y * st.dh]);
    g.save();
    g.fillStyle = 'rgba(0,0,0,.5)';
    g.beginPath(); g.rect(0, 0, st.dw, st.dh);
    g.moveTo(P[0][0], P[0][1]); for (const p of P.slice(1)) g.lineTo(p[0], p[1]); g.closePath();
    g.fill('evenodd');
    g.strokeStyle = '#f59e0b'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(P[0][0], P[0][1]); for (const p of P.slice(1)) g.lineTo(p[0], p[1]); g.closePath(); g.stroke();
    for (const [x, y] of P) { g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.9)'; g.fill(); g.stroke(); }
    g.restore();
  },
  pos(e) {
    const r = $('#cropCanvas').getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  },
  loupe(p) {
    const st = this.st, L = $('#cropLoupe'), g = L.getContext('2d'), z = 3, s = L.width;
    const sx = p[0] * st.bmp.width, sy = p[1] * st.bmp.height, span = s / z * (st.bmp.width / st.dw);
    g.fillStyle = '#000'; g.fillRect(0, 0, s, s);
    g.drawImage(st.bmp, sx - span / 2, sy - span / 2, span, span, 0, 0, s, s);
    g.strokeStyle = '#f59e0b'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(s / 2 - 12, s / 2); g.lineTo(s / 2 + 12, s / 2); g.moveTo(s / 2, s / 2 - 12); g.lineTo(s / 2, s / 2 + 12); g.stroke();
    // Kính lúp né sang phía không có ngón tay
    L.style.left = p[0] < 0.5 ? 'auto' : '12px'; L.style.right = p[0] < 0.5 ? '12px' : 'auto';
    L.hidden = false;
  },
  setPoint(i, p) {
    const st = this.st;
    if (st.mode === 'rect') { // giữ hình chữ nhật: góc kéo quyết định 2 cạnh kề
      let [x0, y0] = st.pts[0], [x1, y1] = st.pts[2];
      if (i === 0) [x0, y0] = p; else if (i === 1) [x1, y0] = p; else if (i === 2) [x1, y1] = p; else [x0, y1] = p;
      st.pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    } else st.pts[i] = p;
  },
  result() {
    const st = this.st;
    if (st.mode === 'rect') {
      const xs = st.pts.map(p => p[0]), ys = st.pts.map(p => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    }
    return IMG.orderQuad(st.pts);
  },
};
$('#cropCanvas').addEventListener('pointerdown', e => {
  const st = Cropper.st;
  if (!st) return;
  const p = Cropper.pos(e);
  let best = -1, bd = Infinity;
  st.pts.forEach(([x, y], i) => { const d = Math.hypot((x - p[0]) * st.dw, (y - p[1]) * st.dh); if (d < bd) { bd = d; best = i; } });
  if (bd > 48) return;
  st.drag = best;
  e.target.setPointerCapture(e.pointerId);
  Cropper.setPoint(best, p); Cropper.draw(); Cropper.loupe(p);
  e.preventDefault();
});
$('#cropCanvas').addEventListener('pointermove', e => {
  const st = Cropper.st;
  if (!st || st.drag < 0) return;
  const p = Cropper.pos(e);
  Cropper.setPoint(st.drag, p); Cropper.draw(); Cropper.loupe(p);
});
const endDrag = () => { if (Cropper.st) Cropper.st.drag = -1; $('#cropLoupe').hidden = true; };
$('#cropCanvas').addEventListener('pointerup', endDrag);
$('#cropCanvas').addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => Cropper.layout());
$('#cropper').addEventListener('click', async e => {
  const b = e.target.closest('[data-c]');
  if (!b || !Cropper.st) return;
  const c = b.dataset.c;
  if (c === 'cancel') return dismiss();
  if (c === 'full') { Cropper.st.pts = IMG.FULL.map(p => [...p]); return Cropper.draw(); }
  if (c === 'auto') {
    const q = IMG.detectQuad(Cropper.st.bmp);
    if (q) { Cropper.st.pts = q; Cropper.draw(); } else toast('Không tự nhận được khung trang – hãy kéo 4 góc vào mép giấy.', 4000);
    return;
  }
  if (c === 'apply') {
    const r = Cropper.result();
    Cropper.finish(r);
    if (history.state && history.state.overlay) history.back();
  }
});

$('#btnBack').addEventListener('click', () => history.back());
$('#btnSettings').addEventListener('click', () => { if (state.view !== 'settings') nav({ view: 'settings', docId: state.docId }); });

/* =========================================================================
 * Giao diện
 * ========================================================================= */
let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const v = state.view;
  let html = '', title = 'Dịch Tài Liệu';
  try {
    if (v === 'doc') ({ html, title } = await viewDoc());
    else if (v === 'page') ({ html, title } = await viewPage());
    else if (v === 'qa') ({ html, title } = await viewQA());
    else if (v === 'settings') ({ html, title } = viewSettings());
    else html = await viewHome();
  } catch (e) {
    html = `<div class="banner err">Lỗi hiển thị: ${esc(e.message)}</div>`;
  }
  if (seq !== renderSeq) return; // đã có lần vẽ mới hơn
  if (v !== 'page' && pageImgUrl) { URL.revokeObjectURL(pageImgUrl); pageImgUrl = null; }
  $('#title').textContent = title;
  $('#btnBack').hidden = v === 'home';
  $('#btnSettings').hidden = v === 'settings';
  $('#view').innerHTML = html;
  if (v === 'settings') bindSettings();
  if (v === 'page') fillFigures(state.pageId);
}

// Cắt hình minh hoạ từ ảnh trang để hiển thị ngay tại vị trí của nó trong bản dịch
let figUrls = [];
async function fillFigures(pageId) {
  figUrls.forEach(u => URL.revokeObjectURL(u)); figUrls = [];
  const imgs = [...document.querySelectorAll('img[data-fig]')];
  if (!imgs.length) return;
  const p = await DB.get('pages', pageId);
  if (!p || !p.result) return;
  const bmp = await IMG.decode(p.image);
  try {
    for (const el of imgs) {
      const b = p.result.blocks[Number(el.dataset.fig)];
      if (!b || !b.box) continue;
      const u = URL.createObjectURL((await cropFigure(bmp, b.box)).blob);
      figUrls.push(u);
      if (el.isConnected) el.src = u;
    }
  } finally { if (bmp.close) bmp.close(); }
}
const boxToQuad = ([y0, x0, y1, x1]) => [[x0 / 1000, y0 / 1000], [x1 / 1000, y0 / 1000], [x1 / 1000, y1 / 1000], [x0 / 1000, y1 / 1000]];
const quadToBox = q => cleanBox([q[0][1] * 1000, q[0][0] * 1000, q[2][1] * 1000, q[2][0] * 1000]);
const pageHasFigures = p => !!(p.result && p.result.blocks.some(b => b.type === 'figure'));

async function viewHome() {
  const docs = (await DB.all('docs')).sort((a, b) => b.updatedAt - a.updatedAt);
  const pages = await DB.all('pages');
  let h = '';
  if (!S.apiKey) h += `<div class="banner"><b>Bắt đầu:</b> nhập API key Gemini để dịch. <button class="btn amber" data-act="settings" style="margin-top:8px">Mở Cài đặt</button></div>`;
  h += `<button class="btn primary block" data-act="new-doc">+ Bộ tài liệu mới</button><div style="height:12px"></div>`;
  if (!docs.length) h += `<p class="muted center pad">Chưa có tài liệu nào.<br>Tạo một bộ tài liệu (ví dụ "Müller MS-50 H3 – Service manual"), rồi chụp từng trang để dịch.</p>`;
  for (const d of docs) {
    const ps = pages.filter(p => p.docId === d.id);
    const done = ps.filter(p => p.status === 'done').length;
    const err = ps.filter(p => p.status === 'error').length;
    const pct = ps.length ? Math.round(done / ps.length * 100) : 0;
    h += `<button class="doc-item" data-act="open-doc" data-id="${d.id}">
      <b>${esc(d.name)}</b>
      <span class="muted small">${ps.length} trang · ${done} đã dịch${err ? ` · <span style="color:var(--err)">${err} lỗi</span>` : ''} · ${fmtDate(d.updatedAt)}</span>
      <div class="progress"><i style="width:${pct}%"></i></div></button>`;
  }
  h += `<div style="height:8px"></div><button class="btn block" data-act="import">Nhập bản sao lưu (.json)</button>
    <p class="muted small center" style="margin-top:18px">Dữ liệu lưu trên thiết bị này. Ảnh chỉ được gửi tới Google Gemini khi dịch.<br>Phiên bản ${APP_VERSION}</p>`;
  return h;
}

function usageLine(u, pages) {
  u = u || {};
  const paid = pages.filter(p => p.status === 'done' && !p.reused && p.usage);
  const reused = pages.filter(p => p.reused).length;
  const avg = paid.length ? Math.round(paid.reduce((s, p) => s + p.usage.in + p.usage.out, 0) / paid.length) : 0;
  return `<div class="muted small">Token đã dùng: ${fmtNum(u.in)} vào · ${fmtNum(u.out)} ra`
    + (u.cached ? ` · ${fmtNum(u.cached)} vào được dùng lại từ cache (giá thấp hơn)` : '')
    + (u.think ? ` · ${fmtNum(u.think)} suy luận` : '')
    + (avg ? ` · trung bình ~${fmtNum(avg)}/trang` : '')
    + (reused ? ` · ${reused} trang trùng dùng lại bản dịch (0 token)` : '') + '</div>';
}

async function viewDoc() {
  const doc = await DB.get('docs', state.docId);
  if (!doc) return { html: '<p class="pad center muted">Tài liệu không còn tồn tại.</p>', title: 'Không tìm thấy' };
  const pages = await DB.pagesOf(doc.id);
  const c = s => pages.filter(p => p.status === s).length;
  const done = c('done'), err = c('error'), wait = c('pending') + c('working');
  let h = '';
  if (Queue.blocked && (wait || err)) {
    h += `<div class="banner err"><b>Đã tạm dừng dịch.</b><div class="err-text small">${esc(Queue.blocked)}</div>
      <div class="row" style="margin-top:8px"><button class="btn" data-act="settings">Cài đặt</button><button class="btn amber" data-act="retry-errors">Tiếp tục dịch</button></div></div>`;
  } else if (!S.apiKey && pages.length) {
    h += `<div class="banner">Chưa có API key nên chưa dịch được. <button class="btn amber" data-act="settings">Nhập API key</button></div>`;
  }
  h += `<div class="card"><div class="stats">
      <span>${pages.length} trang</span><span class="ok">✔ ${done} đã dịch</span>
      ${wait ? `<span>⏳ ${wait} đang chờ</span>` : ''}${err ? `<span class="err">✖ ${err} lỗi</span>` : ''}
    </div>${usageLine(doc.usage, pages)}
    ${wait && !Queue.blocked ? `<div class="small" style="margin-top:6px">⏱ <span class="eta" id="eta">${esc(etaText(await queueSnapshot(doc.id)))}</span></div>
      <div class="muted small">Giữ app mở trong lúc dịch.</div>` : ''}
    ${!wait && doc.lastRun ? `<div class="muted small" style="margin-top:6px">⏱ Lần dịch gần nhất: ${doc.lastRun.pages} trang trong ${fmtDur(doc.lastRun.ms)}.</div>` : ''}</div>
    <div class="row"><button class="btn primary" data-act="camera">📷 Chụp trang</button><button class="btn" data-act="gallery">🖼 Chọn ảnh</button></div>
    <div class="row" style="margin-top:8px"><button class="btn" data-act="export" ${done ? '' : 'disabled'}>📄 Xuất Word</button><button class="btn" data-act="qa" ${done ? '' : 'disabled'}>💬 Hỏi đáp</button><button class="btn" data-act="doc-menu">⋯ Khác</button></div>`;
  if (!pages.length) h += `<p class="muted center pad">Chưa có trang nào. Bấm <b>Chụp trang</b> để chụp từng trang, hoặc <b>Chọn ảnh</b> để chọn nhiều ảnh đã chụp.<br><span class="small">Mẹo: chụp thẳng, đủ sáng, mỗi ảnh một trang.</span></p>`;
  h += '<div class="grid">';
  const badge = { done: '✔', error: '✖', working: '…', pending: '⏳' };
  pages.forEach((p, i) => {
    h += `<button class="thumb st-${p.status}" data-act="open-page" data-id="${p.id}">
      <img src="${p.thumb}" alt="Trang ${i + 1}" loading="lazy"><span class="no">${i + 1}</span><span class="badge">${badge[p.status] || ''}</span>
      ${p.result && p.result.page_title ? `<span class="ttl">${esc(p.result.page_title)}</span>` : ''}</button>`;
  });
  h += '</div>';
  return { html: h, title: doc.name };
}

async function viewPage() {
  const page = await DB.get('pages', state.pageId);
  if (!page) return { html: '<p class="pad center muted">Trang đã bị xoá.</p>', title: 'Trang' };
  const pages = await DB.pagesOf(page.docId);
  const idx = pages.findIndex(p => p.id === page.id);
  if (pageImgUrl) URL.revokeObjectURL(pageImgUrl);
  pageImgUrl = URL.createObjectURL(page.image);
  const r = page.result;
  const showOrig = localStorage.getItem('dtl.showOrig') === '1';
  const collapsed = localStorage.getItem('dtl.imgCollapsed') === '1';

  let body = '';
  if (page.status === 'pending') body = '<p class="muted">⏳ Đang chờ dịch...</p>';
  else if (page.status === 'working') body = `<p class="muted">… Gemini đang đọc và dịch trang này. <span id="pvElapsed">Thường mất ~${fmtDur(Timing.perPage())}.</span></p>`;
  else if (page.status === 'error') body = `<div class="banner err"><b>Dịch lỗi</b><div class="err-text small">${esc(page.error)}</div></div>`;
  if (r) {
    if (page.status !== 'done') body += '<p class="muted small">Bản dịch trước đó:</p>';
    if (!r.blocks.length) body += `<p class="muted"><i>${esc(r.summary || 'Trang không có chữ.')}</i></p>`;
    r.blocks.forEach((b, i) => {
      if (b.type === 'table') {
        const tr = b.table_translated.length ? b.table_translated : b.table_original;
        body += `<div class="blk blk-table">
          ${b.original ? `<div class="orig">${esc(b.original)}</div>` : ''}
          ${b.translated || b.original ? `<div class="tr" contenteditable="plaintext-only" data-edit="t" data-i="${i}"><b>${esc(b.translated)}</b></div>` : ''}
          <div class="tbl-wrap"><table>${tr.map((row, ri) => `<tr>${row.map((cv, ci) => `<td><span class="o">${esc((b.table_original[ri] || [])[ci] || '')}</span><div contenteditable="plaintext-only" data-edit="cell" data-i="${i}" data-r="${ri}" data-c="${ci}">${esc(cv)}</div></td>`).join('')}</tr>`).join('')}</table></div></div>`;
      } else if (b.type === 'figure') {
        body += `<div class="blk blk-figure"><img data-fig="${i}" alt="Hình minh hoạ">
          <div class="fig-tools">
            <button class="btn" data-act="fig-edit" data-i="${i}">✂ Chỉnh khung</button>
            <button class="btn" data-act="fig-move" data-i="${i}" data-d="-1" aria-label="Lên">↑</button>
            <button class="btn" data-act="fig-move" data-i="${i}" data-d="1" aria-label="Xuống">↓</button>
            <button class="btn danger" data-act="fig-del" data-i="${i}">Bỏ hình</button>
          </div></div>`;
      } else if (b.type === 'formula') {
        body += `<div class="blk blk-formula"><div class="math math-disp" data-prev="${i}">${TEX.html(b.latex)}</div>
          <div class="tex" contenteditable="plaintext-only" data-edit="tex" data-i="${i}" spellcheck="false" title="Mã LaTeX của công thức – bấm để sửa">${esc(b.latex)}</div></div>`;
      } else {
        const inl = TEX.hasInline(b.translated);
        body += `<div class="blk blk-${b.type}"><div class="orig">${esc(b.original)}</div>
          ${inl ? `<div class="m-prev" data-prev="${i}">${TEX.inlineHtml(b.translated)}</div>` : ''}
          <div class="tr${inl ? ' tr-src' : ''}" contenteditable="plaintext-only" data-edit="t" data-i="${i}">${esc(b.translated)}</div></div>`;
      }
    });
    const u = page.usage;
    body += `<p class="muted small" style="margin-top:14px">${page.edited ? 'Đã chỉnh sửa tay · ' : ''}Bấm vào chữ để sửa. Model: ${esc(page.model || '')}`
      + (page.reused ? ' · dùng lại bản dịch của ảnh trùng (0 token)' : u ? ` · ${fmtNum(u.in)} token vào, ${fmtNum(u.out)} ra` : '') + '</p>';
  }

  const html = `<div class="page-view">
    <div class="pv-image ${collapsed ? 'collapsed' : ''}">
      <img src="${pageImgUrl}" alt="Ảnh trang ${idx + 1}" data-act="zoom">
      <div class="pv-tools">
        <button class="btn" data-act="toggle-img">${collapsed ? 'Hiện ảnh' : 'Ẩn ảnh'}</button>
        <button class="btn" data-act="zoom">Phóng to</button>
        <button class="btn" data-act="crop">✂ Cắt &amp; nắn</button>
        <button class="btn" data-act="rotate">Xoay ↻</button>
      </div>
    </div>
    <div class="pv-text ${showOrig ? 'show-orig' : ''}">
      <div class="pv-head"><h2>Trang ${idx + 1}/${pages.length}</h2>
        ${hasOriginal(r) ? `<label class="switch"><input type="checkbox" data-act="toggle-orig" ${showOrig ? 'checked' : ''}> Hiện bản gốc</label>` : ''}</div>
      ${r && r.page_title ? `<div class="muted" style="margin-bottom:8px">${esc(r.page_title)}</div>` : ''}
      ${body}
      <div class="row" style="margin-top:12px">
        <button class="btn" data-act="retranslate">↻ Dịch lại</button>
        <button class="btn" data-act="copy" ${r ? '' : 'disabled'}>Sao chép</button>
        <button class="btn" data-act="fig-add" ${r ? '' : 'disabled'}>＋ Thêm hình</button>
        <button class="btn" data-act="page-menu">⋯ Khác</button>
      </div>
      <div class="pv-nav">
        <button class="btn" data-act="goto" data-id="${idx > 0 ? pages[idx - 1].id : ''}" ${idx > 0 ? '' : 'disabled'}>← Trang trước</button>
        <button class="btn" data-act="goto" data-id="${idx < pages.length - 1 ? pages[idx + 1].id : ''}" ${idx < pages.length - 1 ? '' : 'disabled'}>Trang sau →</button>
      </div>
    </div></div>`;
  const doc = await DB.get('docs', page.docId);
  return { html, title: doc ? doc.name : 'Trang' };
}

async function viewQA() {
  const doc = await DB.get('docs', state.docId);
  if (!doc) return { html: '<p class="pad">Không tìm thấy tài liệu.</p>', title: 'Hỏi đáp' };
  const qa = doc.qa || [];
  let h = `<div class="card small muted">Hỏi về nội dung các trang <b>đã dịch</b>. Câu trả lời có ghi số trang để bạn mở lại ảnh gốc đối chiếu.</div>`;
  for (const x of qa) h += `<div class="qa-item"><div class="qa-q">${esc(x.q)}</div><div class="qa-a">${md(x.a)}`
    + (x.tokens ? `<div class="muted small">${x.partial ? `Tra trong ${x.pages} trang liên quan nhất · ` : ''}${fmtNum(x.tokens)} token</div>` : '') + '</div></div>';
  if (!qa.length) h += `<div class="chips">
    ${['Tóm tắt nội dung chính của tài liệu', 'Liệt kê các thông số kỹ thuật chính', 'Lịch và hạng mục bảo dưỡng định kỳ', 'Các cảnh báo an toàn quan trọng', 'Áp suất cài đặt các van là bao nhiêu?']
      .map(s => `<button class="chip" data-act="qa-chip">${esc(s)}</button>`).join('')}</div>`;
  h += `<form id="qaForm"><textarea class="in" id="qaInput" placeholder="Nhập câu hỏi... ví dụ: Thay dầu thủy lực sau bao nhiêu giờ?"></textarea>
    <div class="row" style="margin-top:8px"><button class="btn primary" type="submit">Hỏi</button>${qa.length ? '<button class="btn" type="button" data-act="qa-clear">Xoá lịch sử</button>' : ''}</div></form>`;
  return { html: h, title: 'Hỏi đáp · ' + doc.name };
}

function viewSettings() {
  const h = `
  <div class="card">
    <label class="f" for="sKey">API key Gemini</label>
    <div class="inline"><input class="in" id="sKey" type="password" autocomplete="off" value="${esc(S.apiKey)}" placeholder="AIza..."><button class="btn" type="button" id="sKeyShow">Hiện</button></div>
    <div class="hint">Lấy key miễn phí tại <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a>. Key chỉ lưu trên thiết bị này.</div>
    <button class="btn" type="button" id="sTest" style="margin-top:8px">Kiểm tra key &amp; tải danh sách model</button>
    <div id="sTestOut" class="small" style="margin-top:6px"></div>

    <label class="f" for="sModel">Model dịch</label>
    <input class="in" id="sModel" list="modelList" value="${esc(S.model)}">
    <datalist id="modelList"></datalist>
    <div class="hint">Mặc định <code>gemini-flash-latest</code> (nhanh, rẻ). Trang mờ, nhiều bảng/sơ đồ: chọn bản "Pro".</div>

    <label class="f" for="sQaModel">Model hỏi đáp</label>
    <input class="in" id="sQaModel" list="modelList" value="${esc(S.qaModel)}" placeholder="Để trống = dùng model dịch">

    <label class="f" for="sLang">Dịch sang</label>
    <input class="in" id="sLang" value="${esc(S.targetLang)}">

    <label class="f" for="sDomain">Lĩnh vực tài liệu</label>
    <input class="in" id="sDomain" value="${esc(S.domain)}">
    <div class="hint">Giúp Gemini chọn đúng thuật ngữ chuyên ngành.</div>

    <label class="f" for="sGloss">Bảng thuật ngữ (mỗi dòng: gốc = dịch)</label>
    <textarea class="in mono" id="sGloss">${esc(S.glossary)}</textarea>
    <button class="btn" type="button" id="sGlossReset" style="margin-top:6px">Khôi phục bảng mặc định</button>

    <h3 style="margin:22px 0 4px">Xử lý ảnh trên máy (không tốn token)</h3>
    <fieldset class="opt">
      <label><input type="checkbox" id="sAutoCrop" ${S.autoCrop !== false ? 'checked' : ''}> <span><b>Tự cắt sát trang &amp; nắn phẳng</b><br><span class="small muted">Bỏ phần bìa kẹp, mặt bàn; nắn trang chụp nghiêng. Chữ rõ hơn với cùng số token. Chỉnh tay bằng nút "Cắt &amp; nắn".</span></span></label>
      <label><input type="checkbox" id="sEnhance" ${S.enhance !== false ? 'checked' : ''}> <span><b>Khử bóng, làm rõ chữ</b><br><span class="small muted">Cân bằng ánh đèn không đều, nền giấy sáng đều, chữ đậm hơn.</span></span></label>
    </fieldset>

    <h3 style="margin:22px 0 4px">Nội dung dịch</h3>
    <fieldset class="opt"><label><input type="checkbox" id="sSkipBp" ${S.skipBoilerplate !== false ? 'checked' : ''}> <span><b>Bỏ qua đầu trang &amp; chân trang lặp lại</b><br><span class="small muted">Không dịch tên/logo hãng, địa chỉ, điện thoại, email, "Subject to technical modifications", ngày phiên bản... lặp lại ở mọi trang. Bản dịch và file Word gọn hơn, tốn ít token hơn.</span></span></label></fieldset>

    <h3 style="margin:22px 0 4px">Tiết kiệm token</h3>
    <fieldset class="opt">
      <label><input type="radio" name="sMode" value="eco" ${S.eco ? 'checked' : ''}> <span><b>Tiết kiệm (khuyên dùng)</b><br><span class="small muted">AI chỉ trả bản dịch, không chép lại chữ gốc. Giảm khoảng một nửa token đầu ra. Đối chiếu số liệu bằng ảnh gốc. Không xuất được Word song ngữ.</span></span></label>
      <label><input type="radio" name="sMode" value="full" ${S.eco ? '' : 'checked'}> <span><b>Song ngữ đầy đủ</b><br><span class="small muted">AI chép cả chữ gốc lẫn bản dịch. Xuất được Word song ngữ, tốn token đầu ra gấp khoảng 2 lần.</span></span></label>
    </fieldset>
    <fieldset class="opt"><label><input type="checkbox" id="sLowThink" ${S.lowThinking ? 'checked' : ''}> <span><b>Giảm "suy luận" của AI</b><br><span class="small muted">Đọc và dịch trang không cần suy luận dài. Token suy luận tính giá như token đầu ra. Tool tự dò mức thấp nhất mà model cho phép.</span></span></label></fieldset>

    <label class="f" for="sMediaRes">Độ phân giải ảnh cho AI</label>
    <select class="in" id="sMediaRes">
      ${[['', 'Mặc định của model – chính xác nhất'], ['MEDIA_RESOLUTION_MEDIUM', 'Trung bình – ít token ảnh hơn, hợp ảnh chụp rõ nét'], ['MEDIA_RESOLUTION_HIGH', 'Cao – chữ rất nhỏ, bản vẽ chi tiết']]
        .map(([v, l]) => `<option value="${v}" ${S.mediaRes === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select>
    <div class="hint">Không phải model nào cũng hỗ trợ tuỳ chọn này. Nếu báo lỗi, chọn lại "Mặc định".</div>

    <label class="f" for="sMaxSide">Độ phân giải ảnh gửi đi</label>
    <select class="in" id="sMaxSide">
      ${[[1600, '1600 px – nhanh, tốn ít dung lượng'], [2000, '2000 px – khuyên dùng'], [2600, '2600 px – chữ rất nhỏ, bảng dày đặc']]
        .map(([v, l]) => `<option value="${v}" ${Number(S.maxSide) === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select>
    <div class="hint">Áp dụng cho ảnh chụp mới.</div>

    <label class="f" for="sConc">Số trang dịch cùng lúc</label>
    <select class="in" id="sConc">
      ${[1, 2, 3, 4, 5].map(v => `<option value="${v}" ${Number(S.concurrency) === v ? 'selected' : ''}>${v}${v === 3 ? ' – khuyên dùng' : v === 1 ? ' – chậm nhất' : v >= 4 ? ' – nhanh, hợp key trả phí' : ''}</option>`).join('')}
    </select>
    <div class="hint">Càng nhiều càng nhanh. Nếu Google báo quá tải, tool tự giảm số luồng rồi tăng lại sau – không cần chỉnh tay.</div>

    <div class="row" style="margin-top:16px"><button class="btn primary" type="button" id="sSave">Lưu cài đặt</button></div>
  </div>
  <div class="card small">
    <b>Bảo mật:</b> với key thuộc gói <b>miễn phí</b>, Google có thể dùng dữ liệu gửi lên để cải thiện sản phẩm.
    Tài liệu nội bộ/đối tác nên dùng key của project đã bật thanh toán (billing) – khi đó dữ liệu không bị dùng để huấn luyện.
    <div id="sStorage" class="muted" style="margin-top:8px"></div>
  </div>`;
  return { html: h, title: 'Cài đặt' };
}

function bindSettings() {
  $('#sKeyShow').onclick = () => { const k = $('#sKey'); k.type = k.type === 'password' ? 'text' : 'password'; };
  $('#sGlossReset').onclick = () => { if (confirm('Thay bảng thuật ngữ hiện tại bằng bảng mặc định?')) $('#sGloss').value = DEFAULT_GLOSSARY; };
  $('#sTest').onclick = async () => {
    const out = $('#sTestOut');
    const key = $('#sKey').value.trim();
    if (!key) { out.innerHTML = '<span style="color:var(--err)">Chưa nhập key.</span>'; return; }
    out.textContent = 'Đang kiểm tra...';
    try {
      const models = await listModels(key);
      $('#modelList').innerHTML = models.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
      out.innerHTML = `<span style="color:var(--ok)">✔ Key hợp lệ.</span> Có ${models.length} model dùng được – bấm vào ô Model để chọn.`;
    } catch (e) { out.innerHTML = `<span style="color:var(--err)">${esc(e.message)}</span>`; }
  };
  $('#sSave').onclick = () => {
    S.apiKey = $('#sKey').value.trim();
    S.model = cleanModel($('#sModel').value) || DEFAULTS.model;
    S.qaModel = cleanModel($('#sQaModel').value);
    S.targetLang = $('#sLang').value.trim() || DEFAULTS.targetLang;
    S.domain = $('#sDomain').value.trim();
    S.glossary = $('#sGloss').value;
    S.maxSide = Number($('#sMaxSide').value) || 2000;
    S.concurrency = Number($('#sConc').value) || 2;
    S.eco = document.querySelector('input[name=sMode]:checked').value === 'eco';
    S.lowThinking = $('#sLowThink').checked;
    S.mediaRes = $('#sMediaRes').value;
    S.autoCrop = $('#sAutoCrop').checked;
    S.enhance = $('#sEnhance').checked;
    S.skipBoilerplate = $('#sSkipBp').checked;
    saveSettings();
    Queue.limit = 0; // áp dụng số luồng mới
    Queue.blocked = '';
    toast('Đã lưu cài đặt.');
    Queue.kick();
    history.back();
  };
  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(e => {
      const el = $('#sStorage');
      if (el) el.textContent = `Dung lượng đang dùng: ${(e.usage / 1048576).toFixed(1)} MB / khả dụng ~${(e.quota / 1073741824).toFixed(1)} GB`;
    }).catch(() => {});
  }
}

/* =========================================================================
 * Xử lý sự kiện
 * ========================================================================= */
$('#view').addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  try {
    switch (act) {
      case 'settings': return nav({ view: 'settings', docId: state.docId });
      case 'new-doc': {
        const name = (prompt('Tên bộ tài liệu (ví dụ: Müller MS-50 H3 – Service manual):') || '').trim();
        if (!name) return;
        const d = await createDoc(name);
        return nav({ view: 'doc', docId: d.id });
      }
      case 'open-doc': return nav({ view: 'doc', docId: el.dataset.id });
      case 'import': $('#fileBackup').value = ''; return $('#fileBackup').click();
      case 'camera': $('#fileCamera').value = ''; return $('#fileCamera').click();
      case 'gallery': $('#fileGallery').value = ''; return $('#fileGallery').click();
      case 'open-page': return nav({ view: 'page', docId: state.docId, pageId: el.dataset.id });
      case 'goto':
        if (!el.dataset.id) return;
        state = { view: 'page', docId: state.docId, pageId: el.dataset.id };
        history.replaceState(state, '');
        await render(); window.scrollTo(0, 0); return;
      case 'qa': return nav({ view: 'qa', docId: state.docId });
      case 'export': return openExport(state.docId);
      case 'doc-menu': return openDocMenu(state.docId);
      case 'retry-errors': {
        const ps = (await DB.pagesOf(state.docId)).filter(p => p.status === 'error');
        Queue.blocked = '';
        await requeue(ps); return render();
      }
      case 'zoom': if (pageImgUrl) openViewer(pageImgUrl); return;
      case 'toggle-img': {
        const c = localStorage.getItem('dtl.imgCollapsed') === '1';
        localStorage.setItem('dtl.imgCollapsed', c ? '0' : '1');
        return render();
      }
      case 'rotate': {
        const p = await DB.get('pages', state.pageId);
        showBusy('Đang xoay ảnh...');
        try {
          const r = await processedPage(await ImgProc.run('rerender', p.orig || p.image, p.quad || null, 90, imgOpts()));
          Object.assign(p, r, { orig: r.orig || p.orig, quad: r.quad, srcHash: null });
          await DB.put('pages', p);
        } finally { hideBusy(); }
        if (p.status === 'done') toast('Đã xoay. Bấm "Dịch lại" để dịch theo ảnh mới' + (pageHasFigures(p) ? ' (vị trí hình minh hoạ cũng được xác định lại).' : '.'), 5000);
        return render();
      }
      case 'crop': {
        const p = await DB.get('pages', state.pageId);
        const quad = await Cropper.open({ blob: p.orig || p.image, quad: p.quad, mode: 'quad', title: 'Kéo 4 góc vào đúng mép tờ giấy. Trang sẽ được nắn phẳng.' });
        if (!quad) return;
        showBusy('Đang cắt và nắn trang...');
        try {
          const r = await processedPage(await ImgProc.run('rerender', p.orig || p.image, quad, 0, imgOpts()));
          Object.assign(p, r, { orig: p.orig || p.image, quad: r.quad, srcHash: null });
          await DB.put('pages', p);
        } finally { hideBusy(); }
        if (p.status === 'done') toast('Đã cắt lại trang. Bấm "Dịch lại" nếu bản dịch cũ chưa tốt' + (pageHasFigures(p) ? ' – cần dịch lại để xác định đúng vị trí hình minh hoạ.' : '.'), 5000);
        return render();
      }
      case 'fig-edit':
      case 'fig-add': {
        const p = await DB.get('pages', state.pageId);
        if (!p.result) return;
        const i = Number(el.dataset.i);
        const old = act === 'fig-edit' ? p.result.blocks[i] : null;
        const q = await Cropper.open({
          blob: p.image, mode: 'rect',
          quad: old && old.box ? boxToQuad(old.box) : [[0.2, 0.3], [0.8, 0.3], [0.8, 0.6], [0.2, 0.6]],
          title: 'Kéo các góc để khung ôm trọn hình minh hoạ.',
        });
        if (!q) return;
        const box = quadToBox(q);
        if (!box) return toast('Khung quá nhỏ.');
        const fresh = await DB.get('pages', state.pageId);
        if (old) fresh.result.blocks[i].box = box;
        else {
          // Chèn hình mới theo vị trí dọc: sau hình gần nhất phía trên, nếu không có thì cuối trang
          const blocks = fresh.result.blocks;
          let at = blocks.length;
          const above = blocks.map((b, j) => ({ b, j })).filter(x => x.b.type === 'figure' && x.b.box && x.b.box[0] <= box[0]);
          if (above.length) at = above[above.length - 1].j + 1;
          else if (blocks.some(b => b.type === 'figure' && b.box)) at = blocks.findIndex(b => b.type === 'figure' && b.box);
          blocks.splice(at, 0, { type: 'figure', original: '', translated: '', table_original: [], table_translated: [], box });
          toast('Đã thêm hình. Dùng nút ↑ ↓ để đặt đúng vị trí trong nội dung.', 4500);
        }
        fresh.edited = true;
        await DB.put('pages', fresh);
        return render();
      }
      case 'fig-move': {
        const p = await DB.get('pages', state.pageId);
        const i = Number(el.dataset.i), j = i + Number(el.dataset.d), bl = p.result.blocks;
        if (j < 0 || j >= bl.length) return;
        [bl[i], bl[j]] = [bl[j], bl[i]];
        p.edited = true;
        await DB.put('pages', p);
        return render();
      }
      case 'fig-del': {
        if (!confirm('Bỏ hình này khỏi bản dịch?')) return;
        const p = await DB.get('pages', state.pageId);
        p.result.blocks.splice(Number(el.dataset.i), 1);
        p.edited = true;
        await DB.put('pages', p);
        return render();
      }
      case 'retranslate': {
        const p = await DB.get('pages', state.pageId);
        if (p.status === 'working') return toast('Trang đang được dịch.');
        if (p.edited && !confirm('Trang này đã được sửa tay. Dịch lại sẽ ghi đè phần đã sửa. Tiếp tục?')) return;
        await requeue([p], true);
        return render();
      }
      case 'copy': {
        const p = await DB.get('pages', state.pageId);
        await navigator.clipboard.writeText(pageToText(p.result));
        return toast('Đã sao chép bản dịch trang.');
      }
      case 'page-menu': return openPageMenu(state.pageId);
      case 'qa-chip': $('#qaInput').value = el.textContent; return $('#qaInput').focus();
      case 'qa-clear': {
        if (!confirm('Xoá toàn bộ lịch sử hỏi đáp của tài liệu này?')) return;
        await touchDoc(state.docId, { qa: [] }); return render();
      }
    }
  } catch (err) { hideBusy(); toast('Lỗi: ' + err.message, 5000); }
});

$('#view').addEventListener('change', e => {
  if (e.target.dataset.act === 'toggle-orig') {
    localStorage.setItem('dtl.showOrig', e.target.checked ? '1' : '0');
    $('.pv-text').classList.toggle('show-orig', e.target.checked);
  }
});

// Lưu chỉnh sửa tay khi rời ô. Các lần lưu chạy nối tiếp nhau để không ghi đè lẫn nhau.
let saveChain = Promise.resolve();
async function saveEdit(pageId, edit) {
  const p = await DB.get('pages', pageId);
  if (!p || !p.result) return;
  const b = p.result.blocks[edit.i];
  if (!b) return;
  if (edit.kind === 't') {
    if (b.translated === edit.val) return;
    b.translated = edit.val;
  } else if (edit.kind === 'tex') {
    if (b.latex === edit.val) return;
    b.latex = edit.val;
  } else {
    if (!b.table_translated.length) b.table_translated = b.table_original.map(r => [...r]);
    if (!b.table_translated[edit.r]) return;
    if (b.table_translated[edit.r][edit.c] === edit.val) return;
    b.table_translated[edit.r][edit.c] = edit.val;
  }
  p.edited = true;
  await DB.put('pages', p);
  toast('Đã lưu chỉnh sửa.', 1500);
}
// Xem trước công thức ngay khi đang sửa
$('#view').addEventListener('input', e => {
  const el = e.target.closest && e.target.closest('[data-edit]');
  if (!el || state.view !== 'page') return;
  const prev = el.parentElement.querySelector(`[data-prev="${el.dataset.i}"]`);
  if (!prev) return;
  const v = el.innerText;
  prev.innerHTML = el.dataset.edit === 'tex' ? TEX.html(v) : TEX.inlineHtml(v);
});
$('#view').addEventListener('focusout', e => {
  const el = e.target.closest && e.target.closest('[data-edit]');
  if (!el || state.view !== 'page') return;
  // Đọc giá trị ngay (trước khi giao diện có thể bị vẽ lại), rồi xếp hàng lưu
  const edit = { kind: el.dataset.edit, i: Number(el.dataset.i), r: Number(el.dataset.r), c: Number(el.dataset.c), val: el.innerText.replace(/\n$/, '') };
  const pageId = state.pageId;
  saveChain = saveChain.then(() => saveEdit(pageId, edit)).catch(err => toast('Lỗi lưu: ' + err.message, 5000));
});

$('#view').addEventListener('submit', async e => {
  if (e.target.id !== 'qaForm') return;
  e.preventDefault();
  const q = $('#qaInput').value.trim();
  if (!q) return;
  showBusy('Gemini đang đọc tài liệu để trả lời...');
  try { await askDoc(state.docId, q); await render(); window.scrollTo(0, document.body.scrollHeight); }
  catch (err) { toast('Lỗi: ' + err.message, 6000); }
  finally { hideBusy(); }
});

$('#fileCamera').addEventListener('change', e => { if (e.target.files.length && state.docId) addFiles(state.docId, e.target.files); });
$('#fileGallery').addEventListener('change', e => { if (e.target.files.length && state.docId) addFiles(state.docId, e.target.files); });
$('#fileBackup').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f) return;
  showBusy('Đang nhập bản sao lưu...');
  try { const id = await restoreBackup(f); hideBusy(); toast('Đã nhập xong.'); nav({ view: 'doc', docId: id }); Queue.kick(); }
  catch (err) { hideBusy(); toast('Lỗi nhập: ' + err.message, 6000); }
});

/* ---------- các hộp thoại ---------- */
async function openExport(docId) {
  const canBi = (await DB.pagesOf(docId)).some(p => p.status === 'done' && hasOriginal(p.result));
  let xp = { ...EXPORT_DEFAULTS };
  try { xp = { ...xp, ...JSON.parse(localStorage.getItem('dtl.export') || '{}') }; } catch { /* mặc định */ }
  openModal(`<h3>Xuất file Word</h3>
    <fieldset class="opt">
      <label><input type="radio" name="xMode" value="tr" checked> <span><b>Chỉ bản dịch</b><br><span class="small muted">Đọc như tài liệu tiếng Việt</span></span></label>
      <label><input type="radio" name="xMode" value="bi" ${canBi ? '' : 'disabled'}> <span><b>Song ngữ</b><br><span class="small muted">${canBi
        ? 'Bảng 2 cột: bản gốc | bản dịch'
        : 'Không dùng được: các trang dịch ở chế độ Tiết kiệm nên không lưu chữ gốc. Muốn có song ngữ: chọn "Song ngữ đầy đủ" trong Cài đặt, rồi Dịch lại.'}</span></span></label>
    </fieldset>
    <fieldset class="opt">
      <label><input type="checkbox" id="xFig" ${xp.figures ? 'checked' : ''}> <span><b>Chèn hình minh hoạ</b> vào đúng vị trí trong nội dung</span></label>
      <label><input type="checkbox" id="xImg" ${xp.pageImages ? 'checked' : ''}> <span>Kèm ảnh toàn trang gốc (file nặng hơn)</span></label>
      <label><input type="checkbox" id="xBreak" ${xp.breakPerPage ? 'checked' : ''}> <span>Mỗi trang gốc bắt đầu một trang mới</span></label>
    </fieldset>
    <label class="f" for="xLayout">Lề trang (khổ A4)</label>
    <select class="in" id="xLayout">${Object.entries(DOC_LAYOUTS).map(([k, v]) => `<option value="${k}" ${xp.layout === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>
    <label class="f" for="xFont">Phông chữ</label>
    <select class="in" id="xFont">${Object.entries(DOC_FONTS).map(([k, v]) => `<option value="${k}" ${xp.font === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>
    <div class="hint">Nội dung căn đều hai bên, giãn dòng 1,2, có số trang ở chân trang.</div>
    <div id="xOut"></div>
    <div class="row" style="margin-top:10px"><button class="btn primary" data-m="build">Tạo file</button><button class="btn" data-m="close">Đóng</button></div>`,
  async (m, btn, card) => {
    if (m === 'build') {
      btn.disabled = true;
      const out = card.querySelector('#xOut');
      out.innerHTML = '<p class="muted">Đang tạo file...</p>';
      try {
        const bilingual = card.querySelector('input[name=xMode]:checked').value === 'bi';
        const opts = {
          bilingual,
          figures: card.querySelector('#xFig').checked,
          pageImages: card.querySelector('#xImg').checked,
          breakPerPage: card.querySelector('#xBreak').checked,
          layout: card.querySelector('#xLayout').value,
          font: card.querySelector('#xFont').value,
        };
        localStorage.setItem('dtl.export', JSON.stringify(opts));
        const blob = await buildDocx(docId, opts);
        const doc = await DB.get('docs', docId);
        card._file = { blob, name: `${safeName(doc.name)}${bilingual ? ' - song ngu' : ' - ban dich'}.docx` };
        out.innerHTML = `<p style="color:var(--ok)">✔ File đã sẵn sàng (${(blob.size / 1048576).toFixed(1)} MB).</p>
          <div class="row"><button class="btn amber" data-m="dl">⬇ Tải về</button><button class="btn" data-m="share">Chia sẻ (Zalo, email...)</button></div>`;
      } catch (e) { out.innerHTML = `<p class="err-text">Lỗi: ${esc(e.message)}</p>`; }
      btn.disabled = false;
    } else if (m === 'dl' && card._file) {
      downloadBlob(card._file.blob, card._file.name); toast('Đã lưu vào thư mục Tải xuống (Download).');
    } else if (m === 'share' && card._file) {
      if (!(await shareBlob(card._file.blob, card._file.name))) { downloadBlob(card._file.blob, card._file.name); toast('Thiết bị không hỗ trợ chia sẻ file – đã tải về thay thế.'); }
    }
  });
}

function openDocMenu(docId) {
  openModal(`<h3>Tuỳ chọn tài liệu</h3><div class="menu-list">
    <button class="btn" data-m="rename">✎ Đổi tên</button>
    <button class="btn" data-m="retry">↻ Dịch lại các trang lỗi</button>
    <button class="btn" data-m="retry-all">↻ Dịch lại toàn bộ</button>
    <button class="btn" data-m="backup">⬇ Sao lưu (.json) – để chuyển sang máy khác</button>
    <button class="btn danger" data-m="delete">🗑 Xoá bộ tài liệu</button>
    <button class="btn" data-m="close">Đóng</button></div>`,
  async m => {
    const pages = await DB.pagesOf(docId);
    if (m === 'rename') {
      const d = await DB.get('docs', docId);
      const name = (prompt('Tên mới:', d.name) || '').trim();
      if (name) await touchDoc(docId, { name });
      dismiss(); setTimeout(render, 50);
    } else if (m === 'retry') {
      await requeue(pages.filter(p => p.status === 'error')); dismiss(); setTimeout(render, 50);
    } else if (m === 'retry-all') {
      if (!confirm(`Dịch lại toàn bộ ${pages.length} trang? Các chỉnh sửa tay sẽ bị ghi đè.`)) return;
      await requeue(pages.filter(p => p.status !== 'working'), true); dismiss(); setTimeout(render, 50);
    } else if (m === 'backup') {
      showBusy('Đang tạo bản sao lưu...');
      try {
        const d = await DB.get('docs', docId);
        const blob = await backupDoc(docId);
        const name = `${safeName(d.name)}.dtl.json`;
        if (!(await shareBlob(blob, name))) downloadBlob(blob, name);
      } finally { hideBusy(); }
    } else if (m === 'delete') {
      if (!confirm(`Xoá vĩnh viễn bộ tài liệu này cùng ${pages.length} trang?`)) return;
      for (const p of pages) await DB.del('pages', p.id);
      await DB.del('docs', docId);
      history.go(-2); // bỏ qua hộp thoại + màn hình tài liệu đã xoá, về danh sách
      toast('Đã xoá.');
    }
  });
}

function openPageMenu(pageId) {
  openModal(`<h3>Tuỳ chọn trang</h3><div class="menu-list">
    <button class="btn" data-m="up">← Chuyển lên trước 1 trang</button>
    <button class="btn" data-m="down">→ Chuyển ra sau 1 trang</button>
    <button class="btn" data-m="copy-both">Sao chép song ngữ</button>
    <button class="btn danger" data-m="delete">🗑 Xoá trang</button>
    <button class="btn" data-m="close">Đóng</button></div>`,
  async m => {
    const p = await DB.get('pages', pageId);
    const pages = await DB.pagesOf(p.docId);
    const i = pages.findIndex(x => x.id === pageId);
    if (m === 'up' || m === 'down') {
      const j = m === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= pages.length) return toast('Không thể di chuyển thêm.');
      const o = pages[j];
      [p.order, o.order] = [o.order, p.order];
      await DB.put('pages', p); await DB.put('pages', o);
      dismiss(); setTimeout(render, 50); toast(`Đã chuyển thành trang ${j + 1}.`);
    } else if (m === 'copy-both') {
      await navigator.clipboard.writeText(pageToText(p.result, 'both')); toast('Đã sao chép.');
    } else if (m === 'delete') {
      if (!confirm('Xoá trang này?')) return;
      await DB.del('pages', pageId);
      await touchDoc(p.docId);
      history.go(-2); // bỏ qua hộp thoại + trang đã xoá, về lưới trang
      toast('Đã xoá trang.');
    }
  });
}

/* =========================================================================
 * Khởi động
 * ========================================================================= */
async function init() {
  ImgProc.init();
  await DB.open();
  // Trang đang dịch dở khi app bị đóng: đưa lại vào hàng đợi
  for (const p of await DB.all('pages')) if (p.status === 'working') { p.status = 'pending'; await DB.put('pages', p); }
  history.replaceState(state, '');
  await render();
  Queue.kick();
  window.addEventListener('online', () => Queue.kick());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { Queue.kick(); Queue.updateWake(); } });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
const APP_READY = init().catch(e => { $('#view').innerHTML = `<div class="banner err">Không khởi động được: ${esc(e.message)}</div>`; });

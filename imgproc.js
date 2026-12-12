'use strict';
/*
 * Xử lý ảnh trang tài liệu (chạy trên máy, 0 token):
 *  - tự nhận khung trang và nắn phẳng trang chụp nghiêng (phép biến đổi phối cảnh),
 *  - khử bóng/ánh đèn không đều, làm rõ chữ,
 *  - thu nhỏ, nén JPEG, tạo ảnh thu nhỏ.
 * Dùng được cả trong Web Worker (nhanh, không làm đơ giao diện) lẫn luồng chính (dự phòng).
 */
const IMG = (() => {
  const mk = (w, h) => {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  };
  const ctx2d = c => c.getContext('2d', { willReadFrequently: true });
  const FULL = [[0, 0], [1, 0], [1, 1], [0, 1]];

  async function decode(blob) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
    catch { return createImageBitmap(blob); }
  }

  // Thu nhỏ (không phóng to) + xoay 0/90/180/270 độ theo chiều kim đồng hồ
  function scaled(src, maxSide, rotate = 0) {
    const k = Math.min(1, maxSide / Math.max(src.width, src.height));
    const w = Math.max(1, Math.round(src.width * k)), h = Math.max(1, Math.round(src.height * k));
    const rot = ((rotate % 360) + 360) % 360;
    const c = rot === 90 || rot === 270 ? mk(h, w) : mk(w, h);
    const g = ctx2d(c);
    g.imageSmoothingQuality = 'high';
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2);
    g.rotate(rot * Math.PI / 180);
    g.drawImage(src, -w / 2, -h / 2, w, h);
    return c;
  }

  function toBlob(c, q = 0.85) {
    if (c.convertToBlob) return c.convertToBlob({ type: 'image/jpeg', quality: q });
    return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('Lỗi nén ảnh'))), 'image/jpeg', q));
  }

  // Sắp 4 điểm thành [trên-trái, trên-phải, dưới-phải, dưới-trái]
  function orderQuad(pts) {
    const by = f => pts.reduce((best, p) => (f(p) > f(best) ? p : best));
    return [by(p => -(p[0] + p[1])), by(p => p[0] - p[1]), by(p => p[0] + p[1]), by(p => p[1] - p[0])].map(p => [p[0], p[1]]);
  }
  // Xoay khung (toạ độ 0..1) theo ảnh xoay 90° chiều kim đồng hồ
  function rotQuad(q, rotate) {
    let pts = q;
    for (let r = ((rotate % 360) + 360) % 360; r > 0; r -= 90) pts = pts.map(([x, y]) => [1 - y, x]);
    return orderQuad(pts);
  }
  const isFull = q => !q || q.every((p, i) => Math.abs(p[0] - FULL[i][0]) < 0.01 && Math.abs(p[1] - FULL[i][1]) < 0.01);

  function boxBlur(a, w, h, r) {
    const t = new Float32Array(a.length);
    for (let y = 0; y < h; y++) {
      let s = 0, n = 0;
      for (let x = -r; x < w + r; x++) {
        if (x + r < w) { s += a[y * w + x + r]; n++; }
        if (x - r - 1 >= 0) { s -= a[y * w + x - r - 1]; n--; }
        if (x >= 0 && x < w) t[y * w + x] = s / n;
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let y = -r; y < h + r; y++) {
        if (y + r < h) { s += t[(y + r) * w + x]; n++; }
        if (y - r - 1 >= 0) { s -= t[(y - r - 1) * w + x]; n--; }
        if (y >= 0 && y < h) a[y * w + x] = s / n;
      }
    }
  }
  function otsu(vals) {
    const hist = new Float64Array(256);
    for (const v of vals) hist[v > 255 ? 255 : v | 0]++;
    const total = vals.length;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 0;
    for (let i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = i; }
    }
    return thr;
  }
  const polyArea = P => Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;

  /* Tự nhận khung trang: lấy màu giấy ở giữa ảnh, loang ra vùng cùng màu,
   * lấy 4 góc ngoài cùng. Trả null nếu trang đã chiếm gần hết ảnh hoặc không chắc chắn. */
  function detectQuad(src) {
    const S = 320, k = S / Math.max(src.width, src.height);
    const w = Math.max(16, Math.round(src.width * k)), h = Math.max(16, Math.round(src.height * k));
    const c = mk(w, h), g = ctx2d(c);
    g.drawImage(src, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    const n = w * h, R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
    for (let i = 0; i < n; i++) { R[i] = d[i * 4]; G[i] = d[i * 4 + 1]; B[i] = d[i * 4 + 2]; }
    for (const a of [R, G, B]) boxBlur(a, w, h, 2);
    // Màu giấy = trung vị vùng giữa ảnh
    const cr = [], cg = [], cb = [];
    for (let y = Math.floor(h * 0.4); y < Math.ceil(h * 0.6); y++)
      for (let x = Math.floor(w * 0.4); x < Math.ceil(w * 0.6); x++) { const i = y * w + x; cr.push(R[i]); cg.push(G[i]); cb.push(B[i]); }
    const med = a => a.sort((p, q) => p - q)[a.length >> 1];
    const mr = med(cr), mg = med(cg), mb = med(cb);
    const D = new Float32Array(n);
    for (let i = 0; i < n; i++) D[i] = Math.hypot(R[i] - mr, G[i] - mg, B[i] - mb);
    const thr = Math.max(30, otsu(D));
    // Loang từ tâm
    let seed = (h >> 1) * w + (w >> 1);
    if (D[seed] >= thr) {
      seed = -1;
      for (let y = Math.floor(h * 0.4); y < h * 0.6 && seed < 0; y++)
        for (let x = Math.floor(w * 0.4); x < w * 0.6; x++) if (D[y * w + x] < thr) { seed = y * w + x; break; }
      if (seed < 0) return null;
    }
    const mask = new Uint8Array(n), stack = [seed];
    mask[seed] = 1;
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i / w) | 0;
      if (x > 0 && !mask[i - 1] && D[i - 1] < thr) { mask[i - 1] = 1; stack.push(i - 1); }
      if (x < w - 1 && !mask[i + 1] && D[i + 1] < thr) { mask[i + 1] = 1; stack.push(i + 1); }
      if (y > 0 && !mask[i - w] && D[i - w] < thr) { mask[i - w] = 1; stack.push(i - w); }
      if (y < h - 1 && !mask[i + w] && D[i + w] < thr) { mask[i + w] = 1; stack.push(i + w); }
    }
    // Diện tích (lấp lỗ theo hàng) + 4 điểm cực trị
    let area = 0;
    let tl = null, tr = null, br = null, bl = null;
    for (let y = 0; y < h; y++) {
      let x0 = -1, x1 = -1;
      for (let x = 0; x < w; x++) if (mask[y * w + x]) { if (x0 < 0) x0 = x; x1 = x; }
      if (x0 < 0) continue;
      area += x1 - x0 + 1;
      for (const x of [x0, x1]) {
        if (!tl || x + y < tl[0] + tl[1]) tl = [x, y];
        if (!br || x + y > br[0] + br[1]) br = [x, y];
        if (!tr || x - y > tr[0] - tr[1]) tr = [x, y];
        if (!bl || x - y < bl[0] - bl[1]) bl = [x, y];
      }
    }
    if (!tl || area < 0.15 * n || area > 0.96 * n) return null;
    const quad = [tl, [tr[0] + 1, tr[1]], [br[0] + 1, br[1] + 1], [bl[0], bl[1] + 1]];
    const qa = polyArea(quad);
    if (qa < 0.15 * n || area / qa < 0.85) return null; // hình dạng không giống trang giấy
    const qn = quad.map(([x, y]) => [Math.min(1, x / w), Math.min(1, y / h)]);
    return isFull(qn) ? null : qn;
  }

  // Ma trận phối cảnh ánh xạ điểm đích (u,v) -> điểm nguồn (x,y)
  function homography(dst, src) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [u, v] = dst[i], [x, y] = src[i];
      A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
      A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
    }
    for (let c = 0; c < 8; c++) {
      let p = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
        b[r] -= f * b[c];
      }
    }
    return b.map((v, i) => v / A[i][i]);
  }

  // Nắn khung tứ giác (toạ độ 0..1) thành hình chữ nhật
  function warp(src, quadN, maxSide) {
    const dd = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    let P = quadN.map(([x, y]) => [x * src.width, y * src.height]);
    const W0 = Math.max(dd(P[0], P[1]), dd(P[3], P[2])), H0 = Math.max(dd(P[0], P[3]), dd(P[1], P[2]));
    const k = Math.min(1, maxSide / Math.max(W0, H0));
    let base = src;
    if (k < 0.85) { // thu nhỏ trước để chữ không bị răng cưa
      base = scaled(src, Math.max(src.width, src.height) * k * 1.15);
      P = quadN.map(([x, y]) => [x * base.width, y * base.height]);
    }
    const W = Math.max(1, Math.round(W0 * k)), H = Math.max(1, Math.round(H0 * k));
    const sw = base.width, sh = base.height;
    const sd = ctx2d(base.getContext ? base : scaled(base, Math.max(sw, sh))).getImageData(0, 0, sw, sh).data;
    const out = mk(W, H), og = ctx2d(out), img = og.createImageData(W, H), od = img.data;
    const [a, b, c, d, e, f, g, h] = homography([[0, 0], [W, 0], [W, H], [0, H]], P);
    const xmax = sw - 1.001, ymax = sh - 1.001, row = sw * 4;
    let o = 0;
    for (let v = 0; v < H; v++) {
      for (let u = 0; u < W; u++, o += 4) {
        const den = g * u + h * v + 1;
        let x = (a * u + b * v + c) / den, y = (d * u + e * v + f) / den;
        x = x < 0 ? 0 : x > xmax ? xmax : x;
        y = y < 0 ? 0 : y > ymax ? ymax : y;
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
        const i00 = y0 * row + x0 * 4, i01 = i00 + row;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        od[o] = sd[i00] * w00 + sd[i00 + 4] * w10 + sd[i01] * w01 + sd[i01 + 4] * w11;
        od[o + 1] = sd[i00 + 1] * w00 + sd[i00 + 5] * w10 + sd[i01 + 1] * w01 + sd[i01 + 5] * w11;
        od[o + 2] = sd[i00 + 2] * w00 + sd[i00 + 6] * w10 + sd[i01 + 2] * w01 + sd[i01 + 6] * w11;
        od[o + 3] = 255;
      }
    }
    og.putImageData(img, 0, 0);
    return out;
  }

  /* Khử bóng + làm rõ chữ:
   * 1) ước lượng độ sáng nền giấy theo từng ô 32px (điểm sáng nhất trong ô);
   * 2) ô tối hẳn so với giấy xung quanh = nội dung (hình, ảnh, mảng in đậm), không phải bóng:
   *    lấy độ sáng nền từ các ô giấy lân cận, để hình giữ nguyên màu, không bị loang sáng;
   * 3) cân bằng để nền giấy sáng đều, kéo nhẹ điểm đen cho chữ đậm hơn. */
  function enhance(c) {
    const w = c.width, h = c.height, g = ctx2d(c), img = g.getImageData(0, 0, w, h), d = img.data;
    const S = 32, bw = Math.ceil(w / S), bh = Math.ceil(h / S), nb = bw * bh;
    const bg = new Float32Array(nb);
    for (let y = 0; y < h; y += 2) {
      const by = (y / S) | 0;
      for (let x = 0; x < w; x += 2) {
        const i = (y * w + x) * 4, L = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8, k = by * bw + ((x / S) | 0);
        if (L > bg[k]) bg[k] = L;
      }
    }
    // Độ sáng giấy lớn nhất trong bán kính 3 ô
    const R = 3, local = new Float32Array(nb);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      let m = 0;
      for (let j = Math.max(0, y - R); j <= Math.min(bh - 1, y + R); j++)
        for (let i = Math.max(0, x - R); i <= Math.min(bw - 1, x + R); i++) if (bg[j * bw + i] > m) m = bg[j * bw + i];
      local[y * bw + x] = m;
    }
    // Ô nội dung: tối hẳn so với giấy lân cận (mép hình), rồi loang vào phần lõi tối tương tự của hình.
    // Bóng đổ chuyển sáng-tối từ từ nên không bị coi là nội dung -> vẫn được cân bằng.
    const sorted = Array.from(bg).sort((a, b) => a - b);
    const paper = sorted[Math.floor(sorted.length * 0.9)];
    const valid = new Uint8Array(nb).fill(1);
    const queue = [];
    for (let k = 0; k < nb; k++) if (bg[k] < 0.8 * local[k] || bg[k] <= 60) { valid[k] = 0; queue.push(k); }
    while (queue.length) {
      const k = queue.pop(), x = k % bw, y = (k / bw) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
        const kk = yy * bw + xx;
        if (valid[kk] && bg[kk] < 0.8 * paper && bg[kk] <= bg[k] * 1.15 + 8) { valid[kk] = 0; queue.push(kk); }
      }
    }
    let nValid = 0;
    for (let k = 0; k < nb; k++) nValid += valid[k];
    if (!nValid) return; // không thấy nền giấy: giữ nguyên ảnh
    // Ô nội dung: loang dần giá trị từ các ô giấy kề bên
    let frontier = true;
    while (frontier) {
      frontier = false;
      const upd = [];
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        const k = y * bw + x;
        if (valid[k]) continue;
        let s = 0, n = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= bw || yy >= bh) continue;
          const kk = yy * bw + xx;
          if (valid[kk]) { s += bg[kk]; n++; }
        }
        if (n) upd.push([k, s / n]);
      }
      for (const [k, v] of upd) { bg[k] = v; valid[k] = 1; frontier = true; }
    }
    boxBlur(bg, bw, bh, 1); boxBlur(bg, bw, bh, 1);
    const gain = bg.map(v => Math.max(0.9, Math.min(1.8, 250 / Math.max(v, 60))));
    const gx0 = new Int32Array(w), gx1 = new Int32Array(w), gfx = new Float32Array(w);
    for (let x = 0; x < w; x++) {
      const gx = Math.min(bw - 1, Math.max(0, x / S - 0.5));
      gx0[x] = gx | 0; gx1[x] = Math.min(bw - 1, gx0[x] + 1); gfx[x] = gx - gx0[x];
    }
    let o = 0;
    for (let y = 0; y < h; y++) {
      const gy = Math.min(bh - 1, Math.max(0, y / S - 0.5)), y0 = gy | 0, y1 = Math.min(bh - 1, y0 + 1), fy = gy - y0;
      const r0 = y0 * bw, r1 = y1 * bw;
      for (let x = 0; x < w; x++, o += 4) {
        const fx = gfx[x];
        const top = gain[r0 + gx0[x]] * (1 - fx) + gain[r0 + gx1[x]] * fx;
        const bot = gain[r1 + gx0[x]] * (1 - fx) + gain[r1 + gx1[x]] * fx;
        const k = (top * (1 - fy) + bot * fy) * 1.05;
        for (let ch = 0; ch < 3; ch++) {
          const v = d[o + ch] * k - 12;
          d[o + ch] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
      }
    }
    g.putImageData(img, 0, 0);
  }

  async function render(src, quad, o) {
    const c = quad && !isFull(quad) ? warp(src, quad, o.maxSide) : scaled(src, o.maxSide);
    if (o.enhance) enhance(c);
    const image = await toBlob(c, 0.85);
    const thumb = await toBlob(scaled(c, 360), 0.7);
    return { image, thumb, w: c.width, h: c.height };
  }

  // Nạp ảnh mới chụp: lưu bản gốc (để cắt lại sau) + bản đã xử lý (để dịch)
  async function ingest(blob, o) {
    const bmp = await decode(blob);
    const src = scaled(bmp, o.origMax);
    if (bmp.close) bmp.close();
    const orig = await toBlob(src, 0.88);
    const quad = o.autoCrop ? detectQuad(src) : null;
    return { orig, quad, ...(await render(src, quad, o)) };
  }

  // Xử lý lại từ bản gốc: sau khi chỉnh khung trang hoặc xoay
  async function rerender(origBlob, quad, rotate, o) {
    const bmp = await decode(origBlob);
    const src = scaled(bmp, o.origMax, rotate);
    if (bmp.close) bmp.close();
    const out = {};
    if (rotate) { out.orig = await toBlob(src, 0.88); quad = quad ? rotQuad(quad, rotate) : null; }
    return { ...out, quad: quad && !isFull(quad) ? quad : null, ...(await render(src, quad, o)) };
  }

  async function detectFromBlob(blob) {
    const bmp = await decode(blob);
    try { return detectQuad(bmp); } finally { if (bmp.close) bmp.close(); }
  }

  return { FULL, mk, decode, scaled, toBlob, orderQuad, rotQuad, isFull, detectQuad, detectFromBlob, warp, enhance, render, ingest, rerender };
})();

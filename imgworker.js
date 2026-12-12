// Luồng nền xử lý ảnh: giao diện không bị đơ, nhiều ảnh xử lý song song.
importScripts('imgproc.js');
self.onmessage = async e => {
  const { id, op, args } = e.data;
  try {
    const r = await IMG[op](...args);
    self.postMessage({ id, ok: true, r });
  } catch (err) {
    self.postMessage({ id, ok: false, err: String((err && err.message) || err) });
  }
};

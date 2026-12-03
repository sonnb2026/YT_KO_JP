// scripts/shorts.mjs
//
// Nhận diện video dạng Short để LOẠI khỏi dữ liệu. YouTube Data API không có cờ
// "Short", nên suy ra từ chính video (tách riêng để test được, xem shorts.test.mjs):
//   - thời lượng > 0 và <= SHORT_MAX_SECONDS (180s = giới hạn Short hiện nay), HOẶC
//   - tiêu đề có hashtag #short / #shorts.
// Thời lượng 0 (live / công chiếu chưa phát, API trả "P0D") KHÔNG phải Short.
// Lưu ý: video thường dài <= 3 phút cũng bị coi là Short - đổi SHORT_MAX_SECONDS
// (và SHORT_MAX_SECONDS trong public/app.js) nếu muốn ngưỡng khác, vd 60.

export const SHORT_MAX_SECONDS = 180;

export function durationSeconds(iso) {
  const m = String(iso || "").match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return 0;
  return parseInt(m[1] || "0", 10) * 3600 + parseInt(m[2] || "0", 10) * 60 + parseInt(m[3] || "0", 10);
}

export function isShort({ title, duration }) {
  const sec = durationSeconds(duration);
  if (sec > 0 && sec <= SHORT_MAX_SECONDS) return true;
  return /#shorts?\b/i.test(String(title || ""));
}

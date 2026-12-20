#include "src/fonts/cjk_fonts.h"

#include <Arduino.h>
#include <string.h>
#include <stdarg.h>
#include <stdio.h>

#include <LittleFS.h>
#include <esp_partition.h>
#include <esp_heap_caps.h>
#include <esp_log.h>

#include "src/fonts/cjk_font_blob.h"
#include "src/fonts/glyph_cache.h"

namespace {

const char* TAG = "cjk_fonts";

// -- CRC32 (IEEE 802.3, matches tools/generate-cjk-fonts.mjs) ---------------
uint32_t crc32_table[256];
bool crc_table_ready = false;

void crc32_build_table() {
  if (crc_table_ready) return;
  for (uint32_t n = 0; n < 256; n++) {
    uint32_t c = n;
    for (int k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
    crc32_table[n] = c;
  }
  crc_table_ready = true;
}

uint32_t crc32(const uint8_t* data, size_t len) {
  crc32_build_table();
  uint32_t c = 0xFFFFFFFFu;
  for (size_t i = 0; i < len; i++) c = crc32_table[(c ^ data[i]) & 0xFF] ^ (c >> 8);
  return ~c;
}

// Diagnostic log: to serial and to /cjk.log in LittleFS, so the result can be
// inspected without a serial console (Web Admin file manager or a raw read of
// the spiffs partition).
void cjk_log(const char* fmt, ...) {
  char buf[160];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  Serial.printf("[cjk] %s\n", buf);
  if (LittleFS.begin(false)) {
    File f = LittleFS.open("/cjk.log", FILE_APPEND);
    if (f) {
      f.printf("%s\n", buf);
      f.close();
    }
  }
}

// A font that never has a glyph: the safe default until the partition loads.
bool missing_glyph_dsc(const lv_font_t*, lv_font_glyph_dsc_t*, uint32_t, uint32_t) {
  return false;
}

struct CjkFontGuard {
  CjkFontGuard() {
    lv_font_t* fonts[] = {&cjk_font_16, &cjk_font_20, &cjk_font_24, &cjk_font_28, &cjk_font_32};
    for (lv_font_t* f : fonts) {
      f->get_glyph_dsc = missing_glyph_dsc;
      f->get_glyph_bitmap = nullptr;
      f->fallback = nullptr;
    }
  }
} g_cjk_font_guard;

uint8_t* spiram_alloc(size_t bytes) {
  uint8_t* p = (uint8_t*)heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!p) p = (uint8_t*)malloc(bytes);
  return p;
}

bool build_font(const uint8_t* base, const cjk_font_dir_t& dir, lv_font_t* out) {
  const uint8_t* sec = base + dir.section_offset;

  cjk_font_section_t hdr;
  memcpy(&hdr, sec, sizeof(hdr));

  const uint8_t* glyph_bitmap = sec + CJK_SECTION_HEADER_BYTES;
  const uint8_t* dsc_src = sec + hdr.glyph_dsc_off;
  const uint8_t* cmap_src = sec + hdr.cmap_off;

  auto* glyph_dsc = (lv_font_fmt_txt_glyph_dsc_t*)spiram_alloc(hdr.glyph_count * sizeof(lv_font_fmt_txt_glyph_dsc_t));
  if (!glyph_dsc) return false;
  for (uint32_t i = 0; i < hdr.glyph_count; i++) {
    const uint8_t* s = dsc_src + i * CJK_GLYPH_DSC_BYTES;
    uint32_t bitmap_index, adv_w; uint16_t box_w, box_h; int16_t ofs_x, ofs_y;
    memcpy(&bitmap_index, s, 4);
    memcpy(&adv_w, s + 4, 4);
    memcpy(&box_w, s + 8, 2);
    memcpy(&box_h, s + 10, 2);
    memcpy(&ofs_x, s + 12, 2);
    memcpy(&ofs_y, s + 14, 2);
    glyph_dsc[i].bitmap_index = bitmap_index;
    glyph_dsc[i].adv_w = adv_w;
    glyph_dsc[i].box_w = box_w;
    glyph_dsc[i].box_h = box_h;
    glyph_dsc[i].ofs_x = ofs_x;
    glyph_dsc[i].ofs_y = ofs_y;
  }

  auto* cmaps = (lv_font_fmt_txt_cmap_t*)spiram_alloc(hdr.cmap_count * sizeof(lv_font_fmt_txt_cmap_t));
  if (!cmaps) { heap_caps_free(glyph_dsc); return false; }
  memset(cmaps, 0, hdr.cmap_count * sizeof(lv_font_fmt_txt_cmap_t));

  for (uint32_t i = 0; i < hdr.cmap_count; i++) {
    cjk_cmap_blob_t r;
    memcpy(&r, cmap_src + i * CJK_CMAP_RECORD_BYTES, sizeof(r));
    lv_font_fmt_txt_cmap_t& c = cmaps[i];
    c.range_start = r.range_start;
    c.range_length = r.range_length;
    c.glyph_id_start = r.glyph_id_start;
    c.type = (lv_font_fmt_txt_cmap_type_t)r.type;
    c.list_length = r.list_length;
    c.unicode_list = nullptr;
    c.glyph_id_ofs_list = nullptr;
    if (r.has_unicode_list && r.list_length) {
      auto* p = (uint16_t*)spiram_alloc(r.list_length * sizeof(uint16_t));
      if (!p) continue;
      memcpy(p, sec + r.unicode_off, r.list_length * sizeof(uint16_t));
      c.unicode_list = p;
    }
    if (r.has_ofs_list && r.list_length) {
      if (r.ofs_elem_size == 1) {
        auto* p = (uint8_t*)spiram_alloc(r.list_length);
        if (!p) continue;
        memcpy(p, sec + r.ofs_off, r.list_length);
        c.glyph_id_ofs_list = p;
      } else {
        auto* p = (uint16_t*)spiram_alloc(r.list_length * sizeof(uint16_t));
        if (!p) continue;
        memcpy(p, sec + r.ofs_off, r.list_length * sizeof(uint16_t));
        c.glyph_id_ofs_list = p;
      }
    }
  }

  static lv_font_fmt_txt_dsc_t font_dsc[CJK_FONT_COUNT];
  lv_font_fmt_txt_dsc_t& dsc = font_dsc[dir.size_px == 16 ? 0 : dir.size_px == 20 ? 1 : dir.size_px == 24 ? 2 : dir.size_px == 28 ? 3 : 4];
  memset(&dsc, 0, sizeof(dsc));
  dsc.glyph_bitmap = glyph_bitmap;
  dsc.glyph_dsc = glyph_dsc;
  dsc.cmaps = cmaps;
  dsc.kern_dsc = nullptr;
  dsc.kern_scale = 0;
  dsc.cmap_num = hdr.cmap_count;
  dsc.bpp = dir.bpp;
  dsc.kern_classes = dir.kern_classes;
  dsc.bitmap_format = (lv_font_fmt_txt_bitmap_format_t)dir.bitmap_format;
  dsc.stride = dir.stride;
  dsc.are_glyphs_dynamic_loaded = false;

  out->dsc = &dsc;
  out->fallback = nullptr;
  out->user_data = nullptr;
  out->get_glyph_dsc = glyph_cache_dsc;
  out->get_glyph_bitmap = glyph_cache_bitmap;
  out->release_glyph = nullptr;
  out->line_height = dir.line_height;
  out->base_line = dir.base_line;
  out->cap_height = dir.cap_height;
  out->x_height = dir.x_height;
  out->subpx = dir.subpx;
  out->kerning = dir.kerning;
  out->static_bitmap = dir.static_bitmap;
  out->underline_position = dir.underline_position;
  out->underline_thickness = dir.underline_thickness;
  return true;
}

lv_font_t* font_for_size(uint16_t size_px) {
  switch (size_px) {
    case 16: return &cjk_font_16;
    case 20: return &cjk_font_20;
    case 24: return &cjk_font_24;
    case 28: return &cjk_font_28;
    case 32: return &cjk_font_32;
    default: return nullptr;
  }
}

}  // namespace

extern "C" {
lv_font_t cjk_font_16;
lv_font_t cjk_font_20;
lv_font_t cjk_font_24;
lv_font_t cjk_font_28;
lv_font_t cjk_font_32;
}

bool cjk_fonts_init() {
  if (LittleFS.begin(false)) {
    File f = LittleFS.open("/cjk.log", FILE_WRITE);  // fresh log per boot
    if (f) f.close();
  }

  const esp_partition_t* part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, (esp_partition_subtype_t)0x40, "fonts");
  if (!part) {
    cjk_log("FAIL no 'fonts' partition");
    return false;
  }
  cjk_log("partition 'fonts' addr=0x%lx size=%lu", (unsigned long)part->address, (unsigned long)part->size);

  cjk_blob_header_t hdr;
  if (esp_partition_read(part, 0, &hdr, sizeof(hdr)) != ESP_OK) {
    cjk_log("FAIL header read");
    return false;
  }
  if (hdr.magic[0] != CJK_BLOB_MAGIC0 || hdr.magic[1] != CJK_BLOB_MAGIC1 ||
      hdr.magic[2] != CJK_BLOB_MAGIC2 || hdr.magic[3] != CJK_BLOB_MAGIC3) {
    cjk_log("FAIL bad magic %02x%02x%02x%02x", hdr.magic[0], hdr.magic[1], hdr.magic[2], hdr.magic[3]);
    return false;
  }
  if (hdr.version != CJK_BLOB_VERSION) {
    cjk_log("FAIL version %lu != %d", (unsigned long)hdr.version, CJK_BLOB_VERSION);
    return false;
  }
  if (hdr.total_size > part->size) {
    cjk_log("FAIL total_size %lu > part %lu", (unsigned long)hdr.total_size, (unsigned long)part->size);
    return false;
  }

  // Load the whole blob into PSRAM (esp_partition_read is the codebase's
  // proven path; avoids mmap/cache questions on ESP32-P4).
  uint8_t* base = spiram_alloc(hdr.total_size);
  if (!base) {
    cjk_log("FAIL PSRAM alloc %lu", (unsigned long)hdr.total_size);
    return false;
  }
  if (esp_partition_read(part, 0, base, hdr.total_size) != ESP_OK) {
    cjk_log("FAIL blob read");
    return false;
  }

  uint32_t crc = crc32(base + 24, hdr.total_size - 24);
  if (crc != hdr.crc32) {
    cjk_log("FAIL crc blob=0x%lx calc=0x%lx", (unsigned long)hdr.crc32, (unsigned long)crc);
    return false;
  }
  cjk_log("header OK: fonts=%lu total=%lu crc OK", (unsigned long)hdr.font_count, (unsigned long)hdr.total_size);

  bool all = true;
  for (uint32_t i = 0; i < hdr.font_count; i++) {
    cjk_font_dir_t dir;
    memcpy(&dir, base + CJK_HEADER_BYTES + i * CJK_DIR_ENTRY_BYTES, sizeof(dir));
    lv_font_t* f = font_for_size(dir.size_px);
    if (!f) { all = false; cjk_log("SKIP unknown size %u", dir.size_px); continue; }
    if (!build_font(base, dir, f)) {
      all = false;
      cjk_log("FAIL build %upx", dir.size_px);
    } else {
      cjk_log("loaded %upx (%u glyphs)", dir.size_px, dir.glyph_count);
    }
  }
  cjk_log("DONE all=%d", all ? 1 : 0);
  return all;
}

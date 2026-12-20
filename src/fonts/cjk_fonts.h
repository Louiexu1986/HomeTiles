#pragma once

// Runtime loader for the CJK fallback fonts stored in the dedicated `fonts`
// flash partition (see tools/generate-cjk-fonts.mjs and partitions.csv).
//
// The blob is memory-mapped at boot; lv_font_fmt_txt_* tables are rebuilt in
// PSRAM and the resulting lv_font_t objects (cjk_font_16..cjk_font_32) are
// attached as the last element of each text font's fallback chain (they are
// referenced from the generated Cyrillic fonts).
//
// Safe by default: until cjk_fonts_init() succeeds, every cjk_font_* answers
// "glyph not found", so a missing/erased font partition degrades gracefully to
// the previous no-CJK behavior instead of crashing.

#ifdef __cplusplus
extern "C" {
#endif

#include <lvgl.h>

// Non-const on purpose: filled at runtime by cjk_fonts_init(). Defined in
// cjk_fonts.cpp with C linkage so the generated .c files can extern them.
extern lv_font_t cjk_font_16;
extern lv_font_t cjk_font_20;
extern lv_font_t cjk_font_24;
extern lv_font_t cjk_font_28;
extern lv_font_t cjk_font_32;

#ifdef __cplusplus
}
#endif

#ifdef __cplusplus
// Locates the `fonts` partition, validates the blob and builds every font.
// Returns true when all fonts are ready. Call once, after LVGL is initialized
// and before any text is drawn.
bool cjk_fonts_init();
#endif

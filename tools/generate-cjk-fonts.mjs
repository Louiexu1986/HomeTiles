#!/usr/bin/env node
// Generates GB2312 CJK bitmap fonts with lv_font_conv 1.5.3 and packs them
// into a single self-describing `fonts.bin` that the firmware memory-maps from
// a dedicated `fonts` flash partition (see src/fonts/cjk_fonts.cpp).
//
//   node tools/generate-cjk-fonts.mjs \
//     --font <NotoSansSC-Regular.otf> \
//     --symbols <chars.txt> \
//     [--converter <lv_font_conv.js>] \
//     [--sizes 16,20,24,28,32]
//
// Outputs:
//   <out>/fonts.bin            the packed binary (flash to the `fonts` partition)
//   src/fonts/cjk_font_blob.h  struct/layout constants shared with the firmware
//   <out>/report.json          per-size size report
//
// The blob is self-describing; the loader reconstructs lv_font_fmt_txt_*
// structures in PSRAM and points glyph_bitmap at the memory-mapped flash.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONVERTER = 'lv_font_conv@1.5.3';

const MAGIC = Buffer.from('HTCF', 'ascii');           // "HomeTiles CJK Font"
const BLOB_VERSION = 1;
const HEADER_BYTES = 64;
const DIR_ENTRY_BYTES = 40;
const SECTION_HEADER_BYTES = 32;
const CMAP_RECORD_BYTES = 22;                         // see cjk_cmap_blob_t in emitted header
const GLYPH_DSC_BYTES = 16;                           // LV_FONT_FMT_TXT_LARGE=1 layout

// lv_font_fmt_txt_cmap_type_t (lvgl/src/font/lv_font_fmt_txt.h)
const CMAP_TYPE = { FORMAT0_FULL: 0, SPARSE_FULL: 1, FORMAT0_TINY: 2, SPARSE_TINY: 3 };
const CMAP_TYPE_BY_NAME = {
  LV_FONT_FMT_TXT_CMAP_FORMAT0_FULL: CMAP_TYPE.FORMAT0_FULL,
  LV_FONT_FMT_TXT_CMAP_SPARSE_FULL: CMAP_TYPE.SPARSE_FULL,
  LV_FONT_FMT_TXT_CMAP_FORMAT0_TINY: CMAP_TYPE.FORMAT0_TINY,
  LV_FONT_FMT_TXT_CMAP_SPARSE_TINY: CMAP_TYPE.SPARSE_TINY,
};

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

// ---------------------------------------------------------------------------
// crc32 (IEEE 802.3, poly 0xEDB88320)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf, seed = 0) {
  let c = ~seed >>> 0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (~c) >>> 0;
}

// ---------------------------------------------------------------------------
// lv_font_conv invocation
// ---------------------------------------------------------------------------
function converterPath() {
  const given = arg('--converter');
  if (given) return path.resolve(given);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'HomeTiles-cjk-'));
  execFileSync('npm', ['pack', CONVERTER, '--pack-destination', temp], { stdio: 'ignore' });
  const archive = fs.readdirSync(temp).find((f) => f.endsWith('.tgz'));
  if (!archive) throw new Error(`Unable to download ${CONVERTER}`);
  execFileSync('tar', ['-xf', archive, '-C', '.'], { cwd: temp });
  return path.join(temp, 'package', 'lv_font_conv.js');
}

// ---------------------------------------------------------------------------
// Parse a generated lv_font_conv C file
// ---------------------------------------------------------------------------
function parseFontC(source) {
  const s = source.replace(/\r\n/g, '\n');

  const bmMatch = s.match(/static\s+(?:LV_ATTRIBUTE_LARGE_CONST\s+)?const\s+uint8_t\s+glyph_bitmap\[\]\s*=\s*\{(.*?)\n\};/s);
  if (!bmMatch) throw new Error('glyph_bitmap array not found');
  const bitmap = [];
  for (const m of bmMatch[1].matchAll(/0x([0-9a-fA-F]{1,2})/g)) bitmap.push(parseInt(m[1], 16));

  const dsc = [];
  for (const m of s.matchAll(/\{\.bitmap_index = (\d+), \.adv_w = (\d+), \.box_w = (\d+), \.box_h = (\d+), \.ofs_x = (-?\d+), \.ofs_y = (-?\d+)\}/g)) {
    dsc.push([+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]]);
  }

  const lists = new Map();
  for (const m of s.matchAll(/static\s+const\s+(uint16_t|uint8_t)\s+(\w+)\[\]\s*=\s*\{(.*?)\n\};/gs)) {
    const [, type, name, body] = m;
    if (name === 'glyph_bitmap') continue;
    const values = [];
    for (const v of body.matchAll(/0x([0-9a-fA-F]{1,4})|\b(\d+)\b/g)) {
      const hex = v[1], dec = v[2];
      values.push(hex ? parseInt(hex, 16) : parseInt(dec, 10));
    }
    lists.set(name, { type, values });
  }

  const cmapBlock = s.match(/static\s+const\s+lv_font_fmt_txt_cmap_t\s+cmaps\[\]\s*=\s*\{(.*?)\n\};/s);
  if (!cmapBlock) throw new Error('cmaps array not found');
  const cmaps = [];
  for (const m of cmapBlock[1].matchAll(/\.range_start = (\d+), \.range_length = (\d+), \.glyph_id_start = (\d+),\s*\.unicode_list = (\w+), \.glyph_id_ofs_list = (\w+), \.list_length = (\d+), \.type = (\w+)/g)) {
    const [, range_start, range_length, glyph_id_start, unicode, ofs, list_length, typeName] = m;
    cmaps.push({
      range_start: +range_start,
      range_length: +range_length,
      glyph_id_start: +glyph_id_start,
      unicode_list: unicode === 'NULL' ? null : unicode,
      glyph_id_ofs_list: ofs === 'NULL' ? null : ofs,
      list_length: +list_length,
      type: CMAP_TYPE_BY_NAME[typeName],
    });
  }

  const num = (re) => { const m = s.match(re); return m ? +m[1] : 0; };
  const bpp = num(/\.bpp = (\d+),/);
  const kern_classes = num(/\.kern_classes = (\d+),/);
  const bitmap_format = num(/\.bitmap_format = (\d+),/);
  const stride = num(/\.stride = (\d+),/);
  const line_height = num(/\.line_height = (\d+),/);
  const base_line = num(/\.base_line = (-?\d+),/);
  const cap_height = num(/\.cap_height = (-?\d+),/);
  const x_height = num(/\.x_height = (-?\d+),/);
  const subpxMatch = s.match(/\.subpx = (LV_FONT_SUBPX_\w+),/);
  const subpx = subpxMatch
    ? { LV_FONT_SUBPX_NONE: 0, LV_FONT_SUBPX_HOR: 1, LV_FONT_SUBPX_VER: 2, LV_FONT_SUBPX_BOTH: 3 }[subpxMatch[1]] : 0;
  const underline_position = num(/\.underline_position = (-?\d+),/);
  const underline_thickness = num(/\.underline_thickness = (-?\d+),/);

  return { bitmap, dsc, cmaps, lists, bpp, kern_classes, bitmap_format, stride, line_height, base_line, cap_height, x_height, subpx, underline_position, underline_thickness };
}

// ---------------------------------------------------------------------------
// Binary packing
// ---------------------------------------------------------------------------
const align4 = (n) => (n + 3) & ~3;

function packFont(font) {
  const { bitmap, dsc, cmaps, lists } = font;
  const glyph_count = dsc.length;
  const cmap_count = cmaps.length;

  let off = SECTION_HEADER_BYTES;
  const bitmap_off = align4(off);
  off = bitmap_off + bitmap.length;
  const dsc_off = align4(off);
  off = dsc_off + glyph_count * GLYPH_DSC_BYTES;
  const cmap_off = align4(off);
  off = cmap_off + cmap_count * CMAP_RECORD_BYTES;

  const listInfo = [];
  let listBytes = 0;
  for (const c of cmaps) {
    const ul = c.unicode_list ? lists.get(c.unicode_list).values : [];
    const ofsArr = c.glyph_id_ofs_list ? lists.get(c.glyph_id_ofs_list) : null;
    const ofs = ofsArr ? ofsArr.values : [];
    const ofsElem = ofsArr ? (ofsArr.type === 'uint8_t' ? 1 : 2) : 0;
    listInfo.push({
      ulOff: off + listBytes,
      ulBytes: ul.length * 2,
      ofsOff: off + listBytes + ul.length * 2,
      ofsBytes: ofs.length * ofsElem,
      ul,
      ofs,
      ofsElem,
    });
    listBytes += ul.length * 2 + ofs.length * ofsElem;
  }
  const lists_off = align4(off);
  const section_size = align4(lists_off + listBytes);

  const section = Buffer.alloc(section_size);
  let p = 0;
  section.writeUInt32LE(glyph_count, p); p += 4;
  section.writeUInt32LE(cmap_count, p); p += 4;
  section.writeUInt32LE(bitmap.length, p); p += 4;
  section.writeUInt32LE(dsc_off, p); p += 4;
  section.writeUInt32LE(cmap_off, p); p += 4;
  section.writeUInt32LE(lists_off, p); p += 4;
  section.writeUInt32LE(0, p); p += 4; // reserved

  Buffer.from(bitmap).copy(section, bitmap_off);

  dsc.forEach((g, i) => {
    const o = dsc_off + i * GLYPH_DSC_BYTES;
    section.writeUInt32LE(g[0], o);
    section.writeUInt32LE(g[1], o + 4);
    section.writeUInt16LE(g[2], o + 8);
    section.writeUInt16LE(g[3], o + 10);
    section.writeInt16LE(g[4], o + 12);
    section.writeInt16LE(g[5], o + 14);
  });

  cmaps.forEach((c, i) => {
    const o = cmap_off + i * CMAP_RECORD_BYTES;
    const lo = listInfo[i];
    const ofsArr = c.glyph_id_ofs_list ? lists.get(c.glyph_id_ofs_list) : null;
    section.writeUInt32LE(c.range_start, o);
    section.writeUInt16LE(c.range_length, o + 4);
    section.writeUInt16LE(c.glyph_id_start, o + 6);
    section.writeUInt8(c.type, o + 8);
    section.writeUInt8(c.unicode_list ? 1 : 0, o + 9);
    section.writeUInt8(ofsArr ? 1 : 0, o + 10);
    section.writeUInt8(ofsArr ? (ofsArr.type === 'uint8_t' ? 1 : 2) : 0, o + 11);
    section.writeUInt16LE(c.list_length, o + 12);
    section.writeUInt32LE(lo.ulBytes ? lo.ulOff : 0, o + 14);
    section.writeUInt32LE(lo.ofsBytes ? lo.ofsOff : 0, o + 18);
  });

  cmaps.forEach((c, i) => {
    const lo = listInfo[i];
    lo.ul.forEach((v, k) => section.writeUInt16LE(v, lo.ulOff + k * 2));
    lo.ofs.forEach((v, k) => {
      if (lo.ofsElem === 1) section.writeUInt8(v, lo.ofsOff + k);
      else section.writeUInt16LE(v, lo.ofsOff + k * 2);
    });
  });

  return { section, glyph_count, cmap_count };
}

function buildBlob(fonts, sizes) {
  const n = sizes.length;
  const dirBytes = n * DIR_ENTRY_BYTES;
  const sectionStart = HEADER_BYTES + dirBytes;

  const packed = [];
  let cursor = sectionStart;
  sizes.forEach((sizePx, i) => {
    const p = packFont(fonts[i]);
    const off = align4(cursor);
    packed.push({ p, off });
    cursor = off + p.section.length;
  });

  const total = align4(cursor);
  const blob = Buffer.alloc(total);
  packed.forEach(({ p, off }) => p.section.copy(blob, off));

  const dirBuf = Buffer.alloc(dirBytes);
  sizes.forEach((sizePx, i) => {
    const f = fonts[i];
    const { p, off } = packed[i];
    const o = i * DIR_ENTRY_BYTES;
    dirBuf.writeUInt16LE(sizePx, o);
    dirBuf.writeUInt16LE(p.glyph_count, o + 2);
    dirBuf.writeUInt16LE(p.cmap_count, o + 4);
    dirBuf.writeUInt16LE(f.bpp, o + 6);
    dirBuf.writeUInt8(f.bitmap_format, o + 8);
    dirBuf.writeUInt8(f.stride, o + 9);
    dirBuf.writeUInt8(f.kern_classes, o + 10);
    dirBuf.writeUInt8(0, o + 11);
    dirBuf.writeUInt32LE(off, o + 12);
    dirBuf.writeUInt32LE(p.section.length, o + 16);
    dirBuf.writeInt16LE(f.line_height, o + 20);
    dirBuf.writeInt16LE(f.base_line, o + 22);
    dirBuf.writeInt16LE(f.cap_height, o + 24);
    dirBuf.writeInt16LE(f.x_height, o + 26);
    dirBuf.writeUInt8(f.subpx, o + 28);
    dirBuf.writeUInt8(0, o + 29); // kerning
    dirBuf.writeUInt8(0, o + 30); // static_bitmap
    dirBuf.writeUInt8(0, o + 31); // reserved2
    dirBuf.writeInt8(f.underline_position, o + 32);
    dirBuf.writeInt8(f.underline_thickness, o + 33);
    dirBuf.writeUInt16LE(0, o + 34);
  });

  const header = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(header, 0);
  header.writeUInt32LE(BLOB_VERSION, 4);
  header.writeUInt32LE(n, 8);
  header.writeUInt32LE(HEADER_BYTES, 12);
  header.writeUInt32LE(total, 16);
  header.writeUInt32LE(0, 20); // crc placeholder

  header.copy(blob, 0);
  dirBuf.copy(blob, HEADER_BYTES);
  const crc = crc32(blob.subarray(24));
  blob.writeUInt32LE(crc, 20);

  return { blob, sizes };
}

function emitBlobHeader(sizes) {
  const L = [];
  L.push('// GENERATED by tools/generate-cjk-fonts.mjs — do not edit by hand.');
  L.push('// Binary layout of fonts.bin, shared with src/fonts/cjk_fonts.cpp.');
  L.push('#pragma once');
  L.push('#include <stdint.h>');
  L.push('');
  L.push(`#define CJK_BLOB_MAGIC0 'H'`);
  L.push(`#define CJK_BLOB_MAGIC1 'T'`);
  L.push(`#define CJK_BLOB_MAGIC2 'C'`);
  L.push(`#define CJK_BLOB_MAGIC3 'F'`);
  L.push(`#define CJK_BLOB_VERSION ${BLOB_VERSION}`);
  L.push(`#define CJK_FONT_COUNT ${sizes.length}`);
  L.push(`#define CJK_HEADER_BYTES ${HEADER_BYTES}`);
  L.push(`#define CJK_DIR_ENTRY_BYTES ${DIR_ENTRY_BYTES}`);
  L.push(`#define CJK_SECTION_HEADER_BYTES ${SECTION_HEADER_BYTES}`);
  L.push(`#define CJK_CMAP_RECORD_BYTES ${CMAP_RECORD_BYTES}`);
  L.push(`#define CJK_GLYPH_DSC_BYTES ${GLYPH_DSC_BYTES}`);
  L.push('');
  L.push('typedef struct __attribute__((packed)) {');
  L.push('  uint8_t  magic[4];');
  L.push('  uint32_t version;');
  L.push('  uint32_t font_count;');
  L.push('  uint32_t header_bytes;');
  L.push('  uint32_t total_size;');
  L.push('  uint32_t crc32;');
  L.push('  uint32_t reserved[10];');
  L.push('} cjk_blob_header_t;');
  L.push('');
  L.push('typedef struct __attribute__((packed)) {');
  L.push('  uint16_t size_px;');
  L.push('  uint16_t glyph_count;');
  L.push('  uint16_t cmap_count;');
  L.push('  uint16_t bpp;');
  L.push('  uint8_t  bitmap_format;');
  L.push('  uint8_t  stride;');
  L.push('  uint8_t  kern_classes;');
  L.push('  uint8_t  reserved;');
  L.push('  uint32_t section_offset;');
  L.push('  uint32_t section_size;');
  L.push('  int16_t  line_height;');
  L.push('  int16_t  base_line;');
  L.push('  int16_t  cap_height;');
  L.push('  int16_t  x_height;');
  L.push('  uint8_t  subpx;');
  L.push('  uint8_t  kerning;');
  L.push('  uint8_t  static_bitmap;');
  L.push('  uint8_t  reserved2;');
  L.push('  int8_t   underline_position;');
  L.push('  int8_t   underline_thickness;');
  L.push('  uint16_t reserved3;');
  L.push('} cjk_font_dir_t;');
  L.push('');
  L.push('typedef struct __attribute__((packed)) {');
  L.push('  uint32_t glyph_count;');
  L.push('  uint32_t cmap_count;');
  L.push('  uint32_t bitmap_size;');
  L.push('  uint32_t glyph_dsc_off;');
  L.push('  uint32_t cmap_off;');
  L.push('  uint32_t lists_off;');
  L.push('  uint32_t reserved;');
  L.push('} cjk_font_section_t;');
  L.push('');
  L.push('typedef struct __attribute__((packed)) {');
  L.push('  uint32_t range_start;');
  L.push('  uint16_t range_length;');
  L.push('  uint16_t glyph_id_start;');
  L.push('  uint8_t  type;');
  L.push('  uint8_t  has_unicode_list;');
  L.push('  uint8_t  has_ofs_list;');
  L.push('  uint8_t  ofs_elem_size;');
  L.push('  uint16_t list_length;');
  L.push('  uint32_t unicode_off;');
  L.push('  uint32_t ofs_off;');
  L.push('} cjk_cmap_blob_t;');
  L.push('');
  return L.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Self-verification
// ---------------------------------------------------------------------------
function verifyBlob(blob, sizes, sampleCodepoints) {
  const magic = blob.toString('ascii', 0, 4);
  const version = blob.readUInt32LE(4);
  const count = blob.readUInt32LE(8);
  const total = blob.readUInt32LE(16);
  const crc = blob.readUInt32LE(20);
  if (magic !== 'HTCF') throw new Error('bad magic: ' + magic);
  if (version !== BLOB_VERSION) throw new Error('bad version: ' + version);
  if (crc32(blob.subarray(24)) !== crc) throw new Error('crc mismatch');

  const out = { magic, count, totalBytes: blob.length, sizes: [] };
  sizes.forEach((sizePx, i) => {
    const o = HEADER_BYTES + i * DIR_ENTRY_BYTES;
    const dir = {
      size_px: blob.readUInt16LE(o),
      glyph_count: blob.readUInt16LE(o + 2),
      cmap_count: blob.readUInt16LE(o + 4),
      bpp: blob.readUInt16LE(o + 6),
      bitmap_format: blob.readUInt8(o + 8),
      stride: blob.readUInt8(o + 9),
      section_offset: blob.readUInt32LE(o + 12),
      section_size: blob.readUInt32LE(o + 16),
      line_height: blob.readInt16LE(o + 20),
      base_line: blob.readInt16LE(o + 22),
    };
    const so = dir.section_offset;
    const glyph_count = blob.readUInt32LE(so);
    const cmap_count = blob.readUInt32LE(so + 4);
    const bitmap_size = blob.readUInt32LE(so + 8);
    const dsc_off = so + blob.readUInt32LE(so + 12);
    const cmap_off = so + blob.readUInt32LE(so + 16);
    const glyphId = (cp) => {
      for (let ci = 0; ci < cmap_count; ci++) {
        const c = cmap_off + ci * CMAP_RECORD_BYTES;
        const rs = blob.readUInt32LE(c);
        const rl = blob.readUInt16LE(c + 4);
        const gs = blob.readUInt16LE(c + 6);
        const type = blob.readUInt8(c + 8);
        const hasUL = blob.readUInt8(c + 9);
        const hasOF = blob.readUInt8(c + 10);
        const ofsElem = blob.readUInt8(c + 11);
        const ll = blob.readUInt16LE(c + 12);
        const ulOff = so + blob.readUInt32LE(c + 14);
        const ofOff = so + blob.readUInt32LE(c + 18);
        const rcp = cp - rs;
        if (rcp < 0 || rcp >= rl) continue;
        if (type === 0) return gs + (hasOF ? (ofsElem === 1 ? blob.readUInt8(ofOff + rcp) : blob.readUInt16LE(ofOff + rcp * 2)) : rcp);
        if (type === 2) return gs + rcp;
        let a = 0, b = ll - 1, idx = -1;
        while (a <= b) { const m = (a + b) >> 1; const x = blob.readUInt16LE(ulOff + m * 2); if (x === rcp) { idx = m; break; } x < rcp ? (a = m + 1) : (b = m - 1); }
        if (idx < 0) continue;
        if (type === 3) return gs + idx;
        if (type === 1) return gs + (hasOF ? (ofsElem === 1 ? blob.readUInt8(ofOff + idx) : blob.readUInt16LE(ofOff + idx * 2)) : idx);
      }
      return 0;
    };
    const samples = {};
    for (const [cp, label] of sampleCodepoints) {
      const gid = glyphId(cp);
      const d = dsc_off + gid * GLYPH_DSC_BYTES;
      samples[label] = { gid, box_w: blob.readUInt16LE(d + 8), box_h: blob.readUInt16LE(d + 10), adv_w: blob.readUInt32LE(d + 4) };
    }
    out.sizes.push({ dir, glyph_count, cmap_count, bitmap_size, samples });
  });
  return out;
}

// ---------------------------------------------------------------------------
function main() {
  const fontPath = arg('--font');
  const symbolsPath = arg('--symbols');
  const sizes = (arg('--sizes') || '16,20,24,28,32').split(',').map((x) => parseInt(x, 10));
  const outDir = arg('--out') || path.join(root, 'build', 'cjk');
  if (!fontPath || !fs.existsSync(fontPath)) throw new Error('Pass --font <NotoSansSC-Regular.otf>');
  if (!symbolsPath || !fs.existsSync(symbolsPath)) throw new Error('Pass --symbols <chars.txt>');
  const symbols = fs.readFileSync(symbolsPath, 'utf8');
  const converter = converterPath();
  fs.mkdirSync(outDir, { recursive: true });

  const fonts = [];
  for (const sizePx of sizes) {
    const name = `cjk_${sizePx}`;
    const cPath = path.join(outDir, `${name}.c`);
    execFileSync(process.execPath, [converter, '--bpp', '4', '--format', 'lvgl', '--lv-include', 'lvgl.h',
      '--size', String(sizePx), '--font', path.resolve(fontPath), '--symbols', symbols,
      '--no-kerning', '--lv-font-name', name, '-o', cPath], { stdio: 'inherit' });
    const parsed = parseFontC(fs.readFileSync(cPath, 'utf8'));
    fonts.push(parsed);
    console.log(`generated ${name}: ${parsed.bitmap.length} bitmap bytes, ${parsed.dsc.length} glyphs, ${parsed.cmaps.length} cmaps`);
  }

  const { blob } = buildBlob(fonts, sizes);
  fs.writeFileSync(path.join(outDir, 'fonts.bin'), blob);
  fs.writeFileSync(path.join(root, 'src', 'fonts', 'cjk_font_blob.h'), emitBlobHeader(sizes));

  const samples = [[0x5BA2, '客'], [0x5385, '厅'], [0x6E29, '温'], [0x6E7F, '湿'], [0x5EA6, '度']];
  const report = verifyBlob(blob, sizes, samples);
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));

  console.log(`\nfonts.bin: ${blob.length} bytes (${(blob.length / 1024 / 1024).toFixed(2)} MB)`);
  for (const s of report.sizes) {
    console.log(`  ${s.dir.size_px}px: glyphs=${s.dir.glyph_count} cmaps=${s.dir.cmap_count} bitmap=${s.bitmap_size}B lineH=${s.dir.line_height} base=${s.dir.base_line}`);
  }
  console.log('samples(16px):', JSON.stringify(report.sizes[0].samples));
  console.log('header written: src/fonts/cjk_font_blob.h');
}

main();

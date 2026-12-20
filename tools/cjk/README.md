# CJK 中文支持（方案 B）实施说明

为 Waveshare 4B（ESP32-P4 **rev3**）加入 GB2312 中文显示，采用「独立 `fonts` 数据分区 + 预渲染 4bpp 压缩点阵字体」方案。

## 已完成的代码/产物

| 文件 | 说明 |
|---|---|
| `tools/generate-cjk-fonts.mjs` | 用 `lv_font_conv@1.5.3` 生成 16/20/24/28/32 五档 GB2312 字体并打包成 `fonts.bin`（自校验 CRC + 字形抽查） |
| `build/cjk/fonts.bin` | 已生成，**6.49 MB**（写入 `fonts` 分区） |
| `src/fonts/cjk_font_blob.h` | 二进制布局常量/结构（生成器产出，勿手改） |
| `src/fonts/cjk_fonts.h/.cpp` | 运行时加载器：`esp_partition_mmap` 映射 + PSRAM 重建 `lv_font_fmt_txt_*` + 挂 `glyph_cache`；缺分区时安全降级 |
| `src/fonts/ui_font_cyrillic_{16,20,24,28,32}.c` | 已把 `.fallback = NULL` 改为 `&cjk_font_<size>`，形成 `ui_font_N → cyrillic → cjk` 回退链 |
| `partitions.csv` | 新增 `fonts, data, 0x40, 0x1000000, 0x800000`（8 MB，位于 32 MB Flash 未用区，不动既有偏移） |
| `src/fonts/glyph_cache.c` | P4 缓存 512 KB→2 MB、1024→4096 项 |
| `HomeTiles.ino` | `setup()` 在显示初始化后调用 `cjk_fonts_init()` |
| `tools/cjk/flash-cjk.sh` | 一次性刷写脚本（默认只打印命令，`EXECUTE=1` 才执行） |

## 待办

1. **构建**（未做）：需要 arduino-cli + `esp32:esp32@4.0.0` + LVGL 9.6.0 + 依赖库 + P4 补丁/链接脚本，编译 profile `waveshare_b4_rev3`。
   - 推荐：fork 本仓库到你的 GitHub 并推送 tag，复用 `.github/workflows/firmware.yml` 的矩阵构建；或本地 Ubuntu/Docker 用 `tools/build-firmware-local.ps1`（PowerShell）等价命令。
2. **zh-CN 界面文案**（未做）：`src/core/i18n` 新增 zh 语言包（约 1100 条），工作量较大，独立进行。
3. **刷写与验收**：设备进下载模式后，用 `tools/cjk/flash-cjk.sh` 写分区表 + app + fonts.bin，再屏显验收。

## 刷写命令（等价参考，务必先 `chip-id` 确认 rev3）

```bash
esptool --chip esp32p4 --port <PORT> chip-id          # 应显示 rev3.0+
esptool --chip esp32p4 --port <PORT> read_flash 0x9000 0x5000 nvs-backup.bin   # 备份 NVS
esptool --chip esp32p4 --port <PORT> --baud 921600 write_flash \
  0x8000 HomeTiles.ino.partitions.bin \
  0xe000 boot_app0.bin \
  0x10000 HomeTiles.ino.bin \
  0x1000000 build/cjk/fonts.bin
```

> 不改 `nvs@0x9000`、不擦整片：现有配对/PIN/布局配置保留；只新增分区并替换 app。

/**
 * lvgl_sim.exe — 任务 7.38（R88「抄 llm2lvgl」快照模拟器，无 SDL headless 变体）
 *
 * 输入：spec.json（dsh-serial lvgl UI Spec schema，同 spec2code 消费面）
 *       可选 images/<nodeId>.bin（RGBA8888 原始像素，配套 <nodeId>.meta（"w h"））
 * 输出：<out>.bmp（24 位 BMP，白底合成已由上游保证——sim 不做 alpha 处理）
 *       <out>.raw（RGBA8888 原始帧缓冲——vitest 像素级断言用）
 *
 * UI 构建 = Spec 解释器：递归 walk 节点树 → lv_* 运行时调用（镜像 spec2code
 * 的语义映射——生成代码与模拟器渲染一致性由此保证）。渲染循环：手动 tick
 * （lv_tick_inc 5ms × N 帧 + lv_timer_handler），末帧后整屏快照。
 *
 * 版本钉：LVGL v9.3.0（上游 release tag；v8 快照 = 后续轮，build 目录隔离）。
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "lvgl.h"
#include "cJSON.h"

/* ---------- BMP 写出（24 位 BGR，行 4 字节对齐；零依赖） ---------- */
static void write_bmp(const char *path, const uint8_t *rgba, int w, int h) {
  int stride = (w * 3 + 3) & ~3;
  int data_size = stride * h;
  int file_size = 54 + data_size;
  FILE *f = fopen(path, "wb");
  if (!f) { fprintf(stderr, "bmp open fail\n"); exit(2); }
  uint8_t hdr[54] = {0};
  hdr[0]='B'; hdr[1]='M';
  *(int32_t*)(hdr+2) = file_size;
  *(int32_t*)(hdr+10) = 54;
  *(int32_t*)(hdr+14) = 40;
  *(int32_t*)(hdr+18) = w;
  *(int32_t*)(hdr+22) = h;
  *(int16_t*)(hdr+26) = 1;
  *(int16_t*)(hdr+28) = 24;
  *(int32_t*)(hdr+34) = data_size;
  *(int32_t*)(hdr+38) = 2835; *(int32_t*)(hdr+42) = 2835;
  fwrite(hdr, 1, 54, f);
  uint8_t *row = (uint8_t*)malloc((size_t)stride);
  for (int y = h - 1; y >= 0; y--) {           /* BMP 自底向上 */
    memset(row, 0, (size_t)stride);
    for (int x = 0; x < w; x++) {
      const uint8_t *px = rgba + ((size_t)y * w + x) * 4;
      row[x*3+0] = px[0]; row[x*3+1] = px[1]; row[x*3+2] = px[2];
    }
    fwrite(row, 1, (size_t)stride, f);
  }
  free(row);
  fclose(f);
}

/* ---------- 显示驱动（软渲染直写帧缓冲——R88：SDL 不需要） ---------- */
static uint8_t *fb = NULL;   /* RGBA8888 全帧缓冲 */
static int fb_w = 0, fb_h = 0;
static lv_display_t *disp = NULL;

/* v9.3 flush_cb 实签名 = v8 式直调（disp, area, px_map）——lv_refr.c L1416 实证 */
static void flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map) {
  (void)disp;
  int w = lv_area_get_width((lv_area_t *)area), h = lv_area_get_height((lv_area_t *)area);
  /* FULL 渲染模式单缓冲：stride = 宽*4（32bpp；lv_draw_buf_width_to_stride 对齐 4） */
  for (int y = 0; y < h; y++) {
    memcpy(fb + (((size_t)(area->y1 + y) * (size_t)fb_w + (size_t)area->x1) * 4),
           px_map + (size_t)y * (size_t)fb_w * 4, (size_t)w * 4);
  }
  lv_display_flush_ready(disp);
}

static void init_display(int w, int h) {
  fb_w = w; fb_h = h;
  fb = (uint8_t*)calloc((size_t)w * h * 4, 1);
  disp = lv_display_create(w, h);
  lv_display_set_flush_cb(disp, flush_cb);
  /* 全尺寸单缓冲（快照场景：简单正确优先） */
  static uint8_t *buf1 = NULL; buf1 = (uint8_t*)malloc((size_t)w * h * 4);
  lv_display_set_buffers(disp, buf1, NULL, (size_t)w * h * 4, LV_DISPLAY_RENDER_MODE_FULL);
}

/* ---------- image 节点（RGBA bin → 运行时 lv_image_dsc_t） ---------- */
typedef struct { char id[64]; int w, h; lv_image_dsc_t dsc; uint8_t *px; } SimImage;
static SimImage images[32]; static int image_count = 0;

static void load_images(const char *dir) {
  char path[512], meta[512];
  cJSON *ids = NULL; /* 由 spec 阶段登记——此处按 <id>.bin 直扫 */
  (void)ids;
  /* 简化：spec walk 时按需调用 register_image */
  (void)dir; (void)meta; (void)path;
}

static SimImage *register_image(const char *dir, const char *id) {
  for (int i = 0; i < image_count; i++) if (strcmp(images[i].id, id) == 0) return &images[i];
  if (image_count >= 32) return NULL;
  SimImage *im = &images[image_count++];
  snprintf(im->id, sizeof(im->id), "%s", id);
  char path[512], metapath[512];
  snprintf(path, sizeof(path), "%s/%s.bin", dir, id);
  snprintf(metapath, sizeof(metapath), "%s/%s.meta", dir, id);
  FILE *mf = fopen(metapath, "rb");
  if (!mf) { image_count--; return NULL; }
  if (fscanf(mf, "%d %d", &im->w, &im->h) != 2) { fclose(mf); image_count--; return NULL; }
  fclose(mf);
  size_t n = (size_t)im->w * im->h * 4;
  im->px = (uint8_t*)malloc(n);
  FILE *bf = fopen(path, "rb");
  if (!bf || fread(im->px, 1, n, bf) != n) { if (bf) fclose(bf); image_count--; return NULL; }
  fclose(bf);
  memset(&im->dsc, 0, sizeof(im->dsc));
  im->dsc.header.magic = LV_IMAGE_HEADER_MAGIC;
  im->dsc.header.cf = LV_COLOR_FORMAT_ARGB8888;
  im->dsc.header.w = (uint32_t)im->w;
  im->dsc.header.h = (uint32_t)im->h;
  im->dsc.data = im->px;
  im->dsc.data_size = n;
  return im;
}

/* ---------- spec 解释器（镜像 spec2code 语义映射） ---------- */
static int nodeCount = 0;
static lv_obj_t *build_node(cJSON *jn, lv_obj_t *parent, const char *imgdir) {
  nodeCount++;
  cJSON *jid = cJSON_GetObjectItem(jn, "id");
  const char *id = jid ? cJSON_GetStringValue(jid) : "";
  cJSON *jtype = cJSON_GetObjectItem(jn, "type");
  const char *type = jtype ? cJSON_GetStringValue(jtype) : "container";

  lv_obj_t *obj = NULL;
  if (strcmp(type, "button") == 0) obj = lv_button_create(parent);
  else if (strcmp(type, "label") == 0) obj = lv_label_create(parent);
  else if (strcmp(type, "image") == 0) obj = lv_image_create(parent);
  else if (strcmp(type, "bar") == 0) obj = lv_bar_create(parent);
  else if (strcmp(type, "slider") == 0) obj = lv_slider_create(parent);
  else if (strcmp(type, "switch") == 0) obj = lv_switch_create(parent);
  else obj = lv_obj_create(parent); /* container：可滚关闭 */

  if (obj == NULL) return NULL;
  
  if (strcmp(type, "container") == 0) {
    lv_obj_set_style_border_width(obj, 0, 0);
    lv_obj_set_scrollbar_mode(obj, LV_SCROLLBAR_MODE_OFF);
  }

  cJSON *jx = cJSON_GetObjectItem(jn, "x"), *jy = cJSON_GetObjectItem(jn, "y");
  cJSON *jw = cJSON_GetObjectItem(jn, "w"), *jh = cJSON_GetObjectItem(jn, "h");
  if (jx && jy) lv_obj_set_pos(obj, (int32_t)cJSON_GetNumberValue(jx), (int32_t)cJSON_GetNumberValue(jy));
  if (jw && jh) lv_obj_set_size(obj, (int32_t)cJSON_GetNumberValue(jw), (int32_t)cJSON_GetNumberValue(jh));

  cJSON *jbg = cJSON_GetObjectItem(jn, "bgColor");
  if (jbg) { const char *bgs = cJSON_GetStringValue(jbg);
    lv_color_t c = lv_color_hex((uint32_t)strtoul(bgs + 1, NULL, 16));
    lv_obj_set_style_bg_color(obj, c, 0); }
  cJSON *jbgopa = cJSON_GetObjectItem(jn, "bgOpa");
  if (jbgopa) lv_obj_set_style_bg_opa(obj, (lv_opa_t)cJSON_GetNumberValue(jbgopa), 0);
  cJSON *jtxtcol = cJSON_GetObjectItem(jn, "textColor");
  if (jtxtcol) { const char *tc = cJSON_GetStringValue(jtxtcol);
    lv_obj_set_style_text_color(obj, lv_color_hex((uint32_t)strtoul(tc + 1, NULL, 16)), 0); }
  cJSON *jradius = cJSON_GetObjectItem(jn, "radius");
  if (jradius) lv_obj_set_style_radius(obj, (int32_t)cJSON_GetNumberValue(jradius), 0);
  cJSON *jborder = cJSON_GetObjectItem(jn, "border");
  if (cJSON_IsObject(jborder)) {
    cJSON *jc = cJSON_GetObjectItem(jborder, "color"), *jw2 = cJSON_GetObjectItem(jborder, "width");
    if (jc) { const char *bc = cJSON_GetStringValue(jc);
      lv_obj_set_style_border_color(obj, lv_color_hex((uint32_t)strtoul(bc + 1, NULL, 16)), 0); }
    if (jw2) lv_obj_set_style_border_width(obj, (int32_t)cJSON_GetNumberValue(jw2), 0);
  }

  cJSON *jtext = cJSON_GetObjectItem(jn, "text");
  if (jtext && strcmp(type, "label") == 0) { lv_label_set_text(obj, cJSON_GetStringValue(jtext)); }
  else if (jtext && strcmp(type, "button") == 0) {
    lv_obj_t *lb = lv_label_create(obj);
    lv_label_set_text(lb, cJSON_GetStringValue(jtext));
    lv_obj_center(lb);
  }

  cJSON *jval = cJSON_GetObjectItem(jn, "value");
  if (jval) {
    double v = cJSON_GetNumberValue(jval);
    if (strcmp(type, "bar") == 0) { lv_bar_set_value(obj, (int32_t)v, LV_ANIM_OFF); }
    else if (strcmp(type, "slider") == 0) { lv_slider_set_value(obj, (int32_t)v, LV_ANIM_OFF); }
    else if (strcmp(type, "switch") == 0) { if (v != 0) lv_obj_add_state(obj, LV_STATE_CHECKED); }
  }

  if (strcmp(type, "image") == 0 && imgdir && id[0]) {
    SimImage *im = register_image(imgdir, id);
    if (im) lv_image_set_src(obj, &im->dsc);
  }

  cJSON *jch = cJSON_GetObjectItem(jn, "children");
  if (cJSON_IsArray(jch)) {
    cJSON *c; cJSON_ArrayForEach(c, jch) build_node(c, obj, imgdir);
  }
  return obj;
}

int main(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "usage: lvgl_sim <spec.json> <out.bmp> [images_dir] [frames]\n"); return 1; }
  const char *specPath = argv[1];
  const char *outPath = argv[2];
  const char *imgdir = argc > 3 ? argv[3] : NULL;
  int frames = argc > 4 ? atoi(argv[4]) : 12;

  FILE *f = fopen(specPath, "rb");
  if (!f) { fprintf(stderr, "spec open fail\n"); return 2; }
  fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
  char *buf = (char*)malloc((size_t)n + 1); char *buf_base = buf;
  if (fread(buf, 1, (size_t)n, f) != (size_t)n) { fclose(f); return 2; }
  fclose(f); buf[n] = 0;

  /* BOM 防御（pwsh 管线产物可能携带 EF BB BF——cJSON 会错位） */
  if ((unsigned char)buf[0] == 0xEF && (unsigned char)buf[1] == 0xBB && (unsigned char)buf[2] == 0xBF) {
    buf += 3; n -= 3;
  }
  cJSON *rootJson = cJSON_Parse(buf);
  if (!rootJson) { fprintf(stderr, "spec json parse fail\n"); return 3; }
  cJSON *jroot = cJSON_GetObjectItem(rootJson, "root");
  cJSON *jw = cJSON_GetObjectItem(jroot, "w"), *jh = cJSON_GetObjectItem(jroot, "h");
  int w = (int)cJSON_GetNumberValue(jw), h = (int)cJSON_GetNumberValue(jh);
  cJSON *jbg = cJSON_GetObjectItem(jroot, "bg");

  lv_init();
  init_display(w, h);
  /* 屏幕底色（root.bg） */
  lv_obj_t *screen = lv_screen_active();
  if (jbg) { const char *bgs = cJSON_GetStringValue(jbg);
    lv_obj_set_style_bg_color(screen, lv_color_hex((uint32_t)strtoul(bgs + 1, NULL, 16)), 0); }
  else lv_obj_set_style_bg_color(screen, lv_color_hex(0xffffff), 0);

  cJSON *jch = cJSON_GetObjectItem(rootJson, "children");
  if (cJSON_IsArray(jch)) {
    cJSON *c; cJSON_ArrayForEach(c, jch) build_node(c, screen, imgdir);
  }

  for (int i = 0; i < frames; i++) { lv_tick_inc(5); lv_timer_handler(); }
  /* flush 是异步语义——最后一次 ensure 全屏已 flush */
  lv_obj_invalidate(screen); lv_timer_handler();

  write_bmp(outPath, fb, w, h);
  /* raw 附产物（vitest 像素断言） */
  char rawpath[512]; snprintf(rawpath, sizeof(rawpath), "%s.raw", outPath);
  FILE *rf = fopen(rawpath, "wb");
  if (rf) { fwrite(fb, 1, (size_t)w * h * 4, rf); fclose(rf); }

  cJSON_Delete(rootJson); free(buf_base);
  printf("ok %dx%d nodes=%d\n", w, h, nodeCount);
  return 0;
}

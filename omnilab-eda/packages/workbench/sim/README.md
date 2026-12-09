# lvgl-sim 构建说明（R88 抄 llm2lvgl 快照思想，无 SDL headless 变体）

宿主原生快照模拟器：真实 LVGL v9.3.0 软渲染 → BMP 快照（无 SDL/无 cmake——只需 gcc+make）。

## 构建（本机已验证：MinGW-w64 gcc 8.1.0 + make 4.4.1）

```powershell
# 1) 克隆依赖（网络走 gitee 镜像 + openssl 后端——schannel 凭据问题见 R88）
git -c http.sslBackend=openssl clone --depth 1 --branch v9.3.0 https://gitee.com/mirrors/lvgl.git D:\dsh\lvgl-sim\lvgl
git -c http.sslBackend=openssl clone --depth 1 https://gitee.com/mirrors/cJSON.git D:\dsh\lvgl-sim\cJSON
# 2) 复制本目录源码到工作目录
Copy-Item sim\main.c, sim\Makefile, sim\lv_conf.h D:\dsh\lvgl-sim\
Copy-Item D:\dsh\lvgl-sim\cJSON\cJSON.c, D:\dsh\lvgl-sim\cJSON\cJSON.h D:\dsh\lvgl-sim\
# 3) 构建
cd D:\dsh\lvgl-sim; New-Item build -ItemType Directory -Force; make
# 产物：D:\dsh\lvgl-sim\build\lvgl_sim.exe
```

## 用法

```
lvgl_sim.exe <spec.json> <out.bmp> [images_dir] [frames]
```
- spec.json = dsh-serial UI Spec（children 在顶层，root={w,h,bg}）
- images_dir：<nodeId>.bin（RGBA 原始像素）+ <nodeId>.meta（"w h" 两整数）——image 节点消费
- 输出 <out>.bmp（BMP = RGB 内存序写出；帧缓冲 BGRA——v9 depth32 实证）+ <out>.bmp.raw（vitest 像素断言）

## 踩坑实录（R88 备案——重构建必读）

1. **lv_conf 模板整体包在 `#if 0`**——直接拷贝=配置全失效（回落 depth16 → 全屏色块）；`#if 0`→`#if 1`
2. **pwsh 5.1 Set-Content -Encoding UTF8 写 BOM**——cJSON 错位（w/bg 可见 h/children 丢失的残缺树）；main.c 内置 BOM 跳过 + free(buf_base) 防堆损坏
3. **Spec schema：children 在顶层**（root 的兄弟）——main.c 曾去 root 里找（0 节点）
4. **v9.3 flush_cb = v8 式直调签名**（disp, area, px_map）——lv_refr.c L1416 实证
5. **通道序 BGRA**（v9 depth32 lv_color32_t）——BMP 写出直通 BGR
6. choco make 4.4 忽略老式 `.c.o` 后缀规则 → 用 `%.o: %.c`；SRCS 用 literal 清单（生成脚本见 git log）

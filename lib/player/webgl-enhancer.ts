/**
 * Real-time 3-Pass Multi-FBO 2K/4K GPU Video Super-Resolution Engine (WebGL2 / WebGL1)
 *
 * Pipeline:
 *   Pass 1 (Native Resolution FBO):
 *     - Edge-aware compression deblocking (reduces low-bitrate H.264 panning macroblocks)
 *     - Pre-upscale adaptive unsharp deblur
 *     - Anime4K Pass-1 dark-line thinning (in anime / anime_strong modes)
 *
 *   Pass 2 (Full 2K/4K Target Resolution FBO):
 *     - True 16-tap (4x4) Catmull-Rom Bicubic upscaling with local min/max anti-ringing clamp
 *     - Eliminates blurry hardware bilinear stretch on 2K (2560x1440) and 4K displays
 *
 *   Pass 3 (Full 2K/4K Screen Output):
 *     - High-resolution Anime4K gradient line reconstruction & darkening on the 2K pixel grid
 *     - Dual-radius AMD FidelityFX CAS (fine 1px + medium 2.2px structure clarity for panning motion)
 *     - Perceptual vibrance & optional Cinema HDR dynamic contrast
 */

import type { VideoEnhanceMode } from '@/lib/store/settings-store';

export interface VideoEnhanceOption {
  mode: VideoEnhanceMode;
  label: string;
  shortBadge: string;
  description: string;
}

export const VIDEO_ENHANCE_OPTIONS: VideoEnhanceOption[] = [
  {
    mode: 'off',
    label: '关闭 (原画)',
    shortBadge: '',
    description: '原始画质输出，不占用额外 GPU',
  },
  {
    mode: 'anime',
    label: '动画超清 2K (Anime4K)',
    shortBadge: 'AI 动画2K',
    description: '3通道 2K 超分 + Anime4K 线条重建 + 降噪，适合新番动画',
  },
  {
    mode: 'anime_strong',
    label: '动画极致去糊 2K+',
    shortBadge: 'AI 极致2K+',
    description: '强效去动态模糊 + 双重线条锐化，专治低码率大场景发糊',
  },
  {
    mode: 'cinema',
    label: '影视超清 2K (CAS)',
    shortBadge: 'AI 影视2K',
    description: '16点抗振铃 2K 升频 + 双尺度 CAS 锐化，适合电影与剧集',
  },
  {
    mode: 'vivid',
    label: '影院 2K HDR',
    shortBadge: 'AI 影院HDR',
    description: '2K 超清升频 + 电影级动态对比与暗部提亮',
  },
];

export function getVideoEnhanceBadge(mode: VideoEnhanceMode): string {
  return VIDEO_ENHANCE_OPTIONS.find((opt) => opt.mode === mode)?.shortBadge || '';
}

const MAX_ENHANCE_WIDTH = 3840;
const MAX_ENHANCE_HEIGHT = 2160;
const MIN_2K_TARGET_WIDTH = 2560;
const MIN_2K_TARGET_HEIGHT = 1440;

/**
 * Compute optimal WebGL backing canvas dimensions matching the video's aspect ratio.
 * Allows up to 4x upscale (capped at 4K) so even 608p/720p streams render cleanly
 * at native 2K (2560x1440) without browser CSS bilinear blurring.
 */
export function computeEnhancerCanvasSize(
  videoWidth: number,
  videoHeight: number,
  displayWidth: number,
  displayHeight: number,
  devicePixelRatio: number = 1
): { width: number; height: number } {
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { width: 0, height: 0 };
  }

  const safeDpr = Math.min(2, Math.max(1, Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1));
  const aspect = videoWidth / videoHeight;

  let targetWidth = videoWidth;
  let targetHeight = videoHeight;

  if (displayWidth > 0 && displayHeight > 0) {
    const physicalW = displayWidth * safeDpr;
    const physicalH = displayHeight * safeDpr;
    const displayAspect = physicalW / physicalH;

    if (displayAspect > aspect) {
      targetHeight = Math.max(videoHeight, physicalH);
      targetWidth = targetHeight * aspect;
    } else {
      targetWidth = Math.max(videoWidth, physicalW);
      targetHeight = targetWidth / aspect;
    }
  } else {
    // Default to crisp 2K backing target if display metrics aren't ready yet
    if (aspect >= 1) {
      targetWidth = Math.max(videoWidth, MIN_2K_TARGET_WIDTH);
      targetHeight = targetWidth / aspect;
    } else {
      targetHeight = Math.max(videoHeight, MIN_2K_TARGET_HEIGHT);
      targetWidth = targetHeight * aspect;
    }
  }

  // Allow up to 4x source upscale (handles 1080x608 -> 2560x1440 cleanly), capped at 4K
  const maxWidth = Math.min(MAX_ENHANCE_WIDTH, Math.round(videoWidth * 4));
  const maxHeight = Math.min(MAX_ENHANCE_HEIGHT, Math.round(videoHeight * 4));

  if (targetWidth > maxWidth) {
    targetWidth = maxWidth;
    targetHeight = targetWidth / aspect;
  }
  if (targetHeight > maxHeight) {
    targetHeight = maxHeight;
    targetWidth = targetHeight * aspect;
  }

  return {
    width: Math.max(2, Math.round(targetWidth)),
    height: Math.max(2, Math.round(targetHeight)),
  };
}

export function modeToShaderUniform(mode: VideoEnhanceMode): number {
  switch (mode) {
    case 'cinema':
      return 1;
    case 'anime':
      return 2;
    case 'anime_strong':
      return 3;
    case 'vivid':
      return 4;
    default:
      return 0;
  }
}

const VERTEX_SHADER_SOURCE = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
varying vec2 v_texCoord;

void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  v_texCoord = a_texCoord;
}
`;

// PASS 1: Native-resolution compression restore, deblocking, pre-deblur & Anime4K line thinning
const PASS1_RESTORE_FRAGMENT = `
precision highp float;

uniform sampler2D u_texture;
uniform vec2 u_texelSize;
uniform int u_mode; // 1=cinema, 2=anime, 3=anime_strong, 4=vivid
varying vec2 v_texCoord;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

void main() {
  vec2 dx = vec2(u_texelSize.x, 0.0);
  vec2 dy = vec2(0.0, u_texelSize.y);

  vec3 mc = texture2D(u_texture, v_texCoord).rgb;
  vec3 tc = texture2D(u_texture, v_texCoord - dy).rgb;
  vec3 bc = texture2D(u_texture, v_texCoord + dy).rgb;
  vec3 ml = texture2D(u_texture, v_texCoord - dx).rgb;
  vec3 mr = texture2D(u_texture, v_texCoord + dx).rgb;
  vec3 tl = texture2D(u_texture, v_texCoord - dx - dy).rgb;
  vec3 tr = texture2D(u_texture, v_texCoord + dx - dy).rgb;
  vec3 bl = texture2D(u_texture, v_texCoord - dx + dy).rgb;
  vec3 br = texture2D(u_texture, v_texCoord + dx + dy).rgb;

  float lmc = luma(mc);
  float ltc = luma(tc); float lbc = luma(bc); float lml = luma(ml); float lmr = luma(mr);
  float ltl = luma(tl); float ltr = luma(tr); float lbl = luma(bl); float lbr = luma(br);

  // Sobel gradient for edge preservation
  float gx = -ltl - 2.0 * lml - lbl + ltr + 2.0 * lmr + lbr;
  float gy = -ltl - 2.0 * ltc - ltr + lbl + 2.0 * lbc + lbr;
  float grad = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

  // 1. Edge-preserving bilateral deblock (suppresses H.264 panning macroblocks & banding)
  float sigma = (u_mode == 2 || u_mode == 3) ? 0.055 : 0.032;
  float wtc = exp(-abs(ltc - lmc) / sigma);
  float wbc = exp(-abs(lbc - lmc) / sigma);
  float wml = exp(-abs(lml - lmc) / sigma);
  float wmr = exp(-abs(lmr - lmc) / sigma);
  float wtl = exp(-abs(ltl - lmc) / sigma) * 0.5;
  float wtr = exp(-abs(ltr - lmc) / sigma) * 0.5;
  float wbl = exp(-abs(lbl - lmc) / sigma) * 0.5;
  float wbr = exp(-abs(lbr - lmc) / sigma) * 0.5;
  float wSum = 2.0 + wtc + wbc + wml + wmr + wtl + wtr + wbl + wbr;
  vec3 denoised = (mc * 2.0 + tc * wtc + bc * wbc + ml * wml + mr * wmr +
                   tl * wtl + tr * wtr + bl * wbl + br * wbr) / wSum;

  // Keep strong real edges untouched by deblock
  vec3 base = mix(denoised, mc, smoothstep(0.06, 0.24, grad));

  // 2. Pre-upscale adaptive deblur (restores compressed panning softness before 2K upscale)
  vec3 blurAvg = (tc + bc + ml + mr) * 0.25;
  vec3 minN = min(min(min(tc, bc), min(ml, mr)), mc);
  vec3 maxN = max(max(max(tc, bc), max(ml, mr)), mc);
  float deblurAmount = (u_mode == 3) ? 0.52 : (u_mode == 2 ? 0.34 : 0.25);
  vec3 deblurred = clamp(base + (base - blurAvg) * deblurAmount, minN * 0.96, maxN * 1.04);

  if (u_mode == 2 || u_mode == 3) {
    // 3. Anime4K Pass-1 Dark Line Thinning & Anti-Blur at native pixel grid:
    // If center is darker than opposing neighbors, shrink thick compressed ink borders
    vec3 min3 = min(minN, min(min(tl, tr), min(bl, br)));
    vec3 max3 = max(maxN, max(max(tl, tr), max(bl, br)));
    float localContrast = luma(max3) - luma(min3);
    float darkLineMask = smoothstep(0.06, 0.26, localContrast) * smoothstep(0.55, 0.12, luma(min3));

    // Push blurred halo pixels adjacent to dark ink lines sharply toward lighter cel interior
    // while keeping core dark lines crisp and deep
    float centerIsDarkCore = smoothstep(0.12, 0.02, lmc - luma(min3));
    float thinStrength = (u_mode == 3) ? 0.42 : 0.28;
    float darkenStrength = (u_mode == 3) ? 0.22 : 0.12;

    // Slightly tighten blurry edges near lines
    vec3 thinned = mix(deblurred, maxN, (1.0 - centerIsDarkCore) * darkLineMask * thinStrength * smoothstep(0.08, 0.30, grad));
    thinned = mix(thinned, min3, centerIsDarkCore * darkLineMask * darkenStrength);
    gl_FragColor = vec4(clamp(thinned, 0.0, 1.0), 1.0);
    return;
  }

  gl_FragColor = vec4(clamp(deblurred, 0.0, 1.0), 1.0);
}
`;

// PASS 2: True 16-tap (4x4) Anti-Ringing Catmull-Rom Bicubic Upscaler into 2K/4K FBO
const PASS2_BICUBIC_UPSCALE_FRAGMENT = `
precision highp float;

uniform sampler2D u_texture;
uniform vec2 u_srcSize;
uniform vec2 u_srcTexelSize;
varying vec2 v_texCoord;

// Catmull-Rom cubic spline weights (B=0, C=0.5) - sharp edge reconstruction
vec4 cubicWeights(float x) {
  float x2 = x * x;
  float x3 = x2 * x;
  return vec4(
    -0.5 * x3 + x2 - 0.5 * x,
     1.5 * x3 - 2.5 * x2 + 1.0,
    -1.5 * x3 + 2.0 * x2 + 0.5 * x,
     0.5 * x3 - 0.5 * x2
  );
}

void main() {
  vec2 pos = v_texCoord * u_srcSize - 0.5;
  vec2 base = floor(pos);
  vec2 f = pos - base;

  vec4 wx = cubicWeights(f.x);
  vec4 wy = cubicWeights(f.y);

  vec2 uv0 = (base - 0.5) * u_srcTexelSize;

  vec3 sum = vec3(0.0);
  // Track inner 2x2 neighborhood min/max for anti-ringing clamping (madVR/MPV style)
  vec3 c11 = texture2D(u_texture, uv0 + vec2(1.0, 1.0) * u_srcTexelSize).rgb;
  vec3 c21 = texture2D(u_texture, uv0 + vec2(2.0, 1.0) * u_srcTexelSize).rgb;
  vec3 c12 = texture2D(u_texture, uv0 + vec2(1.0, 2.0) * u_srcTexelSize).rgb;
  vec3 c22 = texture2D(u_texture, uv0 + vec2(2.0, 2.0) * u_srcTexelSize).rgb;
  vec3 min2x2 = min(min(c11, c21), min(c12, c22));
  vec3 max2x2 = max(max(c11, c21), max(c12, c22));

  // Unrolled 4x4 Catmull-Rom taps for WebGL1 & WebGL2 compatibility
  for (int j = 0; j < 4; j++) {
    float fy = float(j);
    float wj = (j == 0) ? wy.x : (j == 1 ? wy.y : (j == 2 ? wy.z : wy.w));
    vec3 row =
      texture2D(u_texture, uv0 + vec2(0.0, fy) * u_srcTexelSize).rgb * wx.x +
      texture2D(u_texture, uv0 + vec2(1.0, fy) * u_srcTexelSize).rgb * wx.y +
      texture2D(u_texture, uv0 + vec2(2.0, fy) * u_srcTexelSize).rgb * wx.z +
      texture2D(u_texture, uv0 + vec2(3.0, fy) * u_srcTexelSize).rgb * wx.w;
    sum += row * wj;
  }

  // Anti-ringing clamp prevents dark/white halos around sharp anime line-art
  vec3 clamped = clamp(sum, min2x2, max2x2);
  vec3 finalColor = mix(sum, clamped, 0.78);

  gl_FragColor = vec4(clamp(finalColor, 0.0, 1.0), 1.0);
}
`;

// PASS 3: High-Resolution 2K Line Reconstruction + Dual-Radius AMD CAS + Color/HDR Finish
const PASS3_REFINE_FRAGMENT = `
precision highp float;

uniform sampler2D u_texture;
uniform vec2 u_texelSize; // 1.0 / target2KWidth, 1.0 / target2KHeight
uniform int u_mode; // 1=cinema, 2=anime, 3=anime_strong, 4=vivid
varying vec2 v_texCoord;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

vec3 applyVibrance(vec3 color, float amount) {
  float avg = (color.r + color.g + color.b) / 3.0;
  float mx = max(color.r, max(color.g, color.b));
  float amt = (mx - avg) * (-amount * 3.0);
  return mix(color, vec3(mx), amt);
}

// AMD FidelityFX Contrast Adaptive Sharpening (CAS)
vec3 applyCAS(vec3 c, vec3 n, vec3 s, vec3 w, vec3 e, float sharpness) {
  vec3 minRGB = min(min(min(n, s), min(w, e)), c);
  vec3 maxRGB = max(max(max(n, s), max(w, e)), c);
  vec3 rcpMaxRGB = 1.0 / max(maxRGB, vec3(0.0001));
  vec3 ampRGB = clamp(min(minRGB, 2.0 - maxRGB) * rcpMaxRGB, 0.0, 1.0);
  ampRGB = sqrt(ampRGB);
  float peak = -1.0 / mix(8.0, 4.6, sharpness);
  vec3 weight = ampRGB * peak;
  vec3 rcpWeight = 1.0 / (1.0 + 4.0 * weight);
  return clamp(((n + s + w + e) * weight + c) * rcpWeight, 0.0, 1.0);
}

void main() {
  vec2 dx = vec2(u_texelSize.x, 0.0);
  vec2 dy = vec2(0.0, u_texelSize.y);

  // Fine 2K 1px neighborhood
  vec3 mc = texture2D(u_texture, v_texCoord).rgb;
  vec3 tc = texture2D(u_texture, v_texCoord - dy).rgb;
  vec3 bc = texture2D(u_texture, v_texCoord + dy).rgb;
  vec3 ml = texture2D(u_texture, v_texCoord - dx).rgb;
  vec3 mr = texture2D(u_texture, v_texCoord + dx).rgb;

  // Medium 2K 2.2px neighborhood (specifically combats panning/compression softness on 2K monitors)
  vec2 dx2 = dx * 2.2;
  vec2 dy2 = dy * 2.2;
  vec3 tc2 = texture2D(u_texture, v_texCoord - dy2).rgb;
  vec3 bc2 = texture2D(u_texture, v_texCoord + dy2).rgb;
  vec3 ml2 = texture2D(u_texture, v_texCoord - dx2).rgb;
  vec3 mr2 = texture2D(u_texture, v_texCoord + dx2).rgb;

  if (u_mode == 1) {
    // Cinema 2K: Dual-radius CAS + clean micro-contrast
    vec3 med = applyCAS(mc, tc2, bc2, ml2, mr2, 0.45);
    vec3 fine = applyCAS(med, tc, bc, ml, mr, 0.78);
    fine = mix(fine, smoothstep(0.0, 1.0, fine), 0.10);
    fine = applyVibrance(fine, 0.08);
    gl_FragColor = vec4(clamp(fine, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 2 || u_mode == 3) {
    // Anime4K 2K High-Res Line Reconstruction + Dual-Radius CAS
    vec3 tl = texture2D(u_texture, v_texCoord - dx - dy).rgb;
    vec3 tr = texture2D(u_texture, v_texCoord + dx - dy).rgb;
    vec3 bl = texture2D(u_texture, v_texCoord - dx + dy).rgb;
    vec3 br = texture2D(u_texture, v_texCoord + dx + dy).rgb;

    float ltl = luma(tl); float ltc = luma(tc); float ltr = luma(tr);
    float lml = luma(ml); float lmc = luma(mc); float lmr = luma(mr);
    float lbl = luma(bl); float lbc = luma(bc); float lbr = luma(br);

    float gx = -ltl - 2.0 * lml - lbl + ltr + 2.0 * lmr + lbr;
    float gy = -ltl - 2.0 * ltc - ltr + lbl + 2.0 * lbc + lbr;
    float grad = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

    // 2K Dark-Line Push & Crisp Reconstruction
    vec3 minN = min(min(min(tc, bc), min(ml, mr)), min(min(tl, tr), min(bl, br)));
    vec3 maxN = max(max(max(tc, bc), max(ml, mr)), max(max(tl, tr), max(bl, br)));
    float contrast = luma(maxN) - luma(minN);
    float isInkEdge = smoothstep(0.05, 0.25, contrast) * smoothstep(0.55, 0.12, luma(minN));

    // Anime4K high-res edge tightening: snap blurred edge pixels toward darkest ink or clean cel
    float pushStrength = (u_mode == 3) ? 0.52 : 0.32;
    vec3 pushed = mix(
      mc,
      minN,
      clamp(grad * isInkEdge * pushStrength * smoothstep(0.02, 0.18, lmc - luma(minN)), 0.0, 0.48)
    );

    // Medium-radius CAS restores clarity during large camera pans
    float medSharp = (u_mode == 3) ? 0.72 : 0.42;
    float fineSharp = (u_mode == 3) ? 0.96 : 0.85;
    vec3 med = applyCAS(pushed, tc2, bc2, ml2, mr2, medSharp);
    vec3 sharp = applyCAS(med, tc, bc, ml, mr, fineSharp);

    // Slight anime line crispness & clean vibrance
    sharp = mix(sharp, smoothstep(0.0, 1.0, sharp), u_mode == 3 ? 0.14 : 0.08);
    sharp = applyVibrance(sharp, u_mode == 3 ? 0.16 : 0.12);

    gl_FragColor = vec4(clamp(sharp, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 4) {
    // Cinema 2K HDR: Dual-radius CAS + shadow lift + filmic S-curve + rich vibrance
    vec3 med = applyCAS(mc, tc2, bc2, ml2, mr2, 0.55);
    vec3 color = applyCAS(med, tc, bc, ml, mr, 0.84);
    float y = luma(color);
    float shadowLift = (1.0 - smoothstep(0.0, 0.35, y)) * 0.048;
    color = color + vec3(shadowLift);
    color = mix(color, smoothstep(0.0, 1.0, color), 0.24);
    color = applyVibrance(color, 0.22);
    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
    return;
  }

  gl_FragColor = vec4(mc, 1.0);
}
`;

interface RenderTarget {
  fbo: WebGLFramebuffer;
  texture: WebGLTexture;
  width: number;
  height: number;
}

export class WebGLVideoEnhancer {
  private gl: WebGLRenderingContext | WebGL2RenderingContext;
  private pass1Program: WebGLProgram;
  private pass2Program: WebGLProgram;
  private pass3Program: WebGLProgram;
  private sourceTexture: WebGLTexture;
  private nativeTarget: RenderTarget | null = null;
  private hiResTarget: RenderTarget | null = null;
  private positionBuffer: WebGLBuffer;
  private texCoordFlipBuffer: WebGLBuffer;
  private texCoordNormalBuffer: WebGLBuffer;
  private destroyed = false;

  // Cached uniform & attribute locations
  private p1: { aPos: number; aTex: number; uTexel: WebGLUniformLocation | null; uMode: WebGLUniformLocation | null };
  private p2: { aPos: number; aTex: number; uSrcSize: WebGLUniformLocation | null; uSrcTexel: WebGLUniformLocation | null };
  private p3: { aPos: number; aTex: number; uTexel: WebGLUniformLocation | null; uMode: WebGLUniformLocation | null };

  constructor(canvas: HTMLCanvasElement) {
    const contextAttrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };

    const gl =
      (canvas.getContext('webgl2', contextAttrs) as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl', contextAttrs) as WebGLRenderingContext | null);

    if (!gl) {
      throw new Error('WebGL not supported');
    }
    this.gl = gl;

    this.pass1Program = this.createProgram(VERTEX_SHADER_SOURCE, PASS1_RESTORE_FRAGMENT);
    this.pass2Program = this.createProgram(VERTEX_SHADER_SOURCE, PASS2_BICUBIC_UPSCALE_FRAGMENT);
    this.pass3Program = this.createProgram(VERTEX_SHADER_SOURCE, PASS3_REFINE_FRAGMENT);

    this.p1 = {
      aPos: gl.getAttribLocation(this.pass1Program, 'a_position'),
      aTex: gl.getAttribLocation(this.pass1Program, 'a_texCoord'),
      uTexel: gl.getUniformLocation(this.pass1Program, 'u_texelSize'),
      uMode: gl.getUniformLocation(this.pass1Program, 'u_mode'),
    };
    this.p2 = {
      aPos: gl.getAttribLocation(this.pass2Program, 'a_position'),
      aTex: gl.getAttribLocation(this.pass2Program, 'a_texCoord'),
      uSrcSize: gl.getUniformLocation(this.pass2Program, 'u_srcSize'),
      uSrcTexel: gl.getUniformLocation(this.pass2Program, 'u_srcTexelSize'),
    };
    this.p3 = {
      aPos: gl.getAttribLocation(this.pass3Program, 'a_position'),
      aTex: gl.getAttribLocation(this.pass3Program, 'a_texCoord'),
      uTexel: gl.getUniformLocation(this.pass3Program, 'u_texelSize'),
      uMode: gl.getUniformLocation(this.pass3Program, 'u_mode'),
    };

    const positionBuffer = gl.createBuffer();
    const texCoordFlipBuffer = gl.createBuffer();
    const texCoordNormalBuffer = gl.createBuffer();
    if (!positionBuffer || !texCoordFlipBuffer || !texCoordNormalBuffer) {
      throw new Error('Failed to create WebGL buffers');
    }

    this.positionBuffer = positionBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    // Flipped Y for sampling HTMLVideoElement in Pass 1 -> FBO
    this.texCoordFlipBuffer = texCoordFlipBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, texCoordFlipBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
      gl.STATIC_DRAW
    );

    // Standard Y for FBO -> FBO and FBO -> Screen
    this.texCoordNormalBuffer = texCoordNormalBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, texCoordNormalBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW
    );

    this.sourceTexture = this.createTexture(gl.LINEAR);
  }

  private createTexture(filter: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error('Failed to create WebGL texture');
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    return tex;
  }

  private ensureRenderTarget(existing: RenderTarget | null, width: number, height: number): RenderTarget {
    if (existing && existing.width === width && existing.height === height) {
      return existing;
    }

    const gl = this.gl;
    if (existing) {
      gl.deleteFramebuffer(existing.fbo);
      gl.deleteTexture(existing.texture);
    }

    const texture = this.createTexture(gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const fbo = gl.createFramebuffer();
    if (!fbo) {
      gl.deleteTexture(texture);
      throw new Error('Failed to create WebGL framebuffer');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return { fbo, texture, width, height };
  }

  private createProgram(vertSrc: string, fragSrc: string): WebGLProgram {
    const gl = this.gl;
    const vert = this.compileShader(gl.VERTEX_SHADER, vertSrc);
    const frag = this.compileShader(gl.FRAGMENT_SHADER, fragSrc);

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      throw new Error('Failed to create WebGL program');
    }

    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);

    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) || 'Unknown link error';
      gl.deleteProgram(program);
      throw new Error(`WebGL link failed: ${info}`);
    }
    return program;
  }

  private compileShader(type: number, source: string): WebGLShader {
    const shader = this.gl.createShader(type);
    if (!shader) throw new Error('Failed to create WebGL shader');
    this.gl.shaderSource(shader, source);
    this.gl.compileShader(shader);
    if (!this.gl.getShaderParameter(shader, this.gl.COMPILE_STATUS)) {
      const log = this.gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
      this.gl.deleteShader(shader);
      throw new Error(`WebGL shader compile failed: ${log}`);
    }
    return shader;
  }

  private bindQuad(aPos: number, aTex: number, texCoordBuf: WebGLBuffer): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, texCoordBuf);
    gl.enableVertexAttribArray(aTex);
    gl.vertexAttribPointer(aTex, 2, gl.FLOAT, false, 0, 0);
  }

  public render(video: HTMLVideoElement, mode: VideoEnhanceMode): boolean {
    if (this.destroyed || this.gl.isContextLost()) return false;
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return false;
    }

    const gl = this.gl;
    const srcW = video.videoWidth;
    const srcH = video.videoHeight;
    const outW = gl.drawingBufferWidth;
    const outH = gl.drawingBufferHeight;
    if (outW <= 0 || outH <= 0) return false;

    const modeId = modeToShaderUniform(mode);

    // Ensure intermediate FBOs exist at exact native & 2K/4K target resolutions
    this.nativeTarget = this.ensureRenderTarget(this.nativeTarget, srcW, srcH);
    this.hiResTarget = this.ensureRenderTarget(this.hiResTarget, outW, outH);

    // Upload current video frame to source texture (may throw SecurityError on non-CORS direct MP4)
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

    // --- PASS 1: Native-res Compression Restore / Deblock / Anime Line Thinning ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.nativeTarget.fbo);
    gl.viewport(0, 0, srcW, srcH);
    gl.useProgram(this.pass1Program);
    this.bindQuad(this.p1.aPos, this.p1.aTex, this.texCoordNormalBuffer);
    if (this.p1.uTexel) gl.uniform2f(this.p1.uTexel, 1.0 / srcW, 1.0 / srcH);
    if (this.p1.uMode) gl.uniform1i(this.p1.uMode, modeId);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // --- PASS 2: 16-tap Anti-Ringing Catmull-Rom Bicubic 2K/4K Super-Resolution Upscale ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hiResTarget.fbo);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.pass2Program);
    gl.bindTexture(gl.TEXTURE_2D, this.nativeTarget.texture);
    this.bindQuad(this.p2.aPos, this.p2.aTex, this.texCoordNormalBuffer);
    if (this.p2.uSrcSize) gl.uniform2f(this.p2.uSrcSize, srcW, srcH);
    if (this.p2.uSrcTexel) gl.uniform2f(this.p2.uSrcTexel, 1.0 / srcW, 1.0 / srcH);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // --- PASS 3: 2K High-Res Anime4K Line Reconstruction + Dual-Radius CAS -> Screen ---
    // Flip Y on final output to match HTMLVideoElement top-down orientation
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.pass3Program);
    gl.bindTexture(gl.TEXTURE_2D, this.hiResTarget.texture);
    this.bindQuad(this.p3.aPos, this.p3.aTex, this.texCoordFlipBuffer);
    if (this.p3.uTexel) gl.uniform2f(this.p3.uTexel, 1.0 / outW, 1.0 / outH);
    if (this.p3.uMode) gl.uniform1i(this.p3.uMode, modeId);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    return true;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const gl = this.gl;
    if (this.nativeTarget) {
      gl.deleteFramebuffer(this.nativeTarget.fbo);
      gl.deleteTexture(this.nativeTarget.texture);
      this.nativeTarget = null;
    }
    if (this.hiResTarget) {
      gl.deleteFramebuffer(this.hiResTarget.fbo);
      gl.deleteTexture(this.hiResTarget.texture);
      this.hiResTarget = null;
    }
    gl.deleteTexture(this.sourceTexture);
    gl.deleteBuffer(this.positionBuffer);
    gl.deleteBuffer(this.texCoordFlipBuffer);
    gl.deleteBuffer(this.texCoordNormalBuffer);
    gl.deleteProgram(this.pass1Program);
    gl.deleteProgram(this.pass2Program);
    gl.deleteProgram(this.pass3Program);
  }
}

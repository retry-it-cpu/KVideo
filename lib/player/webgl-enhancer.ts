/**
 * Real-time GPU Video Quality Enhancer (WebGL2 / WebGL1)
 *
 * Implements client-side GPU shaders inspired by:
 * - AMD FidelityFX CAS (Contrast Adaptive Sharpening) + edge-aware compression deblocking
 * - Anime4K line-art thinning & gradient edge reconstruction for anime streams
 * - Cinema HDR dynamic local contrast & perceptual vibrance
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
    mode: 'cinema',
    label: '影视超清 (CAS)',
    shortBadge: 'AI 影视超清',
    description: '自适应对比锐化 + 轻量去色块，适合电影与剧集',
  },
  {
    mode: 'anime',
    label: '动画超清 (Anime4K)',
    shortBadge: 'AI 动画超清',
    description: '边缘线条重建 + 色块降噪，专为新番动画优化',
  },
  {
    mode: 'vivid',
    label: '影院 HDR',
    shortBadge: 'AI 影院HDR',
    description: '超清锐化 + 动态对比度与电影级色彩增强',
  },
];

export function getVideoEnhanceBadge(mode: VideoEnhanceMode): string {
  return VIDEO_ENHANCE_OPTIONS.find((opt) => opt.mode === mode)?.shortBadge || '';
}

const MAX_ENHANCE_WIDTH = 3840;
const MAX_ENHANCE_HEIGHT = 2160;

/**
 * Compute optimal WebGL backing canvas dimensions matching the video's aspect ratio
 * and upscaling to crisp display pixels (capped at 4K to protect GPU memory).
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

    // Fit inside physical container while preserving exact video aspect ratio
    if (displayAspect > aspect) {
      targetHeight = Math.max(videoHeight, physicalH);
      targetWidth = targetHeight * aspect;
    } else {
      targetWidth = Math.max(videoWidth, physicalW);
      targetHeight = targetWidth / aspect;
    }
  }

  // Cap maximum upscale factor to 2x source dimensions and 4K ceiling
  const maxWidth = Math.min(MAX_ENHANCE_WIDTH, Math.round(videoWidth * 2));
  const maxHeight = Math.min(MAX_ENHANCE_HEIGHT, Math.round(videoHeight * 2));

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

const VERTEX_SHADER_SOURCE = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
varying vec2 v_texCoord;

void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  v_texCoord = a_texCoord;
}
`;

const FRAGMENT_SHADER_SOURCE = `
precision highp float;

uniform sampler2D u_texture;
uniform vec2 u_texelSize;
uniform int u_mode; // 1 = cinema (CAS), 2 = anime (Anime4K), 3 = vivid (HDR)
varying vec2 v_texCoord;

float getLuma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

// Perceptual vibrance: boosts muted tones without oversaturating skin tones
vec3 applyVibrance(vec3 color, float amount) {
  float average = (color.r + color.g + color.b) / 3.0;
  float mx = max(color.r, max(color.g, color.b));
  float amt = (mx - average) * (-amount * 3.0);
  return mix(color, vec3(mx), amt);
}

// AMD FidelityFX Contrast Adaptive Sharpening (CAS) 5-tap kernel
vec3 applyCAS(vec3 c, vec3 n, vec3 s, vec3 w, vec3 e, float sharpness) {
  vec3 minRGB = min(min(min(n, s), min(w, e)), c);
  vec3 maxRGB = max(max(max(n, s), max(w, e)), c);
  vec3 rcpMaxRGB = 1.0 / max(maxRGB, vec3(0.0001));
  vec3 ampRGB = clamp(min(minRGB, 2.0 - maxRGB) * rcpMaxRGB, 0.0, 1.0);
  ampRGB = sqrt(ampRGB);
  float peak = -1.0 / mix(8.0, 5.0, sharpness);
  vec3 weight = ampRGB * peak;
  vec3 rcpWeight = 1.0 / (1.0 + 4.0 * weight);
  vec3 outColor = ((n + s + w + e) * weight + c) * rcpWeight;
  return clamp(outColor, 0.0, 1.0);
}

// Edge-aware light bilateral smoothing to suppress compression macroblocking on flat areas
vec3 edgeAwareDeblock(vec3 c, vec3 n, vec3 s, vec3 w, vec3 e, float sigma) {
  float lc = getLuma(c);
  float wn = exp(-abs(getLuma(n) - lc) / sigma);
  float ws = exp(-abs(getLuma(s) - lc) / sigma);
  float ww = exp(-abs(getLuma(w) - lc) / sigma);
  float we = exp(-abs(getLuma(e) - lc) / sigma);
  float wSum = 2.0 + wn + ws + ww + we;
  return (c * 2.0 + n * wn + s * ws + w * ww + e * we) / wSum;
}

void main() {
  vec2 dx = vec2(u_texelSize.x, 0.0);
  vec2 dy = vec2(0.0, u_texelSize.y);

  vec3 mc = texture2D(u_texture, v_texCoord).rgb;
  vec3 tc = texture2D(u_texture, v_texCoord - dy).rgb;
  vec3 bc = texture2D(u_texture, v_texCoord + dy).rgb;
  vec3 ml = texture2D(u_texture, v_texCoord - dx).rgb;
  vec3 mr = texture2D(u_texture, v_texCoord + dx).rgb;

  if (u_mode == 1) {
    // Mode 1: Cinema Super-Res (Light Deblock + AMD CAS + Subtle Micro-Contrast)
    vec3 clean = edgeAwareDeblock(mc, tc, bc, ml, mr, 0.035);
    vec3 color = applyCAS(clean, tc, bc, ml, mr, 0.72);
    // Gentle micro-contrast curve
    color = mix(color, smoothstep(0.0, 1.0, color), 0.12);
    color = applyVibrance(color, 0.08);
    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 2) {
    // Mode 2: Anime4K-inspired Line-Art Reconstruction + Cel Denoise + CAS
    vec3 tl = texture2D(u_texture, v_texCoord - dx - dy).rgb;
    vec3 tr = texture2D(u_texture, v_texCoord + dx - dy).rgb;
    vec3 bl = texture2D(u_texture, v_texCoord - dx + dy).rgb;
    vec3 br = texture2D(u_texture, v_texCoord + dx + dy).rgb;

    float ltl = getLuma(tl); float ltc = getLuma(tc); float ltr = getLuma(tr);
    float lml = getLuma(ml); float lmc = getLuma(mc); float lmr = getLuma(mr);
    float lbl = getLuma(bl); float lbc = getLuma(bc); float lbr = getLuma(br);

    // Sobel gradient magnitude for edge detection
    float gx = -ltl - 2.0 * lml - lbl + ltr + 2.0 * lmr + lbr;
    float gy = -ltl - 2.0 * ltc - ltr + lbl + 2.0 * lbc + lbr;
    float grad = clamp(sqrt(gx * gx + gy * gy), 0.0, 1.0);

    // 1. Cel-region denoise in low-gradient areas (removes H.264 mosquito noise)
    vec3 denoised = edgeAwareDeblock(mc, tc, bc, ml, mr, 0.05);
    vec3 base = mix(denoised, mc, smoothstep(0.05, 0.22, grad));

    // 2. Anime4K-style dark line thinning & crisp outline restoration:
    // Find lightest & darkest neighbors across opposite pairs; pull blurred dark borders sharper
    vec3 minN = min(min(min(tc, bc), min(ml, mr)), min(min(tl, tr), min(bl, br)));
    vec3 maxN = max(max(max(tc, bc), max(ml, mr)), max(max(tl, tr), max(bl, br)));
    float localContrast = getLuma(maxN) - getLuma(minN);

    // Detect dark anime ink lines (local minimum significantly darker than center & local maximum)
    float isNearDarkLine = smoothstep(0.08, 0.32, localContrast) * smoothstep(0.55, 0.15, getLuma(minN));
    float lineStrength = clamp(grad * isNearDarkLine * 0.42, 0.0, 0.35);

    // Push blurred edge pixels crisply toward sharper outline / cel interior
    vec3 reconstructed = mix(base, minN, lineStrength * smoothstep(0.04, 0.25, lmc - getLuma(minN)));

    // 3. Adaptive CAS sharpening pass to restore crispness without ringing
    vec3 sharpened = applyCAS(reconstructed, tc, bc, ml, mr, 0.88);
    sharpened = applyVibrance(sharpened, 0.14);

    gl_FragColor = vec4(clamp(sharpened, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 3) {
    // Mode 3: Cinema HDR (CAS + Shadow Lift + Filmic S-Curve + Rich Vibrance)
    vec3 clean = edgeAwareDeblock(mc, tc, bc, ml, mr, 0.03);
    vec3 color = applyCAS(clean, tc, bc, ml, mr, 0.78);

    // Subtle shadow recovery & highlight protection
    float luma = getLuma(color);
    float shadowLift = (1.0 - smoothstep(0.0, 0.35, luma)) * 0.045;
    color = color + vec3(shadowLift);

    // Filmic contrast S-curve
    color = mix(color, smoothstep(0.0, 1.0, color), 0.24);
    color = applyVibrance(color, 0.22);

    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
    return;
  }

  gl_FragColor = vec4(mc, 1.0);
}
`;

export function modeToShaderUniform(mode: VideoEnhanceMode): number {
  switch (mode) {
    case 'cinema':
      return 1;
    case 'anime':
      return 2;
    case 'vivid':
      return 3;
    default:
      return 0;
  }
}

export class WebGLVideoEnhancer {
  private gl: WebGLRenderingContext | WebGL2RenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private positionBuffer: WebGLBuffer;
  private texCoordBuffer: WebGLBuffer;
  private uTexelSize: WebGLUniformLocation | null;
  private uMode: WebGLUniformLocation | null;
  private destroyed = false;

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

    const vert = this.compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const frag = this.compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);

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

    this.program = program;
    gl.useProgram(program);

    // Full-screen quad vertices
    const positionBuffer = gl.createBuffer();
    if (!positionBuffer) throw new Error('Failed to create position buffer');
    this.positionBuffer = positionBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    const aPos = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    // Texture coordinates (flip Y for HTMLVideoElement)
    const texCoordBuffer = gl.createBuffer();
    if (!texCoordBuffer) throw new Error('Failed to create texCoord buffer');
    this.texCoordBuffer = texCoordBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, texCoordBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
      gl.STATIC_DRAW
    );
    const aTex = gl.getAttribLocation(program, 'a_texCoord');
    gl.enableVertexAttribArray(aTex);
    gl.vertexAttribPointer(aTex, 2, gl.FLOAT, false, 0, 0);

    // Video texture
    const texture = gl.createTexture();
    if (!texture) throw new Error('Failed to create texture');
    this.texture = texture;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.uTexelSize = gl.getUniformLocation(program, 'u_texelSize');
    this.uMode = gl.getUniformLocation(program, 'u_mode');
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

  public render(video: HTMLVideoElement, mode: VideoEnhanceMode): boolean {
    if (this.destroyed || this.gl.isContextLost()) return false;
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return false;
    }

    const gl = this.gl;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.useProgram(this.program);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);

    // Upload current video frame to GPU texture (may throw SecurityError if non-CORS direct MP4)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

    if (this.uTexelSize) {
      gl.uniform2f(this.uTexelSize, 1.0 / video.videoWidth, 1.0 / video.videoHeight);
    }
    if (this.uMode) {
      gl.uniform1i(this.uMode, modeToShaderUniform(mode));
    }

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const gl = this.gl;
    gl.deleteTexture(this.texture);
    gl.deleteBuffer(this.positionBuffer);
    gl.deleteBuffer(this.texCoordBuffer);
    gl.deleteProgram(this.program);
  }
}

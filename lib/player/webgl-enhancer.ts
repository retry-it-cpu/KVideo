/**
 * Real-time Multi-Pass GPU Video Quality Enhancer (WebGL2 / WebGL1)
 *
 * Designed for artifact-free enhancement on devices without hardware RTX VSR:
 *   Pass 1 (Native Resolution FBO):
 *     - Gentle gradient-aware debanding (smooths 8-bit H.264 color banding on dark walls/skies
 *       WITHOUT blurring fine details or creating watercolor patches)
 *   Pass 2 (Target Display Resolution FBO):
 *     - 16-tap (4x4) Anti-Ringing Catmull-Rom Bicubic upscaler (clean, halo-free 2K/4K scaling)
 *   Pass 3 (Screen Output):
 *     - Edge-gated AMD FidelityFX CAS (ONLY sharpens real edges, leaving flat gradients smooth)
 *
 * Note: Users with NVIDIA RTX GPUs (RTX VSR) or Edge VSR should keep mode set to 'off'
 * so the native <video> swapchain passes directly to the GPU's hardware AI upscaler.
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
    label: '关闭 (原画 / RTX显卡AI直通)',
    shortBadge: '',
    description: '原始视频直通，使用 NVIDIA RTX VSR / Edge 硬件AI 时请保持此项',
  },
  {
    mode: 'cinema',
    label: '轻度超清 (去色带 + CAS)',
    shortBadge: '轻度超清',
    description: '温和去压缩色带 + 边缘自适应锐化，不破坏画面质感',
  },
  {
    mode: 'anime',
    label: '2D动画线稿锐化',
    shortBadge: '2D线稿锐化',
    description: '仅针对 2D 平面动画清晰线稿增强（3D动画或RTX显卡请保持关闭）',
  },
  {
    mode: 'vivid',
    label: '影院色彩增强',
    shortBadge: '影院色彩',
    description: '温和锐化 + 自然色彩与暗部层次提升',
  },
];

export function getVideoEnhanceBadge(mode: VideoEnhanceMode): string {
  return VIDEO_ENHANCE_OPTIONS.find((opt) => opt.mode === mode)?.shortBadge || '';
}

const MAX_ENHANCE_WIDTH = 3840;
const MAX_ENHANCE_HEIGHT = 2160;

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
  }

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
    case 'vivid':
      return 3;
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

// PASS 1: Gentle thresholded debanding (only smooths tiny 8-bit quantization steps < 0.025,
// strictly preserves all real textures, edges, and fine 3D details)
const PASS1_DEBAND_FRAGMENT = `
precision highp float;

uniform sampler2D u_texture;
uniform vec2 u_texelSize;
varying vec2 v_texCoord;

void main() {
  vec3 c = texture2D(u_texture, v_texCoord).rgb;

  // Sample 4 symmetric neighbors at 2px radius (f3kdb-style banding smoothing)
  vec2 r = u_texelSize * 2.0;
  vec3 n1 = texture2D(u_texture, v_texCoord + vec2( r.x,  r.y)).rgb;
  vec3 n2 = texture2D(u_texture, v_texCoord + vec2(-r.x,  r.y)).rgb;
  vec3 n3 = texture2D(u_texture, v_texCoord + vec2( r.x, -r.y)).rgb;
  vec3 n4 = texture2D(u_texture, v_texCoord + vec2(-r.x, -r.y)).rgb;

  vec3 avg = (n1 + n2 + n3 + n4) * 0.25;
  vec3 maxDiff = max(max(abs(n1 - c), abs(n2 - c)), max(abs(n3 - c), abs(n4 - c)));
  float peakDiff = max(maxDiff.r, max(maxDiff.g, maxDiff.b));

  // Only blend when ALL 4 neighbors are within 8-bit banding threshold (~6/255 = 0.024)
  // Real details and edges have peakDiff >> 0.024 and stay 100% untouched.
  float debandMask = 1.0 - smoothstep(0.010, 0.026, peakDiff);
  vec3 outColor = mix(c, avg, debandMask * 0.55);

  gl_FragColor = vec4(clamp(outColor, 0.0, 1.0), 1.0);
}
`;

// PASS 2: True 16-tap (4x4) Anti-Ringing Catmull-Rom Bicubic Upscaler into Target FBO
const PASS2_BICUBIC_UPSCALE_FRAGMENT = `
precision highp float;

uniform sampler2D u_texture;
uniform vec2 u_srcSize;
uniform vec2 u_srcTexelSize;
varying vec2 v_texCoord;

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

  vec3 c11 = texture2D(u_texture, uv0 + vec2(1.0, 1.0) * u_srcTexelSize).rgb;
  vec3 c21 = texture2D(u_texture, uv0 + vec2(2.0, 1.0) * u_srcTexelSize).rgb;
  vec3 c12 = texture2D(u_texture, uv0 + vec2(1.0, 2.0) * u_srcTexelSize).rgb;
  vec3 c22 = texture2D(u_texture, uv0 + vec2(2.0, 2.0) * u_srcTexelSize).rgb;
  vec3 min2x2 = min(min(c11, c21), min(c12, c22));
  vec3 max2x2 = max(max(c11, c21), max(c12, c22));

  vec3 sum = vec3(0.0);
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

  // Strict anti-ringing clamp prevents dark/white halos completely
  vec3 clamped = clamp(sum, min2x2, max2x2);
  vec3 finalColor = mix(sum, clamped, 0.90);

  gl_FragColor = vec4(clamp(finalColor, 0.0, 1.0), 1.0);
}
`;

// PASS 3: Edge-gated AMD CAS (never amplifies flat-area compression noise or banding)
const PASS3_REFINE_FRAGMENT = `
precision highp float;

uniform sampler2D u_texture;
uniform vec2 u_texelSize;
uniform int u_mode; // 1=cinema, 2=anime, 3=vivid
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

vec3 applyEdgeGatedCAS(vec3 c, vec3 n, vec3 s, vec3 w, vec3 e, float sharpness, float edgeFloor) {
  vec3 minRGB = min(min(min(n, s), min(w, e)), c);
  vec3 maxRGB = max(max(max(n, s), max(w, e)), c);
  float localSpan = luma(maxRGB - minRGB);

  // Gate sharpening OFF on flat/noisy gradients so H.264 banding is NEVER amplified
  float edgeGate = smoothstep(edgeFloor, edgeFloor + 0.08, localSpan);

  vec3 rcpMaxRGB = 1.0 / max(maxRGB, vec3(0.0001));
  vec3 ampRGB = sqrt(clamp(min(minRGB, 2.0 - maxRGB) * rcpMaxRGB, 0.0, 1.0));
  float peak = -1.0 / mix(8.0, 5.2, sharpness);
  vec3 weight = ampRGB * peak;
  vec3 rcpWeight = 1.0 / (1.0 + 4.0 * weight);
  vec3 sharpened = clamp(((n + s + w + e) * weight + c) * rcpWeight, 0.0, 1.0);
  return mix(c, sharpened, edgeGate);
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
    // Gentle cinema clarity: edge-gated CAS only
    vec3 color = applyEdgeGatedCAS(mc, tc, bc, ml, mr, 0.45, 0.035);
    gl_FragColor = vec4(color, 1.0);
    return;
  }

  if (u_mode == 2) {
    // 2D anime line-art sharpening: higher edge threshold so gradients stay silky smooth
    vec3 color = applyEdgeGatedCAS(mc, tc, bc, ml, mr, 0.65, 0.055);
    color = applyVibrance(color, 0.08);
    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
    return;
  }

  if (u_mode == 3) {
    // Cinema vivid color + mild edge-gated CAS
    vec3 color = applyEdgeGatedCAS(mc, tc, bc, ml, mr, 0.42, 0.035);
    float y = luma(color);
    color = color + vec3((1.0 - smoothstep(0.0, 0.30, y)) * 0.025);
    color = applyVibrance(color, 0.16);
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

  private p1: { aPos: number; aTex: number; uTexel: WebGLUniformLocation | null };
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

    this.pass1Program = this.createProgram(VERTEX_SHADER_SOURCE, PASS1_DEBAND_FRAGMENT);
    this.pass2Program = this.createProgram(VERTEX_SHADER_SOURCE, PASS2_BICUBIC_UPSCALE_FRAGMENT);
    this.pass3Program = this.createProgram(VERTEX_SHADER_SOURCE, PASS3_REFINE_FRAGMENT);

    this.p1 = {
      aPos: gl.getAttribLocation(this.pass1Program, 'a_position'),
      aTex: gl.getAttribLocation(this.pass1Program, 'a_texCoord'),
      uTexel: gl.getUniformLocation(this.pass1Program, 'u_texelSize'),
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

    this.texCoordFlipBuffer = texCoordFlipBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, texCoordFlipBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]),
      gl.STATIC_DRAW
    );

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

    this.nativeTarget = this.ensureRenderTarget(this.nativeTarget, srcW, srcH);
    this.hiResTarget = this.ensureRenderTarget(this.hiResTarget, outW, outH);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);

    // Pass 1: Gentle thresholded debanding at native resolution
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.nativeTarget.fbo);
    gl.viewport(0, 0, srcW, srcH);
    gl.useProgram(this.pass1Program);
    this.bindQuad(this.p1.aPos, this.p1.aTex, this.texCoordNormalBuffer);
    if (this.p1.uTexel) gl.uniform2f(this.p1.uTexel, 1.0 / srcW, 1.0 / srcH);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // Pass 2: 16-tap anti-ringing Catmull-Rom bicubic upscale
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hiResTarget.fbo);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.pass2Program);
    gl.bindTexture(gl.TEXTURE_2D, this.nativeTarget.texture);
    this.bindQuad(this.p2.aPos, this.p2.aTex, this.texCoordNormalBuffer);
    if (this.p2.uSrcSize) gl.uniform2f(this.p2.uSrcSize, srcW, srcH);
    if (this.p2.uSrcTexel) gl.uniform2f(this.p2.uSrcTexel, 1.0 / srcW, 1.0 / srcH);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // Pass 3: Edge-gated CAS output (flips Y for HTMLVideoElement orientation)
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

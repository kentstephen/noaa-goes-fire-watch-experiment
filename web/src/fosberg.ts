import { BOX, H, TOP, W } from "./wx.worker";

/**
 * Fire weather as a picture that moves: each loaded hour is a texture of index values, and the values themselves are mixed
 * between two hours before they are colored, so the map changes smoothly. Both are multiplied by what the ground adds that day
 * (land.worker.ts), so it stays one number and one layer.
 */
/** Brown to light orange, brightness rising all the way. It stops short of cream and yellow, which would hide the fires. Runs from 0 to 80. */
export const RAMP = ["#8f4c1e", "#a6581d", "#c0671d", "#d97a20", "#ec8d2e", "#f89f42", "#ffb05c", "#ffc282"];
/** How solid it is drawn: every value shows, faintly up to LOW, then rising to full at FULL. */
const SOLID = 0.88, LOW = 20, FAINT = 0.42, FULL = 45;
const solid = (z: number) => (z < LOW ? (FAINT * z) / LOW : Math.min(1, FAINT + ((1 - FAINT) * (z - LOW)) / (FULL - LOW)));
/** The same colors and fading for the key. */
export const KEY = `linear-gradient(90deg, ${Array.from({ length: 17 }, (_, i) => `color-mix(in srgb, ${RAMP[Math.min(7, Math.floor((i / 16) * 7) + 1)]} ${Math.round((((i / 16) * 7) % 1 || +(i === 16)) * 100)}%, ${RAMP[Math.floor((i / 16) * 7)]})`).map((c, i) => `color-mix(in srgb, ${c} ${Math.round(solid(i * 5) * 100)}%, transparent)`).join(", ")})`;
export const CORNERS: [[number, number], [number, number], [number, number], [number, number]] = [[BOX.w, BOX.n], [BOX.e, BOX.n], [BOX.e, BOX.s], [BOX.w, BOX.s]];

const VERT = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2(p.x + 1., 1. - p.y) / 2.; gl_Position = vec4(p, 0., 1.); }`;
const FRAG = `#version 300 es
precision highp float;
uniform sampler2D a, b, c, d; uniform float f, g; uniform vec3 ramp[8]; in vec2 uv; out vec4 o;
void main() {
  float z = mix(texture(a, uv).r, texture(b, uv).r, f) * ${TOP}. * mix(texture(c, uv).r, texture(d, uv).r, g) * 2.;
  float x = clamp(z / 80., 0., 1.) * 7.; int i = int(min(x, 6.));
  float w = ${SOLID} * (z < ${LOW}. ? ${FAINT} * z / ${LOW}. : min(1., mix(${FAINT}, 1., (z - ${LOW}.) / ${FULL - LOW}.)));
  o = vec4(mix(ramp[i], ramp[i + 1], x - float(i)) * w, w);
}`;

export function fosbergCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true, antialias: false })!;
  const pr = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(pr, s);
  }
  gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error("the fire weather picture could not be set up");
  gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(gl.getAttribLocation(pr, "p"));
  gl.vertexAttribPointer(gl.getAttribLocation(pr, "p"), 2, gl.FLOAT, false, 0, 0);
  gl.uniform1i(gl.getUniformLocation(pr, "b"), 1);
  gl.uniform1i(gl.getUniformLocation(pr, "c"), 2);
  gl.uniform1i(gl.getUniformLocation(pr, "d"), 3);
  gl.uniform3fv(gl.getUniformLocation(pr, "ramp"), RAMP.flatMap((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)));
  const mix = gl.getUniformLocation(pr, "f"), turned = gl.getUniformLocation(pr, "g");
  return {
    canvas,
    texture(grid: Uint8Array) {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, H, 0, gl.RED, gl.UNSIGNED_BYTE, grid);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      return t;
    },
    drop: (t: WebGLTexture) => gl.deleteTexture(t),
    clear() {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    draw(a: WebGLTexture, b: WebGLTexture, f: number, was: WebGLTexture, land: WebGLTexture, g: number) {
      gl.viewport(0, 0, W, H);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, a);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, b);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, was);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, land);
      gl.uniform1f(turned, g);
      gl.uniform1f(mix, f);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

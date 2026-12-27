import { BOX, H, TOP, W } from "./wx.worker";

/**
 * Fire weather as a picture that moves: each loaded hour is a texture of index values, and the values themselves are mixed
 * between two hours before they are colored, so the map changes smoothly.
 */
/** Inferno from dark violet up to orange, brightness rising all the way; its yellow end is left to the fires. Nothing is drawn below 20. */
export const RAMP = ["#1b0c41", "#3b0f63", "#5c166e", "#7f1e6c", "#a22b62", "#c23b50", "#dc5039", "#ee6a24"];
export const CORNERS: [[number, number], [number, number], [number, number], [number, number]] = [[BOX.w, BOX.n], [BOX.e, BOX.n], [BOX.e, BOX.s], [BOX.w, BOX.s]];

const VERT = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = vec2(p.x + 1., 1. - p.y) / 2.; gl_Position = vec4(p, 0., 1.); }`;
const FRAG = `#version 300 es
precision highp float;
uniform sampler2D a, b; uniform float f; uniform vec3 ramp[8]; in vec2 uv; out vec4 o;
void main() {
  float z = mix(texture(a, uv).r, texture(b, uv).r, f) * ${TOP}.;
  float x = clamp((z - 10.) / 70., 0., 1.) * 7.; int i = int(min(x, 6.));
  float w = .88 * smoothstep(19., 21., z);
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
  gl.uniform3fv(gl.getUniformLocation(pr, "ramp"), RAMP.flatMap((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)));
  const mix = gl.getUniformLocation(pr, "f");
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
    draw(a: WebGLTexture, b: WebGLTexture, f: number) {
      gl.viewport(0, 0, W, H);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, a);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, b);
      gl.uniform1f(mix, f);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

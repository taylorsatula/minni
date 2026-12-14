// Shared GLSL helpers for the sea.

export const BIL = /* glsl */ `
vec4 bil(sampler2D t, vec2 u, float N) {
  vec2 f = floor(u);
  vec2 fr = u - f;
  ivec2 i0 = ivec2(mod(f, N));
  ivec2 i1 = ivec2(mod(f + 1.0, N));
  vec4 a = texelFetch(t, ivec2(i0.x, i0.y), 0);
  vec4 b = texelFetch(t, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(t, ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(t, ivec2(i1.x, i1.y), 0);
  return mix(mix(a, b, fr.x), mix(c, d, fr.x), fr.y);
}
`;

/** Displacement from the two geometry cascades, and the Jacobian of its horizontal part. */
export const DISP = /* glsl */ `
uniform sampler2D casc0, casc1;
uniform vec3 cascL, cascN;
uniform sampler2D fetchTex;
uniform vec2 fetchInfo; // cell size, n
// local fetch -> amplitude of swell, wind sea, chop (same law as the physics)
vec3 shelterW(vec2 p) {
  float f = bil(fetchTex, p / fetchInfo.x - 0.5, fetchInfo.y).r;
  return vec3(min(1.0, 0.35 + 0.65 * sqrt(f / 8000.0)), clamp(sqrt(f / 3000.0), 0.15, 1.0), clamp(sqrt(f / 400.0), 0.3, 1.0));
}
vec3 disp2(vec2 p, float w0, float w1) {
  vec3 sw = shelterW(p);
  vec4 a = bil(casc0, p / cascL.x * cascN.x, cascN.x);
  vec4 b = bil(casc1, p / cascL.y * cascN.y, cascN.y);
  return w0 * sw.x * vec3(a.y, a.x, a.z) + w1 * sw.y * vec3(b.y, b.x, b.z);
}
float jacobian(vec2 p, float e, float w0, float w1, float s) {
  vec3 xp = disp2(p + vec2(e, 0.0), w0, w1), xm = disp2(p - vec2(e, 0.0), w0, w1);
  vec3 zp = disp2(p + vec2(0.0, e), w0, w1), zm = disp2(p - vec2(0.0, e), w0, w1);
  float jxx = 1.0 + s * (xp.x - xm.x) / (2.0 * e);
  float jzz = 1.0 + s * (zp.z - zm.z) / (2.0 * e);
  float jxz = s * (zp.x - zm.x) / (2.0 * e);
  float jzx = s * (xp.z - xm.z) / (2.0 * e);
  return jxx * jzz - jxz * jzx;
}
`;

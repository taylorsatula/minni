// Shared GLSL: the sky gradient (also used as aerial-perspective haze) and toon lighting.

export const SKY_GLSL = /* glsl */ `
uniform vec3 sunDir;
uniform float fogDist;
vec3 skyColor(vec3 d) {
  float h = d.y;
  vec3 zen = vec3(0.10, 0.16, 0.50);
  vec3 mid = vec3(0.36, 0.50, 0.92);
  vec3 hor = vec3(1.00, 0.70, 0.76);
  vec3 c = mix(hor, mid, smoothstep(0.0, 0.22, h));
  c = mix(c, zen, smoothstep(0.22, 0.95, h));
  float s = max(dot(normalize(d), sunDir), 0.0);
  c += vec3(1.0, 0.62, 0.28) * pow(s, 6.0) * 0.45 * (1.0 - smoothstep(0.0, 0.6, h));
  c = mix(c, vec3(1.0, 0.98, 0.9), smoothstep(0.9965, 0.9975, s));
  c += vec3(1.0, 0.85, 0.55) * pow(s, 64.0) * 0.6;
  if (h < 0.0) c = mix(hor, vec3(0.62, 0.66, 0.92), smoothstep(0.0, -0.25, h));
  return c;
}
// rel: world-oriented vector from the camera to the shaded point
vec3 haze(vec3 col, vec3 rel) {
  float dist = length(rel);
  float f = 1.0 - exp(-pow(dist / fogDist, 1.5));
  vec3 hd = normalize(vec3(rel.x, max(rel.y, 0.0) * 0.15, rel.z));
  return mix(col, skyColor(hd), clamp(f, 0.0, 1.0));
}
`;

export const TOON_GLSL = /* glsl */ `
vec3 toonLight(vec3 base, vec3 n, vec3 v, vec3 sun) {
  float ndl = dot(n, sun);
  float lit = smoothstep(-0.02, 0.06, ndl);
  float hi = smoothstep(0.55, 0.62, ndl);
  vec3 shade = mix(vec3(0.50, 0.46, 0.78), vec3(1.0), lit);
  vec3 c = base * shade * (0.92 + 0.18 * hi);
  float rim = smoothstep(0.62, 0.7, 1.0 - max(dot(n, v), 0.0));
  c += rim * 0.12 * vec3(1.0, 0.85, 0.9);
  return c;
}
`;

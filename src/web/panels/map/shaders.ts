/** GLSL for the flat map. Geometry carries cell numbers; everything about a cell is read from textures. */
export const VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;
layout(location = 0) in vec4 aPlace;   // reference east, east - reference, stretch, height
layout(location = 1) in uvec3 aCells;
uniform sampler2D uGround;             // altitude m, slope east, slope north, shore (+ land, - water)
uniform vec4 uView;                    // centre xy in map units, scale to clip space xy
uniform float uCentre, uShift;
flat out uvec3 vCells;
out vec3 vWeight;
out vec4 vGround;
out vec3 vPos;
out float vLon;
const float TAU = 6.283185307179586;
void main() {
  int k = gl_VertexID % 3;
  uint cell = k == 0 ? aCells.x : k == 1 ? aCells.y : aCells.z;
  float ref = aPlace.x - uCentre;
  ref -= TAU * floor(ref / TAU + 0.5);
  if (uShift != 0.0) ref -= sign(ref) * TAU;
  float lon = ref + aPlace.y;
  vLon = lon;
  vCells = aCells;
  vWeight = vec3(k == 0, k == 1, k == 2);
  int w = textureSize(uGround, 0).x;
  vGround = texelFetch(uGround, ivec2(int(cell) % w, int(cell) / w), 0);
  // A smooth position for the fine relief texture, continuous across the map edge.
  float e = aPlace.x + aPlace.y;
  vPos = vec3(cos(e) * aPlace.z, aPlace.w, sin(e) * aPlace.z);
  gl_Position = vec4((vec2(lon * aPlace.z, aPlace.w) - uView.xy) * uView.zw, 0.0, 1.0);
}`

export const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
flat in uvec3 vCells;
in vec3 vWeight;
in vec4 vGround;
in vec3 vPos;
in float vLon;
uniform sampler2D uColor;
uniform usampler2D uInfo;              // category, flags: 1 land, 2 known to A, 4 known to B, hazard << 4
uniform bool uCrisp, uLine, uNatural, uMasked, uCompare;
uniform float uDetail, uCell, uDpr;    // relief texture 0..1, pixels per cell, device pixels per css pixel
uniform uint uFocus;                   // highlighted category, 0 = none
uniform vec3 uShallow, uDeep, uTintA, uTintB;
uniform vec3 uHazard[12];
out vec4 outColor;

float hash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
// Value noise with its gradient.
vec4 noised(vec3 x) {
  vec3 i = floor(x), f = fract(x), u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = hash(i), b = hash(i + vec3(1, 0, 0)), c = hash(i + vec3(0, 1, 0)), d = hash(i + vec3(1, 1, 0));
  float e = hash(i + vec3(0, 0, 1)), g = hash(i + vec3(1, 0, 1)), h = hash(i + vec3(0, 1, 1)), l = hash(i + vec3(1));
  float k1 = b - a, k2 = c - a, k3 = e - a, k4 = a - b - c + d, k5 = a - c - e + h, k6 = a - b - e + g, k7 = -a + b + c - d + e - g - h + l;
  return vec4(a + k1 * u.x + k2 * u.y + k3 * u.z + k4 * u.x * u.y + k5 * u.y * u.z + k6 * u.z * u.x + k7 * u.x * u.y * u.z,
    du * vec3(k1 + k4 * u.y + k6 * u.z + k7 * u.y * u.z, k2 + k5 * u.z + k4 * u.x + k7 * u.z * u.x, k3 + k6 * u.x + k5 * u.y + k7 * u.x * u.y));
}
float slopeLen(float v) { return max(length(vec2(dFdx(v), dFdy(v))), 1e-6); }
void main() {
  float over = abs(vLon) - 3.14159265;
  if (over > 0.0) discard;
  int size = textureSize(uColor, 0).x;
  ivec3 id = ivec3(vCells);
  ivec2 t0 = ivec2(id.x % size, id.x / size), t1 = ivec2(id.y % size, id.y / size), t2 = ivec2(id.z % size, id.z / size);
  uvec2 i0 = texelFetch(uInfo, t0, 0).rg, i1 = texelFetch(uInfo, t1, 0).rg, i2 = texelFetch(uInfo, t2, 0).rg;
  uvec3 flags = uvec3(i0.y, i1.y, i2.y), cat = uvec3(i0.x, i1.x, i2.x);

  // What the viewer knows. Unknown country is one flat tone: no coast, no relief, no colour.
  float knownA = dot(vWeight, vec3((flags >> 1u) & 1u)), knownB = dot(vWeight, vec3((flags >> 2u) & 1u));
  float known = uCompare ? max(knownA, knownB) : uMasked ? knownA : 1.0;
  float limit = abs(known - 0.5) / slopeLen(known);
  if (known < 0.5) {
    outColor = vec4(mix(vec3(0.074, 0.084, 0.087), vec3(0.40, 0.39, 0.37), 1.0 - smoothstep(0.0, 1.1 * uDpr, limit)), 1.0);
    return;
  }

  // Coast: the zero line between land and water cells, roughened inside one cell only.
  vec3 land = vec3(flags & 1u);
  float mixed = dot(vWeight, land);
  mixed = 4.0 * mixed * (1.0 - mixed);
  vec4 fine = vec4(0.0);
  // Open water and plains need no texture; skipping them saves most of the work.
  if (uDetail > 0.0 && (mixed > 0.001 || (land.x > 0.5 && dot(vGround.yz, vGround.yz) > 4e-5))) {
    float f1 = smoothstep(2.0, 7.0, uCell), f2 = smoothstep(7.0, 20.0, uCell), f3 = smoothstep(18.0, 50.0, uCell);
    fine = noised(vPos * 70.0) * f1;
    if (f2 > 0.0) fine += noised(vPos * 163.0 + 7.1) * vec4(0.5, vec3(1.0)) * f2;
    if (f3 > 0.0) fine += noised(vPos * 391.0 + 3.7) * vec4(0.25, vec3(0.9)) * f3;
    fine.x -= 0.5 * (f1 + 0.5 * f2 + 0.25 * f3);
    fine *= uDetail;
  }
  float shore = vGround.w + fine.x * 0.42 * mixed;
  bool dry = shore > 0.0;
  // Only cells of the same surface count, so tints run right up to the coast without fading.
  vec3 w = vWeight * (dry ? land : 1.0 - land);
  float sum = w.x + w.y + w.z;
  w = sum > 1e-3 ? w / sum : vWeight;

  float alt = vGround.x;
  float steep = length(vGround.yz);
  // Lit from the north-west. Slopes are exaggerated; the fine texture only roughens ground that is already steep.
  float lit = dot(vGround.yz, vec2(0.707, -0.707)) * 26.0;
  float rough = clamp(steep * 14.0, 0.0, 1.0);
  float east = fine.w * vPos.x - fine.y * vPos.z;
  lit += rough * 0.5 * (0.7 * east - 0.7 * fine.z);
  lit = lit / (1.0 + abs(lit));

  vec3 color;
  if (dry) color = vec3(0.180, 0.192, 0.186) + 0.05 * smoothstep(0.0, 2500.0, alt);
  else {
    float depth = clamp(-alt / 6000.0, 0.0, 1.0);
    color = mix(uShallow, uDeep, uNatural ? pow(depth, 0.7) : 0.55 + 0.45 * depth);
    if (!uNatural) color *= 0.86;
    lit *= 0.5;
  }

  if (!uCompare) {
    vec4 c0 = texelFetch(uColor, t0, 0), c1 = texelFetch(uColor, t1, 0), c2 = texelFetch(uColor, t2, 0);
    vec3 a = vec3(c0.a, c1.a, c2.a);
    vec4 tint;
    float edge = 1e3;
    bool focus = false;
    if (uCrisp || uLine) {
      // Marching-triangle areas: equal neighbours pool their weight, the heaviest wins.
      vec3 m = vec3(w.x + (cat.y == cat.x ? w.y : 0.0) + (cat.z == cat.x ? w.z : 0.0),
                    w.y + (cat.x == cat.y ? w.x : 0.0) + (cat.z == cat.y ? w.z : 0.0),
                    w.z + (cat.x == cat.z ? w.x : 0.0) + (cat.y == cat.z ? w.y : 0.0));
      int best = m.x >= m.y && m.x >= m.z ? 0 : m.y >= m.z ? 1 : 2;
      uint won = cat[best];
      float second = max(max(cat.x == won ? 0.0 : m.x, cat.y == won ? 0.0 : m.y), cat.z == won ? 0.0 : m.z);
      float gap = m[best] - second;
      if (second > 0.0) edge = gap / slopeLen(gap);
      if (uCrisp) tint = best == 0 ? c0 : best == 1 ? c1 : c2;
      focus = uFocus != 0u && (uFocus == cat.x || uFocus == cat.y || uFocus == cat.z);
      if (uFocus == won && uCrisp) tint.a = min(1.0, tint.a * 1.25);
    }
    if (!uCrisp) {
      float total = dot(w, a), present = dot(w, step(1e-4, a));
      tint = total > 0.0 ? vec4((c0.rgb * w.x * a.x + c1.rgb * w.y * a.y + c2.rgb * w.z * a.z) / total, total / max(present, 1e-3)) : vec4(0.0);
      // Areas without a value end half way to the next cell.
      tint.a *= smoothstep(0.5, 0.5 + min(0.5, 1.2 * slopeLen(present)), present + 1e-4);
      if (present > 0.999) tint.a = total;
    }
    color = mix(color, tint.rgb, tint.a * (dry || uNatural ? 1.0 : 0.8));
    // Shadows go further than lights, so pale ground keeps its colour.
    color *= 1.0 + (lit > 0.0 ? (uNatural ? 0.34 : 0.4) : (uNatural ? 0.78 : 0.62)) * lit;
    if (uLine) {
      float width = (focus ? 1.2 : 0.75) * uDpr;
      float line = 1.0 - smoothstep(width - 0.6, width + 0.6, edge);
      vec3 ink = focus ? vec3(0.925, 0.914, 0.886) : uCrisp ? mix(tint.rgb, vec3(0.925, 0.914, 0.886), 0.55) : vec3(0.925, 0.914, 0.886);
      color = mix(color, ink, line * (focus ? 0.95 : 0.6));
    }
  } else {
    color *= 1.0 + 0.6 * lit;
    bool a = knownA > 0.5, b = knownB > 0.5;
    if (a != b) color = mix(color, a ? uTintA : uTintB, dry ? 0.52 : 0.26);
    else if (dry) color = mix(color, vec3(0.80, 0.79, 0.76), 0.34);
  }

  uint hazard = 0u;
  vec3 hz = vec3((flags >> 4u) & 15u);
  if (hz.x + hz.y + hz.z > 0.0) {
    float hit = dot(vWeight, step(0.5, hz));
    // Storm tracks are a single cell wide, so a third of a triangle is enough to show them.
    if (hit > 0.34) hazard = uint(max(max(hz.x, hz.y), hz.z));
    if (hazard > 0u) {
      float stripe = abs(fract((gl_FragCoord.x + gl_FragCoord.y) / (7.0 * uDpr)) - 0.5) * 7.0 * uDpr;
      float ink = max(1.0 - smoothstep(0.3, 1.1 * uDpr, stripe), 1.0 - smoothstep(0.0, 1.2 * uDpr, (hit - 0.34) / slopeLen(hit)));
      color = mix(color, uHazard[hazard - 1u], ink * 0.75);
    }
  }

  float coast = 1.0 - smoothstep(0.35 * uDpr, 1.15 * uDpr, abs(shore) / slopeLen(shore));
  color = mix(color, vec3(0.86, 0.85, 0.81), coast * (dry ? 0.5 : 0.32) * (mixed > 0.0 ? 1.0 : 0.0));
  outColor = vec4(color, 1.0);
}`

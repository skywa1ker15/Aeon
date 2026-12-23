/** Blue limb, orange terminator and the haze over the ground: single scattering marched along each view ray. */
import * as THREE from 'three'
import { GLSL_AIR, GLSL_OUT, PREMULTIPLIED, skyMesh, type SkyUniforms } from './skyScatter.ts'

const VERTEX = /* glsl */ `
varying vec3 vWorld; uniform vec4 uAir;
void main() { vWorld = position * (1.0 + uAir.x) * 1.004; gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0); }`

const FRAGMENT = /* glsl */ `
varying vec3 vWorld;
${GLSL_AIR}
struct March { vec3 light; vec3 column; };
/** One stretch of the ray, pivot = its lowest point. Steps crowd toward the pivot, where the air is dense. */
void march(inout March m, vec3 ro, vec3 rd, float pivot, float len, float side, float weight, float gasPhase, float hazePhase) {
  for (int i = 0; i < STEPS; i++) {
    float u = (float(i) + 0.5) / float(STEPS), x = side < 0.0 ? 1.0 - u : u;
    float dt = len * 2.0 * x / float(STEPS);
    vec3 p = ro + rd * (pivot + side * len * x * x);
    float r = length(p), h = max(r - 1.0, 0.0);
    vec3 air = vec3(exp(-h / uAir.y), exp(-h / uAir.z), max(0.0, 1.0 - abs(h - uAir.w) / uOzoneHalf)) * dt;
    vec3 toSun = columnTo(h, dot(p, uSun) / r), seen = extinction(m.column + air * 0.5);
    vec3 direct = extinction(toSun);
    // Light scattered more than once arrives from everywhere and is absorbed less on the way.
    vec3 again = (0.60 / 12.566) * exp(-0.38 * (uRayleigh * toSun.r + uMieExt * toSun.g + uOzone * toSun.b));
    m.light += weight * mix(seen, sqrt(seen), 0.35) * (uRayleigh * air.r * (direct * gasPhase + again) + uMie * air.g * (direct * hazePhase + again));
    m.column += air * weight;
  }
}
void main() {
  vec3 ro = cameraPosition, rd = normalize(vWorld - ro);
  float b = dot(ro, rd), c = dot(ro, ro), shell = 1.0 + uAir.x;
  float ground = b * b - c + 1.0, soft = max(fwidth(ground), 1e-6);
  float d = b * b - c + shell * shell;
  if (d <= 0.0) discard;
  float s = sqrt(d), from = max(0.0, -b - s), to = -b + s;
  if (to <= 0.0) discard;
  // 1 where the ray ends on the ground; blended over one pixel so the horizon stays clean.
  float hit = b < 0.0 ? smoothstep(-soft, soft, ground) : 0.0;
  float pivot = clamp(-b - sqrt(max(ground, 0.0)), from, to);
  float mu = dot(rd, uSun), g = 0.78;
  float gasPhase = 0.0597 * (1.0 + mu * mu);
  float hazePhase = 0.1194 * (1.0 - g * g) * (1.0 + mu * mu) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  March m = March(vec3(0.0), vec3(0.0));
  march(m, ro, rd, pivot, pivot - from, -1.0, 1.0, gasPhase, hazePhase);
  if (hit < 1.0) march(m, ro, rd, pivot, to - pivot, 1.0, 1.0 - hit, gasPhase, hazePhase);
  vec3 through = extinction(m.column);
  vec3 light = m.light * uSunLight * 1.3;
  // Airglow: the faint green line that marks the edge of the night side.
  float low = sqrt(max(c - b * b, 0.0)) - 1.0, line = (low - 0.8 * uAir.x) / (0.09 * uAir.x);
  light += (1.0 - hit) * step(b, 0.0) * exp(-line * line) * vec3(0.0022, 0.0050, 0.0026);
  // Straight down, the veil is eased a little so that land and sea keep their colour.
  float ease = 1.0 - 0.40 * hit * smoothstep(0.15, 0.9, -dot(rd, normalize(ro + rd * pivot)));
  light *= ease;
  // A breath of grain hides banding in the long dark gradients.
  light *= 1.0 + 0.03 * (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5);
  gl_FragColor = vec4(light, (1.0 - dot(through, vec3(0.28, 0.5, 0.22))) * ease);
  ${GLSL_OUT}
}`

export function createAtmosphere(uniforms: SkyUniforms) {
  // The far side of the shell is drawn without a depth test, so it covers the view from inside the air as well.
  const material = new THREE.ShaderMaterial({ ...PREMULTIPLIED, uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.BackSide, depthTest: false, defines: { STEPS: 8 } })
  const mesh = skyMesh(new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48), material), 6, 'sky:atmosphere')
  return {
    mesh,
    setSteps(n: number): void {
      if (material.defines['STEPS'] === n) return
      material.defines['STEPS'] = n
      material.needsUpdate = true
    },
    dispose(): void { mesh.geometry.dispose(); material.dispose() },
  }
}

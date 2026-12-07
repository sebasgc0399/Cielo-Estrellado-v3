import * as THREE from 'three'
import { createRandom, gaussian, type Random } from './random'

// The "stage": everything here must stay below the bloom threshold at intensity 1,
// so only the user's stars glow. Raising the background intensity shows what
// happens when the stage competes with the protagonists.

/** Rotation from galactic-band space to world space; lays the band diagonally across the default view. */
const BAND_ROTATION = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.55, 0.25, 0.5))
const WORLD_TO_BAND = new THREE.Matrix3().setFromMatrix4(BAND_ROTATION).transpose()

const NEBULA_RADIUS = 1500
const NEBULA_MAP_WIDTH = 2048
const NEBULA_MAP_HEIGHT = 1024
const STAR_MIN_RADIUS = 300
const STAR_MAX_RADIUS = 900
const BAND_STAR_RATIO = 0.45

const STAR_PALETTE = [
  { color: new THREE.Color('#9bb0ff'), weight: 0.08 },
  { color: new THREE.Color('#aabfff'), weight: 0.14 },
  { color: new THREE.Color('#cad7ff'), weight: 0.22 },
  { color: new THREE.Color('#f8f7ff'), weight: 0.26 },
  { color: new THREE.Color('#fff4ea'), weight: 0.16 },
  { color: new THREE.Color('#ffd2a1'), weight: 0.1 },
  { color: new THREE.Color('#ffcc6f'), weight: 0.04 },
]
const PALETTE_TOTAL_WEIGHT = STAR_PALETTE.reduce((sum, entry) => sum + entry.weight, 0)

const STAR_VERTEX = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute vec2 aTwinkle;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uIntensity;
  varying vec3 vColor;

  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float twinkle = mix(1.0, 0.65 + 0.35 * sin(uTime * aTwinkle.y + aTwinkle.x), step(0.001, aTwinkle.y));
    vColor = aColor * twinkle * uIntensity;
    gl_PointSize = aSize * uPixelRatio;
  }
`

const STAR_FRAGMENT = /* glsl */ `
  varying vec3 vColor;

  void main() {
    float distanceToCenter = length(gl_PointCoord - 0.5);
    float alpha = 1.0 - smoothstep(0.0, 0.5, distanceToCenter);
    gl_FragColor = vec4(vColor, alpha * alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const DUST_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uIntensity;
  varying float vAlpha;

  void main() {
    vec3 drifted = position;
    drifted.x += sin(uTime * 0.05 + aPhase) * 1.5;
    drifted.y += cos(uTime * 0.04 + aPhase * 1.3);
    vec4 mvPosition = modelViewMatrix * vec4(drifted, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    float depth = -mvPosition.z;
    gl_PointSize = clamp(aSize * 28.0 / max(depth, 0.001), 0.0, 5.0) * uPixelRatio;
    vAlpha = smoothstep(1.0, 6.0, depth) * (1.0 - smoothstep(70.0, 160.0, depth)) * uIntensity;
  }
`

const DUST_FRAGMENT = /* glsl */ `
  varying float vAlpha;

  void main() {
    float distanceToCenter = length(gl_PointCoord - 0.5);
    float alpha = (1.0 - smoothstep(0.0, 0.5, distanceToCenter)) * vAlpha;
    gl_FragColor = vec4(vec3(0.5, 0.58, 0.78) * 0.22, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const NEBULA_BAKE_VERTEX = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

// Rendered once into an equirectangular map: the nebula costs a single texture
// lookup per pixel at runtime, which keeps it affordable on phones.
const NEBULA_BAKE_FRAGMENT = /* glsl */ `
  uniform mat3 uWorldToBand;
  uniform vec3 uDeep;
  uniform vec3 uVeil;
  uniform vec3 uGlow;
  varying vec2 vUv;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0.0, 0.0, 0.0)), hash(i + vec3(1.0, 0.0, 0.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 0.0)), hash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(hash(i + vec3(0.0, 0.0, 1.0)), hash(i + vec3(1.0, 0.0, 1.0)), f.x),
          mix(hash(i + vec3(0.0, 1.0, 1.0)), hash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
      f.z);
  }

  float fbm(vec3 p) {
    float value = 0.0;
    float amplitude = 0.5;
    for (int i = 0; i < 6; i++) {
      value += amplitude * noise(p);
      p = p * 2.02 + vec3(1.7, 9.2, 3.1);
      amplitude *= 0.5;
    }
    return value;
  }

  void main() {
    float longitude = (vUv.x - 0.5) * 6.28318530718;
    float latitude = (vUv.y - 0.5) * 3.14159265359;
    vec3 direction = vec3(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude));
    float bandLatitude = (uWorldToBand * direction).y;
    float band = exp(-bandLatitude * bandLatitude / 0.04);

    vec3 p = direction * 2.4;
    vec3 warp = vec3(fbm(p), fbm(p + vec3(5.2, 1.3, 2.8)), fbm(p + vec3(2.1, 7.7, 4.4)));
    float clouds = smoothstep(0.42, 0.9, fbm(p + 1.8 * warp));
    float lanes = smoothstep(0.5, 0.72, fbm(p * 2.6 + 2.5 * warp));

    float density = clouds * (0.18 + 0.82 * band);
    density *= 1.0 - 0.6 * lanes * band;

    vec3 color = mix(uDeep, uVeil, clouds);
    color = mix(color, uGlow, pow(clouds, 3.0) * 0.55);
    color *= density * 1.6;
    color += uGlow * band * 0.035;
    gl_FragColor = vec4(color, 1.0);
  }
`

const NEBULA_VERTEX = /* glsl */ `
  varying vec3 vDirection;

  void main() {
    vDirection = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const NEBULA_FRAGMENT = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uIntensity;
  varying vec3 vDirection;

  void main() {
    vec3 direction = normalize(vDirection);
    vec2 uv = vec2(
      atan(direction.z, direction.x) / 6.28318530718 + 0.5,
      asin(clamp(direction.y, -1.0, 1.0)) / 3.14159265359 + 0.5
    );
    gl_FragColor = vec4(texture2D(uMap, uv).rgb * uIntensity, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

type PointLayer = { points: THREE.Points; material: THREE.ShaderMaterial }

export type BackgroundOptions = {
  renderer: THREE.WebGLRenderer
  starCount: number
  dustCount: number
  pixelRatio: number
}

export class Background {
  readonly group = new THREE.Group()
  private readonly materials: THREE.ShaderMaterial[] = []
  private readonly nebula: THREE.Mesh

  constructor({ renderer, starCount, dustCount, pixelRatio }: BackgroundOptions) {
    const random = createRandom(2024)
    const nebulaMaterial = createNebulaMaterial(bakeNebula(renderer).texture)
    this.nebula = new THREE.Mesh(new THREE.SphereGeometry(NEBULA_RADIUS, 48, 24), nebulaMaterial)
    this.nebula.renderOrder = -2
    this.nebula.frustumCulled = false

    const stars = createStars(starCount, pixelRatio, random)
    const dust = createDust(dustCount, pixelRatio, random)

    this.group.add(this.nebula, stars.points, dust.points)
    this.materials.push(nebulaMaterial, stars.material, dust.material)
  }

  setIntensity(value: number): void {
    for (const material of this.materials) material.uniforms.uIntensity.value = value
  }

  update(elapsed: number, cameraPosition: THREE.Vector3): void {
    for (const material of this.materials) material.uniforms.uTime.value = elapsed
    // The nebula is an infinitely distant backdrop: it travels with the camera.
    this.nebula.position.copy(cameraPosition)
  }
}

function createStars(count: number, pixelRatio: number, random: Random): PointLayer {
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  const sizes = new Float32Array(count)
  const twinkles = new Float32Array(count * 2)
  const direction = new THREE.Vector3()
  const color = new THREE.Color()

  for (let i = 0; i < count; i++) {
    if (random() < BAND_STAR_RATIO) {
      const longitude = random() * Math.PI * 2
      const latitude = gaussian(random) * 0.13
      direction
        .set(Math.cos(latitude) * Math.cos(longitude), Math.sin(latitude), Math.cos(latitude) * Math.sin(longitude))
        .applyMatrix4(BAND_ROTATION)
    } else {
      randomDirection(random, direction)
    }

    const radius = STAR_MIN_RADIUS + random() * (STAR_MAX_RADIUS - STAR_MIN_RADIUS)
    positions[i * 3] = direction.x * radius
    positions[i * 3 + 1] = direction.y * radius
    positions[i * 3 + 2] = direction.z * radius

    // Many faint stars, very few bright ones; the brightest stays under the bloom threshold.
    const brightness = 0.1 + Math.pow(random(), 7) * 0.62
    pickStarColor(random, color)
    colors[i * 3] = color.r * brightness
    colors[i * 3 + 1] = color.g * brightness
    colors[i * 3 + 2] = color.b * brightness

    sizes[i] = 1 + Math.pow(random(), 5) * 2.2
    twinkles[i * 2] = random() * Math.PI * 2
    twinkles[i * 2 + 1] = random() < 0.35 ? 0.6 + random() * 1.8 : 0
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3))
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
  geometry.setAttribute('aTwinkle', new THREE.BufferAttribute(twinkles, 2))

  const material = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: pixelRatio }, uIntensity: { value: 1 } },
    vertexShader: STAR_VERTEX,
    fragmentShader: STAR_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })

  const points = new THREE.Points(geometry, material)
  points.renderOrder = -1
  points.frustumCulled = false
  return { points, material }
}

function createDust(count: number, pixelRatio: number, random: Random): PointLayer {
  const positions = new Float32Array(count * 3)
  const sizes = new Float32Array(count)
  const phases = new Float32Array(count)
  const direction = new THREE.Vector3()

  for (let i = 0; i < count; i++) {
    randomDirection(random, direction).multiplyScalar(8 + random() * 140)
    positions[i * 3] = direction.x
    positions[i * 3 + 1] = direction.y
    positions[i * 3 + 2] = direction.z
    sizes[i] = 0.6 + random() * 1.4
    phases[i] = random() * Math.PI * 2
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
  geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1))

  const material = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: pixelRatio }, uIntensity: { value: 1 } },
    vertexShader: DUST_VERTEX,
    fragmentShader: DUST_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })

  const points = new THREE.Points(geometry, material)
  points.frustumCulled = false
  return { points, material }
}

function bakeNebula(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(NEBULA_MAP_WIDTH, NEBULA_MAP_HEIGHT, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
  })
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uWorldToBand: { value: WORLD_TO_BAND },
      uDeep: { value: new THREE.Color('#16205c') },
      uVeil: { value: new THREE.Color('#4a2377') },
      uGlow: { value: new THREE.Color('#2f8fb5') },
    },
    vertexShader: NEBULA_BAKE_VERTEX,
    fragmentShader: NEBULA_BAKE_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  })
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  const bakeScene = new THREE.Scene()
  bakeScene.add(quad)

  const previousTarget = renderer.getRenderTarget()
  renderer.setRenderTarget(target)
  renderer.render(bakeScene, new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1))
  renderer.setRenderTarget(previousTarget)

  quad.geometry.dispose()
  material.dispose()
  return target
}

function createNebulaMaterial(map: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uMap: { value: map }, uTime: { value: 0 }, uIntensity: { value: 1 } },
    vertexShader: NEBULA_VERTEX,
    fragmentShader: NEBULA_FRAGMENT,
    side: THREE.BackSide,
    depthWrite: false,
  })
}

function randomDirection(random: Random, target: THREE.Vector3): THREE.Vector3 {
  const z = random() * 2 - 1
  const angle = random() * Math.PI * 2
  const ring = Math.sqrt(1 - z * z)
  return target.set(ring * Math.cos(angle), ring * Math.sin(angle), z)
}

function pickStarColor(random: Random, target: THREE.Color): THREE.Color {
  let roll = random() * PALETTE_TOTAL_WEIGHT
  for (const entry of STAR_PALETTE) {
    roll -= entry.weight
    if (roll <= 0) return target.copy(entry.color)
  }
  return target.copy(STAR_PALETTE[0].color)
}

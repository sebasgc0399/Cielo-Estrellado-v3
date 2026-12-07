import * as THREE from 'three'
import type { UserStar } from './userStars'

// The hero shot: as the camera arrives at a star, a world-sized corona takes over
// from the point sprite, so the star fills the frame instead of staying a dot.
// Once the memory opens, the star steps back and only lights the content.

const PLANE_HEIGHT = 7
/** The plane is wider than tall so the anamorphic streak can run long. */
const PLANE_ASPECT = 2.6
/** Fully revealed at this distance from the star, invisible beyond FAR_DISTANCE. */
const NEAR_DISTANCE = 16
const FAR_DISTANCE = 55
const FADE_RATE = 5
/** How fast the star steps back into a backlight once the memory is on screen. */
const BACKLIGHT_RATE = 2

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;

  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uReveal;
  uniform float uBacklight;
  uniform float uAspect;
  uniform vec3 uColor;
  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float bottom = mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x);
    float top = mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x);
    return mix(bottom, top, u.y);
  }

  void main() {
    // p.y spans -1..1 and p.x the wider extent of the plane.
    vec2 p = (vUv - 0.5) * 2.0 * vec2(uAspect, 1.0);
    float r = length(p);
    vec2 around = p / max(r, 1e-4);
    float pulse = 0.93 + 0.07 * sin(uTime * 1.1);

    // Arriving, the star is the hero. Once the memory opens it becomes a backlight:
    // a dimmer core and softer rays, plus a wide warm light that bathes the content.
    float core = exp(-r * r * 500.0) * mix(4.0, 1.1, uBacklight);
    float glow = exp(-r * r * 35.0) * mix(0.9, 0.5, uBacklight);
    float ambient = exp(-r * r * 3.0) * 0.16 * uBacklight;
    // Noise sampled on the unit circle has no seam, so the rays drift around the star smoothly.
    float rays = noise(around * 3.5 + uTime * 0.06) * 0.6 + noise(around * 9.0 - uTime * 0.04) * 0.4;
    float corona = (pow(rays, 2.5) * exp(-r * 3.2) * 0.9 + exp(-r * 4.5) * 0.25) * mix(1.0, 0.55, uBacklight);
    // Anamorphic streak: the horizontal lens flare of a film camera.
    float streakWindow = 1.0 - smoothstep(uAspect * 0.55, uAspect, abs(p.x));
    float streak = (exp(-abs(p.y) * 120.0) * 0.5 + exp(-abs(p.y) * 22.0) * 0.08) * exp(-abs(p.x) * 0.8) * streakWindow;
    streak *= mix(1.0, 0.6, uBacklight);

    vec3 cool = vec3(0.62, 0.78, 1.0);
    vec3 color = mix(uColor, vec3(1.0), 0.75) * core + uColor * (glow + corona + ambient) + mix(uColor, cool, 0.55) * streak;
    float edge = 1.0 - smoothstep(0.82, 1.0, abs(p.y));

    gl_FragColor = vec4(color * pulse * uReveal * edge, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

export class StarCloseUp {
  readonly mesh: THREE.Mesh
  private readonly material: THREE.ShaderMaterial
  private targetIndex = -1
  private shownIndex = -1
  private revealValue = 0
  private backlightTarget = 0
  private backlight = 0

  constructor(color: THREE.Color) {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uReveal: { value: 0 },
        uBacklight: { value: 0 },
        uAspect: { value: PLANE_ASPECT },
        uColor: { value: color.clone() },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    })
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(PLANE_HEIGHT * PLANE_ASPECT, PLANE_HEIGHT), this.material)
    this.mesh.renderOrder = 3
    this.mesh.frustumCulled = false
    this.mesh.visible = false
  }

  /** 0 when no star is in close-up, 1 when the camera has arrived. */
  get reveal(): number {
    return this.revealValue
  }

  setTarget(index: number): void {
    this.targetIndex = index
  }

  /** While the memory is open the content is the protagonist; the star only lights it. */
  setBacklight(enabled: boolean): void {
    this.backlightTarget = enabled ? 1 : 0
  }

  update(dt: number, elapsed: number, camera: THREE.Camera, stars: UserStar[]): void {
    // Fade out before moving to another star, so the corona never jumps across the sky.
    if (this.shownIndex !== this.targetIndex && this.revealValue < 0.02) this.shownIndex = this.targetIndex

    const star = stars[this.shownIndex]
    let goal = 0
    if (star && this.shownIndex === this.targetIndex) {
      const distance = camera.position.distanceTo(star.position)
      goal = 1 - THREE.MathUtils.smoothstep(distance, NEAR_DISTANCE, FAR_DISTANCE)
    }
    this.revealValue += (goal - this.revealValue) * (1 - Math.exp(-dt * FADE_RATE))
    this.backlight += (this.backlightTarget - this.backlight) * (1 - Math.exp(-dt * BACKLIGHT_RATE))

    this.mesh.visible = star !== undefined && this.revealValue > 0.002
    if (!star) return
    this.mesh.position.copy(star.position)
    this.mesh.quaternion.copy(camera.quaternion)
    this.material.uniforms.uTime.value = elapsed
    this.material.uniforms.uReveal.value = this.revealValue
    this.material.uniforms.uBacklight.value = this.backlight
  }
}

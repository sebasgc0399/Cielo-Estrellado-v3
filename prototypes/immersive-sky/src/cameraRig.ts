import * as THREE from 'three'

// Guided camera: you can look around inside the sky, but only within the stage,
// so the user's stars can never end up somewhere unreachable.

export type RigLimits = { yawLimit: number; pitchMin: number; pitchMax: number }

type Mode = 'free' | 'flying' | 'focused'

type Flight = {
  fromPosition: THREE.Vector3
  toPosition: THREE.Vector3
  fromQuaternion: THREE.Quaternion
  toQuaternion: THREE.Quaternion
  fromFov: number
  toFov: number
  /** Extra degrees of field of view at mid-flight: a sense of speed that settles on arrival. */
  fovKick: number
  elapsed: number
  duration: number
  onDone: () => void
}

type Focus = { target: THREE.Vector3; direction: THREE.Vector3; time: number }

type TapCandidate = { x: number; y: number; time: number; moved: boolean }

const TAP_MAX_MOVE_PX = 8
const TAP_MAX_MS = 350
const FLING_MAX_IDLE_MS = 80
const FOCUS_DISTANCE = 11
const FOCUS_FOV_FACTOR = 0.85
const FLIGHT_SECONDS = 1.9
const RETURN_SECONDS = 1.6
const FLIGHT_FOV_KICK = 8
const RETURN_FOV_KICK = 5
// While focused, the camera drifts slowly around the star so the sky keeps moving behind it.
const FOCUS_ORBIT_RADIANS = 0.09
const FOCUS_ORBIT_SPEED = 0.2
const FOCUS_PUSH_IN = 0.1
const FOCUS_PUSH_SECONDS = 14
const VELOCITY_DAMPING = 3.5
const MIN_ZOOM = 0.65
const MAX_ZOOM = 1.25

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

export class CameraRig {
  onTap: (x: number, y: number) => void = () => {}
  onHover: (x: number, y: number) => void = () => {}
  onInteraction: () => void = () => {}

  private mode: Mode = 'free'
  private yaw = 0
  private pitch = 0.12
  private yawVelocity = 0
  private pitchVelocity = 0
  private zoom = 1
  private baseFov = 60
  private floatWeight = 1
  private flight: Flight | null = null
  private focus: Focus | null = null
  /** Where a focused star should land on screen, in normalized device coordinates. */
  private readonly framing = { x: 0, y: 0 }
  private tapCandidate: TapCandidate | null = null
  private lastMoveTime = 0
  private pinchDistance = 0
  private readonly pointers = new Map<number, { x: number; y: number }>()
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly floatOffset = new THREE.Vector3()
  private readonly lookMatrix = new THREE.Matrix4()
  private readonly offsetEuler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly offsetQuaternion = new THREE.Quaternion()
  private readonly orbitAxis = new THREE.Vector3(0, 1, 0)
  private readonly orbitDirection = new THREE.Vector3()

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly element: HTMLElement,
    private readonly limits: RigLimits,
  ) {
    element.addEventListener('pointerdown', this.handlePointerDown)
    element.addEventListener('pointermove', this.handlePointerMove)
    element.addEventListener('pointerup', this.handlePointerUp)
    element.addEventListener('pointercancel', this.handlePointerUp)
    element.addEventListener('pointerleave', this.handlePointerLeave)
    element.addEventListener('wheel', this.handleWheel, { passive: false })
  }

  isFlying(): boolean {
    return this.mode === 'flying'
  }

  setViewport(width: number, height: number): void {
    const aspect = width / height
    // Portrait phones need a taller field of view to feel surrounded.
    this.baseFov = aspect < 0.8 ? 74 : aspect < 1.3 ? 64 : 58
    if (this.mode === 'free') this.camera.fov = this.baseFov * this.zoom
    this.camera.aspect = aspect
    this.camera.updateProjectionMatrix()
  }

  /** Set before focusOn: keeps the focused star clear of the memory panel. */
  setFraming(x: number, y: number): void {
    this.framing.x = x
    this.framing.y = y
  }

  focusOn(target: THREE.Vector3, onArrive: () => void): void {
    const direction = this.camera.position.clone().sub(target)
    if (direction.lengthSq() < 1e-6) direction.set(0, 0, 1)
    direction.normalize()
    const toFov = this.baseFov * FOCUS_FOV_FACTOR
    const toPosition = target.clone().addScaledVector(direction, FOCUS_DISTANCE)
    const toQuaternion = this.framedQuaternion(toPosition, target, toFov, new THREE.Quaternion())

    this.focus = null
    this.startFlight(toPosition, toQuaternion, toFov, FLIGHT_SECONDS, FLIGHT_FOV_KICK, () => {
      this.mode = 'focused'
      this.focus = { target: target.clone(), direction, time: 0 }
      onArrive()
    })
  }

  returnHome(): void {
    this.focus = null
    this.euler.set(this.pitch, this.yaw, 0, 'YXZ')
    const toQuaternion = new THREE.Quaternion().setFromEuler(this.euler)
    this.startFlight(new THREE.Vector3(), toQuaternion, this.baseFov * this.zoom, RETURN_SECONDS, RETURN_FOV_KICK, () => {
      this.mode = 'free'
      this.floatWeight = 0
    })
  }

  update(dt: number, elapsed: number): void {
    if (this.flight) {
      this.advanceFlight(dt)
      return
    }
    if (this.mode === 'focused') {
      this.updateFocus(dt)
      return
    }
    if (this.mode !== 'free') return

    if (this.pointers.size === 0) {
      this.yaw += this.yawVelocity * dt
      this.pitch += this.pitchVelocity * dt
      const damping = Math.exp(-dt * VELOCITY_DAMPING)
      this.yawVelocity *= damping
      this.pitchVelocity *= damping
    }
    this.clampOrientation()

    // A slow float keeps the near layers drifting against the far ones: constant, subtle parallax.
    this.floatWeight = Math.min(1, this.floatWeight + dt * 0.5)
    this.floatOffset
      .set(Math.sin(elapsed * 0.13) * 0.9, Math.sin(elapsed * 0.17) * 0.45, Math.cos(elapsed * 0.11) * 0.7)
      .multiplyScalar(this.floatWeight)
    this.camera.position.copy(this.floatOffset)

    this.euler.set(this.pitch, this.yaw, 0, 'YXZ')
    this.camera.quaternion.setFromEuler(this.euler)

    const targetFov = this.baseFov * this.zoom
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8)
      this.camera.updateProjectionMatrix()
    }
  }

  private updateFocus(dt: number): void {
    const focus = this.focus
    if (!focus) return
    focus.time += dt
    // Both curves start with zero velocity, so the drift picks up exactly where the flight stopped.
    const angle = (1 - Math.cos(focus.time * FOCUS_ORBIT_SPEED)) * FOCUS_ORBIT_RADIANS
    const pushIn = 1 - FOCUS_PUSH_IN * THREE.MathUtils.smoothstep(focus.time, 0, FOCUS_PUSH_SECONDS)
    this.orbitDirection.copy(focus.direction).applyAxisAngle(this.orbitAxis, angle)
    this.camera.position.copy(focus.target).addScaledVector(this.orbitDirection, FOCUS_DISTANCE * pushIn)

    const fov = this.baseFov * FOCUS_FOV_FACTOR
    if (this.camera.fov !== fov) {
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }
    this.framedQuaternion(this.camera.position, focus.target, fov, this.camera.quaternion)
  }

  /** Looks at the target, then turns slightly so it lands at the framing point instead of the center. */
  private framedQuaternion(
    position: THREE.Vector3,
    target: THREE.Vector3,
    fov: number,
    out: THREE.Quaternion,
  ): THREE.Quaternion {
    this.lookMatrix.lookAt(position, target, this.camera.up)
    out.setFromRotationMatrix(this.lookMatrix)
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(fov) / 2)
    const pitch = -Math.atan(this.framing.y * tanHalf)
    const yaw = Math.atan(this.framing.x * tanHalf * this.camera.aspect * Math.cos(pitch))
    this.offsetEuler.set(pitch, yaw, 0, 'YXZ')
    return out.multiply(this.offsetQuaternion.setFromEuler(this.offsetEuler))
  }

  private startFlight(
    toPosition: THREE.Vector3,
    toQuaternion: THREE.Quaternion,
    toFov: number,
    duration: number,
    fovKick: number,
    onDone: () => void,
  ): void {
    this.flight = {
      fromPosition: this.camera.position.clone(),
      toPosition,
      fromQuaternion: this.camera.quaternion.clone(),
      toQuaternion,
      fromFov: this.camera.fov,
      toFov,
      fovKick,
      elapsed: 0,
      duration,
      onDone,
    }
    this.mode = 'flying'
    this.yawVelocity = 0
    this.pitchVelocity = 0
  }

  private advanceFlight(dt: number): void {
    const flight = this.flight
    if (!flight) return
    flight.elapsed += dt
    const t = Math.min(1, flight.elapsed / flight.duration)
    const eased = easeInOutCubic(t)
    this.camera.position.lerpVectors(flight.fromPosition, flight.toPosition, eased)
    this.camera.quaternion.slerpQuaternions(flight.fromQuaternion, flight.toQuaternion, eased)
    const kick = Math.sin(Math.PI * t) ** 2 * flight.fovKick
    this.camera.fov = THREE.MathUtils.lerp(flight.fromFov, flight.toFov, eased) + kick
    this.camera.updateProjectionMatrix()
    if (t >= 1) {
      this.flight = null
      flight.onDone()
    }
  }

  private clampOrientation(): void {
    const { yawLimit, pitchMin, pitchMax } = this.limits
    if (this.yaw > yawLimit || this.yaw < -yawLimit) {
      this.yaw = THREE.MathUtils.clamp(this.yaw, -yawLimit, yawLimit)
      this.yawVelocity = 0
    }
    if (this.pitch > pitchMax || this.pitch < pitchMin) {
      this.pitch = THREE.MathUtils.clamp(this.pitch, pitchMin, pitchMax)
      this.pitchVelocity = 0
    }
  }

  private radiansPerPixel(): number {
    return THREE.MathUtils.degToRad(this.camera.fov) / Math.max(this.element.clientHeight, 1)
  }

  private currentPinchDistance(): number {
    const [first, second] = Array.from(this.pointers.values())
    if (!first || !second) return 0
    return Math.hypot(first.x - second.x, first.y - second.y)
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    this.element.setPointerCapture(event.pointerId)
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    this.onInteraction()

    if (this.pointers.size === 1) {
      const now = performance.now()
      this.tapCandidate = { x: event.clientX, y: event.clientY, time: now, moved: false }
      this.lastMoveTime = now
      this.yawVelocity = 0
      this.pitchVelocity = 0
      if (this.mode === 'free') this.element.classList.add('is-dragging')
    } else if (this.pointers.size === 2) {
      this.tapCandidate = null
      this.pinchDistance = this.currentPinchDistance()
    }
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const previous = this.pointers.get(event.pointerId)
    if (!previous) {
      if (event.pointerType === 'mouse') this.onHover(event.clientX, event.clientY)
      return
    }

    const dx = event.clientX - previous.x
    const dy = event.clientY - previous.y
    previous.x = event.clientX
    previous.y = event.clientY

    const tap = this.tapCandidate
    if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > TAP_MAX_MOVE_PX) tap.moved = true

    if (this.pointers.size === 2) {
      const distance = this.currentPinchDistance()
      if (this.pinchDistance > 0 && distance > 0 && this.mode === 'free') {
        this.zoom = THREE.MathUtils.clamp(this.zoom * (this.pinchDistance / distance), MIN_ZOOM, MAX_ZOOM)
      }
      this.pinchDistance = distance
      return
    }
    if (this.mode !== 'free') return

    // Grab-the-sky feel: dragging right turns the view left, dragging down looks up.
    const radians = this.radiansPerPixel()
    this.yaw += dx * radians
    this.pitch += dy * radians

    const now = performance.now()
    const seconds = Math.max((now - this.lastMoveTime) / 1000, 1 / 240)
    this.lastMoveTime = now
    this.yawVelocity = (dx * radians) / seconds
    this.pitchVelocity = (dy * radians) / seconds
  }

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (!this.pointers.has(event.pointerId)) return
    this.pointers.delete(event.pointerId)
    if (this.element.hasPointerCapture(event.pointerId)) this.element.releasePointerCapture(event.pointerId)

    const now = performance.now()
    // Releasing after holding still must not fling the view.
    if (now - this.lastMoveTime > FLING_MAX_IDLE_MS) {
      this.yawVelocity = 0
      this.pitchVelocity = 0
    }

    if (this.pointers.size > 0) return
    this.element.classList.remove('is-dragging')
    const tap = this.tapCandidate
    this.tapCandidate = null
    if (event.type === 'pointerup' && tap && !tap.moved && now - tap.time < TAP_MAX_MS) {
      this.onTap(event.clientX, event.clientY)
    }
  }

  private readonly handlePointerLeave = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && !this.pointers.has(event.pointerId)) {
      this.onHover(Number.NaN, Number.NaN)
    }
  }

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault()
    if (this.mode !== 'free') return
    this.zoom = THREE.MathUtils.clamp(this.zoom * (1 + event.deltaY * 0.001), MIN_ZOOM, MAX_ZOOM)
  }
}

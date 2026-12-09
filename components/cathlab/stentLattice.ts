import * as THREE from 'three'

/**
 * Procedural balloon-expandable stent: sinusoidal (zig-zag) strut rings joined by
 * short links on alternating crowns, the pattern of contemporary DES platforms.
 * Struts are described in cylinder coordinates (u = 0..1 along the stent,
 * theta around it) and swept into thin tubes.
 */
export interface StentLatticeOptions {
  rings?: number
  crowns?: number
  /** strut tube radius relative to the stent radius */
  strutRadius?: number
  /** strut cross-section sides */
  radial?: number
  samplesPerCrown?: number
}

type Path = [number, number][] // (u, theta)

function strutPaths(rings: number, crowns: number, spc: number): Path[] {
  const paths: Path[] = []
  const amp = 0.36 / rings
  const ringU = (k: number) => (k + 0.5) / rings
  for (let k = 0; k < rings; k++) {
    const path: Path = []
    const n = crowns * spc
    const phase = k % 2 === 0 ? 0 : Math.PI / crowns
    for (let j = 0; j <= n; j++) {
      const th = (j / n) * Math.PI * 2
      // flattened sinusoid → narrow crowns with straight-ish struts
      const s = Math.cos(th * crowns + phase * crowns)
      path.push([ringU(k) - amp * Math.sign(s) * Math.pow(Math.abs(s), 0.6), th])
    }
    paths.push(path)
  }
  // links between neighbouring rings, on every other crown
  for (let k = 0; k < rings - 1; k++) {
    for (let m = 0; m < crowns; m += 2) {
      const off = k % 2 === 0 ? 0 : 1
      const th = ((2 * (m + off) + 1) * Math.PI) / crowns / 2 + (k % 2 === 0 ? 0 : Math.PI / crowns)
      const u0 = ringU(k) + amp * 0.65
      const u1 = ringU(k + 1) - amp * 0.65
      const link: Path = []
      for (let j = 0; j <= 6; j++) {
        const f = j / 6
        link.push([u0 + (u1 - u0) * f, th + 0.06 * Math.sin(f * Math.PI * 2)])
      }
      paths.push(link)
    }
  }
  return paths
}

interface Sweep {
  positions: number[]
  normals: number[]
  cyl: number[]
  indices: number[]
}

function sweep(paths: Path[], place: (u: number, th: number, out: THREE.Vector3) => void, strutR: number, radial: number, cylOf?: (p: THREE.Vector3) => [number, number, number]): Sweep {
  const positions: number[] = []
  const normals: number[] = []
  const cyl: number[] = []
  const indices: number[] = []
  const P = new THREE.Vector3()
  const Pa = new THREE.Vector3()
  const Pb = new THREE.Vector3()
  const T = new THREE.Vector3()
  const N = new THREE.Vector3()
  const B = new THREE.Vector3()
  const up = new THREE.Vector3()
  for (const path of paths) {
    const base = positions.length / 3
    for (let i = 0; i < path.length; i++) {
      place(path[i][0], path[i][1], P)
      const a = path[Math.max(0, i - 1)]
      const b = path[Math.min(path.length - 1, i + 1)]
      place(a[0], a[1], Pa)
      place(b[0], b[1], Pb)
      T.subVectors(Pb, Pa).normalize()
      up.set(0, 1, 0)
      if (Math.abs(T.dot(up)) > 0.9) up.set(1, 0, 0)
      N.crossVectors(T, up).normalize()
      B.crossVectors(T, N).normalize()
      for (let k = 0; k < radial; k++) {
        const ang = (k / radial) * Math.PI * 2 + Math.PI / radial
        const dx = Math.cos(ang) * strutR
        const dy = Math.sin(ang) * strutR
        const vx = P.x + N.x * dx + B.x * dy
        const vy = P.y + N.y * dx + B.y * dy
        const vz = P.z + N.z * dx + B.z * dy
        positions.push(vx, vy, vz)
        normals.push(N.x * Math.cos(ang) + B.x * Math.sin(ang), N.y * Math.cos(ang) + B.y * Math.sin(ang), N.z * Math.cos(ang) + B.z * Math.sin(ang))
        if (cylOf) cyl.push(...cylOf(new THREE.Vector3(vx, vy, vz)))
      }
      if (i < path.length - 1) {
        for (let k = 0; k < radial; k++) {
          const k2 = (k + 1) % radial
          const a0 = base + i * radial + k
          const a1 = base + i * radial + k2
          const b0 = base + (i + 1) * radial + k
          const b1 = base + (i + 1) * radial + k2
          indices.push(a0, a1, b0, a1, b1, b0)
        }
      }
    }
  }
  return { positions, normals, cyl, indices }
}

function toGeometry(s: Sweep, withCyl: boolean) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(s.positions, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(s.normals, 3))
  if (withCyl) g.setAttribute('aCyl', new THREE.Float32BufferAttribute(s.cyl, 3))
  g.setIndex(s.indices)
  return g
}

export function buildStentLattice(opts: StentLatticeOptions = {}) {
  const rings = opts.rings ?? 8
  const crowns = opts.crowns ?? 8
  const strutRadius = opts.strutRadius ?? 0.03
  const radial = opts.radial ?? 5
  const spc = opts.samplesPerCrown ?? 10
  const paths = strutPaths(rings, crowns, spc)

  return {
    /** Wraps the stent around a centerline curve (u along the curve) at a given radius. */
    mapOntoCurve(curve: THREE.Curve<THREE.Vector3>, radius: number) {
      const frames = curve.computeFrenetFrames(64, false)
      const tmp = new THREE.Vector3()
      const place = (u: number, th: number, out: THREE.Vector3) => {
        const uu = Math.min(1, Math.max(0, u))
        const fi = Math.round(uu * 64)
        curve.getPointAt(uu, out)
        tmp.copy(frames.normals[fi]).multiplyScalar(Math.cos(th) * radius)
        out.add(tmp)
        tmp.copy(frames.binormals[fi]).multiplyScalar(Math.sin(th) * radius)
        out.add(tmp)
      }
      return toGeometry(sweep(paths, place, strutRadius * radius, radial), false)
    },
    /**
     * Unit stent along +x (x = -length/2..length/2) at radius 1 with an `aCyl`
     * attribute (x, theta, radial offset) so callers can re-shape it every frame.
     */
    buildUnit(length: number) {
      const place = (u: number, th: number, out: THREE.Vector3) => out.set((u - 0.5) * length, Math.cos(th), Math.sin(th))
      const cylOf = (p: THREE.Vector3): [number, number, number] => [p.x, Math.atan2(p.z, p.y), Math.hypot(p.y, p.z) - 1]
      return toGeometry(sweep(paths, place, strutRadius, radial, cylOf), true)
    },
  }
}

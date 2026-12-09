'use client'

import React, { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { HEART_CENTER, HEART_RADII } from '@/lib/coronaryAnatomy'
import type { SimulationPhase, VirtualCathLesion } from '@/lib/cathlabSimulator'
import {
  LEVEL_APEX_CAP,
  LEVEL_BASAL_END,
  LEVEL_MID_END,
  REGION_COUNT,
  SEGMENT_NAMES,
  STATE_AT_RISK,
  STATE_REPERFUSED,
  STATE_SUPPLIED,
  getHeartFrame,
  heartSurfaceAt,
  projectOntoHeart,
  segmentAtPoint,
  segmentFromCoords,
  type RegionStates,
  type V3,
} from '@/lib/heartTerritory'
import { computeFlow, contraction, getCoronaryTree, lesionDynamicAt, type LesionDynamic } from '@/lib/fluoroScene'
import { buildStentLattice } from '@/components/cathlab/stentLattice'
import { GRADE_LABEL, KINESIS } from '@/lib/echoModel'

export type HeartView = 'anterior' | 'lateral' | 'inferior'

interface Props {
  regions: RegionStates
  lesions: VirtualCathLesion[]
  targetLesionId: string | null
  phase: SimulationPhase
  progress: number
  view: HeartView
  hoveredRegion: number | null
  /** ASE wall-motion grade per region (drives regional contraction) */
  grades: number[]
  onHoverRegion: (region: number | null) => void
}

export const VESSEL_HEX: Record<'LM' | 'LAD' | 'LCx' | 'RCA', number> = {
  LM: 0xf59e0b,
  LAD: 0x84cc16,
  LCx: 0xec4899,
  RCA: 0x38bdf8,
}

const VIEW_POS: Record<HeartView, V3> = {
  anterior: [0.7, 1.6, 13.6],
  lateral: [13.2, 1.2, 2.4],
  inferior: [0.9, -10.2, -8.2],
}
const TARGET = new THREE.Vector3(0.1, 0.55, 0)

// GLSL shared by the myocardium and the epicardial vessels: same systolic motion as the fluoro model.
const MOTION_GLSL = /* glsl */ `
uniform float uBeat;
uniform float uKin[${REGION_COUNT}];
uniform vec3 uCenter;
vec3 heartMotion(vec3 p, float k) {
  vec3 r = p - uCenter;
  float sc = 1.0 - 0.075 * k;
  r.x *= sc; r.z *= sc; r.y *= 1.0 - 0.05 * k;
  float a = 0.075 * k;
  float ca = cos(a); float sa = sin(a);
  r = vec3(r.x * ca + r.z * sa, r.y, -r.x * sa + r.z * ca);
  return r + uCenter + vec3(0.025 * k, 0.06 * k, 0.0);
}
`

const NOISE_GLSL = /* glsl */ `
float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; } return v; }
vec3 s2l(vec3 c) { return pow(c, vec3(2.2)); }
`

const SEG_GLSL = /* glsl */ `
int segFrom(vec3 tr) {
  float t = tr.x; float c = tr.y; float s = tr.z;
  if (t < 0.0) return 0;
  if (t >= ${LEVEL_APEX_CAP.toFixed(3)}) return 17;
  if (s > 1.0) return 18;
  float cc = mod(c, 360.0);
  if (t < ${LEVEL_MID_END.toFixed(3)}) {
    int idx = int(floor(mod(cc + 30.0, 360.0) / 60.0));
    idx = idx > 5 ? 5 : idx;
    return (t < ${LEVEL_BASAL_END.toFixed(3)} ? 1 : 7) + idx;
  }
  int idx = int(floor(mod(cc + 45.0, 360.0) / 90.0));
  idx = idx > 3 ? 3 : idx;
  return 13 + idx;
}
float aaLine(float d, float w) { return 1.0 - smoothstep(0.6 * w, 1.6 * w, abs(d)); }
`

interface SharedUniforms {
  uTime: { value: number }
  uBeat: { value: number }
  uKin: { value: number[] }
  uCenter: { value: THREE.Vector3 }
  uState: { value: number[] }
  uSupply: { value: THREE.Color[] }
  uHover: { value: number }
  uWave: { value: number }
  uSev: { value: number[] }
}

function buildMyocardium() {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 52)
  g.deleteAttribute('normal')
  g.deleteAttribute('uv')
  g = mergeVertices(g)
  const pos = g.attributes.position as THREE.BufferAttribute
  const n = pos.count
  const terr = new Float32Array(n * 3)
  const fat = new Float32Array(n)
  const seg = new Float32Array(n)
  const frame = getHeartFrame()
  for (let i = 0; i < n; i++) {
    const s = heartSurfaceAt([pos.getX(i), pos.getY(i), pos.getZ(i)], frame)
    pos.setXYZ(i, s.position[0], s.position[1], s.position[2])
    terr[i * 3] = s.coords.t
    terr[i * 3 + 1] = s.coords.c
    terr[i * 3 + 2] = s.coords.sept
    fat[i] = s.fat
    seg[i] = segmentFromCoords(s.coords.t, s.coords.c, s.coords.sept)
  }
  g.setAttribute('aTerr', new THREE.BufferAttribute(terr, 3))
  g.setAttribute('aFat', new THREE.BufferAttribute(fat, 1))
  g.setAttribute('aSeg', new THREE.BufferAttribute(seg, 1))
  g.computeVertexNormals()
  return g
}

function makeMyocardiumMaterial(u: SharedUniforms) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.55,
    metalness: 0,
    clearcoat: 0.45,
    clearcoatRoughness: 0.3,
    sheen: 0.25,
    sheenRoughness: 0.45,
    sheenColor: new THREE.Color(0xff8c8c),
  })
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u)
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aTerr; attribute float aFat; attribute float aSeg;
varying vec3 vTerr; varying float vFat; varying vec3 vObj;
${MOTION_GLSL}`
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = heartMotion(position, uBeat * uKin[int(aSeg + 0.5)]);
vTerr = aTerr; vFat = aFat; vObj = position;`
      )
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTerr; varying float vFat; varying vec3 vObj;
uniform float uTime; uniform float uState[${REGION_COUNT}]; uniform vec3 uSupply[${REGION_COUNT}];
uniform float uHover; uniform float uWave; uniform float uSev[${REGION_COUNT}];
${NOISE_GLSL}
${SEG_GLSL}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
int seg = segFrom(vTerr);
float n1 = fbm(vObj * 2.6);
// feathered territory edges: average the state over a small neighbourhood
float riskSoft = 0.0;
float sevSoft = 0.0;
float reperfSoft = 0.0;
for (int k = 0; k < 5; k++) {
  vec3 o = k == 0 ? vec3(0.0) : k == 1 ? vec3(0.022, 5.0, 0.12) : k == 2 ? vec3(-0.022, -5.0, -0.12) : k == 3 ? vec3(0.022, -5.0, 0.12) : vec3(-0.022, 5.0, -0.12);
  int sg = segFrom(vTerr + o * (0.6 + 0.8 * vnoise(vObj * 6.0 + float(k))));
  float sk = uState[sg];
  riskSoft += step(2.5, sk) * 0.2;
  sevSoft += step(2.5, sk) * uSev[sg] * 0.2;
  reperfSoft += step(1.5, sk) * step(sk, 2.5) * 0.2;
}
float n2 = vnoise(vObj * 11.0);
// myocardial fibre streaks (helical) and mottling
float fib = 0.5 + 0.5 * sin(dot(vObj, vec3(4.2, 7.5, 2.6)) * 2.4 + n1 * 5.0);
vec3 muscle = mix(s2l(vec3(0.55, 0.13, 0.15)), s2l(vec3(0.74, 0.25, 0.25)), n1) * (0.88 + 0.12 * fib);
vec3 atrial = s2l(vec3(0.56, 0.20, 0.25)) * (0.9 + 0.15 * n1);
muscle = mix(muscle, atrial, 1.0 - smoothstep(-0.05, 0.0, vTerr.x));
// epicardial fat in the AV / interventricular grooves
vec3 fatC = mix(s2l(vec3(0.84, 0.64, 0.36)), s2l(vec3(0.93, 0.78, 0.5)), n2);
float fatAmt = smoothstep(0.18, 0.7, vFat + (n1 - 0.5) * 0.45);
vec3 base = mix(muscle, fatC, fatAmt * 0.92);

vec3 terrEmissive = vec3(0.0);
float st = uState[seg];
float pulse = 0.5 + 0.5 * sin(uTime * 2.6);
// ischemic: dusky, cyanotic plum — darker for akinetic than hypokinetic walls
vec3 riskTint = s2l(vec3(0.27, 0.13, 0.30));
vec3 riskGlow = s2l(vec3(0.55, 0.30, 0.85));
// reperfused: well-oxygenated, healthy pink myocardium
vec3 healthyPink = s2l(vec3(0.93, 0.50, 0.52));
vec3 reperfGlow = s2l(vec3(1.0, 0.78, 0.80));
float muscleMask = 1.0 - fatAmt * 0.6;
#define ISCHEMIC(b, amt, sev) (mix((b), riskTint * (0.8 + 0.4 * n1), (amt) * (0.55 + 0.3 * (sev))) * (1.0 - 0.22 * (sev) * (amt)))
if (st > 1.5 && st < 2.5) {
  // reperfusion wave sweeps base → apex, then the wall settles to healthy pink
  float done = 1.0 - smoothstep(uWave - 0.14, uWave, vTerr.x);
  vec3 risk = ISCHEMIC(base, muscleMask, 0.8);
  vec3 ok = mix(base, healthyPink * (0.9 + 0.2 * n1), 0.42 * muscleMask);
  base = mix(risk, ok, done);
  float front = exp(-pow((vTerr.x - uWave) / 0.05, 2.0));
  terrEmissive += reperfGlow * (0.35 * front + 0.03 * done) * muscleMask;
} else if (riskSoft > 0.0) {
  float sev = riskSoft > 0.0 ? sevSoft / riskSoft : 0.0;
  base = ISCHEMIC(base, muscleMask * riskSoft, sev);
  terrEmissive += riskGlow * (0.012 + 0.035 * pulse) * muscleMask * riskSoft;
} else if (st > 0.5) {
  base = mix(base, uSupply[seg], 0.22 * muscleMask);
}

// AHA segment grid on the LV
float tw = fwidth(vTerr.x);
float cw = fwidth(vTerr.y);
float lv = step(0.0, vTerr.x) * (1.0 - step(1.02, vTerr.z));
float apical = step(${LEVEL_MID_END.toFixed(3)}, vTerr.x);
float levelLine = max(max(aaLine(vTerr.x - ${LEVEL_BASAL_END.toFixed(3)}, tw), aaLine(vTerr.x - ${LEVEL_MID_END.toFixed(3)}, tw)), aaLine(vTerr.x - ${LEVEL_APEX_CAP.toFixed(3)}, tw));
float per = mix(60.0, 90.0, apical);
float off = mix(30.0, 45.0, apical);
float cm = mod(vTerr.y + off, per);
float circLine = aaLine(min(cm, per - cm), cw) * step(vTerr.x, ${LEVEL_APEX_CAP.toFixed(3)});
float septLine = aaLine(vTerr.z - 1.0, fwidth(vTerr.z)) * step(0.0, vTerr.x) * step(vTerr.x, ${LEVEL_APEX_CAP.toFixed(3)});
float grid = clamp(max(max(levelLine, circLine) * lv, septLine), 0.0, 1.0);
float involved = step(0.5, st);
base = mix(base, s2l(vec3(0.98, 0.95, 1.0)), grid * mix(0.1, 0.3, involved));

if (abs(float(seg) - uHover) < 0.5) {
  terrEmissive += s2l(vec3(1.0, 0.92, 0.75)) * 0.16;
}
diffuseColor.rgb = base;`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance += terrEmissive;`
      )
  }
  mat.customProgramCacheKey = () => 'myocardium-v1'
  return mat
}

interface VesselBuild {
  geometry: THREE.BufferGeometry
  lesionAnchors: { lesion: VirtualCathLesion; point: THREE.Vector3; normal: THREE.Vector3; dyn: LesionDynamic; curve: THREE.CatmullRomCurve3; radius: number }[]
}

const TIMI_FLOW_SPEED = [0, 0.12, 0.38, 1]

/** Builds every epicardial artery (incl. side branches) as one variable-radius tube geometry. */
function buildArteries(lesions: VirtualCathLesion[], phase: SimulationPhase, progress: number, targetId: string | null): VesselBuild {
  const tree = getCoronaryTree()
  const dyn = new Map<number, LesionDynamic>()
  for (const l of lesions) dyn.set(l.segmentNumber, lesionDynamicAt(l, phase, progress, l.id === targetId))
  const flow = computeFlow(tree, dyn)
  const frame = getHeartFrame()
  const C = new THREE.Vector3(...HEART_CENTER)

  const positions: number[] = []
  const normals: number[] = []
  const sAttr: number[] = []
  const speedAttr: number[] = []
  const segAttr: number[] = []
  const indices: number[] = []
  const RADIAL = 10
  const offsets: number[] = []
  const lesionAnchors: VesselBuild['lesionAnchors'] = []

  tree.branches.forEach((b, bi) => {
    // septal perforators run inside the septum: not visible on the epicardium
    const startLevel = new THREE.Vector3(...b.points[0]).sub(C).length()
    const endLevel = new THREE.Vector3(...b.points[b.points.length - 1]).sub(C).length()
    if (b.isTwig && endLevel < startLevel * 0.9) {
      offsets[bi] = 0
      return
    }
    const parentOffset = b.parentIdx >= 0 ? (offsets[b.parentIdx] ?? 0) + (tree.branches[b.parentIdx].cum[b.parentSample] ?? 0) : 0
    offsets[bi] = parentOffset
    const lumen = flow.lumen[bi]
    const timi = flow.timi[bi]
    const pts: THREE.Vector3[] = []
    const outward: THREE.Vector3[] = []
    for (let i = 0; i < b.points.length; i++) {
      const r = lumen[i] * 0.85
      const p = projectOntoHeart(b.points[i], r * 0.75 + 0.012, frame)
      pts.push(new THREE.Vector3(...p))
      outward.push(new THREE.Vector3(...p).sub(C).divide(new THREE.Vector3(HEART_RADII[0] ** 2, HEART_RADII[1] ** 2, HEART_RADII[2] ** 2)).normalize())
    }
    const base = positions.length / 3
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]
      const c = pts[Math.min(pts.length - 1, i + 1)]
      const T = c.clone().sub(a).normalize()
      const N = outward[i].clone().sub(T.clone().multiplyScalar(outward[i].dot(T))).normalize()
      const B = new THREE.Vector3().crossVectors(T, N).normalize()
      // taper twig tips to a point
      const tipTaper = b.isTwig ? 1 : i === pts.length - 1 ? 0.7 : 1
      const r = Math.max(0.008, lumen[i] * 0.85 * tipTaper)
      const segUnder = segmentAtPoint([pts[i].x, pts[i].y, pts[i].z], frame)
      for (let k = 0; k < RADIAL; k++) {
        const ang = (k / RADIAL) * Math.PI * 2
        const dir = N.clone().multiplyScalar(Math.cos(ang)).add(B.clone().multiplyScalar(Math.sin(ang)))
        positions.push(pts[i].x + dir.x * r, pts[i].y + dir.y * r, pts[i].z + dir.z * r)
        normals.push(dir.x, dir.y, dir.z)
        sAttr.push(parentOffset + b.cum[i])
        speedAttr.push(TIMI_FLOW_SPEED[timi[i]])
        segAttr.push(segUnder)
      }
      if (i < pts.length - 1) {
        for (let k = 0; k < RADIAL; k++) {
          const k2 = (k + 1) % RADIAL
          const a0 = base + i * RADIAL + k
          const a1 = base + i * RADIAL + k2
          const b0 = base + (i + 1) * RADIAL + k
          const b1 = base + (i + 1) * RADIAL + k2
          indices.push(a0, a1, b0, a1, b1, b0)
        }
      }
    }
    if (!b.isTwig) {
      const L = dyn.get(b.segmentNumber)
      const lesion = lesions.find(l => l.segmentNumber === b.segmentNumber)
      if (L && lesion) {
        const mid = Math.round(0.5 * (pts.length - 1))
        lesionAnchors.push({
          lesion,
          point: pts[mid].clone(),
          normal: outward[mid].clone(),
          dyn: L,
          curve: new THREE.CatmullRomCurve3(pts.slice(Math.max(0, mid - 6), Math.min(pts.length, mid + 7))),
          radius: b.baseRadius[mid] * 0.85,
        })
      }
    }
  })

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  g.setAttribute('aS', new THREE.Float32BufferAttribute(sAttr, 1))
  g.setAttribute('aSpeed', new THREE.Float32BufferAttribute(speedAttr, 1))
  g.setAttribute('aSeg', new THREE.Float32BufferAttribute(segAttr, 1))
  g.setIndex(indices)
  return { geometry: g, lesionAnchors }
}

function makeArteryMaterial(u: SharedUniforms) {
  const mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.3, clearcoat: 0.9, clearcoatRoughness: 0.18, sheen: 0.3, sheenColor: new THREE.Color(0xff6b6b) })
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aS; attribute float aSpeed; attribute float aSeg; varying float vS; varying float vSpeed;\n${MOTION_GLSL}`)
      .replace('#include <begin_vertex>', `vec3 transformed = heartMotion(position, uBeat * uKin[int(aSeg + 0.5)]); vS = aS; vSpeed = aSpeed;`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uTime; varying float vS; varying float vSpeed;\nvec3 s2l(vec3 c) { return pow(c, vec3(2.2)); }`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
vec3 healthy = s2l(vec3(0.86, 0.12, 0.12));
vec3 starved = s2l(vec3(0.42, 0.12, 0.2));
diffuseColor.rgb = mix(starved, healthy, smoothstep(0.0, 0.6, vSpeed));
float wave = sin(vS * 7.0 - uTime * 9.0 * vSpeed);
float band = smoothstep(0.75, 1.0, wave) * vSpeed;
vec3 artEmissive = s2l(vec3(1.0, 0.35, 0.3)) * band * 0.28;`
      )
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += artEmissive;')
  }
  mat.customProgramCacheKey = () => 'artery-v1'
  return mat
}

/** Cardiac veins run beside the arteries in the same grooves. */
function buildVeins() {
  const tree = getCoronaryTree()
  const frame = getHeartFrame()
  const C = new THREE.Vector3(...HEART_CENTER)
  const group: THREE.BufferGeometry[] = []
  const routes: { segs: number[]; side: number; r0: number; r1: number }[] = [
    { segs: [6, 7, 8], side: 1, r0: 0.05, r1: 0.025 }, // anterior interventricular vein
    { segs: [11, 13], side: -1, r0: 0.07, r1: 0.075 }, // great cardiac vein → coronary sinus
    { segs: [4], side: 1, r0: 0.05, r1: 0.025 }, // middle cardiac vein
    { segs: [3], side: -1, r0: 0.1, r1: 0.11 }, // coronary sinus toward the right atrium
  ]
  for (const r of routes) {
    const pts: THREE.Vector3[] = []
    for (const s of r.segs) {
      const bi = tree.segmentBranch.get(s)
      if (bi === undefined) continue
      const b = tree.branches[bi]
      b.points.forEach((p, i) => {
        if (pts.length && i === 0) return
        const a = b.points[Math.max(0, i - 1)]
        const c = b.points[Math.min(b.points.length - 1, i + 1)]
        const T = new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]).normalize()
        const out = new THREE.Vector3(...p).sub(C).normalize()
        const side = new THREE.Vector3().crossVectors(T, out).normalize().multiplyScalar(0.17 * r.side)
        const q = projectOntoHeart([p[0] + side.x, p[1] + side.y, p[2] + side.z], 0.05, frame)
        pts.push(new THREE.Vector3(...q))
      })
    }
    if (pts.length < 3) continue
    const curve = new THREE.CatmullRomCurve3(pts)
    const n = Math.max(24, pts.length * 2)
    const g = new THREE.TubeGeometry(curve, n, 1, 10, false)
    // taper
    const pos = g.attributes.position as THREE.BufferAttribute
    const P = new THREE.Vector3()
    for (let i = 0; i <= n; i++) {
      const t = i / n
      const center = curve.getPointAt(t)
      const rad = THREE.MathUtils.lerp(r.r0, r.r1, t)
      for (let k = 0; k <= 10; k++) {
        const idx = i * 11 + k
        P.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(rad).add(center)
        pos.setXYZ(idx, P.x, P.y, P.z)
      }
    }
    g.computeVertexNormals()
    group.push(g)
  }
  return group
}

function tube(points: V3[], radius: number, radial = 24, tubular = 48) {
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p))), tubular, radius, radial, false)
}

/** Great vessels, atrial appendages and stubs (schematic but anatomically placed). */
function buildGreatVessels(scene: THREE.Group, env: { aorta: THREE.Material; pa: THREE.Material; vein: THREE.Material; muscle: THREE.Material }) {
  const aorta = new THREE.Mesh(
    tube(
      [
        [-0.32, 1.55, -0.05],
        [-0.36, 2.35, 0.02],
        [-0.22, 3.05, -0.05],
        [0.25, 3.45, -0.45],
        [0.75, 3.25, -1.05],
        [0.85, 2.4, -1.4],
      ],
      0.44,
      32,
      64
    ),
    env.aorta
  )
  scene.add(aorta)
  // brachiocephalic, left carotid, left subclavian
  ;[
    [[-0.08, 3.32, -0.2], [-0.25, 3.95, -0.15]],
    [[0.22, 3.48, -0.45], [0.22, 4.05, -0.45]],
    [[0.52, 3.42, -0.78], [0.62, 3.98, -0.85]],
  ].forEach(([a, b]) => scene.add(new THREE.Mesh(tube([a as V3, b as V3], 0.11, 16, 6), env.aorta)))

  const pa = new THREE.Mesh(
    tube(
      [
        [-0.2, 1.45, 1.0],
        [0.1, 2.25, 0.95],
        [0.45, 2.75, 0.45],
        [0.75, 2.8, -0.15],
      ],
      0.4,
      32,
      48
    ),
    env.pa
  )
  scene.add(pa)
  scene.add(new THREE.Mesh(tube([[0.62, 2.78, 0.05], [1.3, 2.62, -0.3], [1.75, 2.35, -0.65]], 0.22, 20, 24), env.pa))
  scene.add(new THREE.Mesh(tube([[0.45, 2.75, 0.4], [-0.25, 2.85, -0.4], [-0.8, 2.7, -0.95]], 0.21, 20, 24), env.pa))

  scene.add(new THREE.Mesh(tube([[-1.05, 1.35, -0.25], [-1.08, 2.4, -0.2], [-1.05, 3.6, -0.15]], 0.27, 24, 24), env.vein))
  scene.add(new THREE.Mesh(tube([[-0.85, -0.6, -1.05], [-0.95, -1.15, -1.15], [-1.0, -1.6, -1.2]], 0.3, 24, 16), env.vein))
  // pulmonary veins into the left atrium (posterior)
  ;[
    [[0.6, 1.25, -1.1], [1.05, 1.42, -1.35]],
    [[0.65, 0.85, -1.15], [1.1, 0.85, -1.4]],
    [[-0.4, 1.25, -1.15], [-0.8, 1.42, -1.45]],
  ].forEach(([a, b]) => scene.add(new THREE.Mesh(tube([a as V3, b as V3], 0.13, 16, 6), env.vein)))

  // atrial appendages (lobulated)
  const appendage = (center: V3, scale: V3, rot: V3) => {
    const g = new THREE.SphereGeometry(1, 40, 28)
    const p = g.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i)
      const y = p.getY(i)
      const z = p.getZ(i)
      const lobes = 1 + 0.05 * Math.sin(x * 8 + y * 3) * Math.sin(z * 6) + 0.25 * Math.max(0, x) ** 2
      p.setXYZ(i, x * lobes, y * lobes * (1 - 0.25 * Math.max(0, x)), z * lobes)
    }
    g.computeVertexNormals()
    const m = new THREE.Mesh(g, env.muscle)
    m.position.set(...center)
    m.scale.set(...scale)
    m.rotation.set(...rot)
    scene.add(m)
  }
  appendage([1.05, 1.62, 0.52], [0.36, 0.16, 0.24], [0.25, -0.6, -0.55])
  appendage([-1.08, 1.55, 0.62], [0.42, 0.2, 0.3], [0.15, 0.7, 0.45])
}

export default function HeartTerritory3D(props: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const labelLayerRef = useRef<HTMLDivElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const propsRef = useRef(props)
  propsRef.current = props

  useEffect(() => {
    const wrap = wrapRef.current
    const labelLayer = labelLayerRef.current
    if (!wrap || !labelLayer) return
    let w = wrap.clientWidth || 600
    let h = wrap.clientHeight || 420

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(w, h)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    renderer.outputColorSpace = THREE.SRGBColorSpace
    wrap.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const pmrem = new THREE.PMREMGenerator(renderer)
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = envTex
    scene.environmentIntensity = 0.55

    const camera = new THREE.PerspectiveCamera(30, w / h, 0.1, 100)
    camera.position.set(...VIEW_POS[propsRef.current.view])
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.copy(TARGET)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.enablePan = false
    controls.minDistance = 7
    controls.maxDistance = 18
    controls.zoomSpeed = 0.6
    controls.enableZoom = false

    // Studio lighting: warm key, cool fill, strong rim for silhouette separation
    scene.add(new THREE.HemisphereLight(0xfff1ee, 0x1a2340, 0.55))
    const key = new THREE.DirectionalLight(0xfff4ea, 2.2)
    key.position.set(5, 7, 8)
    scene.add(key)
    const fill = new THREE.DirectionalLight(0x9ec5ff, 0.7)
    fill.position.set(-7, -1, 4)
    scene.add(fill)
    const rim = new THREE.DirectionalLight(0xffc2c8, 1.6)
    rim.position.set(-2, 4, -9)
    scene.add(rim)
    const under = new THREE.DirectionalLight(0x8fa8ff, 0.45)
    under.position.set(0, -8, 2)
    scene.add(under)

    const uniforms: SharedUniforms = {
      uTime: { value: 0 },
      uBeat: { value: 0 },
      uKin: { value: new Array(REGION_COUNT).fill(1) },
      uCenter: { value: new THREE.Vector3(...HEART_CENTER) },
      uState: { value: new Array(REGION_COUNT).fill(0) },
      uSupply: { value: Array.from({ length: REGION_COUNT }, () => new THREE.Color(0xffffff)) },
      uHover: { value: -1 },
      uWave: { value: 2 },
      uSev: { value: new Array(REGION_COUNT).fill(0) },
    }

    const root = new THREE.Group()
    scene.add(root)

    const myoGeo = buildMyocardium()
    const myoMat = makeMyocardiumMaterial(uniforms)
    const heart = new THREE.Mesh(myoGeo, myoMat)
    root.add(heart)

    const aortaMat = new THREE.MeshPhysicalMaterial({ color: 0xcf5f5a, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.3, sheen: 0.4, sheenColor: new THREE.Color(0xffb3a8) })
    const paMat = new THREE.MeshPhysicalMaterial({ color: 0x4f73c4, roughness: 0.45, clearcoat: 0.45, clearcoatRoughness: 0.3 })
    const veinMat = new THREE.MeshPhysicalMaterial({ color: 0x2f4f9e, roughness: 0.35, clearcoat: 0.8, clearcoatRoughness: 0.2 })
    const appendageMat = new THREE.MeshPhysicalMaterial({ color: 0x8a2f3b, roughness: 0.5, clearcoat: 0.5, clearcoatRoughness: 0.3, sheen: 0.5, sheenColor: new THREE.Color(0xff9a9a) })
    const vesselsGroup = new THREE.Group()
    buildGreatVessels(vesselsGroup, { aorta: aortaMat, pa: paMat, vein: veinMat, muscle: appendageMat })
    root.add(vesselsGroup)
    const veinMeshes = buildVeins().map(g => new THREE.Mesh(g, veinMat))
    veinMeshes.forEach(m => root.add(m))

    const arteryMat = makeArteryMaterial(uniforms)
    const arteries = new THREE.Mesh(new THREE.BufferGeometry(), arteryMat)
    root.add(arteries)

    // Lesion decorations
    const plaqueMat = new THREE.MeshPhysicalMaterial({ color: 0xf6d58a, roughness: 0.5, clearcoat: 0.6, transparent: true, opacity: 0.82, depthWrite: false })
    const stentMat = new THREE.MeshStandardMaterial({ color: 0xdfe6ee, metalness: 1, roughness: 0.22, envMapIntensity: 1.4 })
    const lesionGroup = new THREE.Group()
    root.add(lesionGroup)
    const labelEls: HTMLDivElement[] = []
    let anchors: VesselBuild['lesionAnchors'] = []

    let buildKey = ''
    const rebuildVessels = () => {
      const p = propsRef.current
      const key = JSON.stringify([
        p.lesions.map(l => [l.id, l.segmentNumber, l.preStenosisPct, l.postStenosisPct, l.preTimiFlow, l.postTimiFlow, l.treated, l.stentType]),
        p.phase,
        Math.round(p.progress * 60),
        p.targetLesionId,
      ])
      if (key === buildKey) return
      buildKey = key
      const built = buildArteries(p.lesions, p.phase, p.progress, p.targetLesionId)
      arteries.geometry.dispose()
      arteries.geometry = built.geometry
      anchors = built.lesionAnchors

      lesionGroup.children.forEach(c => (c as THREE.Mesh).geometry?.dispose())
      lesionGroup.clear()
      labelEls.forEach(el => el.remove())
      labelEls.length = 0
      for (const a of anchors) {
        const showStent = a.dyn.hasStent && a.dyn.stentExpansion > 0.02
        if (showStent) {
          const lattice = buildStentLattice({ rings: 7, crowns: 6, strutRadius: 0.075, radial: 4 })
          const geo = lattice.mapOntoCurve(a.curve, a.radius * (0.55 + 0.5 * a.dyn.stentExpansion) + 0.012)
          lesionGroup.add(new THREE.Mesh(geo, stentMat))
        }
        const residual = a.dyn.stenosis / 100
        if (residual > 0.25) {
          const sleeve = new THREE.TubeGeometry(a.curve, 24, a.radius * 1.12, 14, false)
          const pos = sleeve.attributes.position as THREE.BufferAttribute
          const P = new THREE.Vector3()
          for (let i = 0; i <= 24; i++) {
            const c = a.curve.getPointAt(i / 24)
            const bulge = Math.exp(-(((i / 24 - 0.5) / 0.2) ** 2))
            for (let k = 0; k <= 14; k++) {
              const idx = i * 15 + k
              P.fromBufferAttribute(pos, idx).sub(c).multiplyScalar(0.55 + 0.6 * bulge).add(c)
              pos.setXYZ(idx, P.x, P.y, P.z)
            }
          }
          sleeve.computeVertexNormals()
          lesionGroup.add(new THREE.Mesh(sleeve, plaqueMat))
        }
        const el = document.createElement('div')
        el.className = 'heart3d-label'
        const st = Math.round(a.dyn.stenosis)
        el.innerHTML = `<i class="pin"></i><i class="lead"></i><div class="chip"><span class="dot" style="background:#${VESSEL_HEX[a.lesion.vessel].toString(16).padStart(6, '0')}"></span><b>${a.lesion.segmentName}</b><span class="val">${st}%</span><span class="timi">TIMI ${a.dyn.timi}</span></div>`
        labelLayer.appendChild(el)
        labelEls.push(el)
      }
    }

    // Region uniforms with smooth transitions
    const kinTarget = new Array(REGION_COUNT).fill(1)
    let lastPhase = propsRef.current.phase
    let waveStart = performance.now() / 1000 - 10
    const applyRegions = () => {
      const p = propsRef.current
      if (p.phase !== lastPhase) {
        if (p.phase === 'post' || (p.phase === 'balloon' && lastPhase !== 'post')) waveStart = performance.now() / 1000
        lastPhase = p.phase
      }
      for (let r = 0; r < REGION_COUNT; r++) {
        const s = p.regions.state[r]
        uniforms.uState.value[r] = s
        const v = p.regions.vessel[r]
        uniforms.uSupply.value[r].setHex(v ? VESSEL_HEX[v] : 0xffffff).convertSRGBToLinear()
        const g = p.grades[r] ?? 1
        kinTarget[r] = r === 0 ? -0.35 : KINESIS[g] ?? 1
        uniforms.uSev.value[r] = g >= 3 ? 1 : g === 2 ? 0.5 : 0
      }
      uniforms.uHover.value = p.hoveredRegion ?? -1
    }

    // Hover picking → territory
    const raycaster = new THREE.Raycaster()
    const mouse = new THREE.Vector2()
    let hoverRegion: number | null = null
    const tA = new THREE.Vector3()
    const tB = new THREE.Vector3()
    const tC = new THREE.Vector3()
    const onMove = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect()
      mouse.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1)
      raycaster.setFromCamera(mouse, camera)
      const hit = raycaster.intersectObject(heart, false)[0]
      let region: number | null = null
      if (hit && hit.face && hit.barycoord) {
        const at = myoGeo.attributes.aTerr as THREE.BufferAttribute
        tA.fromBufferAttribute(at, hit.face.a)
        tB.fromBufferAttribute(at, hit.face.b)
        tC.fromBufferAttribute(at, hit.face.c)
        const v = tA.multiplyScalar(hit.barycoord.x).add(tB.multiplyScalar(hit.barycoord.y)).add(tC.multiplyScalar(hit.barycoord.z))
        region = segmentFromCoords(v.x, v.y, v.z)
      }
      const tip = tooltipRef.current
      if (tip) {
        if (region !== null) {
          const st = propsRef.current.regions.state[region]
          const name = region === 0 ? 'Atria' : region === 18 ? 'RV free wall' : `#${region} ${SEGMENT_NAMES[region - 1]}`
          const status = st === STATE_AT_RISK ? 'Area at risk' : st === STATE_REPERFUSED ? 'Reperfused' : st === STATE_SUPPLIED ? 'Supplied by diseased vessel' : 'No lesion in supplying vessel'
          const g = propsRef.current.grades[region] ?? 1
          tip.innerHTML = `<b>${name}</b><span>${region === 0 ? 'Not part of the AHA LV model' : `${status} · ${GRADE_LABEL[g] ?? 'Normal'} wall motion`}</span>`
          tip.style.opacity = '1'
          tip.style.transform = `translate(${ev.clientX - rect.left + 14}px, ${ev.clientY - rect.top + 10}px)`
        } else tip.style.opacity = '0'
      }
      const clean = region === 0 ? null : region
      if (clean !== hoverRegion) {
        hoverRegion = clean
        propsRef.current.onHoverRegion(clean)
      }
    }
    const onLeave = () => {
      if (tooltipRef.current) tooltipRef.current.style.opacity = '0'
      if (hoverRegion !== null) {
        hoverRegion = null
        propsRef.current.onHoverRegion(null)
      }
    }
    renderer.domElement.addEventListener('pointermove', onMove)
    renderer.domElement.addEventListener('pointerleave', onLeave)

    const ro = new ResizeObserver(() => {
      const nw = wrap.clientWidth
      const nh = wrap.clientHeight
      if (nw > 0 && nh > 0 && (nw !== w || nh !== h)) {
        w = nw
        h = nh
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        renderer.setSize(w, h)
      }
    })
    ro.observe(wrap)

    let viewKey = propsRef.current.view
    let camAnim: { from: THREE.Vector3; to: THREE.Vector3; t: number } | null = null
    const clock = new THREE.Clock()
    let phi = 0
    let raf = 0
    const proj = new THREE.Vector3()
    const camDir = new THREE.Vector3()

    const animate = () => {
      raf = requestAnimationFrame(animate)
      const dt = Math.min(0.05, clock.getDelta())
      const t = clock.elapsedTime
      const p = propsRef.current

      if (p.view !== viewKey) {
        viewKey = p.view
        camAnim = { from: camera.position.clone(), to: new THREE.Vector3(...VIEW_POS[p.view]), t: 0 }
      }
      if (camAnim) {
        camAnim.t = Math.min(1, camAnim.t + dt * 1.6)
        const e = camAnim.t * camAnim.t * (3 - 2 * camAnim.t)
        // slerp around the target to avoid passing through the heart
        const a = camAnim.from.clone().sub(TARGET)
        const b = camAnim.to.clone().sub(TARGET)
        const len = THREE.MathUtils.lerp(a.length(), b.length(), e)
        const dir = a.normalize().lerp(b.normalize(), e).normalize()
        camera.position.copy(TARGET).add(dir.multiplyScalar(len))
        if (camAnim.t >= 1) camAnim = null
      }

      rebuildVessels()
      applyRegions()
      for (let r = 0; r < REGION_COUNT; r++) {
        uniforms.uKin.value[r] += (kinTarget[r] - uniforms.uKin.value[r]) * Math.min(1, dt * 2.5)
      }
      phi = (phi + dt * (72 / 60)) % 1
      uniforms.uBeat.value = contraction(phi)
      uniforms.uTime.value = t
      uniforms.uWave.value = Math.min(2, (performance.now() / 1000 - waveStart) / 2.6 - 0.1)

      controls.update()
      renderer.render(scene, camera)

      // lesion labels follow their anchor; fade when on the far side
      camera.getWorldDirection(camDir)
      anchors.forEach((a, i) => {
        const el = labelEls[i]
        if (!el) return
        proj.copy(a.point).add(a.normal.clone().multiplyScalar(0.08)).project(camera)
        const facing = a.normal.dot(camDir) < 0.15
        el.style.transform = `translate(${((proj.x + 1) / 2) * w}px, ${((1 - proj.y) / 2) * h}px)`
        el.style.opacity = facing ? '1' : '0.22'
      })
    }
    animate()

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      renderer.domElement.removeEventListener('pointermove', onMove)
      renderer.domElement.removeEventListener('pointerleave', onLeave)
      controls.dispose()
      labelEls.forEach(el => el.remove())
      scene.traverse(o => {
        const m = o as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
      })
      ;[myoMat, arteryMat, aortaMat, paMat, veinMat, appendageMat, plaqueMat, stentMat].forEach(m => m.dispose())
      envTex.dispose()
      pmrem.dispose()
      renderer.dispose()
      if (wrap.contains(renderer.domElement)) wrap.removeChild(renderer.domElement)
    }
  }, [])

  return (
    <div className="relative w-full h-full">
      <div ref={wrapRef} className="absolute inset-0 cursor-grab active:cursor-grabbing" />
      <div ref={labelLayerRef} className="pointer-events-none absolute inset-0 overflow-hidden" />
      <div
        ref={tooltipRef}
        className="pointer-events-none absolute left-0 top-0 z-10 flex flex-col rounded-md border border-white/15 bg-slate-950/90 px-2 py-1 text-[10px] leading-tight text-slate-200 opacity-0 shadow-lg backdrop-blur transition-opacity"
      />
      <style>{`
        .heart3d-label { position:absolute; left:0; top:0; transition:opacity .25s; }
        .heart3d-label .pin { position:absolute; left:-4px; top:-4px; width:8px; height:8px; border-radius:50%; border:1.5px solid #fff; box-shadow:0 0 0 2px rgba(2,6,23,.55); }
        .heart3d-label .lead { position:absolute; left:3px; top:-3px; width:30px; height:1px; background:rgba(255,255,255,.75); transform-origin:0 0; transform:rotate(-38deg); }
        .heart3d-label .chip { position:absolute; left:26px; top:-34px; display:flex; align-items:center; gap:5px; padding:2px 7px 2px 5px;
          border-radius:999px; background:rgba(2,6,23,0.82); border:1px solid rgba(255,255,255,0.16); color:#e2e8f0; font-size:10px; white-space:nowrap;
          box-shadow:0 4px 14px rgba(0,0,0,0.35); backdrop-filter: blur(4px); }
        .heart3d-label .dot { width:7px; height:7px; border-radius:50%; box-shadow:0 0 6px currentColor; }
        .heart3d-label b { font-weight:600; }
        .heart3d-label .val { font-family: ui-monospace, monospace; color:#fcd34d; }
        .heart3d-label .timi { font-family: ui-monospace, monospace; color:#94a3b8; }
      `}</style>
    </div>
  )
}


'use client'

import React, { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { SimulationPhase, VirtualCathLesion } from '@/lib/cathlabSimulator'
import { BALLOON_TIMELINE, hasImplant, smoothstep, lerp, clamp } from '@/lib/fluoroScene'
import { buildStentLattice } from '@/components/cathlab/stentLattice'

/*
 * Longitudinal cutaway of a coronary artery through the PCI sequence.
 * Units: reference lumen radius = 1. The front half of the vessel is removed;
 * the cut faces show the wall in histological layers.
 */

const XL = 5.4 // half length of the visible segment
const IEL = 0.05 // intima thickness outside the plaque
const MEDIA = 0.2
const ADV = 0.22
const CRIMP = 0.13
const BAL_NOMINAL = 1.0

type Playback = { mode: 'live' } | { mode: 'play' } | { mode: 'hold'; phase: SimulationPhase; p: number }

const STEPS: { id: string; label: string; phase: SimulationPhase; p: number }[] = [
  { id: 'lesion', label: 'Lesion', phase: 'pre', p: 0 },
  { id: 'wire', label: 'Wire', phase: 'wire', p: 1 },
  { id: 'inflate', label: 'Inflate', phase: 'balloon', p: 0.52 },
  { id: 'stent', label: 'Stent', phase: 'post', p: 1 },
]

// Local playback timeline (seconds) → procedure phase
const LOOP = [
  { phase: 'pre' as SimulationPhase, dur: 2.2 },
  { phase: 'wire' as SimulationPhase, dur: 3.2 },
  { phase: 'balloon' as SimulationPhase, dur: 9.5 },
  { phase: 'post' as SimulationPhase, dur: 3.6 },
]
const LOOP_TOTAL = LOOP.reduce((a, s) => a + s.dur, 0)
function loopState(t: number): { phase: SimulationPhase; p: number } {
  let x = t % LOOP_TOTAL
  for (const s of LOOP) {
    if (x < s.dur) return { phase: s.phase, p: x / s.dur }
    x -= s.dur
  }
  return { phase: 'post', p: 1 }
}

interface Model {
  /** lesion half-length and stent / balloon lengths (model units, reference lumen radius = 1) */
  half: number
  stentLen: number
  balHalf: number
  atmKnown: boolean
  preDS: number
  ds: number
  kOpen: number
  wireTip: number | null
  assemblyX: number | null
  stentX: number
  stentVisible: boolean
  balloonR: number
  balloonMaxR: number
  inflate: number
  atm: number
  timi: number
  stage: string
  postSchematic: boolean
}

function procedureModel(lesion: VirtualCathLesion | null, phase: SimulationPhase, p: number): Model {
  const T = BALLOON_TIMELINE
  const preDS = lesion?.preStenosisPct ?? 85
  const treated = lesion?.treated ?? true
  const postRecorded = lesion?.postStenosisRecorded !== false
  const postDS = treated ? (postRecorded ? (lesion?.postStenosisPct ?? 0) : 12) : preDS
  const stented = lesion ? hasImplant(lesion) : true
  const calcDelay = lesion?.calcification === 'Severe' ? 0.08 : lesion?.calcification === 'Moderate' ? 0.04 : 0
  const preTimi = lesion?.preTimiFlow ?? 2
  const postTimi = treated ? (lesion?.postTimiFlow ?? 3) : preTimi
  const atmKnown = !!lesion && lesion.deviceRecorded !== false && lesion.pressureRecorded !== false
  const atmMax = lesion?.deploymentPressureAtm ?? 12
  // Lengths follow the recorded stent length (22 mm ≈ 2.9 units); the lesion sits inside
  // the stent with landing zones either side. Length axis is compressed (not to scale).
  const stentLen = clamp(2.9 * ((lesion?.stentLengthMm ?? 22) / 22), 1.7, 2 * XL - 2.4)

  const m: Model = {
    half: stentLen * 0.36,
    stentLen,
    balHalf: stentLen / 2 + 0.3,
    atmKnown,
    preDS,
    ds: preDS,
    kOpen: 0,
    wireTip: null,
    assemblyX: null,
    stentX: 0,
    stentVisible: false,
    balloonR: CRIMP - 0.02,
    balloonMaxR: CRIMP - 0.02,
    inflate: 0,
    atm: 0,
    timi: preTimi,
    stage: 'Diagnostic angiogram · lesion',
    postSchematic: treated && !postRecorded,
  }
  if (phase === 'wire') {
    m.wireTip = lerp(-XL - 0.4, XL - 0.25, smoothstep(0.04, 0.92, p))
    m.stage = 'Guidewire crossing the lesion'
  } else if (phase === 'balloon') {
    m.wireTip = XL - 0.25
    if (!treated) {
      m.stage = 'Lesion not treated'
      return m
    }
    const advance = smoothstep(0, T.advanceEnd, p)
    const withdraw = smoothstep(T.deflateEnd, 1, p)
    m.assemblyX = lerp(-7.2, 0, advance) - 7.5 * withdraw
    const inflate = smoothstep(T.advanceEnd, T.inflateEnd - 0.1, p)
    const deflate = 1 - smoothstep(T.holdEnd, T.deflateEnd, p)
    m.inflate = inflate * deflate
    m.balloonR = lerp(CRIMP - 0.02, BAL_NOMINAL, m.inflate)
    m.balloonMaxR = lerp(CRIMP - 0.02, BAL_NOMINAL, inflate)
    m.kOpen = smoothstep(T.advanceEnd + 0.12 + calcDelay, T.inflateEnd - 0.02 + calcDelay * 0.5, p)
    m.ds = lerp(preDS, postDS, m.kOpen)
    m.atm = atmMax * m.inflate
    m.stentVisible = stented
    m.stentX = p < T.advanceEnd ? m.assemblyX : 0
    m.timi = m.inflate > 0.45 ? 0 : p >= T.deflateEnd ? postTimi : preTimi
    m.stage =
      p < T.advanceEnd
        ? `${stented ? 'Stent' : 'Balloon'} advanced over the wire`
        : p < T.inflateEnd
          ? m.kOpen < 0.35
            ? 'Inflation — balloon waist at the lesion'
            : 'Lesion yields — plaque compressed'
          : p < T.holdEnd
            ? 'Full expansion · holding pressure'
            : p < T.deflateEnd
              ? 'Deflation'
              : 'Balloon withdrawn'
  } else if (phase === 'post') {
    m.kOpen = treated ? 1 : 0
    m.ds = treated ? postDS : preDS
    m.stentVisible = stented && treated
    m.balloonMaxR = BAL_NOMINAL
    m.timi = postTimi
    m.stage = treated ? (stented ? 'Stent apposed · flow restored' : 'After balloon angioplasty') : 'No intervention'
  }
  return m
}

// ─── Lumen geometry ────────────────────────────────────────────────────────
/** Lesion profile 0..1 along the vessel (flat-topped). */
const lesionProfile = (x: number, half: number) => Math.exp(-Math.pow(Math.abs(x) / half, 2.4))
const lumenRadius = (x: number, ds: number, half: number) => {
  const rmin = clamp(1 - ds / 100, 0.035, 1)
  return 1 - (1 - rmin) * lesionProfile(x, half)
}
/** Lumen centre sits below the axis: plaque is eccentric (thicker on the top wall). */
const lumenOffset = (x: number, ds: number, half: number) => {
  const rl = lumenRadius(x, ds, half)
  return Math.min(0.48 * (1 - rl), 0.72 * rl)
}
/** Distance from the vessel axis to the luminal surface along direction (cos th, -sin th) in the y-z plane. */
function innerRadius(x: number, th: number, ds: number, half: number) {
  const rl = lumenRadius(x, ds, half)
  const o = lumenOffset(x, ds, half)
  const d = -o * Math.cos(th)
  return d + Math.sqrt(Math.max(0, d * d - o * o + rl * rl))
}

const WALL_NX = 260
const WALL_NT = 56
const WALL_NR = 30

function wallVertexCount() {
  return 2 * (WALL_NX + 1) * (WALL_NT + 1) + 2 * (WALL_NX + 1) * (WALL_NR + 1)
}

function createWallGeometry() {
  const g = new THREE.BufferGeometry()
  const n = wallVertexCount()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('aWall', new THREE.BufferAttribute(new Float32Array(n * 4), 4)) // rin, push, kind, unused
  const idx: number[] = []
  const grid = (base: number, nu: number, nv: number, flip: boolean) => {
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        const a = base + i * (nv + 1) + j
        const b = a + nv + 1
        if (flip) idx.push(a, a + 1, b, b, a + 1, b + 1)
        else idx.push(a, b, a + 1, a + 1, b, b + 1)
      }
  }
  let base = 0
  grid(base, WALL_NX, WALL_NT, false) // luminal surface
  base += (WALL_NX + 1) * (WALL_NT + 1)
  grid(base, WALL_NX, WALL_NT, true) // adventitial surface
  base += (WALL_NX + 1) * (WALL_NT + 1)
  grid(base, WALL_NX, WALL_NR, true) // top cut face
  base += (WALL_NX + 1) * (WALL_NR + 1)
  grid(base, WALL_NX, WALL_NR, false) // bottom cut face
  g.setIndex(idx)
  return g
}

function updateWallGeometry(g: THREE.BufferGeometry, m: Model) {
  const pos = g.attributes.position.array as Float32Array
  const wall = g.attributes.aWall.array as Float32Array
  let v = 0
  const put = (x: number, r: number, th: number, rin: number, push: number, kind: number) => {
    pos[v * 3] = x
    pos[v * 3 + 1] = r * Math.cos(th)
    pos[v * 3 + 2] = -r * Math.sin(th)
    wall[v * 4] = rin
    wall[v * 4 + 1] = push
    wall[v * 4 + 2] = kind
    wall[v * 4 + 3] = 0
    v++
  }
  const geom = (x: number, th: number) => {
    const rin = innerRadius(x, th, m.ds, m.half)
    const rinPre = innerRadius(x, th, m.preDS, m.half)
    const push = 0.5 * m.kOpen * Math.max(0, 1 - rinPre)
    const remodel = 0.1 * lesionProfile(x, m.half) * (0.5 + 0.5 * Math.cos(th)) * (m.preDS / 100)
    const rout = 1 + IEL + MEDIA + ADV + push + remodel
    return { rin, push, rout }
  }
  for (const kind of [0, 1]) {
    for (let i = 0; i <= WALL_NX; i++) {
      const x = -XL + (2 * XL * i) / WALL_NX
      for (let j = 0; j <= WALL_NT; j++) {
        const th = (Math.PI * j) / WALL_NT
        const q = geom(x, th)
        put(x, kind === 0 ? q.rin : q.rout, th, q.rin, q.push, kind)
      }
    }
  }
  for (const th of [0, Math.PI]) {
    for (let i = 0; i <= WALL_NX; i++) {
      const x = -XL + (2 * XL * i) / WALL_NX
      const q = geom(x, th)
      for (let j = 0; j <= WALL_NR; j++) {
        // concentrate samples near the lumen where the plaque detail is
        const f = j / WALL_NR
        put(x, q.rin + (q.rout - q.rin) * f, th, q.rin, q.push, 2)
      }
    }
  }
  g.attributes.position.needsUpdate = true
  g.attributes.aWall.needsUpdate = true
  g.computeVertexNormals()
  g.computeBoundingSphere()
}

const WALL_GLSL_HEAD = /* glsl */ `
float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.07; a *= 0.5; } return v; }
vec3 s2l(vec3 c) { return pow(c, vec3(2.2)); }
float band(float d, float w) { return 1.0 - smoothstep(0.5 * w, 1.5 * w, abs(d)); }
`

function makeWallMaterial(uniforms: { uCalc: { value: number }; uTime: { value: number } }) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.55,
    clearcoat: 0.35,
    clearcoatRoughness: 0.4,
    side: THREE.DoubleSide,
  })
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aWall; varying vec4 vWall; varying vec3 vObj;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWall = aWall; vObj = position;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec4 vWall; varying vec3 vObj; uniform float uCalc; uniform float uTime;\n${WALL_GLSL_HEAD}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float rin = vWall.x; float push = vWall.y; float kind = vWall.z;
float r = length(vObj.yz);
float plaqueOuter = 1.0 + push;
float plaqueT = max(0.0, plaqueOuter - rin);
float n1 = fbm(vObj * vec3(1.6, 5.0, 5.0));
float n2 = vnoise(vObj * 38.0);
vec3 col;
float rough = 0.55;
vec3 endo = s2l(vec3(0.88, 0.55, 0.55));
vec3 cap = s2l(vec3(0.95, 0.89, 0.74));
vec3 lipid = s2l(vec3(0.98, 0.79, 0.30));
vec3 foam = s2l(vec3(1.0, 0.94, 0.62));
vec3 calc = s2l(vec3(0.95, 0.96, 0.97));
vec3 intima = s2l(vec3(0.93, 0.72, 0.70));
vec3 media = s2l(vec3(0.66, 0.17, 0.22));
vec3 adv = s2l(vec3(0.90, 0.70, 0.58));
vec3 lamina = s2l(vec3(1.0, 0.93, 0.90));
float calcMask = uCalc > 0.0 ? smoothstep(0.62 - 0.1 * uCalc, 0.66 - 0.1 * uCalc, fbm(vObj * vec3(2.2, 7.0, 7.0) + 3.1)) : 0.0;
if (kind < 0.5) {
  // luminal surface: endothelium or fibrous cap over plaque
  float over = smoothstep(0.015, 0.08, plaqueT);
  col = mix(endo * (0.92 + 0.1 * n1), cap * (0.9 + 0.12 * n1), over);
  col = mix(col, calc, calcMask * over * 0.85);
  rough = mix(0.28, 0.5, over);
} else if (kind < 1.5) {
  // adventitia with vasa vasorum
  float ridge = 1.0 - abs(fbm(vObj * 3.0) * 2.0 - 1.0);
  col = adv * (0.85 + 0.2 * n1);
  col = mix(col, s2l(vec3(0.72, 0.12, 0.14)), smoothstep(0.93, 0.985, ridge) * 0.85);
  rough = 0.75;
} else {
  float w = fwidth(r);
  float capT = min(0.075, 0.38 * plaqueT);
  if (r < plaqueOuter && plaqueT > 0.004) {
    float depth = (r - rin) / max(plaqueT, 1e-3);
    col = mix(lipid, foam, smoothstep(0.62, 0.9, n2) * 0.8);
    col *= 0.9 + 0.15 * n1;
    // cholesterol clefts
    float cleft = smoothstep(0.9, 0.97, vnoise(vec3(vObj.x * 3.0, r * 60.0, vObj.z * 3.0)));
    col = mix(col, s2l(vec3(1.0, 0.97, 0.86)), cleft * 0.7);
    col = mix(col, cap, smoothstep(capT + w, capT - w, r - rin));
    col = mix(col, s2l(vec3(0.93, 0.80, 0.62)), smoothstep(0.82, 0.97, depth));
    col = mix(col, calc * (0.92 + 0.08 * n2), calcMask);
    rough = 0.6;
  } else if (r < plaqueOuter + ${IEL.toFixed(3)}) {
    col = intima;
  } else if (r < plaqueOuter + ${(IEL + MEDIA).toFixed(3)}) {
    float s = 0.5 + 0.5 * sin((r - plaqueOuter) * 210.0 + n1 * 3.0);
    col = media * (0.86 + 0.16 * s) * (0.92 + 0.1 * n2);
    col = mix(col, s2l(vec3(0.35, 0.06, 0.12)), smoothstep(0.78, 0.92, n2) * 0.6);
  } else {
    col = adv * (0.82 + 0.2 * fbm(vObj * vec3(4.0, 30.0, 30.0)));
    col = mix(col, s2l(vec3(0.75, 0.14, 0.15)), smoothstep(0.88, 0.95, vnoise(vObj * 16.0)) * 0.8);
    rough = 0.7;
  }
  // internal & external elastic laminae
  float lam = max(band(r - (plaqueOuter + ${IEL.toFixed(3)}) - 0.006 * sin(vObj.x * 60.0), w * 1.6), band(r - (plaqueOuter + ${(IEL + MEDIA).toFixed(3)}), w * 1.4));
  col = mix(col, lamina, lam * 0.85);
}
diffuseColor.rgb = col;`
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = rough;')
  }
  mat.customProgramCacheKey = () => 'artery-wall-v1'
  return mat
}

// ─── Devices ────────────────────────────────────────────────────────────────
const BAL_NX = 110
const BAL_NT = 40
/** Balloon profile: cylindrical body with conical shoulders (half = half-length incl. shoulders). */
const balloonShape = (u: number, half: number) => {
  const a = Math.abs(u)
  const body = half - 0.3
  if (a < body) return 1
  return Math.max(0, 1 - (a - body) / 0.3)
}

function createGrid(nx: number, nt: number) {
  const g = new THREE.BufferGeometry()
  const n = (nx + 1) * (nt + 1)
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  const idx: number[] = []
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nt; j++) {
      const a = i * (nt + 1) + j
      const b = a + nt + 1
      idx.push(a, a + 1, b, a + 1, b + 1, b)
    }
  g.setIndex(idx)
  return g
}

function evansFungRBC(radius: number) {
  const pts: THREE.Vector2[] = []
  const N = 22
  const h = (rho: number) => 0.5 * Math.sqrt(Math.max(0, 1 - rho * rho)) * (0.207 + 2.003 * rho * rho - 1.123 * rho ** 4)
  for (let i = 0; i <= N; i++) {
    const rho = Math.sin((i / N) * Math.PI * 0.5)
    pts.push(new THREE.Vector2(rho * radius, h(rho) * radius))
  }
  for (let i = N - 1; i >= 0; i--) {
    const rho = Math.sin((i / N) * Math.PI * 0.5)
    pts.push(new THREE.Vector2(rho * radius, -h(rho) * radius))
  }
  const g = new THREE.LatheGeometry(pts, 28)
  g.computeVertexNormals()
  return g
}

// ─── IVUS-style cross-section ───────────────────────────────────────────────
function drawIvus(ctx: CanvasRenderingContext2D, img: ImageData, speckle: Float32Array, m: Model, calcified: number, stent: { present: boolean; r: number }, frame: number) {
  const S = img.width
  const d = img.data
  const scale = 1.75 // model units shown from centre to edge
  const rl = lumenRadius(0, m.ds, m.half)
  const o = lumenOffset(0, m.ds, m.half)
  const push = 0.5 * m.kOpen * Math.max(0, 1 - innerRadius(0, 0, m.preDS, m.half))
  const eem = 1 + IEL + MEDIA + push
  for (let py = 0; py < S; py++) {
    for (let px = 0; px < S; px++) {
      const x = ((px + 0.5) / S - 0.5) * 2 * scale
      const y = -((py + 0.5) / S - 0.5) * 2 * scale
      const r = Math.hypot(x, y)
      const th = Math.atan2(x, y) // 0 at top
      const sp = speckle[py * S + px]
      let v: number
      const dl = Math.hypot(x, y + o)
      const plaqueOuter = 1 + push
      if (r < 0.15) v = r < 0.11 ? 0 : 0.85 // imaging catheter + ring-down
      else if (dl < rl) v = 0.025 + 0.11 * sp * (0.6 + 0.4 * Math.sin(frame * 0.7 + px * 0.3)) // blood speckle
      else if (r < plaqueOuter) {
        v = 0.38 + 0.32 * sp
        const calcArc = calcified > 0 && Math.abs(th) < 0.45 + 0.35 * calcified && r > plaqueOuter - 0.16
        if (calcArc) v = 0.98
      } else if (r < plaqueOuter + IEL) v = 0.5 + 0.2 * sp
      else if (r < eem) v = 0.08 + 0.1 * sp // hypoechoic media
      else v = Math.max(0, (0.75 + 0.25 * sp) * Math.exp(-(r - eem) * 1.3))
      // acoustic shadow behind calcium
      if (calcified > 0 && Math.abs(th) < 0.45 + 0.35 * calcified && r > plaqueOuter) v *= 0.08
      // stent struts: bright dots with shadows
      if (stent.present) {
        const ang = Math.atan2(x, y + o)
        const k = Math.round((ang / (Math.PI * 2)) * 16)
        const sa = (k / 16) * Math.PI * 2
        const sx = Math.sin(sa) * stent.r
        const sy = Math.cos(sa) * stent.r - o
        const ds = Math.hypot(x - sx, y - sy)
        if (ds < 0.04) v = 1
        else if (Math.abs(ang - sa) < 0.022 && dl > stent.r) v *= 0.4
      }
      const g = Math.min(255, Math.max(0, v * 255))
      const i = (py * S + px) * 4
      d[i] = g * 0.98
      d[i + 1] = g * 0.95
      d[i + 2] = g * 0.88
      d[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  // analysis contours like IVUS software: lumen (yellow) and EEM (cyan)
  const toPx = (u: number) => ((u / scale) * 0.5 + 0.5) * S
  ctx.lineWidth = 1
  ctx.setLineDash([3, 2])
  ctx.strokeStyle = 'rgba(56,189,248,0.95)'
  ctx.beginPath()
  ctx.arc(S / 2, S / 2, (eem / scale) * 0.5 * S, 0, Math.PI * 2)
  ctx.stroke()
  ctx.strokeStyle = 'rgba(250,204,21,0.95)'
  ctx.beginPath()
  ctx.arc(S / 2, toPx(o), (rl / scale) * 0.5 * S, 0, Math.PI * 2)
  ctx.stroke()
  ctx.setLineDash([])
}

// ─── Component ──────────────────────────────────────────────────────────────
interface Props {
  lesion: VirtualCathLesion | null
  phase: SimulationPhase
  progress: number
}

export default function ArteryStentCutaway3D({ lesion, phase, progress }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const hudRef = useRef<HTMLDivElement>(null)
  const calloutRef = useRef<HTMLDivElement>(null)
  const ivusRef = useRef<HTMLCanvasElement>(null)
  const [playback, setPlayback] = useState<Playback>({ mode: 'live' })
  const [labels, setLabels] = useState(true)
  const stateRef = useRef({ lesion, phase, progress, playback, labels })
  stateRef.current = { lesion, phase, progress, playback, labels }
  const playStartRef = useRef(0)

  useEffect(() => {
    if (playback.mode === 'play') playStartRef.current = performance.now() / 1000
  }, [playback])

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    let w = wrap.clientWidth || 700
    let h = wrap.clientHeight || 300

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(w, h)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.0
    wrap.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const pmrem = new THREE.PMREMGenerator(renderer)
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = envTex
    scene.environmentIntensity = 0.6

    const camera = new THREE.PerspectiveCamera(24, w / h, 0.1, 100)
    camera.position.set(1.3, 2.2, 10.4)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(0, -0.12, -0.25)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.enableZoom = false
    controls.enablePan = false
    controls.minAzimuthAngle = -0.75
    controls.maxAzimuthAngle = 0.75
    controls.minPolarAngle = 0.95
    controls.maxPolarAngle = 1.75

    scene.add(new THREE.HemisphereLight(0xfff5f0, 0x202a44, 0.7))
    const key = new THREE.DirectionalLight(0xfff3e8, 2.0)
    key.position.set(3, 6, 8)
    scene.add(key)
    const rim = new THREE.DirectionalLight(0x9cc3ff, 0.9)
    rim.position.set(-6, -2, 3)
    scene.add(rim)
    const inner = new THREE.PointLight(0xffd7c8, 6, 9, 1.6)
    inner.position.set(0, 0.2, 1.6)
    scene.add(inner)

    const uniforms = { uCalc: { value: 0 }, uTime: { value: 0 } }
    const wallGeo = createWallGeometry()
    const wallMat = makeWallMaterial(uniforms)
    const wall = new THREE.Mesh(wallGeo, wallMat)
    scene.add(wall)

    // Guidewire (PTFE-coated shaft + radiopaque coil tip)
    const WIRE_NX = 150
    const wireGeo = createGrid(WIRE_NX, 6)
    const wireColors = new Float32Array((WIRE_NX + 1) * 7 * 3)
    wireGeo.setAttribute('color', new THREE.BufferAttribute(wireColors, 3))
    const wireMat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.75, roughness: 0.28 })
    const wire = new THREE.Mesh(wireGeo, wireMat)
    scene.add(wire)

    // Balloon catheter
    const balloonGeo = createGrid(BAL_NX, BAL_NT)
    const balloonMat = new THREE.MeshPhysicalMaterial({
      color: 0xd6ecff,
      roughness: 0.1,
      metalness: 0,
      transmission: 0.82,
      thickness: 0.25,
      ior: 1.42,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
    })
    const balloon = new THREE.Mesh(balloonGeo, balloonMat)
    scene.add(balloon)
    const shaftMat = new THREE.MeshPhysicalMaterial({ color: 0x2b5d9b, roughness: 0.35, clearcoat: 0.8 })
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 8, 18, 1, true).rotateZ(Math.PI / 2), shaftMat)
    scene.add(shaft)
    const markerMat = new THREE.MeshStandardMaterial({ color: 0xd9dde3, metalness: 1, roughness: 0.18 })
    const markers = [0, 1].map(() => {
      const mk = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.09, 18).rotateZ(Math.PI / 2), markerMat)
      scene.add(mk)
      return mk
    })

    // Stent
    let stentLenBuilt = 0
    let stentGeo = new THREE.BufferGeometry()
    let stentCyl = new Float32Array(0)
    const ensureStent = (len: number) => {
      if (Math.abs(len - stentLenBuilt) < 1e-3) return
      stentLenBuilt = len
      const rings = Math.max(5, Math.round((10 * len) / 2.9))
      const g = buildStentLattice({ rings, crowns: 8, strutRadius: 0.026, radial: 5, samplesPerCrown: 10 }).buildUnit(len)
      stentGeo.dispose()
      stentGeo = g
      stentCyl = (g.attributes.aCyl.array as Float32Array).slice()
      stent.geometry = g
    }
    const stentMat = new THREE.MeshStandardMaterial({ color: 0xe8edf3, metalness: 1, roughness: 0.16, envMapIntensity: 1.6 })
    const stent = new THREE.Mesh(stentGeo, stentMat)
    scene.add(stent)
    ensureStent(2.9)

    // Thrombus
    const thrombusGeo = new THREE.IcosahedronGeometry(0.16, 3)
    {
      const p = thrombusGeo.attributes.position as THREE.BufferAttribute
      for (let i = 0; i < p.count; i++) {
        const v = new THREE.Vector3().fromBufferAttribute(p, i)
        const k = 1 + 0.35 * Math.sin(v.x * 21) * Math.sin(v.y * 17 + v.z * 13)
        v.multiplyScalar(k)
        p.setXYZ(i, v.x, v.y, v.z)
      }
      thrombusGeo.computeVertexNormals()
    }
    const thrombusMat = new THREE.MeshPhysicalMaterial({ color: 0x5c0a14, roughness: 0.75, sheen: 0.6, sheenColor: new THREE.Color(0xb3263a) })
    const THROMBI = 11
    const thrombi = new THREE.InstancedMesh(thrombusGeo, thrombusMat, THROMBI)
    scene.add(thrombi)
    const thrombusSeeds = Array.from({ length: THROMBI }, (_, i) => ({ x: -0.55 + (1.1 * i) / THROMBI + (Math.random() - 0.5) * 0.2, th: 0.25 + Math.random() * 1.1, s: 0.6 + Math.random() * 0.7 }))

    // Blood: Evans–Fung biconcave erythrocytes + platelets
    const RBC = 170
    const rbcMat = new THREE.MeshPhysicalMaterial({ color: 0xc0161c, roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.25, sheen: 0.8, sheenColor: new THREE.Color(0xff6060) })
    const rbcs = new THREE.InstancedMesh(evansFungRBC(0.105), rbcMat, RBC)
    scene.add(rbcs)
    const PLT = 36
    const pltGeo = new THREE.SphereGeometry(0.035, 12, 8).scale(1, 0.45, 1)
    const plts = new THREE.InstancedMesh(pltGeo, new THREE.MeshPhysicalMaterial({ color: 0xf3e3b5, roughness: 0.5 }), PLT)
    scene.add(plts)
    const mkCell = (i: number, n: number) => ({
      x: -XL - 0.3 + ((2 * XL + 0.6) * i) / n + Math.random() * 0.05,
      rho: Math.sqrt(Math.random()),
      ang: Math.random() * Math.PI * 2,
      axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
      spin: 0.6 + Math.random() * 1.8,
      seed: Math.random(),
    })
    const cells = Array.from({ length: RBC }, (_, i) => mkCell(i, RBC))
    const platelets = Array.from({ length: PLT }, (_, i) => mkCell(i, PLT))

    // IVUS canvas
    const ivus = ivusRef.current
    const ivusCtx = ivus?.getContext('2d') ?? null
    const IV = 132
    const ivusImg = ivusCtx ? ivusCtx.createImageData(IV, IV) : null
    const speckle = new Float32Array(IV * IV).map(() => Math.random() ** 1.6)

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

    const dummy = new THREE.Object3D()
    const q = new THREE.Quaternion()
    const clock = new THREE.Clock()
    let raf = 0
    let lastWallKey = ''
    let frame = 0
    let hudT = 0
    const proj = new THREE.Vector3()

    const placeWire = (m: Model) => {
      const pos = wireGeo.attributes.position.array as Float32Array
      const tip = m.wireTip
      wire.visible = tip !== null
      if (tip === null) return
      const x0 = -XL - 3
      let v = 0
      for (let i = 0; i <= WIRE_NX; i++) {
        const x = x0 + ((tip - x0) * i) / WIRE_NX
        const cy = -lumenOffset(x, m.ds, m.half) - (x > tip - 0.45 ? 0.12 * ((x - (tip - 0.45)) / 0.45) ** 2 : 0)
        const isTip = x > tip - 0.65
        const r = isTip ? 0.024 : 0.019
        for (let k = 0; k <= 6; k++) {
          const a = (k / 6) * Math.PI * 2
          pos[v * 3] = x
          pos[v * 3 + 1] = cy + Math.cos(a) * r
          pos[v * 3 + 2] = Math.sin(a) * r
          const coil = isTip ? 0.75 + 0.25 * Math.sin(x * 90) : 1
          wireColors[v * 3] = isTip ? 0.86 * coil : 0.55
          wireColors[v * 3 + 1] = isTip ? 0.78 * coil : 0.62
          wireColors[v * 3 + 2] = isTip ? 0.6 * coil : 0.72
          v++
        }
      }
      wireGeo.attributes.position.needsUpdate = true
      wireGeo.attributes.color.needsUpdate = true
      wireGeo.computeVertexNormals()
      wireGeo.computeBoundingSphere()
    }

    const balloonRadiusAt = (m: Model, x: number) => {
      if (m.assemblyX === null) return 0
      const u = x - m.assemblyX
      if (Math.abs(u) > m.balHalf) return 0
      return Math.min(m.balloonR * balloonShape(u, m.balHalf), lumenRadius(x, m.ds, m.half) + 0.01)
    }

    const placeBalloon = (m: Model) => {
      const show = m.assemblyX !== null
      balloon.visible = show
      shaft.visible = show
      markers.forEach(mk => (mk.visible = show))
      if (!show || m.assemblyX === null) return
      const pos = balloonGeo.attributes.position.array as Float32Array
      const fold = 1 - smoothstep(0.15, 0.55, m.inflate)
      let v = 0
      for (let i = 0; i <= BAL_NX; i++) {
        const u = -m.balHalf + (2 * m.balHalf * i) / BAL_NX
        const x = m.assemblyX + u
        const cy = -lumenOffset(x, m.ds, m.half)
        const base = Math.max(0.06, Math.min(m.balloonR * balloonShape(u, m.balHalf), lumenRadius(x, m.ds, m.half) + 0.01))
        for (let j = 0; j <= BAL_NT; j++) {
          const a = (j / BAL_NT) * Math.PI * 2
          const wings = 1 - 0.22 * fold * (0.5 + 0.5 * Math.cos(3 * a)) * smoothstep(0.08, 0.12, base)
          const r = Math.max(0.06, base * wings)
          pos[v * 3] = x
          pos[v * 3 + 1] = cy + Math.cos(a) * r
          pos[v * 3 + 2] = Math.sin(a) * r
          v++
        }
      }
      balloonGeo.attributes.position.needsUpdate = true
      balloonGeo.computeVertexNormals()
      balloonGeo.computeBoundingSphere()
      shaft.position.set(m.assemblyX - m.balHalf - 4, 0, 0)
      const mk = m.balHalf - 0.3
      markers[0].position.set(m.assemblyX - mk, -lumenOffset(m.assemblyX - mk, m.ds, m.half), 0)
      markers[1].position.set(m.assemblyX + mk, -lumenOffset(m.assemblyX + mk, m.ds, m.half), 0)
    }

    const stentRadiusAt = (m: Model, xu: number, x: number) => {
      const lum = lumenRadius(x, m.ds, m.half)
      const onBalloon = Math.max(CRIMP, m.balloonMaxR * balloonShape(xu * ((m.balHalf - 0.3) / (m.stentLen / 2)), m.balHalf) + 0.012)
      return Math.max(CRIMP, Math.min(onBalloon, lum + 0.022))
    }

    const placeStent = (m: Model) => {
      stent.visible = m.stentVisible
      if (!m.stentVisible) return
      ensureStent(m.stentLen)
      const pos = stentGeo.attributes.position.array as Float32Array
      const n = stentCyl.length / 3
      for (let i = 0; i < n; i++) {
        const xu = stentCyl[i * 3]
        const th = stentCyl[i * 3 + 1]
        const dr = stentCyl[i * 3 + 2]
        const x = m.stentX + xu
        const R = stentRadiusAt(m, xu, x)
        const cy = -lumenOffset(x, m.ds, m.half)
        pos[i * 3] = x
        pos[i * 3 + 1] = cy + (R + dr) * Math.cos(th)
        pos[i * 3 + 2] = (R + dr) * Math.sin(th)
      }
      stentGeo.attributes.position.needsUpdate = true
      stentGeo.computeVertexNormals()
      stentGeo.computeBoundingSphere()
    }

    const placeThrombus = (m: Model, lesionNow: VirtualCathLesion | null) => {
      const amount = lesionNow?.thrombus ? 1 - smoothstep(0.1, 0.8, m.kOpen) : 0
      thrombi.visible = amount > 0.01
      if (!thrombi.visible) return
      thrombusSeeds.forEach((s, i) => {
        const rin = innerRadius(s.x, s.th, m.ds, m.half)
        dummy.position.set(s.x, rin * Math.cos(s.th) * 0.97, -rin * Math.sin(s.th) * 0.97)
        dummy.rotation.set(s.th * 3, s.x * 5, s.s * 4)
        dummy.scale.setScalar(s.s * amount * Math.min(1, rin * 2.2))
        dummy.updateMatrix()
        thrombi.setMatrixAt(i, dummy.matrix)
      })
      thrombi.instanceMatrix.needsUpdate = true
    }

    const flowSpeed = (timi: number) => [0, 0.16, 0.55, 1.35][timi] ?? 1.35
    const distalFill = (timi: number) => [0, 0.22, 0.6, 1][timi] ?? 1

    const placeCells = (m: Model, dt: number, t: number, mesh: THREE.InstancedMesh, list: ReturnType<typeof mkCell>[], size: number) => {
      const V0 = flowSpeed(m.timi)
      const fill = distalFill(m.timi)
      list.forEach((c, i) => {
        const lum = lumenRadius(c.x, m.ds, m.half)
        const jet = Math.min(3.4, 1 / Math.max(0.3, lum * lum))
        const v = V0 * (1 - 0.55 * c.rho * c.rho) * jet
        c.x += v * dt
        if (V0 < 0.05) c.x += Math.sin(t * 2 + c.seed * 20) * 0.002
        if (c.x > XL + 0.4) {
          c.x = -XL - 0.4
          c.rho = Math.sqrt(Math.random())
          c.ang = Math.random() * Math.PI * 2
        }
        const outer = lum - size * 1.1
        const innerR = balloonRadiusAt(m, c.x) + size * 0.9
        const room = outer - innerR
        const beyond = c.x > 0.9
        const hide = room < 0.02 || Math.abs(c.x) > XL - 0.15 || (beyond && c.seed > fill) || (m.timi === 0 && c.x > -0.6)
        // post-stenotic disturbed flow
        const turb = c.x > 0.5 && c.x < 2.2 ? (1 - lumenRadius(0, m.ds, m.half)) * 0.15 * Math.sin(t * 6 + c.seed * 30) : 0
        const rr = innerR + Math.max(0, room) * c.rho
        const a = c.ang + turb
        dummy.position.set(c.x, -lumenOffset(c.x, m.ds, m.half) + rr * Math.cos(a), rr * Math.sin(a))
        q.setFromAxisAngle(c.axis, t * c.spin + c.seed * 10)
        dummy.quaternion.copy(q)
        dummy.scale.setScalar(hide ? 0.0001 : 1)
        dummy.updateMatrix()
        mesh.setMatrixAt(i, dummy.matrix)
      })
      mesh.instanceMatrix.needsUpdate = true
    }

    const CALLOUTS = [
      { id: 'cap', label: 'Fibrous cap', at: (m: Model) => { const r = innerRadius(-0.15, 0, m.ds, m.half); return new THREE.Vector3(-0.15, r + 0.03, 0) }, dx: -70, dy: -40, when: (m: Model) => m.ds > 25 },
      { id: 'lipid', label: 'Lipid-rich core', at: (m: Model) => { const r = innerRadius(0.35, 0, m.ds, m.half); const po = 1 + 0.5 * m.kOpen * Math.max(0, 1 - innerRadius(0.35, 0, m.preDS, m.half)); return new THREE.Vector3(0.35, (r + po) / 2 + 0.05, 0) }, dx: 40, dy: -46, when: (m: Model) => m.ds > 25 || m.kOpen > 0.5 },
      { id: 'media', label: 'Media (smooth muscle)', at: () => new THREE.Vector3(-3.3, -(1 + IEL + MEDIA * 0.5), 0), dx: -24, dy: 40, when: () => true },
      { id: 'adv', label: 'Adventitia', at: () => new THREE.Vector3(3.2, 1 + IEL + MEDIA + ADV * 0.55, 0), dx: 26, dy: -30, when: () => true },
      { id: 'iel', label: 'Internal elastic lamina', at: () => new THREE.Vector3(-1.9, -(1 + IEL), 0), dx: 18, dy: 40, when: () => true },
      { id: 'stent', label: 'Stent struts', at: (m: Model) => new THREE.Vector3(m.stentX - 0.9, -lumenOffset(m.stentX - 0.9, m.ds, m.half) - stentRadiusAt(m, -0.9, m.stentX - 0.9) * 0.7, stentRadiusAt(m, -0.9, m.stentX - 0.9) * 0.7), dx: -40, dy: 44, when: (m: Model) => m.stentVisible && m.stentX > -4 },
      { id: 'balloon', label: 'Balloon', at: (m: Model) => new THREE.Vector3((m.assemblyX ?? 0) + 1.05, -lumenOffset((m.assemblyX ?? 0) + 1.05, m.ds, m.half), Math.max(0.12, m.balloonR * 0.7)), dx: 50, dy: 42, when: (m: Model) => m.assemblyX !== null && (m.assemblyX ?? -9) > -2.5 },
      { id: 'wire', label: 'Guidewire', at: (m: Model) => new THREE.Vector3(-2.9, -lumenOffset(-2.9, m.ds, m.half), 0), dx: -20, dy: 44, when: (m: Model) => m.wireTip !== null && m.assemblyX === null },
      { id: 'rbc', label: 'Red cells (biconcave)', at: () => new THREE.Vector3(2.3, 0.35, 0.5), dx: -30, dy: -62, when: (m: Model) => m.timi > 0 && m.assemblyX === null && m.wireTip === null },
    ]
    const calloutEls = CALLOUTS.map(c => {
      const el = document.createElement('div')
      el.className = 'cutaway-callout'
      el.innerHTML = `<i></i><span>${c.label}</span>`
      calloutRef.current?.appendChild(el)
      return el
    })

    const animate = () => {
      raf = requestAnimationFrame(animate)
      const dt = Math.min(0.05, clock.getDelta())
      const t = clock.elapsedTime
      frame++
      const s = stateRef.current
      let ph: SimulationPhase = s.phase
      let p = s.progress
      if (s.playback.mode === 'play') {
        const st = loopState(performance.now() / 1000 - playStartRef.current)
        ph = st.phase
        p = st.p
      } else if (s.playback.mode === 'hold') {
        ph = s.playback.phase
        p = s.playback.p
      }
      const m = procedureModel(s.lesion, ph, p)
      uniforms.uTime.value = t
      const calcLevel = s.lesion?.calcification === 'Severe' ? 1 : s.lesion?.calcification === 'Moderate' ? 0.55 : 0
      uniforms.uCalc.value = calcLevel

      const wallKey = `${m.ds.toFixed(2)}|${m.kOpen.toFixed(3)}|${m.preDS}|${m.half.toFixed(3)}`
      if (wallKey !== lastWallKey) {
        lastWallKey = wallKey
        updateWallGeometry(wallGeo, m)
      }
      placeWire(m)
      placeBalloon(m)
      placeStent(m)
      placeThrombus(m, s.lesion)
      placeCells(m, dt, t, rbcs, cells, 0.105)
      placeCells(m, dt, t, plts, platelets, 0.04)

      controls.update()
      renderer.render(scene, camera)

      // callouts
      CALLOUTS.forEach((c, i) => {
        const el = calloutEls[i]
        const on = s.labels && c.when(m)
        el.style.opacity = on ? '1' : '0'
        if (!on) return
        proj.copy(c.at(m)).project(camera)
        const x = ((proj.x + 1) / 2) * w
        const y = ((1 - proj.y) / 2) * h
        el.style.transform = `translate(${x}px, ${y}px)`
        const line = el.firstElementChild as HTMLElement
        const len = Math.hypot(c.dx, c.dy)
        line.style.width = `${len}px`
        line.style.transform = `rotate(${Math.atan2(c.dy, c.dx)}rad)`
        const lab = el.lastElementChild as HTMLElement
        lab.style.transform = `translate(${c.dx + (c.dx < 0 ? -4 : 4)}px, ${c.dy}px) translate(${c.dx < 0 ? '-100%' : '0'}, -50%)`
      })

      hudT += dt
      if (hudT > 0.1) {
        hudT = 0
        const hud = hudRef.current
        if (hud) {
          const set = (k: string, v: string) => {
            const el = hud.querySelector(`[data-k="${k}"]`)
            if (el && el.textContent !== v) el.textContent = v
          }
          set('stage', m.stage)
          set('ds', `${Math.round(m.ds)}%`)
          set('timi', m.timi === 0 && m.inflate > 0.45 ? '0 · occlusive inflation' : `${m.timi}`)
          set('atm', m.inflate > 0.04 ? (m.atmKnown ? `${m.atm.toFixed(0)} atm` : 'inflating · atm not recorded') : '—')
          set('note', m.postSchematic && m.kOpen > 0.5 ? 'Post-PCI result not recorded — opening shown schematically' : '')
        }
        if (ivusCtx && ivusImg) {
          const R = m.stentVisible && Math.abs(m.stentX) < 0.2 ? stentRadiusAt(m, 0, m.stentX) : 0
          drawIvus(ivusCtx, ivusImg, speckle, m, calcLevel, { present: R > CRIMP + 0.05, r: R }, frame)
        }
      }
    }
    animate()

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      controls.dispose()
      calloutEls.forEach(el => el.remove())
      scene.traverse(o => {
        const mm = o as THREE.Mesh
        if (mm.geometry) mm.geometry.dispose()
      })
      ;[wallMat, wireMat, balloonMat, shaftMat, markerMat, stentMat, thrombusMat, rbcMat].forEach(mm => mm.dispose())
      envTex.dispose()
      pmrem.dispose()
      renderer.dispose()
      if (wrap.contains(renderer.domElement)) wrap.removeChild(renderer.domElement)
    }
  }, [])

  const activeStep = playback.mode === 'hold' ? STEPS.find(s => s.phase === playback.phase && s.p === playback.p)?.id : null
  const recordedPre = lesion?.preStenosisRecorded !== false

  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl bg-[radial-gradient(ellipse_at_50%_40%,#1b2540_0%,#0b1020_55%,#060912_100%)]">
      <div
        ref={wrapRef}
        className="absolute inset-0 cursor-grab active:cursor-grabbing"
        style={{ maskImage: 'linear-gradient(to right, transparent 0%, black 9%, black 91%, transparent 100%)', WebkitMaskImage: 'linear-gradient(to right, transparent 0%, black 9%, black 91%, transparent 100%)' }}
      />
      <div ref={calloutRef} className="pointer-events-none absolute inset-0" />

      {/* HUD */}
      <div ref={hudRef} className="pointer-events-none absolute left-3 top-3 space-y-1">
        <p data-k="stage" className="text-[11px] font-semibold text-white drop-shadow" />
        <div className="flex gap-1.5 text-[10px]">
          <span className="rounded bg-black/55 px-1.5 py-0.5 text-slate-300 ring-1 ring-white/10">
            %DS <b data-k="ds" className="font-mono text-amber-300" />
            {!recordedPre && <span className="text-slate-500"> (est.)</span>}
          </span>
          <span className="rounded bg-black/55 px-1.5 py-0.5 text-slate-300 ring-1 ring-white/10">
            TIMI <b data-k="timi" className="font-mono text-sky-300" />
          </span>
          <span className="rounded bg-black/55 px-1.5 py-0.5 text-slate-300 ring-1 ring-white/10">
            Balloon <b data-k="atm" className="font-mono text-cyan-200" />
          </span>
        </div>
        <p data-k="note" className="text-[10px] text-amber-300/90" />
      </div>

      {/* IVUS inset */}
      <div className="absolute bottom-3 right-3 rounded-lg border border-white/10 bg-black/80 p-1.5 shadow-xl">
        <div className="mb-1 flex items-center justify-between gap-3 px-0.5 text-[9px] uppercase tracking-wider text-slate-400">
          <span>IVUS-style · MLA site</span>
          <span className="text-slate-600">schematic</span>
        </div>
        <canvas ref={ivusRef} width={132} height={132} className="block h-[118px] w-[118px] rounded-full" />
        <div className="mt-1 flex justify-center gap-2 text-[9px]">
          <span className="text-yellow-300">— lumen</span>
          <span className="text-sky-300">— EEM</span>
        </div>
      </div>

      {/* Transport */}
      <div className="absolute bottom-3 left-3 flex items-center gap-1 rounded-lg border border-white/10 bg-black/60 p-1 text-[10px] backdrop-blur">
        <button
          onClick={() => setPlayback({ mode: 'live' })}
          className={`rounded px-2 py-0.5 font-semibold ${playback.mode === 'live' ? 'bg-white/15 text-white' : 'text-slate-400 hover:text-white'}`}
          title="Follow the procedure timeline above"
        >
          Live
        </button>
        <button
          onClick={() => setPlayback(pb => (pb.mode === 'play' ? { mode: 'live' } : { mode: 'play' }))}
          className={`rounded px-2 py-0.5 font-semibold ${playback.mode === 'play' ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'}`}
        >
          {playback.mode === 'play' ? '❚❚ Pause' : '▶ Animate PCI'}
        </button>
        <span className="mx-0.5 h-4 w-px bg-white/10" />
        {STEPS.map(st => (
          <button
            key={st.id}
            onClick={() => setPlayback({ mode: 'hold', phase: st.phase, p: st.p })}
            className={`rounded px-1.5 py-0.5 font-medium ${activeStep === st.id ? 'bg-blue-500/30 text-blue-100 ring-1 ring-blue-400/50' : 'text-slate-400 hover:text-white'}`}
          >
            {st.label}
          </button>
        ))}
        <span className="mx-0.5 h-4 w-px bg-white/10" />
        <button onClick={() => setLabels(v => !v)} className={`rounded px-1.5 py-0.5 ${labels ? 'text-slate-200' : 'text-slate-500'}`}>
          Labels
        </button>
      </div>

      <style>{`
        .cutaway-callout { position:absolute; left:0; top:0; transition: opacity .3s; }
        .cutaway-callout i { position:absolute; left:0; top:0; height:1px; background: linear-gradient(90deg, rgba(255,255,255,0.85), rgba(255,255,255,0.35)); transform-origin: 0 0; }
        .cutaway-callout::before { content:''; position:absolute; left:-3px; top:-3px; width:6px; height:6px; border-radius:50%; background:#fff; box-shadow:0 0 0 2px rgba(15,23,42,0.6); }
        .cutaway-callout span { position:absolute; left:0; top:0; white-space:nowrap; font-size:10px; font-weight:600; letter-spacing:.01em; color:#f1f5f9;
          padding:1px 6px; border-radius:4px; background:rgba(2,6,23,0.72); border:1px solid rgba(255,255,255,0.14); }
      `}</style>
    </div>
  )
}

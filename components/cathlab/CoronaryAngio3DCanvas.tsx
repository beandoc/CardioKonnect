'use client'

import React, { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type { AngioProjection, SimulationPhase, VirtualCathLesion, VisualStyle } from '@/lib/cathlabSimulator'

interface CoronaryAngio3DCanvasProps {
  lesions: VirtualCathLesion[]
  phase: SimulationPhase
  /** 0..1 interpolation during balloon/stent expansion */
  interventionProgress: number
  visualStyle: VisualStyle
  projection: AngioProjection
  showHeartSilhouette: boolean
  selectedLesionId: string | null
  onSelectLesion?: (lesionId: string | null) => void
  className?: string
}

interface SegmentSpec {
  segmentNumber: number
  vessel: 'LM' | 'LAD' | 'LCx' | 'RCA'
  points: [number, number, number][]
  baseRadius: number
  endRadius: number
  upstreamSegments: number[]
}

interface SubBranchSpec {
  parentSegment: number
  points: [number, number, number][]
  baseRadius: number
  endRadius: number
}

// ─── Slender, Organic 3D Coronary Tree (ACC/AHA 16-Segment Model) ──────────────
const CORONARY_TREE_SPECS: SegmentSpec[] = [
  // Left Main (5)
  {
    segmentNumber: 5,
    vessel: 'LM',
    points: [
      [-0.12, 2.02, 0.28],
      [0.36, 1.94, 0.58],
      [0.82, 1.82, 0.86],
    ],
    baseRadius: 0.088,
    endRadius: 0.08,
    upstreamSegments: [],
  },
  // LAD Proximal (6)
  {
    segmentNumber: 6,
    vessel: 'LAD',
    points: [
      [0.82, 1.82, 0.86],
      [0.98, 1.4, 1.26],
      [0.92, 0.86, 1.54],
    ],
    baseRadius: 0.074,
    endRadius: 0.064,
    upstreamSegments: [5],
  },
  // LAD Mid (7)
  {
    segmentNumber: 7,
    vessel: 'LAD',
    points: [
      [0.92, 0.86, 1.54],
      [0.76, 0.22, 1.64],
      [0.5, -0.52, 1.48],
    ],
    baseRadius: 0.064,
    endRadius: 0.05,
    upstreamSegments: [5, 6],
  },
  // LAD Apical / Distal (8)
  {
    segmentNumber: 8,
    vessel: 'LAD',
    points: [
      [0.5, -0.52, 1.48],
      [0.24, -1.24, 1.2],
      [-0.08, -1.82, 0.78],
      [-0.28, -2.14, 0.36],
    ],
    baseRadius: 0.05,
    endRadius: 0.022,
    upstreamSegments: [5, 6, 7],
  },
  // First Diagonal D1 (9)
  {
    segmentNumber: 9,
    vessel: 'LAD',
    points: [
      [0.93, 1.04, 1.46],
      [1.42, 0.64, 1.3],
      [1.78, 0.06, 0.94],
      [1.88, -0.58, 0.48],
    ],
    baseRadius: 0.044,
    endRadius: 0.018,
    upstreamSegments: [5, 6],
  },
  // Second Diagonal D2 (10)
  {
    segmentNumber: 10,
    vessel: 'LAD',
    points: [
      [0.72, 0.08, 1.62],
      [1.22, -0.34, 1.38],
      [1.52, -0.92, 0.98],
    ],
    baseRadius: 0.038,
    endRadius: 0.016,
    upstreamSegments: [5, 6, 7],
  },
  // LCx Proximal (11)
  {
    segmentNumber: 11,
    vessel: 'LCx',
    points: [
      [0.82, 1.82, 0.86],
      [1.42, 1.58, 0.42],
      [1.8, 1.12, -0.25],
    ],
    baseRadius: 0.07,
    endRadius: 0.058,
    upstreamSegments: [5],
  },
  // OM1 (12)
  {
    segmentNumber: 12,
    vessel: 'LCx',
    points: [
      [1.64, 1.34, 0.08],
      [1.98, 0.74, -0.14],
      [1.98, 0.02, -0.24],
      [1.72, -0.78, -0.26],
    ],
    baseRadius: 0.046,
    endRadius: 0.018,
    upstreamSegments: [5, 11],
  },
  // LCx Mid / Distal (13)
  {
    segmentNumber: 13,
    vessel: 'LCx',
    points: [
      [1.8, 1.12, -0.25],
      [1.72, 0.6, -0.96],
      [1.28, 0.04, -1.45],
    ],
    baseRadius: 0.058,
    endRadius: 0.04,
    upstreamSegments: [5, 11],
  },
  // OM2 (14)
  {
    segmentNumber: 14,
    vessel: 'LCx',
    points: [
      [1.72, 0.6, -0.96],
      [1.68, -0.14, -1.22],
      [1.34, -0.9, -1.16],
    ],
    baseRadius: 0.04,
    endRadius: 0.016,
    upstreamSegments: [5, 11, 13],
  },
  // LCx PDA (15)
  {
    segmentNumber: 15,
    vessel: 'LCx',
    points: [
      [1.28, 0.04, -1.45],
      [0.74, -0.58, -1.52],
      [0.22, -1.2, -1.32],
    ],
    baseRadius: 0.036,
    endRadius: 0.015,
    upstreamSegments: [5, 11, 13],
  },
  // RCA Proximal (1)
  {
    segmentNumber: 1,
    vessel: 'RCA',
    points: [
      [-0.38, 1.98, 0.44],
      [-1.1, 1.74, 0.64],
      [-1.58, 1.22, 0.46],
    ],
    baseRadius: 0.076,
    endRadius: 0.066,
    upstreamSegments: [],
  },
  // RCA Mid (2)
  {
    segmentNumber: 2,
    vessel: 'RCA',
    points: [
      [-1.58, 1.22, 0.46],
      [-1.8, 0.54, 0.06],
      [-1.74, -0.28, -0.45],
    ],
    baseRadius: 0.066,
    endRadius: 0.056,
    upstreamSegments: [1],
  },
  // RCA Distal (3)
  {
    segmentNumber: 3,
    vessel: 'RCA',
    points: [
      [-1.74, -0.28, -0.45],
      [-1.38, -0.82, -1.04],
      [-0.76, -0.96, -1.4],
    ],
    baseRadius: 0.056,
    endRadius: 0.046,
    upstreamSegments: [1, 2],
  },
  // RCA PDA (4)
  {
    segmentNumber: 4,
    vessel: 'RCA',
    points: [
      [-0.76, -0.96, -1.4],
      [-0.36, -1.34, -1.26],
      [-0.16, -1.76, -0.86],
      [-0.16, -2.04, -0.26],
    ],
    baseRadius: 0.046,
    endRadius: 0.018,
    upstreamSegments: [1, 2, 3],
  },
  // PLB (16)
  {
    segmentNumber: 16,
    vessel: 'RCA',
    points: [
      [-0.76, -0.96, -1.4],
      [-0.1, -0.84, -1.54],
      [0.44, -1.14, -1.42],
    ],
    baseRadius: 0.038,
    endRadius: 0.015,
    upstreamSegments: [1, 2, 3],
  },
]

// ─── Fine Secondary Arborization (Septal Perforators, Conus, Acute Marginal, Twigs) ──
const SUB_BRANCH_SPECS: SubBranchSpec[] = [
  // Septal Perforators from LAD
  {
    parentSegment: 6,
    points: [
      [0.96, 1.25, 1.36],
      [0.62, 1.05, 1.08],
      [0.32, 0.85, 0.82],
    ],
    baseRadius: 0.022,
    endRadius: 0.008,
  },
  {
    parentSegment: 7,
    points: [
      [0.84, 0.55, 1.6],
      [0.48, 0.36, 1.28],
      [0.2, 0.18, 0.96],
    ],
    baseRadius: 0.02,
    endRadius: 0.008,
  },
  {
    parentSegment: 7,
    points: [
      [0.64, -0.15, 1.56],
      [0.32, -0.32, 1.22],
      [0.05, -0.48, 0.9],
    ],
    baseRadius: 0.018,
    endRadius: 0.007,
  },
  // D1 secondary twig
  {
    parentSegment: 9,
    points: [
      [1.58, 0.36, 1.14],
      [1.85, 0.22, 0.72],
      [1.94, -0.08, 0.35],
    ],
    baseRadius: 0.02,
    endRadius: 0.007,
  },
  // OM1 secondary twig
  {
    parentSegment: 12,
    points: [
      [1.96, 0.42, -0.18],
      [2.04, 0.05, -0.52],
      [1.92, -0.42, -0.68],
    ],
    baseRadius: 0.02,
    endRadius: 0.007,
  },
  // RCA Conus & Acute Marginal branches
  {
    parentSegment: 1,
    points: [
      [-1.18, 1.68, 0.62],
      [-0.82, 1.48, 0.96],
      [-0.46, 1.24, 1.16],
    ],
    baseRadius: 0.024,
    endRadius: 0.008,
  },
  {
    parentSegment: 2,
    points: [
      [-1.76, 0.68, 0.16],
      [-1.52, 0.18, 0.56],
      [-1.18, -0.32, 0.86],
    ],
    baseRadius: 0.026,
    endRadius: 0.009,
  },
  {
    parentSegment: 2,
    points: [
      [-1.78, 0.08, -0.22],
      [-1.42, -0.45, 0.12],
      [-1.02, -0.88, 0.38],
    ],
    baseRadius: 0.022,
    endRadius: 0.008,
  },
  // PDA septal twigs
  {
    parentSegment: 4,
    points: [
      [-0.28, -1.52, -1.08],
      [-0.12, -1.32, -0.78],
      [0.02, -1.1, -0.48],
    ],
    baseRadius: 0.016,
    endRadius: 0.006,
  },
]

const PROJECTION_CAMERAS: Record<AngioProjection, { pos: [number, number, number]; target: [number, number, number] }> =
  {
    overview: { pos: [1.6, 1.2, 6.0], target: [0.1, -0.1, 0.1] },
    ap_cranial: { pos: [0.4, 2.7, 5.2], target: [0.3, 0.1, 0.3] },
    lao_cranial: { pos: [4.1, 2.4, 3.7], target: [0.4, 0.3, 0.2] },
    rao_caudal: { pos: [-3.7, -1.5, 4.3], target: [0.5, 0.2, 0.0] },
    lao_rca: { pos: [-4.4, 0.8, 3.7], target: [-0.6, 0.1, -0.1] },
  }

// ─── Organic Physiological Tortuosity Generator ──────────────────────────────
// Subdivides a sparse anatomical polyline and adds smooth multi-frequency
// epicardial curvature so vessels never look like straight geometric wires.
function buildOrganicCoronaryCurve(
  rawPoints: [number, number, number][],
  seed: number,
  tortuosityAmp = 0.055
): THREE.CatmullRomCurve3 {
  const baseCurve = new THREE.CatmullRomCurve3(rawPoints.map(p => new THREE.Vector3(...p)))
  const samples = 14
  const organicPts: THREE.Vector3[] = []
  for (let i = 0; i <= samples; i++) {
    const t = i / samples
    const p = baseCurve.getPointAt(t)
    // Taper tortuosity to 0 at endpoints so junctions meet seamlessly
    const env = Math.sin(t * Math.PI)
    const dx =
      Math.sin(t * Math.PI * 3.0 + seed * 1.7) * tortuosityAmp * env +
      Math.cos(t * Math.PI * 5.0 + seed * 3.1) * (tortuosityAmp * 0.4) * env
    const dy = Math.cos(t * Math.PI * 2.5 + seed * 2.3) * (tortuosityAmp * 0.65) * env
    const dz = Math.sin(t * Math.PI * 3.5 + seed * 0.9) * (tortuosityAmp * 0.75) * env
    organicPts.push(new THREE.Vector3(p.x + dx, p.y + dy, p.z + dz))
  }
  return new THREE.CatmullRomCurve3(organicPts, false, 'catmullrom', 0.5)
}

// ─── Beer-Lambert DSA / Fluoroscopy X-Ray Attenuation GLSL Shader ───────────────
const DSA_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPos;
  varying float vAlong;
  void main() {
    vAlong = uv.x;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`

const DSA_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacification;
  uniform float uBolusHead;
  uniform float uIsBlocked;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  varying float vAlong;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewPos);
    float ndotv = abs(dot(N, V));

    // Soft Gaussian-like X-ray chord attenuation: zero hard mesh edges
    float edgeFeather = smoothstep(0.06, 0.78, ndotv);
    float thickness = pow(clamp(ndotv, 0.0, 1.0), 2.3) * edgeFeather;

    // Contrast bolus wave wash-in
    float wave = smoothstep(uBolusHead + 0.16, uBolusHead - 0.22, vAlong);
    float contrastDensity = mix(0.12, 1.0, wave) * uOpacification;

    // Unopacified / blocked distal segment stays faint radiographic ghost
    if (uIsBlocked > 0.5 && vAlong > 0.42) {
      contrastDensity *= 0.14;
    }

    float darkness = thickness * contrastDensity;
    vec3 inkColor = vec3(0.08, 0.10, 0.14);
    float alpha = clamp(darkness * 0.88, 0.0, 0.88);

    gl_FragColor = vec4(inkColor, alpha);
  }
`

function buildVariableTubeGeometry(
  curve: THREE.CatmullRomCurve3,
  tubularSegments: number,
  radialSegments: number,
  radiusAt: (t: number) => number
): THREE.BufferGeometry {
  const frames = curve.computeFrenetFrames(tubularSegments, false)
  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const P = new THREE.Vector3()
  const N = new THREE.Vector3()
  const vertex = new THREE.Vector3()

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments
    curve.getPointAt(t, P)
    const normal = frames.normals[i]
    const binormal = frames.binormals[i]
    const r = Math.max(0.003, radiusAt(t))

    for (let j = 0; j <= radialSegments; j++) {
      const v = (j / radialSegments) * Math.PI * 2
      const sin = Math.sin(v)
      const cos = -Math.cos(v)

      N.x = cos * normal.x + sin * binormal.x
      N.y = cos * normal.y + sin * binormal.y
      N.z = cos * normal.z + sin * binormal.z
      N.normalize()

      vertex.x = P.x + r * N.x
      vertex.y = P.y + r * N.y
      vertex.z = P.z + r * N.z

      positions.push(vertex.x, vertex.y, vertex.z)
      normals.push(N.x, N.y, N.z)
      uvs.push(t, j / radialSegments)
    }
  }

  for (let j = 1; j <= tubularSegments; j++) {
    for (let i = 1; i <= radialSegments; i++) {
      const a = (radialSegments + 1) * (j - 1) + (i - 1)
      const b = (radialSegments + 1) * j + (i - 1)
      const c = (radialSegments + 1) * j + i
      const d = (radialSegments + 1) * (j - 1) + i
      indices.push(a, b, d)
      indices.push(b, c, d)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setIndex(indices)
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  return geo
}

function buildStentMesh(curve: THREE.CatmullRomCurve3, radius: number, isFluoro: boolean): THREE.Group {
  const stentGroup = new THREE.Group()
  const tStart = 0.27
  const tEnd = 0.73

  const mat = isFluoro
    ? new THREE.MeshBasicMaterial({
        color: 0x090d14,
        transparent: true,
        opacity: 0.62,
      })
    : new THREE.MeshStandardMaterial({
        color: 0xdbeafe,
        metalness: 0.9,
        roughness: 0.18,
        transparent: true,
        opacity: 0.92,
      })

  const strutRadius = isFluoro ? 0.0038 : 0.0055

  // Fine counter-wound helical stent struts
  for (const dir of [1, -1]) {
    for (let h = 0; h < 4; h++) {
      const pts: THREE.Vector3[] = []
      const steps = 32
      const phaseOffset = (h / 4) * Math.PI * 2
      for (let i = 0; i <= steps; i++) {
        const u = i / steps
        const t = tStart + u * (tEnd - tStart)
        const center = curve.getPointAt(t)
        const tangent = curve.getTangentAt(t).normalize()
        const up = Math.abs(tangent.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)
        const n = new THREE.Vector3().crossVectors(tangent, up).normalize()
        const b = new THREE.Vector3().crossVectors(tangent, n).normalize()
        const angle = phaseOffset + dir * u * Math.PI * 4.5
        pts.push(
          center
            .clone()
            .addScaledVector(n, Math.cos(angle) * radius)
            .addScaledVector(b, Math.sin(angle) * radius)
        )
      }
      const strutCurve = new THREE.CatmullRomCurve3(pts)
      const strutGeo = new THREE.TubeGeometry(strutCurve, 26, strutRadius, 5, false)
      stentGroup.add(new THREE.Mesh(strutGeo, mat))
    }
  }

  // Radiopaque proximal & distal marker dots (authentic StentBoost / fluoroscopy markers)
  const markerMat = new THREE.MeshBasicMaterial({ color: isFluoro ? 0x020617 : 0xf8fafc })
  const markerGeo = new THREE.SphereGeometry(isFluoro ? 0.014 : 0.012, 8, 8)
  for (const t of [tStart, tEnd]) {
    const center = curve.getPointAt(t)
    const dot = new THREE.Mesh(markerGeo, markerMat)
    dot.position.copy(center)
    stentGroup.add(dot)
  }

  return stentGroup
}

export default function CoronaryAngio3DCanvas({
  lesions,
  phase,
  interventionProgress,
  visualStyle,
  projection,
  showHeartSilhouette,
  selectedLesionId,
  onSelectLesion,
  className = '',
}: CoronaryAngio3DCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [hoveredInfo, setHoveredInfo] = useState<string | null>(null)

  const stateRef = useRef({
    lesions,
    phase,
    interventionProgress,
    visualStyle,
    showHeartSilhouette,
    selectedLesionId,
  })
  stateRef.current = {
    lesions,
    phase,
    interventionProgress,
    visualStyle,
    showHeartSilhouette,
    selectedLesionId,
  }

  const cameraTargetRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3; animating: boolean }>({
    pos: new THREE.Vector3(...PROJECTION_CAMERAS[projection].pos),
    target: new THREE.Vector3(...PROJECTION_CAMERAS[projection].target),
    animating: false,
  })

  useEffect(() => {
    const preset = PROJECTION_CAMERAS[projection]
    cameraTargetRef.current = {
      pos: new THREE.Vector3(...preset.pos),
      target: new THREE.Vector3(...preset.target),
      animating: true,
    }
  }, [projection])

  const sceneObjectsRef = useRef<{
    scene: THREE.Scene
    arteryGroup: THREE.Group
    heartMesh: THREE.Group
    curvesMap: Map<number, THREE.CatmullRomCurve3>
    dsaUniformsList: {
      uOpacification: { value: number }
      uBolusHead: { value: number }
      uIsBlocked: { value: number }
      depthIndex: number
      timi: number
    }[]
    lesionMeshes: THREE.Mesh[]
    rebuildDynamicAnatomy: () => void
  } | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const width = container.clientWidth || 800
    const height = container.clientHeight || 540

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x060b16)

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100)
    camera.position.set(...PROJECTION_CAMERAS.overview.pos)

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    renderer.setSize(width, height)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.1
    container.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.06
    controls.minDistance = 2.6
    controls.maxDistance = 12
    controls.target.set(...PROJECTION_CAMERAS.overview.target)

    // Lighting
    scene.add(new THREE.AmbientLight(0xffffff, 0.8))
    const keyLight = new THREE.DirectionalLight(0xfff5f5, 1.7)
    keyLight.position.set(4, 6, 6)
    scene.add(keyLight)
    const rimLight = new THREE.DirectionalLight(0x60a5fa, 1.0)
    rimLight.position.set(-5, 2, -4)
    scene.add(rimLight)

    // Subtle 3D Heart Silhouette + Aortic Root
    const heartGroup = new THREE.Group()
    const heartGeo = new THREE.SphereGeometry(1.72, 36, 28)
    heartGeo.scale(0.95, 1.24, 0.82)
    const heartMat = new THREE.MeshPhysicalMaterial({
      color: 0x3b0d18,
      emissive: 0x1a0409,
      roughness: 0.55,
      metalness: 0.05,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    })
    const heartBody = new THREE.Mesh(heartGeo, heartMat)
    heartBody.position.set(0.05, -0.15, -0.05)
    heartBody.rotation.z = 0.14
    heartGroup.add(heartBody)

    const aortaCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.22, 1.85, 0.25),
      new THREE.Vector3(-0.16, 2.35, 0.15),
      new THREE.Vector3(0.08, 2.85, -0.1),
    ])
    const aortaGeo = new THREE.TubeGeometry(aortaCurve, 20, 0.36, 20, false)
    const aortaMat = new THREE.MeshPhysicalMaterial({
      color: 0x7f1d1d,
      transparent: true,
      opacity: 0.28,
      roughness: 0.4,
      depthWrite: false,
    })
    heartGroup.add(new THREE.Mesh(aortaGeo, aortaMat))
    scene.add(heartGroup)

    // Static organic curves map (with physiological tortuosity)
    const curvesMap = new Map<number, THREE.CatmullRomCurve3>()
    CORONARY_TREE_SPECS.forEach((spec, idx) => {
      curvesMap.set(spec.segmentNumber, buildOrganicCoronaryCurve(spec.points, idx + 1, 0.048))
    })

    const subCurves = SUB_BRANCH_SPECS.map((sb, idx) => ({
      ...sb,
      curve: buildOrganicCoronaryCurve(sb.points, idx + 20, 0.036),
    }))

    const arteryGroup = new THREE.Group()
    scene.add(arteryGroup)

    const lesionMeshes: THREE.Mesh[] = []
    const dsaUniformsList: {
      uOpacification: { value: number }
      uBolusHead: { value: number }
      uIsBlocked: { value: number }
      depthIndex: number
      timi: number
    }[] = []

    const rebuildDynamicAnatomy = () => {
      const {
        lesions: curLesions,
        phase: curPhase,
        interventionProgress: curProg,
        visualStyle: curStyle,
        selectedLesionId: curSelectedId,
      } = stateRef.current

      while (arteryGroup.children.length > 0) {
        arteryGroup.remove(arteryGroup.children[0])
      }
      lesionMeshes.length = 0
      dsaUniformsList.length = 0

      const isFluoro = curStyle === 'fluoroscopy'
      scene.background = new THREE.Color(isFluoro ? 0xcad2dc : 0x060b16)
      heartMat.color.setHex(isFluoro ? 0x94a3b8 : 0x3b0d18)
      heartMat.opacity = isFluoro ? 0.14 : 0.22
      aortaMat.color.setHex(isFluoro ? 0x94a3b8 : 0x7f1d1d)
      aortaMat.opacity = isFluoro ? 0.12 : 0.28

      const lesionBySeg = new Map<number, VirtualCathLesion>()
      curLesions.forEach(l => lesionBySeg.set(l.segmentNumber, l))

      // Guiding Catheters (Left & Right Judkins entering ostia)
      const catheterMat = isFluoro
        ? new THREE.MeshBasicMaterial({ color: 0x334155, transparent: true, opacity: 0.72 })
        : new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.6, roughness: 0.3 })

      const lcaCathCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.06, 2.85, -0.05),
        new THREE.Vector3(-0.18, 2.38, 0.16),
        new THREE.Vector3(-0.12, 2.02, 0.28),
      ])
      arteryGroup.add(new THREE.Mesh(new THREE.TubeGeometry(lcaCathCurve, 18, 0.036, 10, false), catheterMat))

      const rcaCathCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.04, 2.85, -0.02),
        new THREE.Vector3(-0.34, 2.35, 0.25),
        new THREE.Vector3(-0.38, 1.98, 0.44),
      ])
      arteryGroup.add(new THREE.Mesh(new THREE.TubeGeometry(rcaCathCurve, 18, 0.036, 10, false), catheterMat))

      // Helper to compute effective TIMI for any segment
      const getSegTimi = (spec: SegmentSpec): 0 | 1 | 2 | 3 => {
        let segTimi: 0 | 1 | 2 | 3 = 3
        const checkSegs = [...spec.upstreamSegments, spec.segmentNumber]
        for (const sNum of checkSegs) {
          const l = lesionBySeg.get(sNum)
          if (l) {
            const t =
              curPhase === 'pre' || curPhase === 'wire'
                ? l.preTimiFlow
                : curPhase === 'balloon'
                  ? curProg > 0.65
                    ? l.postTimiFlow
                    : l.preTimiFlow
                  : l.postTimiFlow
            if (t < segTimi) segTimi = t
          }
        }
        return segTimi
      }

      // Build primary 16 AHA segments
      CORONARY_TREE_SPECS.forEach(spec => {
        const curve = curvesMap.get(spec.segmentNumber)!
        const lesion = lesionBySeg.get(spec.segmentNumber)
        const segTimi = getSegTimi(spec)

        let effectiveStenosis = 0
        if (lesion) {
          if (curPhase === 'pre' || curPhase === 'wire') {
            effectiveStenosis = lesion.preStenosisPct
          } else if (curPhase === 'balloon') {
            const p = lesion.treated ? curProg : 0
            effectiveStenosis = lesion.preStenosisPct + (lesion.postStenosisPct - lesion.preStenosisPct) * p
          } else {
            effectiveStenosis = lesion.postStenosisPct
          }
        }

        const radiusAt = (t: number) => {
          const base = spec.baseRadius + (spec.endRadius - spec.baseRadius) * t
          if (!lesion || effectiveStenosis <= 5) return base
          const dist = (t - 0.5) / 0.16
          const factor = Math.exp(-dist * dist)
          const minRatio = Math.max(0.08, 1 - effectiveStenosis / 100)
          return base * (1 - factor * (1 - minRatio))
        }

        const tubeGeo = buildVariableTubeGeometry(curve, 44, 18, radiusAt)

        let vesselMat: THREE.Material
        if (isFluoro) {
          const uniforms = {
            uOpacification: { value: segTimi === 0 ? 0.45 : segTimi === 1 ? 0.65 : segTimi === 2 ? 0.85 : 1.0 },
            uBolusHead: { value: 1.2 },
            uIsBlocked: { value: lesion && segTimi === 0 ? 1.0 : 0.0 },
          }
          dsaUniformsList.push({ ...uniforms, depthIndex: spec.upstreamSegments.length, timi: segTimi })
          vesselMat = new THREE.ShaderMaterial({
            uniforms,
            vertexShader: DSA_VERTEX_SHADER,
            fragmentShader: DSA_FRAGMENT_SHADER,
            transparent: true,
            depthWrite: false,
          })
        } else {
          const vesselColor = segTimi === 0 ? 0x581c2c : lesion && lesion.id === curSelectedId ? 0xff4d6d : 0xdc2626
          vesselMat = new THREE.MeshPhysicalMaterial({
            color: vesselColor,
            emissive: segTimi === 0 ? 0x1a050a : 0x450a0a,
            roughness: 0.25,
            metalness: 0.05,
            transparent: true,
            opacity: 0.74,
          })
        }

        const vesselMesh = new THREE.Mesh(tubeGeo, vesselMat)
        if (lesion) {
          vesselMesh.userData = { lesionId: lesion.id }
          lesionMeshes.push(vesselMesh)
        }
        arteryGroup.add(vesselMesh)

        // Seamless Spherical Joint Caps (use same soft material in Fluoro so no hard dots appear)
        if (!isFluoro) {
          const startCap = new THREE.Mesh(new THREE.SphereGeometry(spec.baseRadius * 0.98, 12, 12), vesselMat)
          startCap.position.copy(curve.getPointAt(0))
          arteryGroup.add(startCap)

          const endCap = new THREE.Mesh(new THREE.SphereGeometry(spec.endRadius * 0.98, 10, 10), vesselMat)
          endCap.position.copy(curve.getPointAt(1))
          arteryGroup.add(endCap)
        }

        if (!lesion) return

        // Plaque / Calcium collar (visible in 3D Clinical; subtle calcific shadow in Fluoro)
        const plaqueThickness = (effectiveStenosis / 100) * spec.baseRadius * 0.68
        if (
          plaqueThickness > 0.005 &&
          (!isFluoro || lesion.calcification === 'Severe' || lesion.calcification === 'Moderate')
        ) {
          const plaqueGeo = buildVariableTubeGeometry(curve, 24, 14, t => {
            if (t < 0.28 || t > 0.72) return 0.001
            const dist = (t - 0.5) / 0.15
            const bump = Math.exp(-dist * dist)
            return radiusAt(t) + plaqueThickness * bump
          })
          const plaqueColor =
            lesion.thrombus && (curPhase === 'pre' || curPhase === 'wire')
              ? 0x7f1d1d
              : lesion.calcification === 'Severe' || lesion.calcification === 'Moderate'
                ? 0xe2e8f0
                : 0xf59e0b
          const plaqueMat = new THREE.MeshStandardMaterial({
            color: isFluoro ? 0x64748b : plaqueColor,
            roughness: 0.65,
            transparent: true,
            opacity: isFluoro ? 0.28 : 0.78,
          })
          const plaqueMesh = new THREE.Mesh(plaqueGeo, plaqueMat)
          plaqueMesh.userData = { lesionId: lesion.id }
          lesionMeshes.push(plaqueMesh)
          arteryGroup.add(plaqueMesh)
        }

        // Guidewire
        if (lesion.treated && (curPhase === 'wire' || curPhase === 'balloon')) {
          const wirePts: THREE.Vector3[] = []
          for (const upSeg of spec.upstreamSegments) {
            const uc = curvesMap.get(upSeg)
            if (uc) for (let k = 0; k < 8; k++) wirePts.push(uc.getPointAt(k / 8))
          }
          for (let k = 0; k <= 12; k++) wirePts.push(curve.getPointAt(k / 12))
          const wireCurve = new THREE.CatmullRomCurve3(wirePts)
          const wireMat = new THREE.MeshBasicMaterial({ color: isFluoro ? 0x0f172a : 0xe2e8f0 })
          arteryGroup.add(new THREE.Mesh(new THREE.TubeGeometry(wireCurve, 36, 0.006, 6, false), wireMat))
        }

        // Angioplasty Balloon
        if (lesion.treated && curPhase === 'balloon') {
          const inflation = Math.sin(Math.min(1, curProg * 1.2) * Math.PI * 0.5)
          const balloonRadius = spec.baseRadius * (0.35 + 0.62 * inflation)
          const balloonGeo = buildVariableTubeGeometry(curve, 24, 16, t => {
            if (t < 0.25 || t > 0.75) return 0.004
            const edge = Math.sin(((t - 0.25) / 0.5) * Math.PI)
            return balloonRadius * Math.pow(edge, 0.35)
          })
          const balloonMat = new THREE.MeshPhysicalMaterial({
            color: isFluoro ? 0x475569 : 0x38bdf8,
            transparent: true,
            opacity: isFluoro ? 0.45 : 0.65,
            roughness: 0.15,
          })
          arteryGroup.add(new THREE.Mesh(balloonGeo, balloonMat))
        }

        // Deployed Stent Mesh
        const hasStent =
          lesion.treated &&
          (lesion.stentType === 'DES' || lesion.stentType === 'BMS') &&
          (curPhase === 'post' || (curPhase === 'balloon' && curProg > 0.15))

        if (hasStent) {
          const stentExpand = curPhase === 'post' ? 1 : Math.min(1, curProg)
          const stentR = spec.baseRadius * (0.48 + 0.48 * stentExpand)
          arteryGroup.add(buildStentMesh(curve, stentR, isFluoro))
        }
      })

      // Build Secondary Sub-Branches (Septals, Conus, Acute Marginals, Twigs)
      subCurves.forEach(sb => {
        const parentSpec = CORONARY_TREE_SPECS.find(s => s.segmentNumber === sb.parentSegment)
        const parentTimi = parentSpec ? getSegTimi(parentSpec) : 3
        const sbGeo = buildVariableTubeGeometry(
          sb.curve,
          16,
          10,
          t => sb.baseRadius + (sb.endRadius - sb.baseRadius) * t
        )

        let sbMat: THREE.Material
        if (isFluoro) {
          const uniforms = {
            uOpacification: {
              value: parentTimi === 0 ? 0.12 : parentTimi === 1 ? 0.38 : parentTimi === 2 ? 0.68 : 0.88,
            },
            uBolusHead: { value: 1.2 },
            uIsBlocked: { value: 0.0 },
          }
          dsaUniformsList.push({
            ...uniforms,
            depthIndex: (parentSpec?.upstreamSegments.length ?? 1) + 1,
            timi: parentTimi,
          })
          sbMat = new THREE.ShaderMaterial({
            uniforms,
            vertexShader: DSA_VERTEX_SHADER,
            fragmentShader: DSA_FRAGMENT_SHADER,
            transparent: true,
            depthWrite: false,
          })
        } else {
          sbMat = new THREE.MeshPhysicalMaterial({
            color: parentTimi === 0 ? 0x581c2c : 0xdc2626,
            emissive: 0x3b0712,
            roughness: 0.3,
            transparent: true,
            opacity: 0.68,
          })
        }
        arteryGroup.add(new THREE.Mesh(sbGeo, sbMat))
      })
    }

    // ─── Blood Flow / Contrast Particles (InstancedMesh) ──────────────────────
    const PARTICLE_COUNT = 260
    const particleGeo = new THREE.SphereGeometry(0.017, 8, 8)
    const particleMat = new THREE.MeshBasicMaterial({ color: 0xff6b81 })
    const particlesMesh = new THREE.InstancedMesh(particleGeo, particleMat, PARTICLE_COUNT)
    particlesMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    scene.add(particlesMesh)

    const FLOW_PATHS: number[][] = [
      [5, 6, 7, 8],
      [5, 6, 9],
      [5, 6, 7, 10],
      [5, 11, 13, 15],
      [5, 11, 12],
      [5, 11, 13, 14],
      [1, 2, 3, 4],
      [1, 2, 3, 16],
    ]

    const particles = Array.from({ length: PARTICLE_COUNT }, (_, i) => ({
      pathIdx: i % FLOW_PATHS.length,
      progress: Math.random() * FLOW_PATHS[i % FLOW_PATHS.length].length,
      radialOffset: [(Math.random() - 0.5) * 0.02, (Math.random() - 0.5) * 0.02] as [number, number],
      speedJitter: 0.85 + Math.random() * 0.3,
    }))

    sceneObjectsRef.current = {
      scene,
      arteryGroup,
      heartMesh: heartGroup,
      curvesMap,
      dsaUniformsList,
      lesionMeshes,
      rebuildDynamicAnatomy,
    }

    rebuildDynamicAnatomy()

    // Raycasting
    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()

    const handlePointerMove = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects(lesionMeshes, false)
      if (hits.length > 0) {
        const lid = hits[0].object.userData?.lesionId
        const match = stateRef.current.lesions.find(l => l.id === lid)
        if (match) {
          renderer.domElement.style.cursor = 'pointer'
          setHoveredInfo(`${match.segmentName}: Pre ${match.preStenosisPct}% → Post ${match.postStenosisPct}%`)
          return
        }
      }
      renderer.domElement.style.cursor = 'grab'
      setHoveredInfo(null)
    }

    const handleClick = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect()
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(pointer, camera)
      const hits = raycaster.intersectObjects(lesionMeshes, false)
      if (hits.length > 0 && onSelectLesion) {
        onSelectLesion(hits[0].object.userData?.lesionId || null)
      }
    }

    renderer.domElement.addEventListener('pointermove', handlePointerMove)
    renderer.domElement.addEventListener('click', handleClick)

    const resizeObserver = new ResizeObserver(() => {
      if (!container) return
      const w = container.clientWidth
      const h = container.clientHeight
      if (w > 0 && h > 0) {
        camera.aspect = w / h
        camera.updateProjectionMatrix()
        renderer.setSize(w, h)
      }
    })
    resizeObserver.observe(container)

    let animId = 0
    const clock = new THREE.Clock()
    const dummy = new THREE.Object3D()

    const animate = () => {
      animId = requestAnimationFrame(animate)
      const dt = Math.min(0.05, clock.getDelta())
      const elapsed = clock.getElapsedTime()

      const {
        lesions: curLesions,
        phase: curPhase,
        interventionProgress: curProg,
        visualStyle: curStyle,
        showHeartSilhouette: showHeart,
      } = stateRef.current

      const heartbeat = 1 + 0.015 * Math.pow(Math.sin(elapsed * Math.PI * 1.2), 6)
      heartGroup.visible = showHeart
      heartGroup.scale.setScalar(heartbeat)

      if (cameraTargetRef.current.animating) {
        camera.position.lerp(cameraTargetRef.current.pos, 0.08)
        controls.target.lerp(cameraTargetRef.current.target, 0.08)
        if (camera.position.distanceTo(cameraTargetRef.current.pos) < 0.04) {
          cameraTargetRef.current.animating = false
        }
      }

      const isFluoro = curStyle === 'fluoroscopy'

      // Animate DSA contrast injection bolus wave (repeats every 3.8s)
      if (isFluoro) {
        const cycle = (elapsed % 3.8) / 3.8 // 0..1
        for (const u of dsaUniformsList) {
          const speedMult = u.timi === 3 ? 1.55 : u.timi === 2 ? 0.95 : u.timi === 1 ? 0.5 : 0.8
          const head = cycle * 4.2 * speedMult - u.depthIndex * 0.52
          u.uBolusHead.value = Math.max(-0.2, Math.min(1.4, head))
        }
      }

      // Hide discrete dots in Fluoro (continuous contrast wave handles it) or show subtle flow in 3D Clinical
      particlesMesh.visible = !isFluoro
      if (!isFluoro) {
        particleMat.color.setHex(0xff758f)
        const lesionBySeg = new Map<number, VirtualCathLesion>()
        curLesions.forEach(l => lesionBySeg.set(l.segmentNumber, l))
        const phasicBoost = 0.75 + 0.55 * Math.pow(Math.sin(elapsed * Math.PI * 1.2), 2)

        for (let i = 0; i < PARTICLE_COUNT; i++) {
          const p = particles[i]
          const path = FLOW_PATHS[p.pathIdx]
          const segIdx = Math.min(path.length - 1, Math.floor(p.progress))
          const segNum = path[segIdx]
          const localT = Math.max(0, Math.min(1, p.progress - segIdx))

          let minTimi: 0 | 1 | 2 | 3 = 3
          let blockedAtSegIdx = -1
          for (let k = 0; k <= segIdx; k++) {
            const l = lesionBySeg.get(path[k])
            if (l) {
              const t =
                curPhase === 'pre' || curPhase === 'wire'
                  ? l.preTimiFlow
                  : curPhase === 'balloon'
                    ? curProg > 0.65
                      ? l.postTimiFlow
                      : l.preTimiFlow
                    : l.postTimiFlow
              if (t < minTimi) minTimi = t
              if (t === 0 && blockedAtSegIdx === -1) blockedAtSegIdx = k
            }
          }

          const timiSpeed = minTimi === 3 ? 1.55 : minTimi === 2 ? 0.75 : minTimi === 1 ? 0.28 : 0.04
          p.progress += dt * timiSpeed * p.speedJitter * phasicBoost

          if (blockedAtSegIdx !== -1 && p.progress > blockedAtSegIdx + 0.36) {
            p.progress = 0
          } else if (p.progress >= path.length) {
            p.progress = 0
          }

          const curve = curvesMap.get(segNum)
          if (!curve) continue
          const pos = curve.getPointAt(localT)
          dummy.position.set(pos.x + p.radialOffset[0], pos.y + p.radialOffset[1], pos.z)
          const scale =
            minTimi === 0 && blockedAtSegIdx !== -1 && segIdx > blockedAtSegIdx ? 0.001 : minTimi === 1 ? 0.65 : 1.0
          dummy.scale.setScalar(scale)
          dummy.updateMatrix()
          particlesMesh.setMatrixAt(i, dummy.matrix)
        }
        particlesMesh.instanceMatrix.needsUpdate = true
      }

      controls.update()
      renderer.render(scene, camera)
    }

    animate()

    return () => {
      cancelAnimationFrame(animId)
      resizeObserver.disconnect()
      renderer.domElement.removeEventListener('pointermove', handlePointerMove)
      renderer.domElement.removeEventListener('click', handleClick)
      controls.dispose()
      renderer.dispose()
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    sceneObjectsRef.current?.rebuildDynamicAnatomy()
  }, [lesions, phase, interventionProgress, visualStyle, selectedLesionId])

  return (
    <div className={`relative w-full h-full overflow-hidden rounded-2xl ${className}`}>
      <div ref={containerRef} className="w-full h-full" />

      {/* Authentic C-Arm Image Intensifier Collimation Vignette + Subtle Film Grain in Fluoro/DSA */}
      {visualStyle === 'fluoroscopy' && (
        <>
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(circle at center, transparent 54%, rgba(15, 23, 42, 0.38) 82%, rgba(2, 6, 23, 0.78) 100%)',
            }}
          />
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.06] mix-blend-multiply"
            style={{
              backgroundImage: 'repeating-radial-gradient(circle at 17% 32%, transparent 0, #000 1px, transparent 2px)',
              backgroundSize: '3px 3px',
            }}
          />
          <div className="pointer-events-none absolute bottom-3 right-3 px-2.5 py-1 rounded bg-slate-900/80 text-[10px] font-mono text-slate-200 tracking-wider uppercase">
            DSA CINE • 15 FPS • IODINE CONTRAST
          </div>
        </>
      )}

      {/* Hover Tooltip */}
      {hoveredInfo && (
        <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full bg-slate-950/90 border border-sky-500/40 text-xs font-medium text-sky-200 shadow-lg backdrop-blur-md">
          {hoveredInfo}
        </div>
      )}
    </div>
  )
}

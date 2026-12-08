/**
 * coronaryAnatomy.ts
 *
 * Shared 3D centerline model of the coronary tree (ACC/AHA 16-segment model),
 * used by both the Three.js 3D model view and the fluoroscopy (cath lab console) renderer.
 * Units: x = patient's left, y = cranial, z = anterior. 1 unit ~ 30 mm.
 */

export interface SegmentSpec {
  segmentNumber: number
  vessel: 'LM' | 'LAD' | 'LCx' | 'RCA'
  points: [number, number, number][]
  baseRadius: number
  endRadius: number
  /** Upstream segments that feed this segment (for TIMI flow propagation) */
  upstreamSegments: number[]
}

// ─── Anatomical 3D Coronary Tree (ACC/AHA 16-Segment Model) ──────────────────
export const CORONARY_TREE_SPECS: SegmentSpec[] = [
  // Left Main (5)
  {
    segmentNumber: 5,
    vessel: 'LM',
    points: [
      [-0.15, 2.05, 0.25],
      [0.35, 1.98, 0.55],
      [0.82, 1.85, 0.85],
    ],
    baseRadius: 0.145,
    endRadius: 0.135,
    upstreamSegments: [],
  },
  // LAD Proximal (6)
  {
    segmentNumber: 6,
    vessel: 'LAD',
    points: [
      [0.82, 1.85, 0.85],
      [0.98, 1.42, 1.28],
      [0.92, 0.88, 1.56],
    ],
    baseRadius: 0.125,
    endRadius: 0.112,
    upstreamSegments: [5],
  },
  // LAD Mid (7)
  {
    segmentNumber: 7,
    vessel: 'LAD',
    points: [
      [0.92, 0.88, 1.56],
      [0.78, 0.22, 1.66],
      [0.52, -0.52, 1.52],
    ],
    baseRadius: 0.112,
    endRadius: 0.092,
    upstreamSegments: [5, 6],
  },
  // LAD Apical / Distal (8)
  {
    segmentNumber: 8,
    vessel: 'LAD',
    points: [
      [0.52, -0.52, 1.52],
      [0.25, -1.25, 1.24],
      [-0.08, -1.85, 0.82],
      [-0.28, -2.18, 0.42],
    ],
    baseRadius: 0.092,
    endRadius: 0.052,
    upstreamSegments: [5, 6, 7],
  },
  // First Diagonal D1 (9)
  {
    segmentNumber: 9,
    vessel: 'LAD',
    points: [
      [0.93, 1.05, 1.48],
      [1.45, 0.65, 1.32],
      [1.82, 0.05, 0.96],
      [1.92, -0.58, 0.52],
    ],
    baseRadius: 0.078,
    endRadius: 0.044,
    upstreamSegments: [5, 6],
  },
  // Second Diagonal D2 (10)
  {
    segmentNumber: 10,
    vessel: 'LAD',
    points: [
      [0.72, 0.05, 1.64],
      [1.24, -0.35, 1.42],
      [1.56, -0.92, 1.02],
    ],
    baseRadius: 0.068,
    endRadius: 0.038,
    upstreamSegments: [5, 6, 7],
  },
  // LCx Proximal (11)
  {
    segmentNumber: 11,
    vessel: 'LCx',
    points: [
      [0.82, 1.85, 0.85],
      [1.42, 1.62, 0.42],
      [1.82, 1.15, -0.25],
    ],
    baseRadius: 0.118,
    endRadius: 0.102,
    upstreamSegments: [5],
  },
  // OM1 (12)
  {
    segmentNumber: 12,
    vessel: 'LCx',
    points: [
      [1.65, 1.38, 0.08],
      [2.02, 0.78, -0.12],
      [2.05, 0.02, -0.22],
      [1.78, -0.78, -0.25],
    ],
    baseRadius: 0.082,
    endRadius: 0.045,
    upstreamSegments: [5, 11],
  },
  // LCx Mid / Distal (13)
  {
    segmentNumber: 13,
    vessel: 'LCx',
    points: [
      [1.82, 1.15, -0.25],
      [1.76, 0.62, -0.98],
      [1.32, 0.05, -1.48],
    ],
    baseRadius: 0.102,
    endRadius: 0.072,
    upstreamSegments: [5, 11],
  },
  // OM2 (14)
  {
    segmentNumber: 14,
    vessel: 'LCx',
    points: [
      [1.76, 0.62, -0.98],
      [1.72, -0.12, -1.25],
      [1.38, -0.92, -1.18],
    ],
    baseRadius: 0.072,
    endRadius: 0.04,
    upstreamSegments: [5, 11, 13],
  },
  // LCx PDA (15)
  {
    segmentNumber: 15,
    vessel: 'LCx',
    points: [
      [1.32, 0.05, -1.48],
      [0.78, -0.58, -1.55],
      [0.25, -1.22, -1.35],
    ],
    baseRadius: 0.064,
    endRadius: 0.036,
    upstreamSegments: [5, 11, 13],
  },
  // RCA Proximal (1)
  {
    segmentNumber: 1,
    vessel: 'RCA',
    points: [
      [-0.42, 2.02, 0.45],
      [-1.12, 1.78, 0.65],
      [-1.62, 1.25, 0.48],
    ],
    baseRadius: 0.128,
    endRadius: 0.115,
    upstreamSegments: [],
  },
  // RCA Mid (2)
  {
    segmentNumber: 2,
    vessel: 'RCA',
    points: [
      [-1.62, 1.25, 0.48],
      [-1.85, 0.55, 0.08],
      [-1.78, -0.28, -0.45],
    ],
    baseRadius: 0.115,
    endRadius: 0.102,
    upstreamSegments: [1],
  },
  // RCA Distal (3)
  {
    segmentNumber: 3,
    vessel: 'RCA',
    points: [
      [-1.78, -0.28, -0.45],
      [-1.42, -0.82, -1.05],
      [-0.78, -0.98, -1.42],
    ],
    baseRadius: 0.102,
    endRadius: 0.086,
    upstreamSegments: [1, 2],
  },
  // RCA PDA (4)
  {
    segmentNumber: 4,
    vessel: 'RCA',
    points: [
      [-0.78, -0.98, -1.42],
      [-0.38, -1.35, -1.28],
      [-0.18, -1.78, -0.88],
      [-0.16, -2.08, -0.28],
    ],
    baseRadius: 0.082,
    endRadius: 0.044,
    upstreamSegments: [1, 2, 3],
  },
  // PLB (16)
  {
    segmentNumber: 16,
    vessel: 'RCA',
    points: [
      [-0.78, -0.98, -1.42],
      [-0.12, -0.85, -1.58],
      [0.45, -1.15, -1.45],
    ],
    baseRadius: 0.068,
    endRadius: 0.038,
    upstreamSegments: [1, 2, 3],
  },
]

/** Translucent heart ellipsoid used for the 3D shell and for epicardial branch placement. */
export const HEART_CENTER: [number, number, number] = [0.05, -0.15, -0.05]
export const HEART_RADII: [number, number, number] = [1.66, 2.17, 1.44]

/** The segment that continues the same vessel distally (used to route guidewires). */
export const MAIN_CONTINUATION: Record<number, number> = {
  5: 6,
  6: 7,
  7: 8,
  11: 13,
  13: 15,
  1: 2,
  2: 3,
  3: 4,
}

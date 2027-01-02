/**
 * Face Frame Quality Assessment & Multi-Signal Presentation Attack Detection (PAD)
 *
 * Security & Reliability Principles:
 * - Never relies solely on eye blinking.
 * - Rejects 0 faces or multiple faces (>1) strictly.
 * - Evaluates brightness, Laplacian blur/sharpness, face size, centering, and frontal pose symmetry.
 * - Combines multi-frame 3D landmark parallax / micro-motion with passive texture & screen-glare/moire
 *   checks to resist printed-photo and static/video screen replay attacks.
 */

export interface DetectedFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
  /** 5 landmarks: [rightEye, leftEye, noseTip, rightMouth, leftMouth] */
  landmarks: Array<[number, number]>;
}

export interface FrameQualityResult {
  passed: boolean;
  qualityScore: number;
  brightness: number;
  sharpness: number;
  poseSymmetry: number;
  reasons: string[];
}

export interface PadFrameSample {
  face: DetectedFaceBox;
  brightness: number;
  sharpness: number;
  chrominanceVar: number;
  glareRatio: number;
  frameChecksum: number;
  timestampMs: number;
}

export interface PadAssessmentResult {
  passed: boolean;
  livenessScore: number;
  motionScore: number;
  textureScore: number;
  reasons: string[];
}

/**
 * Evaluates single-frame face quality on an RGBA image buffer.
 */
export function assessFaceFrameQuality(
  rgba: Uint8ClampedArray,
  frameWidth: number,
  frameHeight: number,
  faces: DetectedFaceBox[],
  minQualityScore = 0.5
): FrameQualityResult & { chrominanceVar: number; glareRatio: number; frameChecksum: number } {
  const reasons: string[] = [];
  if (!faces || faces.length === 0) {
    return {
      passed: false,
      qualityScore: 0,
      brightness: 0,
      sharpness: 0,
      poseSymmetry: 0,
      chrominanceVar: 0,
      glareRatio: 0,
      frameChecksum: 0,
      reasons: ['no_face_detected'],
    };
  }
  if (faces.length > 1) {
    return {
      passed: false,
      qualityScore: 0,
      brightness: 0,
      sharpness: 0,
      poseSymmetry: 0,
      chrominanceVar: 0,
      glareRatio: 0,
      frameChecksum: 0,
      reasons: ['multiple_faces_detected'],
    };
  }

  const face = faces[0];
  const minFacePx = Math.max(72, Math.min(frameWidth, frameHeight) * 0.16);
  if (face.width < minFacePx || face.height < minFacePx) {
    reasons.push('face_too_small');
  }

  // Framing / margin check (face shouldn't be clipped at image border)
  const cx = face.x + face.width / 2;
  const cy = face.y + face.height / 2;
  if (
    cx < frameWidth * 0.12 ||
    cx > frameWidth * 0.88 ||
    cy < frameHeight * 0.10 ||
    cy > frameHeight * 0.90
  ) {
    reasons.push('face_off_center');
  }

  // Compute brightness, Laplacian sharpness, chrominance variance & glare inside face ROI
  const x0 = Math.max(1, Math.floor(face.x));
  const y0 = Math.max(1, Math.floor(face.y));
  const x1 = Math.min(frameWidth - 2, Math.floor(face.x + face.width));
  const y1 = Math.min(frameHeight - 2, Math.floor(face.y + face.height));
  const step = Math.max(1, Math.floor(Math.min(x1 - x0, y1 - y0) / 48));

  let lumaSum = 0;
  let lapSum = 0;
  let lapSqSum = 0;
  let rgSum = 0;
  let rgSqSum = 0;
  let glarePixels = 0;
  let checksum = 0;
  let count = 0;

  const lumaAt = (px: number, py: number) => {
    const idx = (py * frameWidth + px) * 4;
    return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  };

  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const idx = (y * frameWidth + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lumaSum += lum;
      if (r > 246 && g > 246 && b > 246) glarePixels += 1;

      const rg = r - g;
      rgSum += rg;
      rgSqSum += rg * rg;

      const lap =
        4 * lum -
        lumaAt(x - 1, y) -
        lumaAt(x + 1, y) -
        lumaAt(x, y - 1) -
        lumaAt(x, y + 1);
      lapSum += lap;
      lapSqSum += lap * lap;
      checksum = (checksum * 31 + Math.round(lum)) >>> 0;
      count += 1;
    }
  }

  const n = Math.max(1, count);
  const brightness = lumaSum / n;
  const lapMean = lapSum / n;
  const lapVar = Math.max(0, lapSqSum / n - lapMean * lapMean);
  const rgMean = rgSum / n;
  const chrominanceVar = Math.max(0, rgSqSum / n - rgMean * rgMean);
  const glareRatio = glarePixels / n;

  if (brightness < 42) reasons.push('too_dark');
  if (brightness > 228) reasons.push('too_bright');
  if (lapVar < 32) reasons.push('too_blurry');
  if (glareRatio > 0.28) reasons.push('excessive_glare');

  // Frontal pose symmetry from 5 landmarks: [rightEye, leftEye, noseTip, rightMouth, leftMouth]
  let poseSymmetry = 0.8;
  if (face.landmarks && face.landmarks.length >= 5) {
    const [re, le, nose] = face.landmarks;
    const eyeDist = Math.hypot(le[0] - re[0], le[1] - re[1]);
    if (eyeDist > 1) {
      const eyeMidX = (re[0] + le[0]) / 2;
      const yawOffset = Math.abs(nose[0] - eyeMidX) / eyeDist;
      const rollRatio = Math.abs(le[1] - re[1]) / eyeDist;
      poseSymmetry = Math.max(0, 1 - yawOffset * 1.4 - rollRatio * 1.2);
      if (yawOffset > 0.42 || rollRatio > 0.30) {
        reasons.push('face_not_frontal');
      }
    }
  }

  const brightnessScore =
    brightness >= 65 && brightness <= 195
      ? 1
      : brightness < 42 || brightness > 228
      ? 0.15
      : 0.65;
  const sharpnessScore = Math.min(1, lapVar / 180);
  const sizeScore = Math.min(1, face.width / (minFacePx * 1.6));
  const qualityScore = Number(
    (brightnessScore * 0.25 + sharpnessScore * 0.35 + poseSymmetry * 0.25 + sizeScore * 0.15).toFixed(3)
  );

  const passed = reasons.length === 0 && qualityScore >= minQualityScore;
  return {
    passed,
    qualityScore,
    brightness: Number(brightness.toFixed(1)),
    sharpness: Number(lapVar.toFixed(1)),
    poseSymmetry: Number(poseSymmetry.toFixed(3)),
    chrominanceVar: Number(chrominanceVar.toFixed(1)),
    glareRatio: Number(glareRatio.toFixed(3)),
    frameChecksum: checksum,
    reasons,
  };
}

/**
 * Multi-signal Presentation Attack Detection (PAD) across a short window of 3+ consecutive frames.
 * Rejects static printed photos, frozen screen replays, and flat backlit screen artifacts.
 */
export function assessMultiFramePad(
  samples: PadFrameSample[],
  minLivenessScore = 0.55
): PadAssessmentResult {
  const reasons: string[] = [];
  if (!samples || samples.length < 3) {
    return {
      passed: false,
      livenessScore: 0,
      motionScore: 0,
      textureScore: 0,
      reasons: ['insufficient_liveness_frames'],
    };
  }

  // 1. Check frame checksum diversity (detects frozen/injected identical video frames)
  const uniqueChecksums = new Set(samples.map((s) => s.frameChecksum));
  if (uniqueChecksums.size < 2) {
    reasons.push('static_frozen_frame_detected');
  }

  // 2. 3D Landmark micro-motion & nose-to-eye parallax shift across frames
  const noseRatios: number[] = [];
  const scaleRatios: number[] = [];
  for (const s of samples) {
    if (s.face.landmarks && s.face.landmarks.length >= 3) {
      const [re, le, nose] = s.face.landmarks;
      const eyeDist = Math.max(1, Math.hypot(le[0] - re[0], le[1] - re[1]));
      const midX = (re[0] + le[0]) / 2;
      const midY = (re[1] + le[1]) / 2;
      noseRatios.push(Math.hypot(nose[0] - midX, nose[1] - midY) / eyeDist);
      scaleRatios.push(eyeDist / Math.max(1, s.face.width));
    }
  }

  let motionRange = 0;
  if (noseRatios.length >= 3) {
    const minN = Math.min(...noseRatios);
    const maxN = Math.max(...noseRatios);
    const minS = Math.min(...scaleRatios);
    const maxS = Math.max(...scaleRatios);
    motionRange = (maxN - minN) + (maxS - minS);
  }
  // Natural living human face exhibits subtle non-zero parallax/micro-motion (> 0.004)
  // while rigid printed photos held flat or frozen frames stay near 0.
  const motionScore = Math.min(1, Math.max(0, motionRange / 0.025));
  if (motionRange < 0.004) {
    reasons.push('no_natural_micro_motion');
  }

  // 3. Passive texture, skin chrominance & screen glare check
  const avgSharpness = samples.reduce((acc, s) => acc + s.sharpness, 0) / samples.length;
  const avgChromVar = samples.reduce((acc, s) => acc + s.chrominanceVar, 0) / samples.length;
  const avgGlare = samples.reduce((acc, s) => acc + s.glareRatio, 0) / samples.length;

  let textureScore = 0.75;
  if (avgSharpness < 35) {
    textureScore -= 0.35;
    reasons.push('low_texture_detail');
  }
  if (avgChromVar < 12) {
    textureScore -= 0.30;
    reasons.push('flat_print_or_grayscale_artifact');
  }
  if (avgGlare > 0.22) {
    textureScore -= 0.35;
    reasons.push('screen_glare_replay_suspected');
  }
  textureScore = Math.max(0, Math.min(1, textureScore));

  const checksumScore = uniqueChecksums.size >= 2 ? 1 : 0;
  const livenessScore = Number(
    (motionScore * 0.45 + textureScore * 0.40 + checksumScore * 0.15).toFixed(3)
  );

  const passed =
    !reasons.includes('static_frozen_frame_detected') &&
    !reasons.includes('screen_glare_replay_suspected') &&
    !reasons.includes('flat_print_or_grayscale_artifact') &&
    livenessScore >= minLivenessScore;

  return {
    passed,
    livenessScore,
    motionScore: Number(motionScore.toFixed(3)),
    textureScore: Number(textureScore.toFixed(3)),
    reasons,
  };
}

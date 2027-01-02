/**
 * Calibrated On-Device Face Embedding Matcher (SFace 128-D Cosine Similarity)
 *
 * - Supports 1:1 verification (QR + Face) and controlled 1:N identification within
 *   an authorized enrolled roster.
 * - Enforces calibrated match threshold, top-1 vs top-2 ambiguity margin, and
 *   human-review band for borderline confidence matches.
 */

import type { AttendancePersonType, FaceRecognitionSettings } from '../../types';

export const DEFAULT_FACE_RECOGNITION_SETTINGS: FaceRecognitionSettings = {
  enabled: false, // Strictly OFF by default until admin enables
  staffPilotEnabled: true,
  faceOnly1NEnabled: false, // Strictly OFF until empirical validation succeeds
  studentOptInEnabled: false, // Strictly opt-in with guardian consent for minors
  matchThreshold: 0.42, // Conservative above OpenCV SFace official 0.363 cosine threshold
  marginThreshold: 0.06, // Top-1 must beat Top-2 by >= 0.06 to prevent ambiguous matches
  minLivenessScore: 0.55,
  minQualityScore: 0.50,
  requireHumanReviewBelow: 0.50, // [0.42, 0.50) routes to human operator confirmation
  modelBundleVersion: '2026.01-yunet-sface-int8',
  templateVersion: 'sface_2021dec_int8_v1',
};

export interface DecryptedEnrolledTemplate {
  personType: AttendancePersonType;
  personId: string;
  templateVersion: string;
  vectors: number[][];
}

export interface FaceMatchDecision {
  decision: 'matched' | 'human_review' | 'ambiguous' | 'no_match';
  personType?: AttendancePersonType;
  personId?: string;
  templateVersion?: string;
  score: number;
  secondBestScore: number;
  margin: number;
}

export function l2Normalize(vec: ArrayLike<number>): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq) || 1;
  const out = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = vec[i] / norm;
  }
  return out;
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return -1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : -1;
}

/**
 * Scores a probe embedding against a person's enrolled multi-frame vectors using
 * 50% best-sample cosine + 50% mean-centroid cosine for pose/lighting robustness.
 */
export function scoreAgainstTemplate(probe: number[], vectors: number[][]): number {
  if (!vectors || vectors.length === 0) return -1;
  let best = -1;
  const centroid = new Array<number>(probe.length).fill(0);
  for (const v of vectors) {
    if (!v || v.length !== probe.length) continue;
    const sim = cosineSimilarity(probe, v);
    if (sim > best) best = sim;
    for (let i = 0; i < probe.length; i += 1) {
      centroid[i] += v[i];
    }
  }
  const normCentroid = l2Normalize(centroid);
  const centroidSim = cosineSimilarity(probe, normCentroid);
  return best * 0.5 + centroidSim * 0.5;
}

/**
 * 1:1 Face Verification (used in QR + Face mode).
 */
export function verifyFace1To1(
  probeEmbedding: number[],
  targetTemplate: DecryptedEnrolledTemplate,
  settings: Pick<FaceRecognitionSettings, 'matchThreshold' | 'requireHumanReviewBelow'>
): FaceMatchDecision {
  const probe = l2Normalize(probeEmbedding);
  const score = Number(scoreAgainstTemplate(probe, targetTemplate.vectors).toFixed(4));
  if (score < settings.matchThreshold) {
    return { decision: 'no_match', score, secondBestScore: -1, margin: score };
  }
  if (score < settings.requireHumanReviewBelow) {
    return {
      decision: 'human_review',
      personType: targetTemplate.personType,
      personId: targetTemplate.personId,
      templateVersion: targetTemplate.templateVersion,
      score,
      secondBestScore: -1,
      margin: score,
    };
  }
  return {
    decision: 'matched',
    personType: targetTemplate.personType,
    personId: targetTemplate.personId,
    templateVersion: targetTemplate.templateVersion,
    score,
    secondBestScore: -1,
    margin: score,
  };
}

/**
 * Controlled 1:N Face Identification within an authorized enrolled roster.
 * Rejects unknown faces and ambiguous matches where top1 - top2 < marginThreshold.
 */
export function identifyFace1ToN(
  probeEmbedding: number[],
  enrolledRoster: DecryptedEnrolledTemplate[],
  settings: Pick<FaceRecognitionSettings, 'matchThreshold' | 'marginThreshold' | 'requireHumanReviewBelow'>
): FaceMatchDecision {
  if (!enrolledRoster || enrolledRoster.length === 0) {
    return { decision: 'no_match', score: -1, secondBestScore: -1, margin: 0 };
  }

  const probe = l2Normalize(probeEmbedding);
  let bestScore = -1;
  let secondScore = -1;
  let bestTemplate: DecryptedEnrolledTemplate | null = null;

  for (const tpl of enrolledRoster) {
    const score = scoreAgainstTemplate(probe, tpl.vectors);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestTemplate = tpl;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  const roundedBest = Number(bestScore.toFixed(4));
  const roundedSecond = Number(secondScore.toFixed(4));
  const margin = Number((bestScore - Math.max(0, secondScore)).toFixed(4));

  if (!bestTemplate || bestScore < settings.matchThreshold) {
    return {
      decision: 'no_match',
      score: roundedBest,
      secondBestScore: roundedSecond,
      margin,
    };
  }

  if (enrolledRoster.length > 1 && secondScore >= settings.matchThreshold * 0.8 && bestScore - secondScore < settings.marginThreshold) {
    return {
      decision: 'ambiguous',
      personType: bestTemplate.personType,
      personId: bestTemplate.personId,
      templateVersion: bestTemplate.templateVersion,
      score: roundedBest,
      secondBestScore: roundedSecond,
      margin,
    };
  }

  if (bestScore < settings.requireHumanReviewBelow) {
    return {
      decision: 'human_review',
      personType: bestTemplate.personType,
      personId: bestTemplate.personId,
      templateVersion: bestTemplate.templateVersion,
      score: roundedBest,
      secondBestScore: roundedSecond,
      margin,
    };
  }

  return {
    decision: 'matched',
    personType: bestTemplate.personType,
    personId: bestTemplate.personId,
    templateVersion: bestTemplate.templateVersion,
    score: roundedBest,
    secondBestScore: roundedSecond,
    margin,
  };
}

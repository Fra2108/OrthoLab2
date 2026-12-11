import {
  DEFAULT_DIMENSION_PRECISION_POLICY,
  formatWithPrecisionPolicy,
} from '../DimensionPrecisionPolicy.ts';
import type { DimensionPrecisionPolicyConfig } from '../types.ts';

export function formatIsoValue(
  valMm: number,
  policy: Partial<DimensionPrecisionPolicyConfig> = DEFAULT_DIMENSION_PRECISION_POLICY
): string {
  return formatWithPrecisionPolicy(valMm, 'default', policy);
}

/**
 * WinAnsi-safe ISO diameter sign (\u00D8), multiplication (\u00D7 / x), and degree (\u00B0).
 * Guaranteed crisp in both SVG sans-serif and PDF Type1 Helvetica WinAnsiEncoding.
 */
export const ISO_DIA = '\u00D8';
export const ISO_DEG = '\u00B0';
export const ISO_MUL = '\u00D7';

export function formatDiameter(
  diaMm: number,
  prefix = '',
  policy: Partial<DimensionPrecisionPolicyConfig> = DEFAULT_DIMENSION_PRECISION_POLICY
): string {
  return `${prefix}${ISO_DIA}${formatWithPrecisionPolicy(diaMm, 'diameter', policy)}`;
}

export function formatRadius(
  radMm: number,
  count = 1,
  policy: Partial<DimensionPrecisionPolicyConfig> = DEFAULT_DIMENSION_PRECISION_POLICY
): string {
  const valStr = formatWithPrecisionPolicy(radMm, 'fillet', policy);
  return count > 1 ? `${count}${ISO_MUL} R${valStr}` : `R${valStr}`;
}

export function formatChamfer(
  distMm: number,
  angleDeg: number,
  count = 1,
  policy: Partial<DimensionPrecisionPolicyConfig> = DEFAULT_DIMENSION_PRECISION_POLICY
): string {
  const distStr = formatWithPrecisionPolicy(distMm, 'chamfer', policy);
  const angStr = formatWithPrecisionPolicy(angleDeg, 'angle', policy);
  const base = `${distStr} ${ISO_MUL} ${angStr}${ISO_DEG}`;
  return count > 1 ? `${count}${ISO_MUL} ${base}` : base;
}

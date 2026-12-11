import type { DimensionPrecisionPolicyConfig, DimensionSpec, PrecisionCategory } from './types.ts';

export const DEFAULT_DIMENSION_PRECISION_POLICY: DimensionPrecisionPolicyConfig = {
  defaultDecimals: 1,
  linearDecimals: 1,
  diameterDecimals: 1,
  filletDecimals: 0,
  pcdDecimals: 1,
  chamferDecimals: 1,
  angleDecimals: 0,
  wholeSnapThresholdMm: 0.06,
};

function decimalsForCategory(
  category: PrecisionCategory,
  policy: DimensionPrecisionPolicyConfig
): number {
  switch (category) {
    case 'diameter':
      return policy.diameterDecimals;
    case 'fillet':
      return policy.filletDecimals;
    case 'pcd':
      return policy.pcdDecimals;
    case 'chamfer':
      return policy.chamferDecimals;
    case 'angle':
      return policy.angleDecimals;
    case 'linear':
      return policy.linearDecimals;
    default:
      return policy.defaultDecimals;
  }
}

/**
 * Formats a numeric value using the active industrial precision policy:
 * - Default: 1 decimal place (eliminates noisy 2-decimal values like 68.07 -> 68.1, 91.91 -> 91.9)
 * - Fillets: 0 decimals by default (R1.6 -> R2, R5 -> R5)
 * - Diameters & PCD: 1 decimal max (trailing .0 stripped cleanly)
 */
export function roundWithPrecisionPolicy(
  value: number,
  category: PrecisionCategory = 'default',
  policy: Partial<DimensionPrecisionPolicyConfig> = {}
): number {
  const cfg: DimensionPrecisionPolicyConfig = {
    ...DEFAULT_DIMENSION_PRECISION_POLICY,
    ...policy,
  };
  if (!Number.isFinite(value)) return 0;

  const dec = Math.max(0, Math.min(3, Math.round(decimalsForCategory(category, cfg))));
  const abs = Math.abs(value);
  if (Math.abs(abs - Math.round(abs)) < cfg.wholeSnapThresholdMm) {
    return Math.round(value);
  }
  const factor = Math.pow(10, dec);
  const rounded = Math.round(value * factor) / factor;
  if (Math.abs(rounded - Math.round(rounded)) < cfg.wholeSnapThresholdMm) {
    return Math.round(rounded);
  }
  return Number(rounded.toFixed(dec));
}

export function formatWithPrecisionPolicy(
  value: number,
  category: PrecisionCategory = 'default',
  policy: Partial<DimensionPrecisionPolicyConfig> = {}
): string {
  const cfg: DimensionPrecisionPolicyConfig = {
    ...DEFAULT_DIMENSION_PRECISION_POLICY,
    ...policy,
  };
  const dec = Math.max(0, Math.min(3, Math.round(decimalsForCategory(category, cfg))));
  const rounded = roundWithPrecisionPolicy(value, category, cfg);
  if (Object.is(rounded, -0) || Math.abs(rounded) < 1e-6) return '0';
  if (dec === 0 || Math.abs(rounded - Math.round(rounded)) < 1e-6) {
    return String(Math.round(rounded));
  }
  return rounded.toFixed(dec).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
}

function resolveCategoryForSpec(dim: DimensionSpec): PrecisionCategory {
  if (dim.kind === 'FILLET_CALLOUT') return 'fillet';
  if (dim.kind === 'CHAMFER_CALLOUT') return 'chamfer';
  if (dim.kind === 'ANGULAR') return 'angle';
  if (dim.kind === 'PATTERN_CALLOUT') return 'pcd';
  if (dim.kind === 'DIAMETRAL' || dim.kind === 'HOLE_CALLOUT' || dim.kind === 'SECTION_DIAMETER') {
    return 'diameter';
  }
  return 'linear';
}

function reformatNumericTokens(
  text: string,
  category: PrecisionCategory,
  policy: DimensionPrecisionPolicyConfig
): string {
  // Preserve metric thread designations like M8, M12x1.75 untouched
  if (/M\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)?/i.test(text) && !text.includes('Ø') && !text.includes('R')) {
    return text.replace(/(\d+\.\d{2,})(?=\s*DEEP\b)/gi, (m) =>
      formatWithPrecisionPolicy(Number(m), 'linear', policy)
    );
  }

  // Format fillet callout R-values with fillet precision policy (default 0 decimals)
  if (category === 'fillet') {
    return text.replace(/(R)(\d+(?:\.\d+)?)/g, (_m, prefix, num) => {
      return `${prefix}${formatWithPrecisionPolicy(Number(num), 'fillet', policy)}`;
    });
  }

  // Format PCD callouts: member diameter with diameter policy, PCD with pcd policy
  if (category === 'pcd') {
    let out = text.replace(/(Ø)(\d+(?:\.\d+)?)/g, (_m, prefix, num) => {
      return `${prefix}${formatWithPrecisionPolicy(Number(num), 'diameter', policy)}`;
    });
    out = out.replace(/(ON PCD\s+)(\d+(?:\.\d+)?)/gi, (_m, prefix, num) => {
      return `${prefix}${formatWithPrecisionPolicy(Number(num), 'pcd', policy)}`;
    });
    return out;
  }

  // Format general linear / diametral / chamfer / coordinate tokens with up to configured decimals
  return text.replace(/(M\d+(?:\.\d+)?(?:x\d+(?:\.\d+)?)?)|(\d+\.\d{2,})/g, (match, threadTok, decTok) => {
    if (threadTok) return threadTok;
    const val = Number(decTok);
    return Number.isFinite(val) ? formatWithPrecisionPolicy(val, category, policy) : match;
  });
}

/**
 * Applies the DimensionPrecisionPolicy uniformly across all generated DimensionSpec items,
 * eliminating noisy floating-point decimals (e.g. 68.07 -> 68.1, 91.91 -> 91.9, R1.6 -> R2).
 */
export function applyDimensionPrecisionPolicy(
  dimensions: DimensionSpec[],
  policy: Partial<DimensionPrecisionPolicyConfig> = {}
): DimensionSpec[] {
  const cfg: DimensionPrecisionPolicyConfig = {
    ...DEFAULT_DIMENSION_PRECISION_POLICY,
    ...policy,
  };

  return dimensions.map((dim) => {
    if (dim.kind === 'DATUM') return dim;
    const category = resolveCategoryForSpec(dim);
    const nextValue =
      dim.valueMm !== undefined
        ? roundWithPrecisionPolicy(dim.valueMm, category === 'pcd' ? 'pcd' : category, cfg)
        : undefined;
    const nextAngle =
      dim.angleDeg !== undefined
        ? roundWithPrecisionPolicy(dim.angleDeg, 'angle', cfg)
        : undefined;
    const nextDisplay = reformatNumericTokens(dim.displayText, category, cfg);

    return {
      ...dim,
      ...(nextValue !== undefined ? { valueMm: nextValue } : {}),
      ...(nextAngle !== undefined ? { angleDeg: nextAngle } : {}),
      displayText: nextDisplay,
    };
  });
}

export class DimensionPrecisionPolicy {
  readonly config: DimensionPrecisionPolicyConfig;

  constructor(config: Partial<DimensionPrecisionPolicyConfig> = {}) {
    this.config = { ...DEFAULT_DIMENSION_PRECISION_POLICY, ...config };
  }

  round(value: number, category: PrecisionCategory = 'default'): number {
    return roundWithPrecisionPolicy(value, category, this.config);
  }

  format(value: number, category: PrecisionCategory = 'default'): string {
    return formatWithPrecisionPolicy(value, category, this.config);
  }

  apply(dimensions: DimensionSpec[]): DimensionSpec[] {
    return applyDimensionPrecisionPolicy(dimensions, this.config);
  }
}

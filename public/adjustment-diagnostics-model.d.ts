import type { DiagnosticsTranslator } from './diagnostics-copy.js';
import type { DiagnosticFacts, DiagnosticRow } from './diagnostics-model.js';

export function adjustmentRow(key: string, nowDb: unknown, more: string, t?: DiagnosticsTranslator): DiagnosticRow | null;
export function describeAdjustments(facts?: DiagnosticFacts, t?: DiagnosticsTranslator): DiagnosticRow[];
export function describePastAdjustments(
  facts?: DiagnosticFacts, t?: DiagnosticsTranslator, clock?: (ms: number) => string,
): DiagnosticRow[];

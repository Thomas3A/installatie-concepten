// Weergavelaag van het tabblad COP (spec §7.5): het rekenvoorbeeld voor één uur (per gebruik: ruimteverwarming, buffer
// laden, tapwater), daggemiddelden voor de jaargrafiek en de doorwerking van de COP op de piek. Puur, geen React.
import { HEAT_SOURCE_DEFS } from '../data/heatSources';
import type { Analysis } from '../model/analysis';
import { HOURS_PER_YEAR } from '../model/building';
import { bufferChargeTemperature } from '../model/heatPump';
import { copBreakdown, type CopBreakdown } from '../model/heatSource';

export type CopUse = 'space' | 'buffer' | 'dhw';

export interface CopColumn {
  use: CopUse;
  /** waar de aanvoertemperatuur vandaan komt */
  supplyNote: string;
  breakdown: CopBreakdown;
  /** warmte van de warmtepomp voor dit gebruik in dit uur [kW] */
  heatKw: number;
  /** elektrisch vermogen voor dit gebruik in dit uur: warmte / systeem-COP [kW] */
  electricKw: number;
}

export interface CopHour {
  hour: number;
  outdoorC: number;
  sourceC: number;
  columns: CopColumn[];
  /** warmte en elektriciteit van de warmtepomp in dit uur (zonder bijstook) [kW] */
  heatKw: number;
  electricKw: number;
  /** gemiddelde COP van de warmtepomp in dit uur (warmte / elektrisch); NaN zonder levering */
  copMean: number;
  backupKw: number;
  /** netvermogen van de WP-groep (met batterij) en de WP-limiet [kW] */
  gridKw: number;
  limitKw: number;
  /** elektrisch vermogen van de warmtepomp in dit uur als de COP 0,5 hoger was [kW] */
  electricKwCopPlusHalf: number;
}

/** Verschil in COP waarmee de doorwerking wordt getoond ("met een COP die 0,5 hoger is"). */
export const COP_STEP = 0.5;

/**
 * Rekenvoorbeeld voor uur `hour`: per gebruik de COP-som en het elektrisch vermogen. Ruimteverwarming staat er altijd
 * (ook zonder levering in dat uur), buffer laden alleen met een buffer en tapwater alleen met tapwater.
 */
export function copHour(a: Analysis, hour: number): CopHour {
  const s = a.main.series;
  const hp = a.input.heatPump;
  const b = a.input.building;
  const src = s.sourceC[hour];
  const columns: CopColumn[] = [];
  const add = (use: CopUse, supplyC: number, supplyNote: string, heatKw: number): void => {
    const breakdown = copBreakdown(hp, src, supplyC);
    columns.push({ use, supplyNote, breakdown, heatKw, electricKw: heatKw / breakdown.copSystem });
  };
  add('space', s.supplyC[hour], 'stooklijn', s.qSpaceHeating[hour]);
  if (a.input.buffer.volumeM3 > 0)
    add('buffer', bufferChargeTemperature(hp), 'max. aanvoer − 2 K', s.qBufferCharge[hour]);
  if (b.dhw.enabled) add('dhw', b.dhw.tankTempC, 'boilertemperatuur', s.qDhw[hour]);
  let heat = 0;
  let el = 0;
  for (const c of columns) {
    heat += c.heatKw;
    el += c.electricKw;
  }
  const copMean = el > 1e-9 ? heat / el : NaN;
  return {
    hour,
    outdoorC: s.outdoorC[hour],
    sourceC: src,
    columns,
    heatKw: heat,
    electricKw: el,
    copMean,
    backupKw: s.qBackup[hour],
    gridKw: s.pGrid[hour],
    limitKw: a.pLimitKw,
    electricKwCopPlusHalf: Number.isFinite(copMean) ? heat / (copMean + COP_STEP) : 0,
  };
}

/** Uur met de laagste brontemperatuur waarin de warmtepomp warmte levert (anders het koudste uur). */
export function coldestSourceHour(a: Analysis): number {
  const s = a.main.series;
  let best = -1;
  let any = 0;
  for (let t = 0; t < HOURS_PER_YEAR; t++) {
    if (s.sourceC[t] < s.sourceC[any]) any = t;
    const heat = s.qSpaceHeating[t] + s.qBufferCharge[t] + s.qDhw[t];
    if (heat > 1e-6 && (best < 0 || s.sourceC[t] < s.sourceC[best])) best = t;
  }
  return best >= 0 ? best : any;
}

export interface DailyCop {
  /** daggemiddelde buitentemperatuur, brontemperatuur en aanvoertemperatuur (stooklijn) [°C] */
  outdoorC: number[];
  sourceC: number[];
  supplyC: number[];
  /** COP ruimteverwarming per dag (warmte / elektriciteit); null op dagen zonder ruimteverwarming */
  copSpace: (number | null)[];
}

/** Daggemiddelden over het jaar (365 dagen) voor de jaargrafiek. */
export function dailyCop(a: Analysis): DailyCop {
  const s = a.main.series;
  const days = Math.floor(HOURS_PER_YEAR / 24);
  const out: DailyCop = { outdoorC: [], sourceC: [], supplyC: [], copSpace: [] };
  for (let d = 0; d < days; d++) {
    let te = 0;
    let ts = 0;
    let tsup = 0;
    let q = 0;
    let el = 0;
    for (let t = d * 24; t < d * 24 + 24; t++) {
      te += s.outdoorC[t];
      ts += s.sourceC[t];
      tsup += s.supplyC[t];
      const qs = s.qSpaceHeating[t];
      if (qs > 0) {
        q += qs;
        el += qs / s.copSpace[t];
      }
    }
    out.outdoorC.push(te / 24);
    out.sourceC.push(ts / 24);
    out.supplyC.push(tsup / 24);
    out.copSpace.push(q > 1e-6 && el > 0 ? q / el : null);
  }
  return out;
}

/** Elektriciteit per jaar als de SCOP 0,5 hoger was [kWh] (zelfde warmte). */
export function electricityAtScopPlusHalf(a: Analysis): number {
  const k = a.main.kpis;
  const heat = k.eSpaceHeatKwh + k.eDhwHeatKwh;
  return k.scop > 0 ? heat / (k.scop + COP_STEP) : 0;
}

/** Naam van de bron in een zin ("buitenlucht", "gesloten bodemlus", "WKO (open bron)"). */
export function sourceLabel(a: Pick<Analysis, 'input'>): string {
  return HEAT_SOURCE_DEFS[a.input.heatPump.source].label;
}

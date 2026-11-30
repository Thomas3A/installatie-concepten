// Warmtebron van de warmtepomp: brontemperatuur per uur, capaciteit en COP per bron (spec §5.2a).
// Port van bron_temperatuur, cap_factor_bron, cop_wp en cop_systeem uit tools/peakshaving_ref/peakshaving_ref.py.
import {
  AQUIFER_SEASON_START_HOUR,
  HEAT_SOURCE_DEFS,
  LOOP_LONG_SHARE,
  LOOP_TAU_LONG_H,
  LOOP_TAU_SHORT_H,
  WATER_CAPACITY_RANGE,
  WATER_CAPACITY_SLOPE,
} from '../data/heatSources';
import { COP_MAX, COP_MIN, MIN_LIFT_K } from '../data/heatPumpCurves';
import { HOURS_PER_YEAR } from './building';
import { capacityFactor, cop, defrostFactor } from './heatPump';
import type { HeatPump } from './types';

type SourceParams = Pick<HeatPump, 'source' | 'sourceTempC' | 'sourceDropK'>;
type CopParams = Pick<HeatPump, 'source' | 'carnotEfficiency' | 'sourcePumpFraction'>;

/** 1e-orde filter over het jaar, twee rondes (cyclisch ingeregeld); de tweede ronde is de uitkomst. */
function cyclicFilter(x: Float64Array, tauH: number): Float64Array {
  const a = 1 - Math.exp(-1 / tauH);
  const out = new Float64Array(x.length);
  let y = 0;
  for (let round = 0; round < 2; round++) {
    for (let t = 0; t < x.length; t++) {
      y += a * (x[t] - y);
      if (round === 1) out[t] = y;
    }
  }
  return out;
}

/**
 * Brontemperatuur per uur [°C]: de temperatuur waarmee de warmtepomp rekent (intrede verdamper).
 * - Lucht: de buitentemperatuur.
 * - Water/water: afgeleid van de relatieve warmtevraag L = (Q_ideal + tapvraag) / designLoadKw. Die is vooraf bekend
 *   (pass 1), dus de brontemperatuur hangt niet af van de dispatch en alle COP's liggen vooraf vast.
 *   - Bodemlus: T = sourceTempC − sourceDropK · (½·L_lang + ½·L_kort), L gefilterd met τ = 720 h (bodem rond de lus) en
 *     6 h (boorgat). Bij aanhoudende vollast (L = 1) zakt de brine sourceDropK onder de ongestoorde bodemtemperatuur.
 *   - WKO: de warme bron daalt lineair met het deel van de jaarvraag dat sinds 1 augustus is onttrokken, van
 *     sourceTempC naar sourceTempC − sourceDropK aan het eind van het stookseizoen.
 */
export function sourceTemperatureSeries(
  hp: SourceParams,
  designLoadKw: number,
  outdoorC: Float64Array,
  qIdeal: Float64Array,
  dhwDemand: Float64Array,
): Float64Array {
  const n = HOURS_PER_YEAR;
  if (hp.source === 'air') return Float64Array.from(outdoorC);
  const L = new Float64Array(n);
  for (let t = 0; t < n; t++) L[t] = (qIdeal[t] + dhwDemand[t]) / designLoadKw;
  const out = new Float64Array(n);
  if (hp.source === 'closedLoop') {
    const short = cyclicFilter(L, LOOP_TAU_SHORT_H);
    const long = cyclicFilter(L, LOOP_TAU_LONG_H);
    const w = LOOP_LONG_SHARE;
    for (let t = 0; t < n; t++) out[t] = hp.sourceTempC - hp.sourceDropK * (w * long[t] + (1 - w) * short[t]);
    return out;
  }
  let total = 0;
  for (let t = 0; t < n; t++) total += L[t];
  let cum = 0;
  for (let k = 0; k < n; k++) {
    const t = (AQUIFER_SEASON_START_HOUR + k) % n;
    cum += L[t];
    out[t] = hp.sourceTempC - hp.sourceDropK * (total > 0 ? cum / total : 0);
  }
  return out;
}

/** Capaciteitsfactor t.o.v. het beoordelingspunt (lucht: A7/W35-tabel; water/water: +2,5 %/K, geklemd). */
export function sourceCapacityFactor(hp: Pick<HeatPump, 'source'>, sourceC: number): number {
  if (hp.source === 'air') return capacityFactor(sourceC);
  const [lo, hi] = WATER_CAPACITY_RANGE;
  const f = 1 + WATER_CAPACITY_SLOPE * (sourceC - HEAT_SOURCE_DEFS[hp.source].ratingSourceC);
  return Math.min(Math.max(f, lo), hi);
}

/** COP van de warmtepomp zelf: lucht met ontdooifactor (cop()), water/water zonder ontdooien; geklemd op [1,2; 7,0]. */
export function heatPumpCop(
  hp: Pick<HeatPump, 'source' | 'carnotEfficiency'>,
  sourceC: number,
  supplyC: number,
): number {
  if (hp.source === 'air') return cop(hp.carnotEfficiency, sourceC, supplyC);
  const lift = Math.max(supplyC - sourceC, MIN_LIFT_K);
  const c = (hp.carnotEfficiency * (supplyC + 273.15)) / lift;
  return Math.min(Math.max(c, COP_MIN), COP_MAX);
}

/**
 * Systeem-COP inclusief bronpomp: P_pomp = f · Q_bron met Q_bron = Q · (1 − 1/COP_wp), dus
 * COP_sys = 1 / (1/COP_wp + f · (1 − 1/COP_wp)). Lucht: f = 0 → COP_sys = COP_wp.
 */
export function systemCop(hp: CopParams, sourceC: number, supplyC: number): number {
  const c = heatPumpCop(hp, sourceC, supplyC);
  const f = hp.sourcePumpFraction;
  if (f <= 0) return c;
  return 1 / (1 / c + f * (1 - 1 / c));
}

/** Alle tussenstappen van de COP bij één bron- en aanvoertemperatuur (voor de uitleg in de UI). */
export interface CopBreakdown {
  sourceC: number;
  supplyC: number;
  /** T_aanvoer − T_bron [K] */
  liftK: number;
  /** gebruikte lift: minimaal 8 K [K] */
  liftUsedK: number;
  /** Carnot-COP T_aanvoer,K / lift */
  carnot: number;
  carnotEfficiency: number;
  /** ontdooifactor (lucht), anders 1 */
  defrost: number;
  /** η · Carnot · f_ontdooi, vóór de begrenzing */
  unclamped: number;
  /** COP van de warmtepomp na begrenzing op [1,2; 7,0] */
  copHeatPump: number;
  /** begrensd op de onder- of bovengrens */
  clamped: 'min' | 'max' | null;
  /** bronpomp [kW elektrisch per kW onttrokken bronwarmte] */
  pumpFraction: number;
  /** elektrisch per kW nuttige warmte: compressor 1/COP_wp, bronpomp f·(1 − 1/COP_wp) [kW/kW] */
  compressorPerKw: number;
  pumpPerKw: number;
  /** systeem-COP incl. bronpomp */
  copSystem: number;
}

export function copBreakdown(hp: CopParams, sourceC: number, supplyC: number): CopBreakdown {
  const air = hp.source === 'air';
  const liftK = supplyC - sourceC;
  const liftUsedK = Math.max(liftK, MIN_LIFT_K);
  const carnot = (supplyC + 273.15) / liftUsedK;
  const defrost = air ? defrostFactor(sourceC) : 1;
  const unclamped = hp.carnotEfficiency * carnot * defrost;
  const copHeatPump = heatPumpCop(hp, sourceC, supplyC);
  const clamped = unclamped < COP_MIN ? 'min' : unclamped > COP_MAX ? 'max' : null;
  const f = hp.sourcePumpFraction;
  const compressorPerKw = 1 / copHeatPump;
  const pumpPerKw = f > 0 ? f * (1 - 1 / copHeatPump) : 0;
  return {
    sourceC,
    supplyC,
    liftK,
    liftUsedK,
    carnot,
    carnotEfficiency: hp.carnotEfficiency,
    defrost,
    unclamped,
    copHeatPump,
    clamped,
    pumpFraction: f,
    compressorPerKw,
    pumpPerKw,
    copSystem: systemCop(hp, sourceC, supplyC),
  };
}

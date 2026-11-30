// COP-inzicht (spec §5.2a, §7.5): hoe de COP ontstaat (bron- en aanvoertemperatuur, Carnot, bronpomp), hoe hij over het
// jaar per gebruik uitpakt (ruimteverwarming, buffer laden, tapwater) en wat de keuze van de bron doet met het
// WP-vermogen, de piek aan de meter en het jaarverbruik (bronvergelijking).
import { HEAT_SOURCE_DEFS, HEAT_SOURCES, type HeatSource } from '../data/heatSources';
import { HOURS_PER_YEAR } from './building';
import { bufferChargeTemperature } from './heatPump';
import { heatPumpCop, sourceCapacityFactor } from './heatSource';
import { capacityFactor } from './heatPump';
import { withSource } from './input';
import { prepareYear, simulate, type PreparedYear } from './simulate';
import { sizeHeatPump, smallestConnection, type ConnectionAdvice } from './sizing';
import type { ClimateYear, HeatPump, PeakshavingInput, SimulationSeries } from './types';

/** Ontwerpbuitentemperatuur waarop het vermogen van een lucht/water-warmtepomp wordt getoond [°C]. */
export const AIR_COLD_REFERENCE_C = -10;

/** Vermogen op het koudste moment: lucht bij −10 °C, water/water bij de laagste brontemperatuur van het jaar. */
export interface ColdCapacity {
  /** brontemperatuur van dat moment [°C] */
  sourceC: number;
  /** capaciteitsfactor t.o.v. het beoordelingspunt */
  factor: number;
}

export function coldCapacity(
  hp: Pick<HeatPump, 'source'>,
  prepared: Pick<PreparedYear, 'sourceC'>,
): ColdCapacity {
  if (hp.source === 'air')
    return { sourceC: AIR_COLD_REFERENCE_C, factor: capacityFactor(AIR_COLD_REFERENCE_C) };
  let min = Infinity;
  for (let t = 0; t < prepared.sourceC.length; t++) min = Math.min(min, prepared.sourceC[t]);
  return { sourceC: min, factor: sourceCapacityFactor(hp, min) };
}

/** Gewogen jaargemiddelde COP per gebruik: Σ Q / Σ (Q / COP); NaN als er geen levering is. */
export interface CopByUse {
  space: number;
  buffer: number;
  dhw: number;
}

export interface CopYear {
  /** laagste brontemperatuur [°C] */
  sourceMinC: number;
  /** brontemperatuur gewogen naar de warmtelevering van de warmtepomp [°C] */
  sourceMeanC: number;
  /** aanvoertemperatuur ruimteverwarming gewogen naar de levering [°C] */
  supplyMeanC: number;
  /** systeem-COP per gebruik (incl. bronpomp) */
  cop: CopByUse;
  /** warmte van de warmtepomp per gebruik [kWh/jaar] */
  heatKwh: CopByUse;
  /** elektriciteit [kWh/jaar]: compressor, bronpomp en bijstookelement */
  compressorKwh: number;
  pumpKwh: number;
  backupKwh: number;
}

/** Jaarcijfers van de COP uit de uurreeksen van een simulatie. */
export function copYear(
  hp: HeatPump,
  prepared: PreparedYear,
  s: SimulationSeries,
  tankTempC: number,
): CopYear {
  const tBuf = bufferChargeTemperature(hp);
  let qSpace = 0;
  let qBuf = 0;
  let qDhw = 0;
  let elSpace = 0;
  let elBuf = 0;
  let elDhw = 0;
  let compressor = 0;
  let pump = 0;
  let backup = 0;
  const f = hp.sourcePumpFraction;
  // elektrisch per kW warmte: compressor 1/COP_wp, bronpomp f·(1 − 1/COP_wp)
  const addEl = (q: number, copHp: number): void => {
    compressor += q / copHp;
    if (f > 0) pump += q * f * (1 - 1 / copHp);
  };
  let wSource = 0;
  let wSupply = 0;
  let min = Infinity;
  for (let t = 0; t < HOURS_PER_YEAR; t++) {
    const src = s.sourceC[t];
    min = Math.min(min, src);
    const qs = s.qSpaceHeating[t];
    const qb = s.qBufferCharge[t];
    const qd = s.qDhw[t];
    backup += s.qBackup[t];
    if (qs > 0) {
      qSpace += qs;
      elSpace += qs / prepared.copSpace[t];
      addEl(qs, heatPumpCop(hp, src, s.supplyC[t]));
      wSupply += qs * s.supplyC[t];
    }
    if (qb > 0) {
      qBuf += qb;
      elBuf += qb / prepared.copBuffer[t];
      addEl(qb, heatPumpCop(hp, src, tBuf));
    }
    if (qd > 0) {
      qDhw += qd;
      elDhw += qd / prepared.copDhw[t];
      addEl(qd, heatPumpCop(hp, src, tankTempC));
    }
    wSource += (qs + qb + qd) * src;
  }
  const qAll = qSpace + qBuf + qDhw;
  const ratio = (q: number, el: number): number => (el > 0 ? q / el : NaN);
  return {
    sourceMinC: min,
    sourceMeanC: qAll > 0 ? wSource / qAll : NaN,
    supplyMeanC: qSpace > 0 ? wSupply / qSpace : NaN,
    cop: { space: ratio(qSpace, elSpace), buffer: ratio(qBuf, elBuf), dhw: ratio(qDhw, elDhw) },
    heatKwh: { space: qSpace, buffer: qBuf, dhw: qDhw },
    compressorKwh: compressor,
    pumpKwh: pump,
    backupKwh: backup,
  };
}

/** Eén rij van de bronvergelijking: dezelfde invoer met een andere bron, WP automatisch gedimensioneerd. */
export interface SourceComparisonRow {
  source: HeatSource;
  /** de bron van de invoer */
  current: boolean;
  ratingLabel: string;
  /** P_th,min met de ingestelde buffer bij het beoordelingspunt van de bron; NaN als niet te bepalen [kW] */
  nominalKw: number;
  /** vermogen op het koudste moment (lucht −10 °C, water/water laagste brontemperatuur) [kW] */
  coldKw: number;
  coldSourceC: number;
  /** uur met de hoogste piek aan de meter, de brontemperatuur en de gemiddelde COP van de warmtepomp in dat uur */
  peakHour: number;
  sourceAtPeakC: number;
  outdoorAtPeakC: number;
  copAtPeak: number;
  /** warmte van de warmtepomp in dat uur [kW] */
  heatAtPeakKw: number;
  pElectricMaxKw: number;
  pGridMaxKw: number;
  exceedanceHours: number;
  scop: number;
  /** elektriciteit WP incl. bronpomp en bijstook [kWh/jaar] */
  electricityKwh: number;
  smallest: ConnectionAdvice;
}

function argmax(a: ArrayLike<number>): number {
  let best = -Infinity;
  let idx = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] > best) {
      best = a[i];
      idx = i;
    }
  }
  return idx;
}

/**
 * Bronvergelijking: de invoer doorgerekend met elk van de drie bronnen (standaardwaarden van die bron, de eigen
 * bronparameters voor de gekozen bron), in modus 'exceedance', met dezelfde buffer, batterij en aansluiting en een
 * automatisch gedimensioneerde warmtepomp (vervalt die, dan 3 × piekvermogen).
 */
export function compareSources(
  input: PeakshavingInput,
  climate: ClimateYear,
  pLimitKw: number,
  prepared: PreparedYear,
): SourceComparisonRow[] {
  const { building: b, buffer, battery, grid } = input;
  return HEAT_SOURCES.map((source) => {
    const current = source === input.heatPump.source;
    const hp = current ? input.heatPump : withSource(input, source).heatPump;
    const p = current ? prepared : prepareYear(b, hp, climate, prepared.qIdeal);
    const sized = sizeHeatPump(b, hp, buffer, climate, grid.allowedComfortLossH, p);
    const nominalKw = Number.isFinite(sized) ? sized : 3 * b.designLoadKw;
    const hpN = { ...hp, nominalKw };
    const run = simulate({ building: b, heatPump: hpN, buffer, battery, pLimitKw }, climate, {
      mode: 'exceedance',
      prepared: p,
    });
    const s = run.series!;
    const peakHour = argmax(s.pGrid);
    const heat = s.qSpaceHeating[peakHour] + s.qBufferCharge[peakHour] + s.qDhw[peakHour];
    const elHp = s.pElectric[peakHour] - s.qBackup[peakHour];
    const cold = coldCapacity(hp, p);
    const k = run.kpis;
    return {
      source,
      current,
      ratingLabel: HEAT_SOURCE_DEFS[source].ratingLabel,
      nominalKw: sized,
      coldKw: nominalKw * cold.factor,
      coldSourceC: cold.sourceC,
      peakHour,
      sourceAtPeakC: s.sourceC[peakHour],
      outdoorAtPeakC: s.outdoorC[peakHour],
      copAtPeak: elHp > 1e-9 ? heat / elHp : NaN,
      heatAtPeakKw: heat,
      pElectricMaxKw: k.pElectricMaxKw,
      pGridMaxKw: k.pGridMaxKw,
      exceedanceHours: k.exceedanceHours,
      scop: k.scop,
      electricityKwh: k.eElectricKwh + k.eBackupKwh,
      smallest: smallestConnection(
        { building: b, heatPump: hpN, buffer, battery },
        grid.heatPumpShare,
        climate,
        grid.allowedExceedanceH,
        p,
      ),
    };
  });
}

// Warmtebronnen van de warmtepomp (spec §5.2a): buitenlucht (lucht/water) of de bodem (water/water) via een gesloten
// bodemlus (gebruikelijk bij woningen) of een open WKO-bron (gebruikelijk bij kantoren). Gelijk aan BRON_DEFAULTS e.a.
// in tools/peakshaving_ref/peakshaving_ref.py.

/** 'air' = lucht/water; 'closedLoop' = water/water op een gesloten bodemlus; 'openLoop' = water/water op een WKO. */
export type HeatSource = 'air' | 'closedLoop' | 'openLoop';

export const HEAT_SOURCES: readonly HeatSource[] = ['air', 'closedLoop', 'openLoop'];

export interface HeatSourceDef {
  id: HeatSource;
  /** naam in zinnen en tabellen */
  label: string;
  /** soort warmtepomp */
  machine: string;
  /** beoordelingspunt van het nominale vermogen */
  ratingLabel: string;
  /** brontemperatuur van het beoordelingspunt [°C] */
  ratingSourceC: number;
  /** naam van de brontemperatuur in de UI */
  sourceTempName: string;
  /** standaard Carnot-rendement */
  carnotEfficiency: number;
  /** standaard sourceTempC: bodemlus = ongestoorde bodemtemperatuur; WKO = warme bron begin stookseizoen [°C] */
  sourceTempC: number;
  /** standaard sourceDropK: bodemlus = afkoeling bij aanhoudende vollast; WKO = daling over het stookseizoen [K] */
  sourceDropK: number;
  /** standaard bronpomp [kW elektrisch per kW onttrokken bronwarmte]; lucht 0 (ventilator zit in de COP) */
  sourcePumpFraction: number;
  /** geldige bereiken van de bronparameters (lucht: [0, 0]) */
  sourceTempRange: readonly [number, number];
  sourceDropRange: readonly [number, number];
  sourcePumpRange: readonly [number, number];
}

export const HEAT_SOURCE_DEFS: Record<HeatSource, HeatSourceDef> = {
  air: {
    id: 'air',
    label: 'buitenlucht',
    machine: 'lucht/water-warmtepomp',
    ratingLabel: 'A7/W35',
    ratingSourceC: 7,
    sourceTempName: 'buitentemperatuur',
    carnotEfficiency: 0.45,
    sourceTempC: 0,
    sourceDropK: 0,
    sourcePumpFraction: 0,
    sourceTempRange: [0, 0],
    sourceDropRange: [0, 0],
    sourcePumpRange: [0, 0],
  },
  closedLoop: {
    id: 'closedLoop',
    label: 'gesloten bodemlus',
    machine: 'water/water-warmtepomp op een gesloten bodemlus',
    ratingLabel: 'B0/W35',
    ratingSourceC: 0,
    sourceTempName: 'brinetemperatuur',
    carnotEfficiency: 0.5,
    sourceTempC: 10,
    sourceDropK: 12,
    sourcePumpFraction: 0.02,
    sourceTempRange: [6, 14],
    sourceDropRange: [4, 20],
    sourcePumpRange: [0, 0.1],
  },
  openLoop: {
    id: 'openLoop',
    label: 'WKO (open bron)',
    machine: 'water/water-warmtepomp op een WKO',
    ratingLabel: 'W10/W35',
    ratingSourceC: 10,
    sourceTempName: 'temperatuur warme bron',
    carnotEfficiency: 0.5,
    sourceTempC: 14,
    sourceDropK: 4,
    sourcePumpFraction: 0.03,
    sourceTempRange: [8, 20],
    sourceDropRange: [0, 8],
    sourcePumpRange: [0, 0.1],
  },
};

/** Water/water: capaciteit +2,5 % per K brontemperatuur t.o.v. het beoordelingspunt, geklemd. */
export const WATER_CAPACITY_SLOPE = 0.025;
export const WATER_CAPACITY_RANGE: readonly [number, number] = [0.7, 1.3];
/** Bodemlus: tijdconstanten van het boorgat (kort) en van de bodem rond de lus (seizoen) [h] en het aandeel "lang". */
export const LOOP_TAU_SHORT_H = 6;
export const LOOP_TAU_LONG_H = 720;
export const LOOP_LONG_SHARE = 0.5;
/** WKO: uurindex van het begin van het stookseizoen (1 augustus 00:00). */
export const AQUIFER_SEASON_START_HOUR = 5088;

/** Water/water (bodem) of lucht/water. */
export function isGroundSource(s: HeatSource): boolean {
  return s !== 'air';
}

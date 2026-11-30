// Warmtebron (spec §5.2a): lucht/water, gesloten bodemlus en WKO. Componenten (capaciteit, COP, bronpomp), de
// brontemperatuur tegen de Python-referentie, de invoer (normaliseren, wisselen, deellink) en de doorrekening
// (vermogen op het koudste moment, COP-jaarcijfers, bronvergelijking) en de weergavelaag van het tabblad COP.
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultInput, multiDwellingInput } from '../../src/concepts/peakshaving/data/defaults';
import { HEAT_SOURCE_DEFS, HEAT_SOURCES } from '../../src/concepts/peakshaving/data/heatSources';
import { analyze, type Analysis } from '../../src/concepts/peakshaving/model/analysis';
import { HOURS_PER_YEAR } from '../../src/concepts/peakshaving/model/building';
import { capacityFactor, cop } from '../../src/concepts/peakshaving/model/heatPump';
import {
  copBreakdown,
  heatPumpCop,
  sourceCapacityFactor,
  sourceTemperatureSeries,
  systemCop,
} from '../../src/concepts/peakshaving/model/heatSource';
import {
  groundSourceFor,
  normalizeInput,
  switchKind,
  withSource,
} from '../../src/concepts/peakshaving/model/input';
import { coldCapacityText } from '../../src/concepts/peakshaving/model/kpis';
import { prepareYear } from '../../src/concepts/peakshaving/model/simulate';
import type { HeatPump, PeakshavingInput } from '../../src/concepts/peakshaving/model/types';
import { decodeInput, encodeInput, sameInput } from '../../src/concepts/peakshaving/share';
import { coldestSourceHour, copHour, dailyCop } from '../../src/concepts/peakshaving/view/copView';
import { caseSetup, FIXTURE, refYear } from './helpers';

const hpOf = (source: HeatPump['source']): HeatPump =>
  withSource(defaultInput('residential'), source).heatPump;

describe('componenten water/water (spec §5.2a)', () => {
  it('capaciteit: +2,5 %/K t.o.v. het beoordelingspunt, begrensd op 0,70–1,30; lucht = de A7/W35-tabel', () => {
    expect(sourceCapacityFactor({ source: 'closedLoop' }, 0)).toBeCloseTo(1, 12);
    expect(sourceCapacityFactor({ source: 'closedLoop' }, 4)).toBeCloseTo(1.1, 12);
    expect(sourceCapacityFactor({ source: 'closedLoop' }, -6)).toBeCloseTo(0.85, 12);
    expect(sourceCapacityFactor({ source: 'closedLoop' }, -20)).toBeCloseTo(0.7, 12);
    expect(sourceCapacityFactor({ source: 'openLoop' }, 10)).toBeCloseTo(1, 12);
    expect(sourceCapacityFactor({ source: 'openLoop' }, 14)).toBeCloseTo(1.1, 12);
    expect(sourceCapacityFactor({ source: 'openLoop' }, 30)).toBeCloseTo(1.3, 12);
    for (const te of [-20, -10, -8.5, 0, 4.5, 7, 20]) {
      expect(sourceCapacityFactor({ source: 'air' }, te)).toBe(capacityFactor(te));
    }
  });

  it('COP water/water: Carnot zonder ontdooien, minimale lift 8 K, begrensd op 1,2–7,0', () => {
    const w = { source: 'closedLoop' as const, carnotEfficiency: 0.5 };
    expect(heatPumpCop(w, 0, 35)).toBeCloseTo((0.5 * 308.15) / 35, 12); // B0/W35 ≈ 4,402
    // geen ontdooidip bij 0 °C (lucht/water heeft daar factor 0,9)
    expect(heatPumpCop(w, 0, 45) / heatPumpCop(w, 0.0001, 45)).toBeCloseTo(1, 4);
    expect(heatPumpCop(w, 10, 35)).toBeCloseTo((0.5 * 308.15) / 25, 12); // W10/W35 ≈ 6,163
    expect(heatPumpCop(w, 30, 35)).toBe(7); // lift 5 → 8 K → 19,3 → geklemd
    expect(heatPumpCop({ ...w, carnotEfficiency: 0.35 }, -40, 75)).toBe(1.2); // 0,35 · 348,15 / 115 = 1,06
    // lucht: exact de bestaande COP-functie (de luchtcases blijven bit-gelijk)
    for (const [te, ts] of [
      [7, 35],
      [-7, 35],
      [-10, 58],
      [0, 45],
    ])
      expect(heatPumpCop({ source: 'air', carnotEfficiency: 0.45 }, te, ts)).toBe(cop(0.45, te, ts));
  });

  it('systeem-COP met bronpomp: 1 / (1/COP + f·(1 − 1/COP)); zonder bronpomp gelijk aan de WP-COP', () => {
    const hp = { source: 'closedLoop' as const, carnotEfficiency: 0.5, sourcePumpFraction: 0.02 };
    const c = heatPumpCop(hp, 0, 35);
    expect(systemCop(hp, 0, 35)).toBeCloseTo(1 / (1 / c + 0.02 * (1 - 1 / c)), 12);
    expect(systemCop({ ...hp, sourcePumpFraction: 0 }, 0, 35)).toBe(c);
    expect(systemCop({ source: 'air', carnotEfficiency: 0.45, sourcePumpFraction: 0 }, -7, 35)).toBe(
      cop(0.45, -7, 35),
    );
  });

  it('copBreakdown: elke stap klopt met de functies; compressor + bronpomp = 1 / COP_sys', () => {
    for (const source of HEAT_SOURCES) {
      const hp = hpOf(source);
      for (const [src, sup] of [
        [-8, 45],
        [2, 35],
        [12, 30],
        [30, 35],
      ]) {
        const b = copBreakdown(hp, src, sup);
        expect(b.copHeatPump).toBe(heatPumpCop(hp, src, sup));
        expect(b.copSystem).toBe(systemCop(hp, src, sup));
        expect(b.compressorPerKw + b.pumpPerKw).toBeCloseTo(1 / b.copSystem, 12);
        expect(b.liftUsedK).toBe(Math.max(sup - src, 8));
        if (b.clamped === null) expect(b.unclamped).toBeCloseTo(b.copHeatPump, 12);
        if (source === 'air') expect(b.pumpPerKw).toBe(0);
        else expect(b.defrost).toBe(1);
      }
    }
  });
});

describe('brontemperatuur (spec §5.2a)', () => {
  it('lucht: de buitentemperatuur', () => {
    const y = refYear('T5');
    const i = defaultInput('residential');
    const p = prepareYear(i.building, i.heatPump, y);
    expect(Array.from(p.sourceC)).toEqual(Array.from(y.T));
  });

  it('bodemlus bij aanhoudende vollast: bodemtemperatuur − afkoeling bij vollast', () => {
    const n = HOURS_PER_YEAR;
    const q = new Float64Array(n).fill(8);
    const s = sourceTemperatureSeries(
      { source: 'closedLoop', sourceTempC: 10, sourceDropK: 12 },
      8,
      new Float64Array(n),
      q,
      new Float64Array(n),
    );
    // (de seizoensterm is na één inregeljaar met τ = 720 h op 5·10⁻⁶ na ingeregeld)
    for (const t of [0, 1000, 8759]) expect(s[t]).toBeCloseTo(-2, 3);
    expect(s[8759]).toBeCloseTo(-2, 9);
  });

  it('WKO: begint op 1 augustus op de begintemperatuur en eindigt na een jaar onttrekken op begin − daling', () => {
    const n = HOURS_PER_YEAR;
    const s = sourceTemperatureSeries(
      { source: 'openLoop', sourceTempC: 14, sourceDropK: 4 },
      100,
      new Float64Array(n),
      new Float64Array(n).fill(50),
      new Float64Array(n),
    );
    expect(s[5088]).toBeCloseTo(14 - 4 / n, 9);
    expect(s[5087]).toBeCloseTo(10, 9);
    // tussendoor lineair in de onttrokken warmte
    expect(s[(5088 + n / 2 - 1) % n]).toBeCloseTo(12, 9);
  });

  it('gelijk aan de Python-referentie (laagste en gemiddelde brontemperatuur van de water/water-cases)', () => {
    const cases = FIXTURE.cases.filter((c) => c.wp.bron && c.wp.bron !== 'lucht');
    expect(cases.length).toBeGreaterThanOrEqual(8);
    for (const c of cases) {
      const { setup, climate } = caseSetup(c);
      const p = prepareYear(setup.building, setup.heatPump, climate);
      let min = Infinity;
      let sum = 0;
      for (const v of p.sourceC) {
        min = Math.min(min, v);
        sum += v;
      }
      expect(Math.abs(min - c.kpi.T_bron_min), `${c.naam} min`).toBeLessThanOrEqual(0.005);
      expect(Math.abs(sum / HOURS_PER_YEAR - c.kpi.T_bron_gem), `${c.naam} gem`).toBeLessThanOrEqual(0.005);
    }
  });
});

describe('invoer: bron kiezen, normaliseren en delen', () => {
  it('standaard lucht/water met bronparameters 0; een oude deellink zonder bron blijft lucht/water', () => {
    for (const use of ['residential', 'office'] as const) {
      const hp = normalizeInput(defaultInput(use)).heatPump;
      expect(hp).toMatchObject({ source: 'air', sourceTempC: 0, sourceDropK: 0, sourcePumpFraction: 0 });
      expect(hp.carnotEfficiency).toBe(0.45);
    }
    const old = { building: { use: 'residential' }, heatPump: { carnotEfficiency: 0.4 } };
    expect(normalizeInput(old).heatPump).toMatchObject({ source: 'air', carnotEfficiency: 0.4 });
  });

  it('withSource zet Carnot-rendement en bronparameters op de standaard van de bron; terug naar lucht zet ze op 0', () => {
    const i = defaultInput('residential');
    const g = withSource(i, 'closedLoop');
    const d = HEAT_SOURCE_DEFS.closedLoop;
    expect(g.heatPump).toMatchObject({
      source: 'closedLoop',
      carnotEfficiency: d.carnotEfficiency,
      sourceTempC: d.sourceTempC,
      sourceDropK: d.sourceDropK,
      sourcePumpFraction: d.sourcePumpFraction,
    });
    const w = withSource(g, 'openLoop');
    expect(w.heatPump).toMatchObject({
      source: 'openLoop',
      sourceTempC: 14,
      sourceDropK: 4,
      sourcePumpFraction: 0.03,
    });
    const back = withSource(w, 'air');
    expect(sameInput(back, normalizeInput(i))).toBe(true);
    expect(withSource(g, 'closedLoop')).toBe(g);
  });

  it('gebruikelijke bodembron: kantoor WKO, woningen gesloten bodemlus', () => {
    expect(groundSourceFor('office')).toBe('openLoop');
    expect(groundSourceFor('single')).toBe('closedLoop');
    expect(groundSourceFor('multi')).toBe('closedLoop');
  });

  it('bronparameters worden begrensd op het bereik van de bron; onbekende bron → lucht', () => {
    const raw = withSource(defaultInput('residential'), 'closedLoop') as unknown as Record<string, unknown>;
    const n = normalizeInput({
      ...raw,
      heatPump: { ...(raw.heatPump as object), sourceTempC: 99, sourceDropK: -5, sourcePumpFraction: 2 },
    });
    const r = HEAT_SOURCE_DEFS.closedLoop;
    expect(n.heatPump.sourceTempC).toBe(r.sourceTempRange[1]);
    expect(n.heatPump.sourceDropK).toBe(r.sourceDropRange[0]);
    expect(n.heatPump.sourcePumpFraction).toBe(r.sourcePumpRange[1]);
    expect(normalizeInput({ heatPump: { source: 'geothermie' } }).heatPump.source).toBe('air');
    // bij lucht/water zijn de bronparameters altijd 0
    expect(normalizeInput({ heatPump: { source: 'air', sourceTempC: 12 } }).heatPump.sourceTempC).toBe(0);
  });

  it('deellink: water/water komt terug, met eigen bronparameters', () => {
    const base = withSource(defaultInput('office'), 'openLoop');
    const i: PeakshavingInput = {
      ...base,
      heatPump: { ...base.heatPump, sourceTempC: 16, sourcePumpFraction: 0.04 },
    };
    const back = decodeInput(encodeInput(i))!;
    expect(sameInput(back, i)).toBe(true);
    expect(back.heatPump.source).toBe('openLoop');
  });

  it('een andere gebouwfunctie laadt de standaard (lucht/water)', () => {
    const g = withSource(defaultInput('residential'), 'closedLoop');
    expect(switchKind(g, 'office').heatPump.source).toBe('air');
  });
});

describe('doorrekening met een water/water-warmtepomp', () => {
  const y = () => refYear('T5');
  let air: Analysis;
  let loop: Analysis;
  let wko: Analysis;
  let multi: Analysis;
  beforeAll(() => {
    air = analyze(defaultInput('residential'), y());
    loop = analyze(withSource(defaultInput('residential'), 'closedLoop'), y());
    wko = analyze(withSource(defaultInput('office'), 'openLoop'), y());
    // met buffer en tapwater: alle drie de gebruiken in het rekenvoorbeeld
    const m = withSource(multiDwellingInput(), 'closedLoop');
    multi = analyze(
      { ...m, buffer: { ...m.buffer, volumeM3: 1 }, battery: { capacityKwh: 20, powerKw: null } },
      y(),
    );
  });

  it('vermogen op het koudste moment: lucht bij −10 °C, water/water bij de laagste brontemperatuur', () => {
    expect(air.capacityCold.sourceC).toBe(-10);
    expect(air.capacityCold.factor).toBeCloseTo(0.7, 12);
    const min = Math.min(...loop.main.series.sourceC);
    expect(loop.capacityCold.sourceC).toBe(min);
    expect(loop.capacityCold.factor).toBe(sourceCapacityFactor({ source: 'closedLoop' }, min));
    expect(loop.capacityCold.withBuffer).toBeCloseTo(loop.nominalKw * loop.capacityCold.factor, 9);
    expect(coldCapacityText(air)).toMatch(/^Bij −10 °C geleverd 7,4 kW \(A7\/W35 × 0,70\)$/);
    expect(coldCapacityText(loop)).toMatch(/^Bij brontemperatuur 1,4 °C geleverd .+ kW \(B0\/W35 × 1,0\d\)$/);
  });

  it('woning: de bodemlus heeft een kleinere machine, een lagere meterpiek en een hogere SCOP dan lucht/water', () => {
    expect(loop.nominalKw).toBeLessThan(0.8 * air.nominalKw);
    expect(loop.main.kpis.pGridMaxKw).toBeLessThan(air.main.kpis.pGridMaxKw);
    expect(loop.main.kpis.exceedanceHours).toBe(0);
    expect(loop.main.kpis.scop).toBeGreaterThan(air.main.kpis.scop + 0.4);
  });

  it('kantoor op een WKO past zonder maatregelen binnen 3×80 A (lucht/water: ruim 300 uur erboven)', () => {
    expect(wko.main.kpis.exceedanceHours).toBe(0);
    expect(wko.smallest.label).toBe('3×80 A');
    expect(wko.main.kpis.scop).toBeGreaterThan(5);
  });

  it('COP-jaarcijfers: compressor + bronpomp + bijstook = elektriciteit; bronpomp alleen bij water/water', () => {
    for (const a of [air, loop, wko, multi]) {
      const k = a.main.kpis;
      const y = a.cop.year;
      expect(y.compressorKwh + y.pumpKwh + y.backupKwh).toBeCloseTo(k.eElectricKwh + k.eBackupKwh, 3);
      expect(y.heatKwh.space + y.heatKwh.buffer + y.heatKwh.dhw).toBeCloseTo(
        k.eSpaceHeatKwh - k.eBufferOutKwh - k.eBackupKwh + k.eDhwHeatKwh + k.eBufferInKwh,
        3,
      );
    }
    expect(air.cop.year.pumpKwh).toBe(0);
    expect(loop.cop.year.pumpKwh).toBeGreaterThan(0);
    // laden op hogere temperatuur kost COP
    expect(multi.cop.year.cop.buffer).toBeLessThan(multi.cop.year.cop.space);
    expect(multi.cop.year.cop.dhw).toBeLessThan(multi.cop.year.cop.space);
  });

  it('bronvergelijking: drie bronnen, de gekozen bron gelijk aan de hoofdsimulatie (automatisch, zonder begrenzer)', () => {
    for (const a of [air, loop, wko, multi]) {
      const rows = a.cop.comparison;
      expect(rows.map((r) => r.source)).toEqual(['air', 'closedLoop', 'openLoop']);
      expect(rows.filter((r) => r.current)).toHaveLength(1);
      const cur = rows.find((r) => r.current)!;
      expect(cur.source).toBe(a.input.heatPump.source);
      expect(cur.nominalKw).toBe(a.sizing.withBuffer);
      expect(cur.pGridMaxKw).toBeCloseTo(a.main.kpis.pGridMaxKw, 9);
      expect(cur.exceedanceHours).toBe(a.main.kpis.exceedanceHours);
      expect(cur.smallest).toEqual(a.smallest);
      for (const r of rows) {
        expect(r.ratingLabel).toBe(HEAT_SOURCE_DEFS[r.source].ratingLabel);
        expect(Number.isFinite(r.copAtPeak)).toBe(true);
        if (a.input.battery.capacityKwh === 0)
          expect(r.heatAtPeakKw / r.copAtPeak).toBeCloseTo(r.pElectricMaxKw, 6);
        // warmte / COP in het piekuur aan de meter = elektrisch in dat uur; met een batterij hoeft dat niet het uur
        // van de hoogste WP-piek te zijn
        expect(r.heatAtPeakKw / r.copAtPeak).toBeLessThanOrEqual(r.pElectricMaxKw + 1e-9);
      }
    }
    // dezelfde rijen bij elke gekozen bron (op de eigen instellingen van de gekozen bron na)
    expect(loop.cop.comparison[0].pGridMaxKw).toBeCloseTo(air.main.kpis.pGridMaxKw, 9);
    expect(air.cop.comparison[1].scop).toBeCloseTo(loop.main.kpis.scop, 9);
  });
});

describe('weergavelaag tabblad COP', () => {
  let cases: Analysis[];
  beforeAll(() => {
    const m = withSource(multiDwellingInput(), 'closedLoop');
    cases = [
      analyze(defaultInput('residential'), refYear('T5')),
      analyze(withSource(defaultInput('office'), 'openLoop'), refYear('T5')),
      analyze({ ...m, buffer: { ...m.buffer, volumeM3: 1 } }, refYear('T5')),
    ];
  });

  it('rekenvoorbeeld: per gebruik warmte / COP; samen het elektrisch vermogen van de warmtepomp in dat uur', () => {
    for (const a of cases) {
      const s = a.main.series;
      const hours = [a.coldWeek.start, a.coldWeek.start + 7, coldestSourceHour(a), 4000, 8000];
      for (const t of hours) {
        const h = copHour(a, t);
        expect(h.columns[0].use).toBe('space');
        expect(h.columns.some((c) => c.use === 'buffer')).toBe(a.input.buffer.volumeM3 > 0);
        expect(h.columns.some((c) => c.use === 'dhw')).toBe(a.input.building.dhw.enabled);
        expect(h.electricKw).toBeCloseTo(s.pElectric[t] - s.qBackup[t], 6);
        expect(h.heatKw).toBeCloseTo(s.qSpaceHeating[t] + s.qBufferCharge[t] + s.qDhw[t], 9);
        for (const c of h.columns) expect(c.breakdown.sourceC).toBe(s.sourceC[t]);
        if (h.heatKw > 1e-6) expect(h.electricKwCopPlusHalf).toBeLessThan(h.electricKw);
      }
    }
  });

  it('laagste brontemperatuur: een uur met levering, nergens met levering kouder', () => {
    for (const a of cases) {
      const s = a.main.series;
      const t = coldestSourceHour(a);
      expect(s.qSpaceHeating[t] + s.qBufferCharge[t] + s.qDhw[t]).toBeGreaterThan(0);
      for (let k = 0; k < HOURS_PER_YEAR; k++) {
        if (s.qSpaceHeating[k] + s.qBufferCharge[k] + s.qDhw[k] > 1e-6)
          expect(s.sourceC[k]).toBeGreaterThanOrEqual(s.sourceC[t]);
      }
    }
  });

  it('daggemiddelden: 365 dagen, COP alleen op dagen met ruimteverwarming', () => {
    for (const a of cases) {
      const d = dailyCop(a);
      expect(d.sourceC).toHaveLength(365);
      expect(d.copSpace).toHaveLength(365);
      const s = a.main.series;
      for (let day = 0; day < 365; day++) {
        let q = 0;
        for (let t = day * 24; t < day * 24 + 24; t++) q += s.qSpaceHeating[t];
        if (q <= 1e-6) expect(d.copSpace[day]).toBeNull();
        else expect(d.copSpace[day]!).toBeGreaterThan(1);
      }
    }
  });
});

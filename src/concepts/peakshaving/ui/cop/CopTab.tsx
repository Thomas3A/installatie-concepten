// Tabblad COP (spec §7.5): hoe de COP ontstaat (rekenvoorbeeld voor het gekozen uur, per gebruik), hoe hij over het jaar
// verloopt en wat hij doet met de piek aan de meter, en de bronvergelijking lucht/water · bodemlus · WKO.
import { useMemo, useSyncExternalStore } from 'react';
import type uPlot from 'uplot';
import { fmt } from '../../../../core/format';
import { cssColor, UPlotChart, type ChartSeries } from '../../../../ui/charts/UPlotChart';
import { Formula } from '../../../../ui/MathText';
import { ScrollRegion } from '../../../../ui/ScrollRegion';
import u from '../../../../ui/ui.module.css';
import { HEAT_SOURCE_DEFS, type HeatSource } from '../../data/heatSources';
import type { Analysis } from '../../model/analysis';
import { formatHour, MONTH_START_HOUR, MONTH_SHORT } from '../../model/climate';
import { withSource } from '../../model/input';
import { connectionText } from '../../model/kpis';
import { useSelectedHour, useStore } from '../../store';
import { COP_TEXTS } from '../../texts';
import {
  coldestSourceHour,
  copHour,
  dailyCop,
  electricityAtScopPlusHalf,
  type CopColumn,
  type CopHour,
} from '../../view/copView';
import css from './Cop.module.css';

const COMPACT_BELOW_PX = 560;
const DAY_X = Array.from({ length: 365 }, (_, i) => i);
/** eerste dag van elke maand (ticks van de jaargrafiek) */
const MONTH_START_DAY = MONTH_START_HOUR.slice(0, 12).map((h) => h / 24);
const SOURCE_COLOR = '#0891b2';

function subscribeScheme(cb: () => void): () => void {
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  mq?.addEventListener?.('change', cb);
  return () => mq?.removeEventListener?.('change', cb);
}
function useDarkScheme(): boolean {
  return useSyncExternalStore(
    subscribeScheme,
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
    () => false,
  );
}

/** Getal voor KaTeX: decimale komma zonder extra spatie, gewoon minteken. */
function tex(x: number, digits: number): string {
  return fmt(x, digits).replace(',', '{,}').replace('−', '-');
}

/** De COP-som van ruimteverwarming in dit uur als formule met de getallen erin. */
function copFormula(c: CopColumn, air: boolean): string {
  const b = c.breakdown;
  const sup = tex(b.supplyC, 1);
  const src = b.sourceC < 0 ? `(${tex(b.sourceC, 1)})` : tex(b.sourceC, 1);
  const lift = b.liftK < b.liftUsedK ? `\\max(${sup} - ${src},\\,8)` : `${sup} - ${src}`;
  const defrost = air ? ` \\cdot ${tex(b.defrost, 2)}` : '';
  const clamp = b.clamped === 'max' ? ' \\to 7{,}0' : b.clamped === 'min' ? ' \\to 1{,}2' : '';
  let f =
    `COP_{wp} = ${tex(b.carnotEfficiency, 2)} \\cdot \\frac{${sup} + 273{,}15}{${lift}}${defrost}` +
    ` = ${tex(b.unclamped, 2)}${clamp}`;
  if (b.pumpFraction > 0) {
    const cw = tex(b.copHeatPump, 2);
    f +=
      ` \\qquad COP_{sys} = \\frac{1}{1/${cw} + ${tex(b.pumpFraction, 3)}\\,(1 - 1/${cw})}` +
      ` = ${tex(b.copSystem, 2)}`;
  }
  return f;
}

function HourTable({ h, air }: { h: CopHour; air: boolean }) {
  const t = COP_TEXTS;
  const cols = h.columns;
  const row = (label: string, cell: (c: CopColumn) => string, strong = false) => (
    <tr className={strong ? css.strongRow : undefined}>
      <th scope="row">{label}</th>
      {cols.map((c) => (
        <td key={c.use}>{cell(c)}</td>
      ))}
    </tr>
  );
  return (
    <ScrollRegion className={u.tableWrap} label={t.hourTableLabel}>
      <table className={`${u.table} ${css.table}`}>
        <thead>
          <tr>
            <th scope="col">{t.step}</th>
            {cols.map((c) => (
              <th scope="col" key={c.use}>
                {t.useLabel[c.use]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {row(t.rows.source, (c) => `${fmt(c.breakdown.sourceC, 1)} °C`)}
          {row(t.rows.supply, (c) => `${fmt(c.breakdown.supplyC, 1)} °C (${c.supplyNote})`)}
          {row(t.rows.lift, (c) =>
            c.breakdown.liftK < c.breakdown.liftUsedK
              ? `${fmt(c.breakdown.liftK, 1)} → 8,0 K`
              : `${fmt(c.breakdown.liftK, 1)} K`,
          )}
          {row(t.rows.carnot, (c) => fmt(c.breakdown.carnot, 2))}
          {row(t.rows.eta, (c) => `× ${fmt(c.breakdown.carnotEfficiency, 2)}`)}
          {air && row(t.rows.defrost, (c) => `× ${fmt(c.breakdown.defrost, 2)}`)}
          {row(
            t.rows.copHp,
            (c) =>
              fmt(c.breakdown.copHeatPump, 2) +
              (c.breakdown.clamped === 'max'
                ? ` ${t.clampedMax}`
                : c.breakdown.clamped === 'min'
                  ? ` ${t.clampedMin}`
                  : ''),
            true,
          )}
          {!air && row(t.rows.pump, (c) => `+ ${fmt(c.breakdown.pumpPerKw, 3)} kW/kW`)}
          {!air && row(t.rows.copSys, (c) => fmt(c.breakdown.copSystem, 2), true)}
          {row(t.rows.heat, (c) => `${fmt(c.heatKw, 2)} kW`)}
          {row(t.rows.electric, (c) => `${fmt(c.electricKw, 2)} kW`, true)}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function YearChart({ a }: { a: Analysis }) {
  const dark = useDarkScheme();
  const pal = useMemo(
    () => ({
      text: cssColor('--text', '#1c2229'),
      text2: cssColor('--text-2', '#55606c'),
      warm: cssColor('--warm', '#c2410c'),
    }),
    // `dark` als afhankelijkheid: bij een ander kleurschema de themakleuren opnieuw lezen
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dark],
  );
  const d = useMemo(() => dailyCop(a), [a]);
  const air = a.input.heatPump.source === 'air';
  const series: ChartSeries[] = [
    { label: 'Buitentemperatuur', color: pal.text2, width: 1, digits: 1 },
    ...(air
      ? []
      : [
          {
            label: COP_TEXTS.sourceSeries(a.input.heatPump.source),
            color: SOURCE_COLOR,
            width: 2,
            digits: 1,
          },
        ]),
    { label: 'Aanvoer (stooklijn)', color: pal.warm, width: 1.5, digits: 1 },
    { label: 'COP ruimteverwarming', color: pal.text, width: 2, scale: 'cop', digits: 2 },
  ];
  const data = (
    air ? [DAY_X, d.outdoorC, d.supplyC, d.copSpace] : [DAY_X, d.outdoorC, d.sourceC, d.supplyC, d.copSpace]
  ) as uPlot.AlignedData;
  const finite = d.copSpace.filter((v): v is number => v !== null);
  const copMax = Math.max(4, Math.ceil(Math.max(...finite, 0) + 0.5));
  return (
    <UPlotChart
      data={data}
      series={series}
      xKind="custom"
      xFormat={(v) => {
        const h = Math.round(v) * 24;
        const m = MONTH_START_HOUR.findIndex((s, i) => h >= s && h < (MONTH_START_HOUR[i + 1] ?? Infinity));
        return `${Math.round(v) - MONTH_START_DAY[m] + 1} ${MONTH_SHORT[m]}`;
      }}
      xTickFormat={(v) => {
        const m = MONTH_START_DAY.indexOf(v);
        return m >= 0 ? MONTH_SHORT[m] : '';
      }}
      xSplits={() => MONTH_START_DAY}
      xLabel={COP_TEXTS.yearX}
      axes={[
        { scale: 'y', label: 'Temperatuur [°C]' },
        { scale: 'cop', label: 'COP [-]', side: 1, grid: false },
      ]}
      scales={{ x: { time: false, range: [0, 364] }, cop: { range: [0, copMax] } }}
      height={280}
      ariaLabel={COP_TEXTS.yearAria}
      exportName="peakshaving-cop-jaar"
      exportTitle={`COP over het jaar — klimaatjaar ${a.climateShort}`}
      exportLabel="COP over het jaar"
      compactBelow={COMPACT_BELOW_PX}
    />
  );
}

function ComparisonTable({ a }: { a: Analysis }) {
  const update = useStore((st) => st.update);
  const t = COP_TEXTS;
  const rows = a.cop.comparison;
  const kwd = a.input.building.designLoadKw >= 50 ? 0 : 1;
  const pd = a.pLimitKw >= 20 ? 1 : 2;
  return (
    <ScrollRegion className={u.tableWrap} label={t.compareLabel}>
      <table className={`${u.table} ${css.table}`}>
        <thead>
          <tr>
            <th scope="col">{t.compareCols.source}</th>
            <th scope="col">{t.compareCols.nominal}</th>
            <th scope="col">{t.compareCols.cold}</th>
            <th scope="col">{t.compareCols.atPeak}</th>
            <th scope="col">{t.compareCols.copPeak}</th>
            <th scope="col">{t.compareCols.pEl}</th>
            <th scope="col">{t.compareCols.pGrid}</th>
            <th scope="col">{t.compareCols.hours}</th>
            <th scope="col">{t.compareCols.smallest}</th>
            <th scope="col">SCOP</th>
            <th scope="col">{t.compareCols.kwh}</th>
            <th scope="col">
              <span className={css.srOnly}>{t.compareCols.action}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const def = HEAT_SOURCE_DEFS[r.source];
            const air = r.source === 'air';
            return (
              <tr key={r.source} className={r.current ? css.currentRow : undefined}>
                <th scope="row">
                  {t.sourceName(r.source)}
                  {r.current && <span className={css.badge}>{t.current}</span>}
                </th>
                <td>
                  {Number.isFinite(r.nominalKw) ? `${fmt(r.nominalKw, kwd)} kW` : t.notSizable}
                  <span className={css.sub}>{def.ratingLabel}</span>
                </td>
                <td>
                  {fmt(r.coldKw, kwd)} kW
                  <span className={css.sub}>
                    {air ? `bij ${fmt(r.coldSourceC, 0)} °C` : `bron ${fmt(r.coldSourceC, 1)} °C`}
                  </span>
                </td>
                <td>
                  {air ? `${fmt(r.outdoorAtPeakC, 1)} °C` : `${fmt(r.sourceAtPeakC, 1)} °C`}
                  <span className={css.sub}>
                    {air ? t.outdoorWord : `buiten ${fmt(r.outdoorAtPeakC, 1)} °C`}
                  </span>
                </td>
                <td>{fmt(r.copAtPeak, 2)}</td>
                <td>{fmt(r.pElectricMaxKw, pd)} kW</td>
                <td
                  className={
                    Number.isFinite(a.pLimitKw)
                      ? r.pGridMaxKw <= a.pLimitKw + 1e-6
                        ? u.cellOk
                        : u.cellErr
                      : undefined
                  }
                >
                  {fmt(r.pGridMaxKw, pd)} kW
                </td>
                <td>{fmt(r.exceedanceHours, 0)}</td>
                <td>{connectionText(r.smallest)}</td>
                <td>{fmt(r.scop, 2)}</td>
                <td>{fmt(r.electricityKwh, 0)}</td>
                <td>
                  {r.current ? (
                    '—'
                  ) : (
                    <button
                      type="button"
                      className={`${u.btn} ${u.btnSmall}`}
                      onClick={() => update((i) => withSource(i, r.source as HeatSource))}
                      aria-label={t.chooseAria(r.source)}
                    >
                      {t.choose}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function CopView({ a, hour }: { a: Analysis; hour: number }) {
  const scrub = useStore((st) => st.scrubHour);
  const setScrubHour = useStore((st) => st.setScrubHour);
  const t = COP_TEXTS;
  const hp = a.input.heatPump;
  const air = hp.source === 'air';
  const h = useMemo(() => copHour(a, hour), [a, hour]);
  const coldest = useMemo(() => coldestSourceHour(a), [a]);
  const y = a.cop.year;
  const k = a.main.kpis;
  const space = h.columns[0];
  const elYear = k.eElectricKwh + k.eBackupKwh;
  const elBetter = electricityAtScopPlusHalf(a);
  const pd = a.pLimitKw >= 20 ? 1 : 2;

  return (
    <div className={css.cop}>
      <p className={`${u.hint} ${css.lead}`}>{t.lead(HEAT_SOURCE_DEFS[hp.source].machine)}</p>

      <section aria-labelledby="ps-cop-hour" className={css.block}>
        <div className={css.head}>
          <h3 id="ps-cop-hour">{t.hourTitle(formatHour(hour, a.startWeekday))}</h3>
          <div className={u.seg} role="group" aria-label={t.hourButtons}>
            <button type="button" aria-pressed={scrub === null} onClick={() => setScrubHour(null)}>
              {t.peakHour}
            </button>
            <button type="button" aria-pressed={scrub === coldest} onClick={() => setScrubHour(coldest)}>
              {t.coldestHour(air)}
            </button>
          </div>
        </div>
        <p className={u.hint}>{t.hourNote(hp.source, h.outdoorC, h.sourceC)}</p>
        <div className={css.formula}>
          <Formula tex={copFormula(space, air)} />
        </div>
        <HourTable h={h} air={air} />
        <p className={css.effect}>
          {t.effect(h.heatKw, h.copMean, h.electricKw, h.backupKw, pd)}{' '}
          {t.effectGrid(h.gridKw, h.limitKw, pd)}{' '}
          {Number.isFinite(h.copMean) &&
            h.heatKw > 1e-6 &&
            t.effectBetter(h.electricKwCopPlusHalf, h.electricKw, pd)}
        </p>
      </section>

      <section aria-labelledby="ps-cop-year" className={css.block}>
        <h3 id="ps-cop-year">{t.yearTitle}</h3>
        <p className={`${u.hint} ${css.lead}`}>{t.yearLead(hp.source)}</p>
        <YearChart a={a} />
        <dl className={css.facts}>
          <div>
            <dt>{t.facts.source(air)}</dt>
            <dd>{t.facts.sourceValue(y.sourceMeanC, y.sourceMinC)}</dd>
          </div>
          <div>
            <dt>{t.facts.copByUse}</dt>
            <dd>{t.facts.copByUseValue(y.cop, y.heatKwh, k.scop)}</dd>
          </div>
          <div>
            <dt>{t.facts.electricity}</dt>
            <dd>{t.facts.electricityValue(y.compressorKwh, y.pumpKwh, y.backupKwh)}</dd>
          </div>
        </dl>
        <p className={css.effect}>{t.yearEffect(k.scop, elYear, elBetter)}</p>
      </section>

      <section aria-labelledby="ps-cop-compare" className={css.block}>
        <h3 id="ps-cop-compare">{t.compareTitle}</h3>
        <p className={`${u.hint} ${css.lead}`}>{t.compareLead}</p>
        <ComparisonTable a={a} />
      </section>
    </div>
  );
}

export function CopTab() {
  const a = useStore((st) => st.analysis);
  const hour = useSelectedHour();
  if (!a || hour === null) return <p className={u.hint}>{COP_TEXTS.waiting}</p>;
  return <CopView a={a} hour={hour} />;
}

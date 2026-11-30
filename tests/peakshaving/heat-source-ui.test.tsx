// @vitest-environment jsdom
// Warmtebron in de UI (spec §5.2a, §7.5): de keuze lucht/water · water/water in de Basis (bodemlus bij woningen, WKO
// bij kantoor), het bodemsysteem en de bronparameters in Meer instellingen › Warmtepomp, de chip in de ingeklapte
// strook en het tabblad COP (rekenvoorbeeld, jaargrafiek en bronvergelijking met "Kies").
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultInput } from '../../src/concepts/peakshaving/data/defaults';
import { analyze, type Analysis } from '../../src/concepts/peakshaving/model/analysis';
import type { Engine } from '../../src/concepts/peakshaving/model/engine';
import { normalizeInput, rangesOf, withSource } from '../../src/concepts/peakshaving/model/input';
import type { PeakshavingInput } from '../../src/concepts/peakshaving/model/types';
import { configureEngine, useStore } from '../../src/concepts/peakshaving/store';
import { stripChips } from '../../src/concepts/peakshaving/ui/basis/BasisStrip';
import { HeatPumpMoreField, SourceField } from '../../src/concepts/peakshaving/ui/basis/fields';
import { CopTab } from '../../src/concepts/peakshaving/ui/cop/CopTab';
import { refYear } from './helpers';

vi.mock('uplot', () => {
  class FakePlot {
    over = document.createElement('div');
    ctx = { canvas: document.createElement('canvas') };
    cursor = { idx: null };
    series = [];
    constructor(_opts: unknown, _data: unknown, el: HTMLElement) {
      el.appendChild(this.over);
    }
    setData(): void {}
    setSize(): void {}
    setScale(): void {}
    setSeries(): void {}
    redraw(): void {}
    destroy(): void {}
    posToVal(): number {
      return 0;
    }
    valToPos(): number {
      return 0;
    }
    static paths = { stepped: () => undefined, bars: () => undefined, linear: () => undefined };
  }
  return { default: FakePlot };
});

beforeAll(() => {
  class RO {
    observe(): void {}
    disconnect(): void {}
    unobserve(): void {}
  }
  (globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
});

const st = () => useStore.getState();
const initial = st();
const idleEngine = (): Engine =>
  ({ handle: async () => {}, climate: async () => Promise.reject(new Error('niet nodig')) }) as Engine;

function load(input: PeakshavingInput, analysis: Analysis | null = null): void {
  const i = normalizeInput(input);
  act(() => useStore.setState({ input: i, ranges: rangesOf(i), analysis, scrubHour: null }));
}

beforeEach(() => {
  localStorage.clear();
  configureEngine({ mainThread: true, createEngine: idleEngine });
  useStore.setState({
    input: initial.input,
    ranges: initial.ranges,
    analysis: null,
    scrubHour: null,
    undo: null,
  });
});

afterEach(() => {
  cleanup();
  configureEngine();
});

describe('Basis: warmtebron', () => {
  it('woning: lucht/water of water/water (bodemlus); kiezen zet de standaard van de bodemlus', () => {
    load(defaultInput('residential'));
    render(<SourceField />);
    const group = screen.getByRole('group', { name: /Warmtebron/ });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Lucht/water', 'Water/water (bodemlus)']);
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    act(() => fireEvent.click(buttons[1]));
    expect(st().input.heatPump).toMatchObject({
      source: 'closedLoop',
      carnotEfficiency: 0.5,
      sourceTempC: 10,
    });
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Lucht/water' })));
    expect(st().input.heatPump).toMatchObject({ source: 'air', carnotEfficiency: 0.45, sourceTempC: 0 });
  });

  it('kantoor: water/water is een WKO', () => {
    load(defaultInput('office'));
    render(<SourceField />);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Water/water (WKO)' })));
    expect(st().input.heatPump.source).toBe('openLoop');
  });

  it('Meer instellingen › Warmtepomp: bodemsysteem en bronparameters alleen bij water/water', () => {
    load(defaultInput('residential'));
    const { rerender } = render(<HeatPumpMoreField />);
    expect(screen.queryByLabelText('Bodemsysteem')).toBeNull();
    load(withSource(defaultInput('residential'), 'closedLoop'));
    rerender(<HeatPumpMoreField />);
    expect(screen.getByLabelText('Bodemtemperatuur')).toBeTruthy();
    expect(screen.getByLabelText('Afkoeling bij vollast')).toBeTruthy();
    expect((screen.getByLabelText('Bronpomp') as HTMLInputElement).value).toBe('2,0');
    // naar een WKO: andere velden en de standaard van de WKO
    const select = screen.getByLabelText('Bodemsysteem') as HTMLSelectElement;
    act(() => fireEvent.change(select, { target: { value: 'openLoop' } }));
    expect(st().input.heatPump).toMatchObject({ source: 'openLoop', sourceTempC: 14, sourceDropK: 4 });
    rerender(<HeatPumpMoreField />);
    expect(screen.getByLabelText('Warme bron (begin seizoen)')).toBeTruthy();
    expect(screen.getByLabelText('Daling over het seizoen')).toBeTruthy();
  });

  it('ingeklapte strook: een chip voor de warmtebron alleen bij water/water', () => {
    expect(stripChips(normalizeInput(defaultInput('residential'))).some((c) => c.key === 'source')).toBe(
      false,
    );
    const chip = stripChips(withSource(defaultInput('office'), 'openLoop')).find((c) => c.key === 'source');
    expect(chip).toMatchObject({ label: 'Warmtebron', value: 'water/water · WKO', target: 'source' });
  });
});

describe('tabblad COP', () => {
  let loop: Analysis;
  beforeAll(() => {
    loop = analyze(withSource(defaultInput('residential'), 'closedLoop'), refYear('T5'));
  });

  it('plaatshouder zonder resultaat', () => {
    render(<CopTab />);
    expect(screen.getByText(/COP-overzicht verschijnt/)).toBeTruthy();
  });

  it('rekenvoorbeeld met formule en stappen, jaarcijfers en de bronvergelijking', () => {
    load(loop.input, loop);
    render(<CopTab />);
    expect(screen.getByRole('heading', { name: /^Rekenvoorbeeld · / })).toBeTruthy();
    expect(document.querySelector('.katex')).toBeTruthy();
    // rekenvoorbeeld en bronvergelijking
    expect(screen.getAllByRole('table')).toHaveLength(2);
    for (const step of ['Brontemperatuur', 'Temperatuurlift', 'COP warmtepomp', 'COP incl. bronpomp'])
      expect(screen.getAllByRole('rowheader', { name: step }).length).toBeGreaterThan(0);
    // lucht/water-stap "Ontdooifactor" ontbreekt bij water/water
    expect(screen.queryByRole('rowheader', { name: 'Ontdooifactor' })).toBeNull();
    expect(screen.getByText(/bronpomp \d+ kWh/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Bronvergelijking' })).toBeTruthy();
    const current = screen.getByRole('rowheader', { name: /Bodemlus \(gesloten\)/ });
    expect(current.textContent).toMatch(/huidig/);
  });

  it('de uurknoppen kiezen het piekuur of het uur met de laagste brontemperatuur', () => {
    load(loop.input, loop);
    render(<CopTab />);
    const peak = screen.getByRole('button', { name: 'Piekuur koude week' });
    expect(peak.getAttribute('aria-pressed')).toBe('true');
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Laagste brontemperatuur' })));
    const h = st().scrubHour!;
    expect(loop.main.series.sourceC[h]).toBeCloseTo(Math.min(...loop.main.series.sourceC), 9);
    expect(screen.getByRole('button', { name: 'Laagste brontemperatuur' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('"Kies" in de bronvergelijking zet die bron', () => {
    load(loop.input, loop);
    render(<CopTab />);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Kies water/water met een WKO' })));
    expect(st().input.heatPump.source).toBe('openLoop');
  });
});

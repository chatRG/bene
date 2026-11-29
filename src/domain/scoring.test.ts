import { describe, expect, it } from 'vitest';
import { buildSeed, dateKey } from './seed';
import { mealsFor, sleepFor, stateWithWeekOfData } from './fixtures';
import { deriveDay, recentStrains, recoveryBaselineFor, sleepNeedFor } from './derive';
import { nutritionFor } from './scoring/nutrition';
import { stressSummary } from './scoring/load';
import { maxHrFor, zoneIndex, type ZoneConfig } from './scoring/zones';
import { biologicalAge, lifestyleYears, sumContributors, vo2MaxFromDays } from './scoring/biology';
import { ageFromBirthDate, stageTotals } from './math';
import { freshnessBand } from './scoring/load';
import { computeStrain, enrichImportedWorkout, strainFromTrimp, targetStrain, workoutZoneMinutesFromEnergy } from './scoring/strain';
import type { Workout } from './types';
import { baselineFromSessions, recoveryScore } from './scoring/recovery';
import { sleepNeedMinutes, sleepScore } from './scoring/sleep';
import { createBackup, parseBackup } from './backup';

const NOW = new Date('2026-11-14T13:20:00');
const TODAY = dateKey(NOW);

describe('a fresh install', () => {
  it('starts empty: no days, records, chats or routines', () => {
    const data = buildSeed(NOW);
    expect(data.dayOrder).toEqual([]);
    expect(Object.keys(data.days)).toHaveLength(0);
    expect(data.biomarkers).toEqual([]);
    expect(data.healthRecords).toEqual([]);
    expect(data.chats).toEqual([]);
    expect(data.routines).toEqual([]);
    expect(data.journalEntries).toEqual([]);
    expect(data.profile.name).toBe('');
    expect(data.profile.heightCm).toBe(0);
    expect(data.profile.weightKg).toBe(0);
  });

  it('still ships the default settings and habit tags', () => {
    const data = buildSeed(NOW);
    expect(data.settings.onboarded).toBe(false);
    expect(data.settings.theme).toBe('system');
    expect(data.journalTags.length).toBeGreaterThan(0);
  });
});

describe('a logged week', () => {
  it('scores sleep from the stage blocks', () => {
    const data = stateWithWeekOfData(NOW);
    const d = deriveDay(data, TODAY, NOW);
    expect(d.sleepScore?.status).toBe('scored');
    expect(d.sleepScore?.score).toBe(85);

    const sleep = data.days[TODAY].sleep!;
    const totals = stageTotals(sleep);
    const stageSum = sleep.stages.reduce((sum, block) => sum + (block.endMin - block.startMin), 0);
    expect(totals.inBedMin).toBe(stageSum);
    expect(totals.asleepMin).toBe(stageSum - totals.awakeMin);
  });

  it('maps a flat week to the neutral recovery anchor', () => {
    const d = deriveDay(stateWithWeekOfData(NOW), TODAY, NOW);
    expect(d.recovery.status).toBe('scored');
    expect(d.recovery.score).toBe(58);
    expect(Math.round(d.strain.score)).toBe(50);
    expect(d.strain.target).toBe(62);
  });

  it('does not use stage-less imported sleep to unlock Recovery', () => {
    const data = stateWithWeekOfData(NOW);
    for (const date of data.dayOrder) {
      data.days[date] = { ...data.days[date], sleep: { ...data.days[date].sleep!, staged: false } };
    }
    const d = deriveDay(data, TODAY, NOW);
    expect(d.recovery.status).toBe('insufficient');
    expect(d.recovery.reason).toMatch(/two complete nights/i);
  });

  it('does not report a 0 stress reading when no stress samples exist', () => {
    const result = stressSummary([], { daysOfBaseline: 60, sleepScore: 80 });
    expect(result.status).toBe('calibrating');
  });

  it('takes the recovery baseline from the last four weeks, not the last seven rows', () => {
    const data = stateWithWeekOfData(NOW);
    const missing = data.dayOrder[2];
    delete data.days[missing];
    const ancient = '2025-01-01';
    data.days[ancient] = { ...data.days[TODAY], sleep: { ...data.days[TODAY].sleep!, hrvMs: 99, rhrBpm: 40 } };
    data.dayOrder.push(ancient);

    const baseline = recoveryBaselineFor(data, TODAY);

    expect(baseline.nights).toBe(5);
    expect(baseline.hrvMs).toBeLessThan(80);
    expect(baseline.rhrBpm).toBeGreaterThan(45);
  });

  it('moves Recovery when overnight HRV falls and resting HR rises', () => {
    const data = stateWithWeekOfData(NOW);
    data.days[TODAY] = {
      ...data.days[TODAY],
      sleep: { ...data.days[TODAY].sleep!, hrvMs: 30, rhrBpm: 62 },
    };
    const d = deriveDay(data, TODAY, NOW);
    expect(d.recovery.status).toBe('scored');
    expect(d.recovery.score).toBeLessThan(40);
    const hrv = d.recovery.components.find((c) => c.key === 'hrv');
    const rhr = d.recovery.components.find((c) => c.key === 'rhr');
    expect(hrv?.score).toBeLessThan(35);
    expect(rhr?.score).toBeLessThan(35);
  });

  it('uses the activity status that applied on a historical day', () => {
    const data = stateWithWeekOfData(NOW);
    const yesterday = data.dayOrder[data.dayOrder.length - 2];
    const activeTarget = deriveDay(data, yesterday, NOW).strain.target;
    data.activityEvents = [
      {
        id: 'act-sick',
        status: 'sick',
        until: null,
        at: `${TODAY}T08:00:00.000Z`,
        note: 'Flu',
      },
    ];
    data.settings.activityStatus = 'sick';
    expect(deriveDay(data, yesterday, NOW).strain.target).toBe(activeTarget);
  });

  it('adds up the logged meals into a nutrition score', () => {
    const n = nutritionFor(mealsFor(TODAY), [], 2610);
    expect(n.totals.calories).toBe(2304);
    expect(n.totals.proteinG).toBe(184);
    expect(n.macroPercents).toEqual({ fat: 25, carbs: 42, protein: 32 });
    expect(n.status).toBe('scored');
    expect(n.score).toBe(88);
    expect(n.netEnergy).toBe(-306);
  });

  it('makes the biological-age contributors add up to the headline delta', () => {
    const data = stateWithWeekOfData(NOW);
    const days = data.dayOrder.map((d) => data.days[d]);
    const bio = biologicalAge({
      profile: data.profile,
      chronologicalAge: 28,
      days,
      biomarkers: data.biomarkers,
      vo2max: vo2MaxFromDays(days),
      today: TODAY,
      lastLabDaysAgo: 3,
    });
    expect(bio.status).toBe('scored');
    expect(sumContributors(bio.contributors)).toBe(bio.deltaYears);
  });
});

describe('published invariants', () => {
  it('maps 60% of HR max to Z2', () => {
    // Tanaka at age 30 is 187 bpm: 60% is 112.2, so 112 is still Z1 and 113 is Z2.
    const config = { method: 'maxHr' as const, age: 30, restingHr: 55, manualMaxHr: 0, lactateThresholdHr: 0 } as ZoneConfig;
    expect(maxHrFor(config)).toBe(187);
    expect(zoneIndex(113, config)).toBe(2);
    expect(zoneIndex(112, config)).toBe(1);
    expect(zoneIndex(169, config)).toBe(5);
  });

  it('lets strain exceed 100 rather than clamping', () => {
    expect(strainFromTrimp(10000)).toBeGreaterThan(100);
    expect(strainFromTrimp(0)).toBe(0);
  });

  it('resolves the 75% muscle-freshness overlap to Recovered', () => {
    expect(freshnessBand(76, 3)).toBe('Recovered');
    expect(freshnessBand(75, 3)).toBe('Recovered');
    expect(freshnessBand(74, 3)).toBe('Fatigued');
    expect(freshnessBand(34, 3)).toBe('Depleted');
    expect(freshnessBand(90, 2)).toBe('Calibrating');
  });

  it('gates Recovery on two nights, sleep stages, HRV and RHR', () => {
    const data = stateWithWeekOfData(NOW);
    const d = deriveDay(data, TODAY, NOW);
    const baseline = {
      hrvMs: d.baselineHrv,
      hrvSpread: 8,
      rhrBpm: d.baselineRhr,
      rhrSpread: 3,
      rr: 14,
      rrSpread: 1,
      tempC: 36.4,
      nights: 28,
    };
    const base = {
      sleep: d.sleep,
      sleepScore: 85,
      stagedNights: 2,
      baseline,
      hasHrv: true,
      hasRhr: true,
    };
    // A flat week means identical nights, so the composite must still resolve
    // cleanly rather than dividing by a zero spread.
    expect(['scored', 'calibrating']).toContain(recoveryScore(base).status);
    expect(recoveryScore({ ...base, stagedNights: 1 }).status).toBe('insufficient');
    expect(recoveryScore({ ...base, hasHrv: false }).status).toBe('insufficient');
    expect(recoveryScore({ ...base, baseline: { ...baseline, nights: 3 } }).status).toBe('calibrating');
  });

  it('suppresses Sleep Score for a session without stages', () => {
    const sleep = { ...sleepFor(TODAY), stages: [] };
    expect(sleepScore(sleep, { age: 28, sex: 'male', needMin: 540 }).status).toBe('insufficient');
  });

  it('applies the documented nutrition penalties and dead bands', () => {
    const base = mealsFor(TODAY)[0];
    const mk = (patch: Partial<typeof base>) => [{ ...base, ...patch }];
    const sodiumSafe = nutritionFor(mk({ sodiumMg: 2000 }), [], 2500);
    const sodiumHigh = nutritionFor(mk({ sodiumMg: 2500 }), [], 2500);
    expect(sodiumSafe.contributors.find((c) => c.id === 'sodium')?.points).toBe(0);
    expect(sodiumHigh.contributors.find((c) => c.id === 'sodium')?.points).toBe(-5);
    const vegTarget = nutritionFor(mk({ vegGrams: 150 }), [], 2500);
    expect(vegTarget.contributors.find((c) => c.id === 'vegetables')?.points).toBe(10);
    const alcohol = nutritionFor(mk({ alcoholGrams: 14 }), [], 2500);
    expect(alcohol.contributors.find((c) => c.id === 'alcohol')?.points).toBe(-10);
  });

  it('refuses imported-only meals for the Nutrition Score', () => {
    const meals = mealsFor(TODAY).map((m) => ({ ...m, source: 'imported' as const }));
    expect(nutritionFor(meals, [], 2500).status).toBe('suppressed');
  });
});

describe('audit regressions', () => {
  it('returns null for an empty or impossible birth date', () => {
    expect(ageFromBirthDate('', '2026-11-14')).toBeNull();
    expect(ageFromBirthDate('2020-02-30', '2026-11-14')).toBeNull();
  });

  it('lowers the strain target when the user is sick', () => {
    expect(targetStrain(41, 50, 'active')).toBe(51);
    expect(targetStrain(41, 50, 'sick')).toBe(41);
  });

  it('does not invent a VO2 max or a fitness-age credit without measurements', () => {
    expect(vo2MaxFromDays([])).toBeNull();
    const noData = lifestyleYears([], 30, null);
    expect(noData.fitnessYears).toBeGreaterThan(-3.5);
  });

  it('does not score Recovery 100 when the baseline nights lack HRV and RHR', () => {
    // Six stage-only nights plus tonight with HRV: the old behaviour passed the
    // nights>=5 gate on nights the baseline could not z-score against and
    // saturated the logistic at 100.
    const stageOnly = (date: string) => {
      const s = sleepFor(date);
      return { ...s, hrvMs: null, rhrBpm: null, respiratoryRate: null, wristTempC: null };
    };
    const baseline = baselineFromSessions([0, 1, 2, 3, 4, 5].map((i) => stageOnly(`2026-11-${String(4 + i).padStart(2, '0')}`)));
    expect(baseline.nights).toBe(6);
    expect(baseline.hrvNights).toBe(0);
    const result = recoveryScore({
      sleep: sleepFor('2026-11-10'),
      sleepScore: 85,
      stagedNights: 7,
      baseline,
      hasHrv: true,
      hasRhr: true,
    });
    expect(result.status).toBe('calibrating');
    expect(result.reason).toContain('0 of 5 nights with HRV');
    expect(result.score).not.toBe(100);
  });

  it('drops a Recovery term whose baseline never measured it and renormalises', () => {
    const nights = [0, 1, 2, 3, 4, 5].map((i) => {
      const s = sleepFor(`2026-11-${String(4 + i).padStart(2, '0')}`);
      return { ...s, respiratoryRate: null, wristTempC: null };
    });
    const baseline = baselineFromSessions(nights);
    expect(baseline.rrNights).toBe(0);
    expect(baseline.tempNights).toBe(0);
    const result = recoveryScore({
      sleep: sleepFor('2026-11-10'),
      sleepScore: 85,
      stagedNights: 7,
      baseline,
      hasHrv: true,
      hasRhr: true,
    });
    expect(result.status).toBe('scored');
    expect(result.components.map((c) => c.key)).toEqual(['hrv', 'rhr', 'sleep']);
    expect(result.components.map((c) => c.weight)).toEqual([0.61, 0.22, 0.17]);
  });

  it('does not tax the Energy Bank for a night too short to score', () => {
    const short = { ...sleepFor(TODAY), stages: [{ stage: 'core' as const, startMin: 0, endMin: 40 }] };
    const withShort = stateWithWeekOfData(NOW);
    withShort.days[TODAY] = { ...withShort.days[TODAY], sleep: short };
    const withNone = stateWithWeekOfData(NOW);
    withNone.days[TODAY] = { ...withNone.days[TODAY], sleep: null };
    const shortDay = deriveDay(withShort, TODAY, NOW);
    expect(shortDay.sleepScore?.status).toBe('insufficient');
    // Neutral sleep credit: (60 − 50) × 0.5 over an empty stress exposure.
    expect(shortDay.stress.energyBank).toBe(77);
    expect(shortDay.stress.energyBank).toBe(deriveDay(withNone, TODAY, NOW).stress.energyBank);
  });

  it('scores an imported workout from the heart rate recorded inside it', () => {
    const data = stateWithWeekOfData(NOW);
    const yesterday = data.dayOrder[data.dayOrder.length - 2];
    const rec = data.days[yesterday];
    // Health-store workouts arrive with no zone buckets and no average HR.
    rec.workouts = [{ ...rec.workouts[0], imported: true, avgHr: null, maxHr: null, strain: 0, zoneMinutes: [0, 0, 0, 0, 0, 0] }];
    const start = new Date(rec.workouts[0].start);
    const startMin = start.getHours() * 60 + start.getMinutes();
    rec.metrics.hrSamples = [
      { minute: 100, bpm: 66 },
      { minute: startMin + 5, bpm: 138 },
      { minute: startMin + 20, bpm: 160 },
      { minute: startMin + 40, bpm: 148 },
      { minute: startMin + 50, bpm: 120 },
    ];

    const d = deriveDay(data, yesterday, NOW);

    expect(d.strain.unscored).toBe(false);
    expect(d.strain.score).toBeGreaterThan(0);
    expect(d.strain.activeTrimp).toBeGreaterThan(0);
  });

  it('estimates load from workout energy when no heart-rate stream exists', () => {
    const workout: Workout = {
      id: 'w-energy',
      kind: 'run',
      name: 'Run',
      date: TODAY,
      start: `${TODAY}T07:00:00.000Z`,
      durationMin: 60,
      distanceKm: 8,
      avgHr: null,
      maxHr: null,
      calories: 500,
      strain: 0,
      source: 'Ring',
      imported: true,
      zoneMinutes: [0, 0, 0, 0, 0, 0],
    };

    const zones = workoutZoneMinutesFromEnergy(workout, 70, 190);
    expect(zones).not.toBeNull();
    expect(zones!.reduce((sum, minutes) => sum + minutes, 0)).toBe(60);

    const enriched = enrichImportedWorkout(workout, [], 190, 70);
    expect(enriched.loadEstimated).toBe(true);
    expect(enriched.strain).toBeGreaterThan(0);

    const strain = computeStrain({
      workouts: [enriched],
      hrSamples: [],
      restingHr: 55,
      recovery: null,
      recentStrainAvg: 0,
      recentStrainRange: [],
      age: 30,
      maxHr: 190,
    });
    expect(strain.unscored).toBe(false);
    expect(strain.estimated).toBe(true);
    expect(strain.score).toBeGreaterThan(0);
  });

  it('scores a day with workout windows the same as computeStrain', () => {
    const data = stateWithWeekOfData(NOW);
    const yesterday = data.dayOrder[data.dayOrder.length - 2];
    const rec = data.days[yesterday];
    const workoutStart = new Date(rec.workouts[0].start);
    const startMin = workoutStart.getHours() * 60 + workoutStart.getMinutes();
    const inWindow = (m: number) => m >= startMin && m <= startMin + rec.workouts[0].durationMin;
    rec.metrics.hrSamples = [
      { minute: 100, bpm: 70 },
      { minute: startMin + 10, bpm: 160 }, // inside the logged window
      { minute: startMin + 30, bpm: 150 }, // inside the logged window
      { minute: 600, bpm: 95 },
      { minute: 900, bpm: 130 },
    ];
    const age = ageFromBirthDate(data.profile.birthDate, yesterday) ?? 30;
    const expected = computeStrain({
      workouts: rec.workouts,
      hrSamples: rec.metrics.hrSamples,
      restingHr: Math.round(recoveryBaselineFor(data, yesterday).rhrBpm || 55),
      recovery: null,
      recentStrainAvg: 0,
      recentStrainRange: [],
      age,
      maxHr: Math.round(208 - 0.7 * age),
    }).score;
    const strains = recentStrains(data, TODAY);
    expect(strains[strains.length - 1]).toBe(expected);
    // Skipping the window is part of the agreement: removing those samples
    // cannot change the score.
    rec.metrics.hrSamples = rec.metrics.hrSamples.filter((s) => !inWindow(s.minute));
    const strainsWithout = recentStrains(data, TODAY);
    expect(strainsWithout[strainsWithout.length - 1]).toBe(expected);
  });

  it('does not sum sleep debt over the whole history for a date off the timeline', () => {
    const data = stateWithWeekOfData(NOW);
    // Every night 252 min short of the goal: reading all of history as "the
    // last seven nights" would bottom out the debt term.
    for (const d of data.dayOrder) {
      data.days[d] = { ...data.days[d], sleep: { ...data.days[d].sleep!, stages: [{ stage: 'core' as const, startMin: 0, endMin: 180 }] } };
    }
    const future = '2027-01-01';
    const age = ageFromBirthDate(data.profile.birthDate, future) ?? 30;
    const noDebt = sleepNeedMinutes({
      age,
      sex: data.profile.sex,
      recentDebtMin: 0,
      yesterdayStrain: 0,
      sleepGoalMin: data.settings.sleepGoalMin,
    });
    expect(sleepNeedFor(data, future)).toBe(noDebt);
  });

  it('clamps the fitness-years term symmetrically at ±3.5', () => {
    expect(lifestyleYears([], 30, 100).fitnessYears).toBe(-3.5);
    expect(lifestyleYears([], 30, 0).fitnessYears).toBe(3.5);
  });
});

describe('backup', () => {
  it('round-trips a week of logged data', () => {
    const data = stateWithWeekOfData(NOW);
    const parsed = parseBackup(JSON.stringify(createBackup(data)));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.profile.name).toBe(data.profile.name);
      expect(Object.keys(parsed.data.days)).toHaveLength(data.dayOrder.length);
      expect(parsed.data.days[TODAY].meals).toHaveLength(data.days[TODAY].meals.length);
    }
  });

  it('rejects foreign or incomplete backups', () => {
    expect(parseBackup('not json').ok).toBe(false);
    expect(parseBackup(JSON.stringify({ app: 'other' })).ok).toBe(false);
    expect(parseBackup(JSON.stringify({ app: 'bene', version: 1, data: {} })).ok).toBe(false);
  });
});

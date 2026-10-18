// Tests for src/utils/mealPlanStints.ts (the builder's date chaining).
// Transpiles the TypeScript with the app's own compiler; no test runner needed.
//
// Usage: node scripts/meal-plan-stints-test.js   (from mobile/)
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const src = fs.readFileSync(path.join(__dirname, '../src/utils/mealPlanStints.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const m = { exports: {} };
new Function('module', 'exports', outputText)(m, m.exports);
const S = m.exports;

let passed = 0;
const fails = [];
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) passed++; else fails.push(`${name}\n  got  ${g}\n  want ${w}`);
};

eq('addDays forward', S.addDays('2026-10-30', 3), '2026-11-02');
eq('addDays across a year', S.addDays('2026-12-31', 1), '2027-01-01');
eq('addDays leap day', S.addDays('2028-02-28', 1), '2028-02-29');
eq('addDays backward', S.addDays('2026-03-01', -1), '2026-02-28');

eq('planEnd 30 days', S.planEnd('2026-11-01', 30), '2026-11-30');
eq('planEnd 1 day', S.planEnd('2026-11-01', 1), '2026-11-01');

eq('one stint takes the whole plan', S.chainStints('2026-11-01', 30, [{}]),
  [{ start_date: '2026-11-01', end_date: '2026-11-30', days: 30 }]);

// The handoff's worked example shape: A 10 days, B 10 days, C the rest of 30.
eq('three stints are contiguous and cover the plan', S.chainStints('2026-11-01', 30, [{ days: 10 }, { days: 10 }, {}]), [
  { start_date: '2026-11-01', end_date: '2026-11-10', days: 10 },
  { start_date: '2026-11-11', end_date: '2026-11-20', days: 10 },
  { start_date: '2026-11-21', end_date: '2026-11-30', days: 10 },
]);

eq('the last stint ignores its own days', S.chainStints('2026-11-01', 14, [{ days: 4 }, { days: 99 }]), [
  { start_date: '2026-11-01', end_date: '2026-11-04', days: 4 },
  { start_date: '2026-11-05', end_date: '2026-11-14', days: 10 },
]);

const over = S.chainStints('2026-11-01', 7, [{ days: 7 }, {}]);
eq('an overfull plan leaves the last stint with no days', over[1].days, 0);

eq('chaining across a month end', S.chainStints('2026-01-30', 6, [{ days: 3 }, {}]), [
  { start_date: '2026-01-30', end_date: '2026-02-01', days: 3 },
  { start_date: '2026-02-02', end_date: '2026-02-04', days: 3 },
]);

eq('split halves the remainder', S.splitForNewStint(30, [30]), [15]);
eq('split keeps earlier stints', S.splitForNewStint(30, [10, 20]), [10, 10]);
eq('split rounds up an odd remainder', S.splitForNewStint(7, [7]), [4]);
eq('split never goes below one day', S.splitForNewStint(5, [5, 0]), [5, 1]);

eq('min days floor is 3', S.stintMinDays({ min_days: 1 }), 3);
eq('min days uses the vendor minimum', S.stintMinDays({ min_days: '5' }), 5);
eq('min days default', S.stintMinDays({}), 3);

eq('localToday uses device-local date', S.localToday(new Date(2026, 9, 18, 23, 30)), '2026-10-18');
eq('earliestStart is two days out by default', S.earliestStart(48, new Date(2026, 9, 18, 9)), '2026-10-20');
eq('earliestStart rounds notice up to whole days', S.earliestStart(30, new Date(2026, 9, 18, 9)), '2026-10-20');

eq('fmtPlanDate is UTC-stable', S.fmtPlanDate('2026-10-20', 'en-GB', { weekday: true }), 'Tue 20 Oct');
eq('fmtPlanDate accepts a timestamp string', S.fmtPlanDate('2026-10-20T00:00:00.000Z', 'en-GB'), '20 Oct');

if (fails.length) {
  console.error(`${fails.length} failed, ${passed} passed\n\n${fails.join('\n\n')}`);
  process.exit(1);
}
console.log(`all ${passed} passed`);

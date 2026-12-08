// Sarcopenia classification per Asian Working Group for Sarcopenia (AWGS) 2019.
// Chen LK et al. J Am Med Dir Assoc. 2020;21(3):300-307.e2.
// Pure functions only (no DOM) so the logic can be tested on its own.
(function (root) {
  'use strict';

  var CUTOFFS = {
    calf: { M: 34, F: 33 },          // cm, case finding: below = positive
    sarcF: 4,                        // SARC-F total >= 4 = positive
    sarcCalF: 11,                    // SARC-CalF >= 11 = positive
    grip: { M: 28, F: 18 },          // kg, below = low muscle strength
    chairStand: 12,                  // s, five-time chair stand >= 12 = low performance
    gaitSpeed: 1.0,                  // m/s, 6-m usual gait speed < 1.0 = low performance
    sppb: 9,                         // SPPB <= 9 = low performance
    asmi: {                          // kg/m2, below = low muscle mass
      DXA: { M: 7.0, F: 5.4 },
      BIA: { M: 7.0, F: 5.7 }
    }
  };

  var SARC_F_ITEMS = ['sarcf_strength', 'sarcf_assist', 'sarcf_rise', 'sarcf_climb', 'sarcf_falls'];

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function ageOn(birthDate, onDate) {
    if (!birthDate) return null;
    var b = new Date(birthDate), d = onDate ? new Date(onDate) : new Date();
    if (isNaN(b) || isNaN(d)) return null;
    var age = d.getFullYear() - b.getFullYear();
    var m = d.getMonth() - b.getMonth();
    if (m < 0 || (m === 0 && d.getDate() < b.getDate())) age--;
    return age;
  }

  function bmi(weightKg, heightCm) {
    var w = num(weightKg), h = num(heightCm);
    if (!w || !h) return null;
    return Math.round((w / Math.pow(h / 100, 2)) * 10) / 10;
  }

  // Returns the SARC-F total, or null unless all five items are answered.
  function sarcFTotal(a) {
    var total = 0;
    for (var i = 0; i < SARC_F_ITEMS.length; i++) {
      var v = num(a[SARC_F_ITEMS[i]]);
      if (v === null) return null;
      total += v;
    }
    return total;
  }

  // sex: 'M' | 'F'. a: assessment measurements (see supabase/schema.sql).
  function evaluate(sex, a) {
    var r = {
      sarcF: sarcFTotal(a),
      sarcCalF: null,
      lowCalf: null,
      caseFinding: null,       // true = positive, false = negative, null = not done
      lowStrength: null,
      lowPerformance: null,
      lowMass: null,
      result: 'incomplete'
    };

    var calf = num(a.calf_cm);
    if (calf !== null) r.lowCalf = calf < CUTOFFS.calf[sex];
    if (r.sarcF !== null && r.lowCalf !== null) r.sarcCalF = r.sarcF + (r.lowCalf ? 10 : 0);

    var findings = [];
    if (r.lowCalf !== null) findings.push(r.lowCalf);
    if (r.sarcF !== null) findings.push(r.sarcF >= CUTOFFS.sarcF);
    if (r.sarcCalF !== null) findings.push(r.sarcCalF >= CUTOFFS.sarcCalF);
    if (findings.length) r.caseFinding = findings.indexOf(true) !== -1;

    var grip = num(a.grip_kg);
    if (grip !== null) r.lowStrength = grip < CUTOFFS.grip[sex];

    var chair = num(a.chair_stand_s), gait = num(a.gait_speed_ms), sppb = num(a.sppb);
    var perf = [];
    if (chair !== null) perf.push(chair >= CUTOFFS.chairStand);
    if (gait !== null) perf.push(gait < CUTOFFS.gaitSpeed);
    if (sppb !== null) perf.push(sppb <= CUTOFFS.sppb);
    if (perf.length) r.lowPerformance = perf.indexOf(true) !== -1;

    var asmi = num(a.asmi), method = a.asm_method;
    if (asmi !== null && CUTOFFS.asmi[method]) r.lowMass = asmi < CUTOFFS.asmi[method][sex];

    var weak = r.lowStrength === true, slow = r.lowPerformance === true;
    var functionTested = r.lowStrength !== null || r.lowPerformance !== null;

    if (r.lowMass !== null) {
      if (!r.lowMass) r.result = 'no_sarcopenia';
      else if (weak && slow) r.result = 'severe';
      else if (weak || slow) r.result = 'sarcopenia';
      else if (functionTested) r.result = 'low_mass_only';
      else r.result = 'incomplete';
    } else if (weak || slow) {
      r.result = 'possible';
    } else if (functionTested) {
      r.result = 'no_sarcopenia';
    } else if (r.caseFinding === true) {
      r.result = 'needs_assessment';
    } else if (r.caseFinding === false) {
      r.result = 'case_negative';
    }
    return r;
  }

  root.AWGS = {
    CUTOFFS: CUTOFFS,
    SARC_F_ITEMS: SARC_F_ITEMS,
    ageOn: ageOn,
    bmi: bmi,
    sarcFTotal: sarcFTotal,
    evaluate: evaluate
  };
})(typeof window !== 'undefined' ? window : globalThis);

// Sarcopenia classification per Asian Working Group for Sarcopenia (AWGS) 2025.
// Chen LK, et al. A focus shift from sarcopenia to muscle health in the Asian Working Group
// for Sarcopenia 2025 Consensus Update. Nat Aging. 2025;5(11):2164-2175.
//
// Key points of AWGS 2025 used here:
//   - Applies from age 50, with separate cut-offs for 50-64 and 65+.
//   - Screen (SARC-F, calf circumference, SARC-CalF, finger-ring test) -> handgrip strength.
//   - Sarcopenia = low grip strength + low muscle mass (DXA or BIA; ASM/height^2 or ASM/BMI).
//   - Physical performance (chair stand, gait speed, SPPB) is an outcome, not part of the diagnosis.
// Pure functions only (no DOM) so the logic can be tested on its own.
(function (root) {
  'use strict';

  // Cut-offs by age band. A value strictly below a "less than" cut-off is low;
  // chair stand and SPPB use "or more" / "or less" as noted.
  var CUTOFFS = {
    '50-64': {
      grip: { M: 34, F: 20 },                  // kg, below = low strength
      asmi: { DXA: { M: 7.2, F: 5.5 }, BIA: { M: 7.6, F: 5.7 } },       // ASM/height^2, kg/m2
      asmBmi: { DXA: { M: 0.80, F: 0.55 }, BIA: { M: 0.90, F: 0.63 } }, // ASM/BMI
      chairStand: 10,                          // s, >= = low performance
      gaitSpeed: 1.2,                          // m/s, below = low performance
      sppb: null                               // not set for 50-64
    },
    '65+': {
      grip: { M: 28, F: 18 },
      asmi: { DXA: { M: 7.0, F: 5.4 }, BIA: { M: 7.0, F: 5.7 } },
      asmBmi: { DXA: { M: 0.73, F: 0.52 }, BIA: { M: 0.83, F: 0.57 } },
      chairStand: 12,
      gaitSpeed: 1.0,
      sppb: 9                                  // <= = low performance
    }
  };

  var SCREEN = {
    calf: { M: 34, F: 33 },   // cm, below = positive
    sarcF: 4,                 // total >= 4 = positive
    sarcCalF: 11              // total >= 11 = positive
  };

  // Smallest change that matters clinically when retesting outcomes.
  var MEANINGFUL_CHANGE = { chairStand: 2.3, gaitSpeed: 0.1, sppb: 1 };

  // Daily protein target (g/kg/day) by age.
  var PROTEIN = { under65: { min: 1.6, max: null }, over65: { min: 1.2, max: 1.59 } };

  var SARC_F_ITEMS = ['sarcf_strength', 'sarcf_assist', 'sarcf_rise', 'sarcf_climb', 'sarcf_falls'];

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  function round(v, digits) {
    if (v === null) return null;
    var f = Math.pow(10, digits);
    return Math.round(v * f) / f;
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

  function band(age) {
    if (age === null || age === undefined) return null;
    if (age >= 65) return '65+';
    if (age >= 50) return '50-64';
    return 'under50';
  }

  function bmi(weightKg, heightCm) {
    var w = num(weightKg), h = num(heightCm);
    if (!w || !h) return null;
    return round(w / Math.pow(h / 100, 2), 1);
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

  // Protein target in g/day for a body weight, or null without weight.
  function proteinGrams(age, weightKg) {
    var w = num(weightKg);
    if (!w || age === null || age === undefined) return null;
    var p = age >= 65 ? PROTEIN.over65 : PROTEIN.under65;
    return { min: Math.round(p.min * w), max: p.max === null ? null : Math.round(p.max * w) };
  }

  // SPPB (Guralnik 1994) from its three parts. Each part is null until it can be scored;
  // total is null until all three are scored.
  //   Balance: side-by-side 10 s = 1; semi-tandem 10 s = 1; tandem 10 s = 2, 3-9.99 s = 1, < 3 s = 0.
  //            A position not held for 10 s ends the balance test.
  //   Gait 4 m (faster of 2): < 4.82 s = 4, 4.82-6.20 = 3, 6.21-8.70 = 2, > 8.70 = 1, unable = 0.
  //   Five chair stands: <= 11.19 s = 4, 11.20-13.69 = 3, 13.70-16.69 = 2, 16.70-60 = 1, > 60 or unable = 0.
  function sppbScore(a) {
    var s = { balance: null, gait: null, chair: null, total: null };
    var side = a.sppb_side_by_side, semi = a.sppb_semi_tandem, tandem = num(a.sppb_tandem_s);
    if (side === false) s.balance = 0;
    else if (side === true && semi === false) s.balance = 1;
    else if (side === true && semi === true && tandem !== null) s.balance = 2 + (tandem >= 10 ? 2 : tandem >= 3 ? 1 : 0);

    var gait = num(a.sppb_gait_s);
    if (a.sppb_gait_unable === true) s.gait = 0;
    else if (gait !== null) s.gait = gait < 4.82 ? 4 : gait <= 6.20 ? 3 : gait <= 8.70 ? 2 : 1;

    var chair = num(a.sppb_chair_s);
    if (a.sppb_chair_unable === true) s.chair = 0;
    else if (chair !== null) s.chair = chair < 11.20 ? 4 : chair < 13.70 ? 3 : chair < 16.70 ? 2 : chair <= 60 ? 1 : 0;

    if (s.balance !== null && s.gait !== null && s.chair !== null) s.total = s.balance + s.gait + s.chair;
    return s;
  }

  // SPPB total: 10-12 good lower-extremity function; <= 9 low physical performance;
  // <= 8 also meets the EWGSOP2 severe-sarcopenia criterion.
  function sppbBand(total) {
    if (total === null || total === undefined) return null;
    return total >= 10 ? 'good' : total === 9 ? 'low' : 'low_severe';
  }

  // Five-times sit-to-stand normative mean time by age decade (Bohannon 2006).
  function stsNorm(age) {
    if (age >= 60 && age < 70) return 11.4;
    if (age >= 70 && age < 80) return 12.6;
    if (age >= 80 && age < 90) return 14.8;
    return null;
  }

  // Appendicular skeletal muscle mass from InBody Segmental Lean Analysis: both arms + both legs.
  // Null unless all four limbs are given.
  var LIMBS = ['lean_right_arm_kg', 'lean_left_arm_kg', 'lean_right_leg_kg', 'lean_left_leg_kg'];
  function asmFromSegments(a) {
    var total = 0;
    for (var i = 0; i < LIMBS.length; i++) {
      var v = num(a[LIMBS[i]]);
      if (v === null) return null;
      total += v;
    }
    return round(total, 2);
  }

  // Best grip from either hand.
  function bestGrip(right, left) {
    var r = num(right), l = num(left);
    if (r === null && l === null) return null;
    return Math.max(r === null ? -Infinity : r, l === null ? -Infinity : l);
  }

  // sex: 'M' | 'F'. age: years at the assessment date. a: measurements (see supabase/schema.sql).
  function evaluate(sex, age, a) {
    var b = band(age);
    var c = CUTOFFS[b] || null;
    var r = {
      criteria: 'AWGS2025',
      band: b,
      sarcF: sarcFTotal(a),
      sarcCalF: null,
      lowCalf: null,
      fingerRingGap: a.finger_ring_gap === true ? true : a.finger_ring_gap === false ? false : null,
      caseFinding: null,      // true = positive, false = negative, null = not done
      lowStrength: null,
      lowMass: null,
      asmi: null,             // ASM/height^2 (entered, or derived from ASM and height)
      asmBmi: null,           // ASM/BMI (derived from ASM, weight and height)
      lowChairStand: null,
      lowGaitSpeed: null,
      lowSppb: null,
      lowPerformance: null,   // outcome only; does not change the result
      result: 'incomplete'
    };

    // Screening
    var calf = num(a.calf_cm);
    if (calf !== null) r.lowCalf = calf < SCREEN.calf[sex];
    if (r.sarcF !== null && r.lowCalf !== null) r.sarcCalF = r.sarcF + (r.lowCalf ? 10 : 0);
    var screens = [];
    if (r.lowCalf !== null) screens.push(r.lowCalf);
    if (r.sarcF !== null) screens.push(r.sarcF >= SCREEN.sarcF);
    if (r.sarcCalF !== null) screens.push(r.sarcCalF >= SCREEN.sarcCalF);
    if (r.fingerRingGap !== null) screens.push(r.fingerRingGap);
    if (screens.length) r.caseFinding = screens.indexOf(true) !== -1;

    // Muscle mass indices
    // ASM from InBody segmental lean mass (arms + legs) when not entered directly;
    // BMI as read off the device when given, else from weight and height.
    var height = num(a.height_cm), segAsm = asmFromSegments(a);
    var asm = num(a.asm_kg) !== null ? num(a.asm_kg) : segAsm;
    var bodyMass = num(a.bmi) !== null ? num(a.bmi) : bmi(a.weight_kg, a.height_cm);
    r.asmi = num(a.asmi);
    if (r.asmi === null && asm !== null && height) r.asmi = round(asm / Math.pow(height / 100, 2), 2);
    if (asm !== null && bodyMass) r.asmBmi = round(asm / bodyMass, 2);

    if (b === null) return r;                      // age unknown: cut-offs cannot be chosen
    if (b === 'under50') { r.result = 'not_applicable'; return r; }

    var grip = num(a.grip_kg);
    if (grip !== null) r.lowStrength = grip < c.grip[sex];

    var method = a.asm_method || (segAsm !== null ? 'BIA' : null);
    if (c.asmi[method]) {
      var massFlags = [];
      if (r.asmi !== null) massFlags.push(r.asmi < c.asmi[method][sex]);
      if (r.asmBmi !== null) massFlags.push(r.asmBmi < c.asmBmi[method][sex]);
      if (massFlags.length) r.lowMass = massFlags.indexOf(true) !== -1;
    }

    // Physical performance (outcome measures)
    var chair = num(a.chair_stand_s), gait = num(a.gait_speed_ms), sppb = num(a.sppb);
    if (chair !== null) r.lowChairStand = chair >= c.chairStand;
    if (gait !== null) r.lowGaitSpeed = gait < c.gaitSpeed;
    if (sppb !== null && c.sppb !== null) r.lowSppb = sppb <= c.sppb;
    var perf = [r.lowChairStand, r.lowGaitSpeed, r.lowSppb].filter(function (v) { return v !== null; });
    if (perf.length) r.lowPerformance = perf.indexOf(true) !== -1;

    // Diagnosis: grip strength first, then muscle mass.
    if (r.lowStrength === true) {
      if (r.lowMass === true) r.result = 'sarcopenia';
      else if (r.lowMass === false) r.result = 'low_strength_only';
      else r.result = 'possible';
    } else if (r.lowStrength === false) {
      if (r.lowMass === true) r.result = 'low_mass_only';
      else if (r.caseFinding === true) r.result = 'at_risk';
      else r.result = 'no_sarcopenia';
    } else if (r.caseFinding === true) {
      r.result = 'needs_assessment';
    } else if (r.caseFinding === false) {
      r.result = 'case_negative';
    }
    return r;
  }

  root.AWGS = {
    CUTOFFS: CUTOFFS,
    SCREEN: SCREEN,
    MEANINGFUL_CHANGE: MEANINGFUL_CHANGE,
    PROTEIN: PROTEIN,
    SARC_F_ITEMS: SARC_F_ITEMS,
    ageOn: ageOn,
    band: band,
    bmi: bmi,
    sarcFTotal: sarcFTotal,
    sppbScore: sppbScore,
    sppbBand: sppbBand,
    stsNorm: stsNorm,
    bestGrip: bestGrip,
    asmFromSegments: asmFromSegments,
    proteinGrams: proteinGrams,
    evaluate: evaluate
  };
})(typeof window !== 'undefined' ? window : globalThis);

/**
 * Sarcopenia Service → Google Sheets sync.
 *
 * Paste this into the Google Sheet's Extensions → Apps Script, set TOKEN, then
 * Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).
 * Supabase calls the web app URL (with ?token=...) on every insert, update and
 * delete in patients, assessments and physicians (see supabase/schema.sql), and
 * this script keeps one tab per table in step, one row per record keyed by id.
 */

// Shared secret; the same value goes at the end of the web app URL saved in Supabase.
const TOKEN = 'PASTE_TOKEN_HERE';

// Tab name, preferred column order, and lookup columns shown first (formulas).
const TABLES = {
  physicians: {
    tab: 'Physicians',
    first: ['name', 'active'],
    lookups: []
  },
  patients: {
    tab: 'Patients',
    first: ['code', 'first_name', 'last_name', 'age_years', 'age_recorded_on', 'sex', 'nationality', 'diagnosis',
            'physician_id', 'physician_other'],
    // Physician name from the Physicians tab, or the name typed under "Other".
    lookups: [{ header: 'Physician', formula: function (c) {
      return '=IFERROR(INDEX(Physicians!' + c('Physicians', 'name') + ':' + c('Physicians', 'name') +
        ', MATCH(' + c('Patients', 'physician_id') + '{r}, Physicians!' + c('Physicians', 'id') + ':' + c('Physicians', 'id') + ', 0)), ' +
        c('Patients', 'physician_other') + '{r})';
    } }]
  },
  assessments: {
    tab: 'Assessments',
    first: ['assessed_on', 'visit_type', 'result', 'grip_right_kg', 'grip_left_kg', 'grip_kg', 'sppb',
            'sppb_side_by_side', 'sppb_semi_tandem', 'sppb_tandem_s', 'sppb_gait_s', 'sppb_gait_unable',
            'sppb_chair_s', 'sppb_chair_unable', 'sixmwt_m', 'height_cm', 'weight_kg', 'bmi', 'smm_kg', 'fat_mass_kg',
            'lean_right_arm_kg', 'lean_left_arm_kg', 'lean_trunk_kg', 'lean_right_leg_kg', 'lean_left_leg_kg',
            'asm_kg', 'asmi', 'balance_upper', 'balance_lower', 'balance_upper_lower',
            'sarcf_strength', 'sarcf_assist', 'sarcf_rise', 'sarcf_climb', 'sarcf_falls', 'patient_id'],
    // HN and patient name from the Patients tab.
    lookups: [
      { header: 'HN', formula: function (c) { return lookupPatient(c, 'code'); } },
      { header: 'Patient', formula: function (c) { return lookupPatient(c, 'display_name'); } }
    ]
  }
};

function lookupPatient(c, field) {
  return '=IFERROR(INDEX(Patients!' + c('Patients', field) + ':' + c('Patients', field) +
    ', MATCH(' + c('Assessments', 'patient_id') + '{r}, Patients!' + c('Patients', 'id') + ':' + c('Patients', 'id') + ', 0)), "")';
}

function doPost(e) {
  if (!e || !e.parameter || e.parameter.token !== TOKEN || TOKEN === 'PASTE_TOKEN_HERE') return reply('forbidden');
  const msg = JSON.parse(e.postData.contents);
  const cfg = TABLES[msg.table];
  if (!cfg) return reply('ignored');

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // Make sure every tab exists so lookups can resolve, then apply the change.
    Object.keys(TABLES).forEach(function (t) { sheetFor(TABLES[t], t === msg.table ? msg.record || msg.old_record : null); });
    const sheet = sheetFor(cfg, msg.record || msg.old_record);
    if (msg.type === 'DELETE') removeRow(sheet, cfg, msg.old_record.id);
    else upsertRow(sheet, cfg, msg.record);
  } finally {
    lock.releaseLock();
  }
  return reply('ok');
}

// Returns the tab for a table, creating it and growing its header row to hold `record`'s fields.
function sheetFor(cfg, record) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(cfg.tab);
  const lookupHeaders = cfg.lookups.map(function (l) { return l.header; });
  if (!sheet) {
    sheet = book.insertSheet(cfg.tab);
    const header = lookupHeaders.concat(cfg.first, ['id']);
    sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  if (record) {
    const header = headerOf(sheet);
    const missing = Object.keys(record).filter(function (k) { return header.indexOf(k) === -1; });
    if (missing.length) sheet.getRange(1, header.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
  }
  return sheet;
}

function headerOf(sheet) {
  const width = Math.max(sheet.getLastColumn(), 1);
  return sheet.getRange(1, 1, 1, width).getValues()[0].map(String);
}

function rowOf(sheet, id) {
  const header = headerOf(sheet);
  const col = header.indexOf('id') + 1;
  const last = sheet.getLastRow();
  if (!col || last < 2) return -1;
  const ids = sheet.getRange(2, col, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return -1;
}

function upsertRow(sheet, cfg, record) {
  const header = headerOf(sheet);
  let row = rowOf(sheet, record.id);
  if (row === -1) row = sheet.getLastRow() + 1;
  const values = header.map(function (h) {
    const lookup = cfg.lookups.filter(function (l) { return l.header === h; })[0];
    if (lookup) return lookup.formula(columnLetter).replace(/\{r\}/g, row);
    const v = record[h];
    return v === null || v === undefined ? '' : v;
  });
  sheet.getRange(row, 1, 1, values.length).setValues([values]);
}

function removeRow(sheet, cfg, id) {
  const row = rowOf(sheet, id);
  if (row > 1) sheet.deleteRow(row);
}

// Column letter of `field` in tab `tab`, e.g. columnLetter('Patients', 'code') -> 'B'.
function columnLetter(tab, field) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
  if (!sheet) return 'A';
  const index = headerOf(sheet).indexOf(field) + 1;
  let n = index > 0 ? index : 1, s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function reply(text) {
  return ContentService.createTextOutput(text);
}

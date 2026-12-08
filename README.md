# Sarcopenia Service

เว็บแอปสำหรับนักกายภาพและบุคลากรการแพทย์ ใช้**คัดกรองและติดตามภาวะกล้ามเนื้อน้อย (Sarcopenia)** ตามเกณฑ์ **AWGS 2025** (Asian Working Group for Sarcopenia) ใช้ได้ทั้งภาษาไทยและอังกฤษ

Web app for clinicians to screen and follow up sarcopenia using the AWGS 2025 criteria. Thai / English.

## ทำอะไรได้บ้าง

- เจ้าหน้าที่สมัครเองได้ แต่ต้องรอผู้ดูแลอนุมัติก่อนจึงจะเห็นข้อมูลผู้ป่วย
- เมนู Admin (เฉพาะผู้ดูแล) มี 3 แท็บ: สรุปข้อมูล (จำนวนผู้ป่วย, ผลล่าสุด, การประเมินต่อเดือน, ดาวน์โหลด CSV), เจ้าหน้าที่, แพทย์
- แท็บเจ้าหน้าที่: อนุมัติทีละหลายคน, ไม่อนุมัติ, ระงับ, ตั้ง/ยกเลิกผู้ดูแล, ตั้งรหัสผ่านชั่วคราว
- เปลี่ยนรหัสผ่านของตัวเองได้ที่ "บัญชีของฉัน"
- ทะเบียนผู้ป่วย: HN (ตัวเลข 10 หลัก xx-xx-xxxxxx), ชื่อ, นามสกุล, อายุ (นับเพิ่มเองทุกปี), เพศ, แพทย์ PM&R, สัญชาติ, Diagnosis
- รายชื่อแพทย์ PM&R (เฉพาะผู้ดูแล): เพิ่ม แก้ชื่อ ซ่อน/แสดง รายชื่อเริ่มต้น 29 ท่านอยู่ใน schema.sql
- แบบประเมินที่แสดงผลทันทีขณะกรอก
  1. คัดกรอง: SARC-F
  2. แรงบีบมือ (ใช้วินิจฉัย)
  3. มวลกล้ามเนื้อ (ใช้วินิจฉัย): DXA หรือ BIA ใส่ ASM (กก.) และ/หรือ ASMI แอปคำนวณ ASM/ส่วนสูง² และ ASM/BMI ให้
  4. Physical performance: SPPB (balance, gait 4 m, five chair stands) + 6MWT (Optional)
- สรุปผลพร้อมคำแนะนำ และโปรแกรมออกกำลังกาย/โปรตีนที่คำนวณตามน้ำหนัก
- หน้าผู้ป่วย: กราฟแท่ง Outcome ทุกครั้งที่ประเมิน เลือกครั้งที่จะเปรียบเทียบได้ (เช่น ครั้งที่ 1 กับ 3) พร้อมแปลผลตาม MCID
- Handgrip แยกมือซ้าย/ขวา · SPPB กรอก 3 ส่วนแล้วคำนวณคะแนนให้ · มีการแปลผลแต่ละแบบทดสอบตามเอกสาร AWGS 2025
- BIA ตามใบผล InBody: Weight, BMI, Skeletal Muscle Mass, Body Fat Mass, Segmental Lean Analysis 5 ส่วน, Body Balance Evaluation 3 ส่วน (ASM และ ASMI คำนวณให้) · 6MWT (ไม่บังคับ)
- พิมพ์รายงานผลการประเมิน

## เกณฑ์ที่ใช้ (AWGS 2025)

ใช้กับผู้ที่อายุ **50 ปีขึ้นไป** แบ่งเกณฑ์เป็น 50–64 ปี และ 65 ปีขึ้นไป

**คัดกรอง** (ข้อใดข้อหนึ่งเป็นบวก = คัดกรองผลบวก): SARC-F ≥ 4 · รอบน่อง ชาย < 34 ซม. หญิง < 33 ซม. · SARC-CalF ≥ 11 · finger-ring test มีช่องว่าง

**วินิจฉัย**

| รายการ | ชาย 50–64 | หญิง 50–64 | ชาย 65+ | หญิง 65+ |
|---|---|---|---|---|
| แรงบีบมือ (กก.) | < 34 | < 20 | < 28 | < 18 |
| DXA, ASM/ส่วนสูง² (กก./ม.²) | < 7.2 | < 5.5 | < 7.0 | < 5.4 |
| BIA, ASM/ส่วนสูง² (กก./ม.²) | < 7.6 | < 5.7 | < 7.0 | < 5.7 |
| DXA, ASM/BMI | < 0.80 | < 0.55 | < 0.73 | < 0.52 |
| BIA, ASM/BMI | < 0.90 | < 0.63 | < 0.83 | < 0.57 |

**สมรรถภาพทางกาย** (ใช้ติดตามผล ไม่ใช้วินิจฉัย)

| รายการ | 50–64 ปี | 65+ ปี |
|---|---|---|
| ลุกนั่ง 5 ครั้ง | ≥ 10 วินาที | ≥ 12 วินาที |
| ความเร็วการเดิน 6 ม. | < 1.2 ม./วินาที | < 1.0 ม./วินาที |
| SPPB | ไม่มีเกณฑ์ | ≤ 9 |

**ผลลัพธ์**

| ผล | เงื่อนไข | สิ่งที่ทำต่อ |
|---|---|---|
| เสี่ยง (At risk) | คัดกรองบวก + แรงบีบมือปกติ | ออกกำลังกายแบบแรงต้าน + โปรตีน, วัดแรงบีบมือซ้ำทุกปี, ไม่ต้องตรวจ DXA/BIA |
| อาจมี (Possible sarcopenia) | แรงบีบมือต่ำ (ยังไม่ได้วัดมวลกล้ามเนื้อ) | เริ่มออกกำลังกายและโภชนาการ, ทดสอบซ้ำทุก 8–12 สัปดาห์, แนะนำ DXA/BIA |
| ยืนยัน (Sarcopenia) | แรงบีบมือต่ำ + มวลกล้ามเนื้อต่ำ | โปรแกรมผสมผสาน, ทดสอบซ้ำทุก 8–12 สัปดาห์ |

มวลกล้ามเนื้อถือว่า "ต่ำ" ถ้าค่าใดค่าหนึ่ง (ASM/ส่วนสูง² หรือ ASM/BMI) ต่ำกว่าเกณฑ์ ไม่มีระดับ "รุนแรง (severe)" ใน AWGS 2025 แล้ว

อ้างอิง: Chen LK, et al. *A focus shift from sarcopenia to muscle health in the Asian Working Group for Sarcopenia 2025 Consensus Update.* Nat Aging. 2025;5(11):2164-2175.

โค้ดคำนวณอยู่ที่ [js/awgs.js](js/awgs.js) และชุดทดสอบอยู่ที่ [tests/awgs.test.html](tests/awgs.test.html)

> ผลจากแอปใช้ประกอบการตัดสินใจทางคลินิกเท่านั้น ไม่ใช่การวินิจฉัยแทนแพทย์

## โครงสร้าง

| ไฟล์ | หน้าที่ |
|---|---|
| `index.html` | หน้าเว็บหลัก |
| `css/style.css` | หน้าตา (รองรับโหมดมืด) |
| `js/config.js` | ค่าเชื่อมต่อ Supabase |
| `js/i18n.js` | ข้อความภาษาไทย/อังกฤษ |
| `js/awgs.js` | สูตรคำนวณตามเกณฑ์ AWGS 2019 |
| `js/app.js` | หน้าจอทั้งหมดและการบันทึกข้อมูล |
| `supabase/schema.sql` | สร้างตารางและสิทธิ์ในฐานข้อมูล |
| `serve.ps1` | เปิดแอปในเครื่องเพื่อทดสอบ |
| `tests/` | ชุดทดสอบสูตร และหน้าทดลองด้วยข้อมูลจำลอง |

เป็นเว็บแบบ static (HTML/CSS/JavaScript ล้วน) ไม่ต้อง build ข้อมูลเก็บที่ [Supabase](https://supabase.com) และเปิดใช้ผ่าน GitHub Pages ได้

## ตั้งค่าครั้งแรก

### 1. สร้างฐานข้อมูล Supabase

1. สมัคร/ล็อกอินที่ https://supabase.com แล้วกด **New project**
2. Region เลือก **Southeast Asia (Singapore)**
3. เข้า **SQL Editor → New query** วางเนื้อหาทั้งหมดของ `supabase/schema.sql` แล้วกด **Run** (รันซ้ำได้ปลอดภัย ทุกครั้งที่ไฟล์นี้มีการแก้ไข)
4. Authentication → Sign In / Providers
   - **Allow new users to sign up**: เปิด
   - Email provider → **Confirm email**: ปิด (ผู้ดูแลอนุมัติแทน และอีเมลฟรีของ Supabase ส่งถึงเจ้าหน้าที่ทั่วไปไม่ได้)

### 2. ตั้งผู้ดูแลคนแรก

1. เปิดเว็บแอปแล้วกด **สมัครใช้งาน** ด้วยอีเมลของคุณ (จะขึ้นว่า "รอผู้ดูแลอนุมัติ")
2. SQL Editor รันคำสั่งนี้ (เปลี่ยนเป็นอีเมลของคุณ)

```sql
update public.staff set status = 'approved', role = 'admin' where email = 'you@example.com';
```

3. กลับไปที่แอป กด **ตรวจสอบอีกครั้ง** จะเห็นเมนู **เจ้าหน้าที่** ผู้ดูแลคนอื่น ๆ ให้สมัครเองแล้วคุณกด **อนุมัติ** และ **ตั้งเป็นผู้ดูแล** ในแอปได้เลย

### เจ้าหน้าที่ใหม่

เจ้าหน้าที่สมัครเองในแอป → ผู้ดูแลเข้าเมนู **เจ้าหน้าที่** → แท็บ **รออนุมัติ** → กด **อนุมัติ** (เลือกหลายคนแล้วกด **อนุมัติที่เลือก** ได้)

ลืมรหัสผ่าน: ผู้ดูแลกด **ตั้งรหัสชั่วคราว** แล้วแจ้งเจ้าหน้าที่ เจ้าหน้าที่ล็อกอินแล้วเปลี่ยนรหัสที่ **บัญชีของฉัน**

### 3. เชื่อมแอปกับฐานข้อมูล

Project Settings → API คัดลอก **Project URL** และ **anon public key** มาใส่ใน `js/config.js`

anon key ใส่ในเว็บได้ตามปกติ ข้อมูลถูกป้องกันด้วย Row Level Security ใน `schema.sql` **ห้ามใส่ service_role key เด็ดขาด**

### 4. เปิดใช้งาน

- **ทดสอบในเครื่อง:** `powershell -ExecutionPolicy Bypass -File serve.ps1` แล้วเปิด http://localhost:8080
- **ออนไลน์:** GitHub repo → Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)`

## ทดสอบ

เปิด serve.ps1 แล้วเข้า

- http://localhost:8080/tests/awgs.test.html: ทดสอบสูตร AWGS (ต้องขึ้น PASS ทุกข้อ)
- http://localhost:8080/tests/ui.html: ลองใช้ทุกหน้าจอด้วยข้อมูลจำลอง รหัสผ่าน `demo` กับ `admin@example.test` (ผู้ดูแล), `staff@example.test` (เจ้าหน้าที่) หรือ `wait@example.test` (รออนุมัติ)

## ข้อมูลผู้ป่วย (PDPA)

- แนะนำให้ใช้รหัสผู้ป่วยและชื่อย่อแทนชื่อ-นามสกุลจริง
- ตรวจสอบนโยบายข้อมูลของหน่วยงานก่อนใช้กับผู้ป่วยจริง
- Supabase ฟรีแพ็กเกจจะหยุดโปรเจกต์ชั่วคราวถ้าไม่มีการใช้งาน 7 วัน (กดเปิดใหม่ได้ใน dashboard) ควร export ข้อมูลสำรองเป็นระยะ

## ส่งข้อมูลไป Google Sheets อัตโนมัติ

ทุกครั้งที่เพิ่ม แก้ไข หรือลบข้อมูลในเว็บ ฐานข้อมูลจะส่งการเปลี่ยนแปลงไปที่ Google Apps Script ซึ่งเขียนลง Google Sheet (แท็บ Patients / Assessments / Physicians) ภายในไม่กี่วินาที

1. สร้าง Google Sheet → Extensions → Apps Script → วาง `google-apps-script/Code.gs` แล้วใส่ `TOKEN` (สุ่มเอง ยาว ๆ)
2. Deploy → New deployment → Web app · Execute as: Me · Who has access: Anyone → คัดลอก Web app URL
3. Supabase SQL Editor:

```sql
insert into private.settings (key, value) values ('sheets_webhook_url', '<WEB_APP_URL>?token=<TOKEN>')
on conflict (key) do update set value = excluded.value;
-- ส่งข้อมูลที่มีอยู่แล้วทั้งหมดไปครั้งแรก
update public.physicians set name = name;
update public.patients set updated_at = updated_at;
update public.assessments set notes = notes;
```

Sheet มีข้อมูลผู้ป่วยจริง อย่าแชร์ให้คนที่ไม่เกี่ยวข้อง

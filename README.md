# Sarcopenia Service

เว็บแอปสำหรับนักกายภาพและบุคลากรการแพทย์ ใช้**คัดกรองและติดตามภาวะกล้ามเนื้อน้อย (Sarcopenia)** ตามเกณฑ์ **AWGS 2019** (Asian Working Group for Sarcopenia) ใช้ได้ทั้งภาษาไทยและอังกฤษ

Web app for clinicians to screen and follow up sarcopenia using the AWGS 2019 criteria. Thai / English.

## ทำอะไรได้บ้าง

- ล็อกอินเฉพาะเจ้าหน้าที่ที่ได้รับสิทธิ์
- ทะเบียนผู้ป่วย (รหัส/HN, ชื่อย่อ, เพศ, วันเกิด)
- แบบประเมินที่แสดงผลทันทีขณะกรอก
  1. คัดกรองเบื้องต้น: SARC-F, รอบน่อง, SARC-CalF
  2. ความแข็งแรง: แรงบีบมือ
  3. สมรรถภาพ: ลุกนั่ง 5 ครั้ง, ความเร็วการเดิน 6 เมตร, SPPB
  4. มวลกล้ามเนื้อ (ถ้ามี): ASMI จาก DXA หรือ BIA
- สรุปผล: ไม่พบ / อาจมี (possible) / sarcopenia / severe พร้อมคำแนะนำ
- ประวัติการประเมินและกราฟแนวโน้มของผู้ป่วยแต่ละคน
- พิมพ์รายงานผลการประเมิน

## เกณฑ์ที่ใช้ (AWGS 2019)

| รายการ | ชาย | หญิง |
|---|---|---|
| รอบน่อง (คัดกรอง) | < 34 ซม. | < 33 ซม. |
| SARC-F / SARC-CalF (คัดกรอง) | ≥ 4 / ≥ 11 | ≥ 4 / ≥ 11 |
| แรงบีบมือ | < 28 กก. | < 18 กก. |
| ลุกนั่ง 5 ครั้ง | ≥ 12 วินาที | ≥ 12 วินาที |
| ความเร็วการเดิน 6 ม. | < 1.0 ม./วินาที | < 1.0 ม./วินาที |
| SPPB | ≤ 9 | ≤ 9 |
| ASMI (DXA) | < 7.0 กก./ม.² | < 5.4 กก./ม.² |
| ASMI (BIA) | < 7.0 กก./ม.² | < 5.7 กก./ม.² |

- **Possible sarcopenia** = ความแข็งแรงต่ำ หรือ สมรรถภาพต่ำ (ยังไม่ได้วัดมวลกล้ามเนื้อ)
- **Sarcopenia** = มวลกล้ามเนื้อต่ำ + (ความแข็งแรงต่ำ หรือ สมรรถภาพต่ำ)
- **Severe sarcopenia** = มวลกล้ามเนื้อต่ำ + ความแข็งแรงต่ำ + สมรรถภาพต่ำ

อ้างอิง: Chen LK, et al. *Asian Working Group for Sarcopenia: 2019 Consensus Update on Sarcopenia Diagnosis and Treatment.* J Am Med Dir Assoc. 2020;21(3):300-307.e2.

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
3. เข้า **SQL Editor → New query** วางเนื้อหาทั้งหมดของ `supabase/schema.sql` แล้วกด **Run**
4. **ปิดการสมัครสมาชิกเอง**: Authentication → Sign In / Providers → ปิด **Allow new users to sign up**

### 2. เพิ่มเจ้าหน้าที่

1. Authentication → Users → **Add user → Create new user** ใส่อีเมลและรหัสผ่าน (ติ๊ก Auto Confirm)
2. SQL Editor รันคำสั่งนี้ (เปลี่ยนอีเมล)

```sql
insert into public.staff (user_id, display_name)
select id, 'ชื่อเจ้าหน้าที่' from auth.users where email = 'staff@example.com';
```

ยกเลิกสิทธิ์: `delete from public.staff where user_id = (select id from auth.users where email = 'staff@example.com');`

### 3. เชื่อมแอปกับฐานข้อมูล

Project Settings → API คัดลอก **Project URL** และ **anon public key** มาใส่ใน `js/config.js`

anon key ใส่ในเว็บได้ตามปกติ ข้อมูลถูกป้องกันด้วย Row Level Security ใน `schema.sql` **ห้ามใส่ service_role key เด็ดขาด**

### 4. เปิดใช้งาน

- **ทดสอบในเครื่อง:** `powershell -ExecutionPolicy Bypass -File serve.ps1` แล้วเปิด http://localhost:8080
- **ออนไลน์:** GitHub repo → Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)`

## ทดสอบ

เปิด serve.ps1 แล้วเข้า

- http://localhost:8080/tests/awgs.test.html: ทดสอบสูตร AWGS (ต้องขึ้น PASS ทุกข้อ)
- http://localhost:8080/tests/ui.html: ลองใช้ทุกหน้าจอด้วยข้อมูลจำลอง (อีเมลอะไรก็ได้ รหัสผ่าน `demo`)

## ข้อมูลผู้ป่วย (PDPA)

- แนะนำให้ใช้รหัสผู้ป่วยและชื่อย่อแทนชื่อ-นามสกุลจริง
- ตรวจสอบนโยบายข้อมูลของหน่วยงานก่อนใช้กับผู้ป่วยจริง
- Supabase ฟรีแพ็กเกจจะหยุดโปรเจกต์ชั่วคราวถ้าไม่มีการใช้งาน 7 วัน (กดเปิดใหม่ได้ใน dashboard) ควร export ข้อมูลสำรองเป็นระยะ

# بدء تشغيل Dashboard Analytics Stock

## قبل البدء
- لا تحذف الجداول الحالية ولا تعطل RLS.
- خذ نسخة احتياطية من Supabase قبل تنفيذ SQL.
- استخدم فقط Publishable/anon key في المتصفح. ممنوع وضع secret أو service_role key في `public/js/config.js`.

## 1) إعداد Data API
في Supabase افتح Integrations → Data API وتأكد من تشغيل Enable Data API. في Settings تأكد أن `public` ضمن Exposed schemas ثم Save. إذا استمر ظهور API Disabled رغم التفعيل، أوقف النشر مؤقتاً وتحقق من حالة خدمة Supabase.

## 2) تحديث قاعدة البيانات الحالية
افتح SQL Editor → New query، ثم انسخ محتوى `supabase/01_migration_existing_project.sql` وشغّله مرة واحدة. هذا يضيف فقط عمودي `metadata` و`raw_data` ويجهز profiles/settings/audit_log والسياسات. لا يشغّل `schema.sql` القديم لأنه مخصص لقاعدة جديدة مختلفة.

## 3) ترقية حسابك إلى Admin
بعد تنفيذ SQL، نفّذ:

```sql
select id, email, role from public.profiles order by created_at;
```

تأكد من UUID الذي يخص بريدك، ثم نفّذ مع وضع UUID الصحيح مكان القيمة:

```sql
update public.profiles set role = 'admin' where id = 'PUT-YOUR-USER-UUID-HERE';
```

لا ترسل UUID أو كلمة المرور هنا. المستخدمون الجدد يكون دورهم viewer افتراضياً.

## 4) إعداد المفتاح
افتح `public/js/config.js` وضع Project URL وPublishable key من Supabase → Connect / API Keys. لا تضع Secret key أو service_role.

## 5) اختبار محلي
افتح المجلد بمحرر مثل VS Code، وشغّل خادماً محلياً (Live Server) على `public/index.html`. لا تفتح الملف مباشرة عبر file://. سجّل الدخول ببريد مستخدم موجود في Authentication → Users وله صف في profiles.

## 6) اختبار البيانات
استورد ملف اختبار غير حساس وصغير أولاً. تحقق من وجود سجل في `extractions` وأسطر في `stock_details` مرتبطة بنفس `extraction_id`. افتح التطبيق من متصفح/حاسوب آخر وسجّل الدخول للتأكد من ظهور التاريخ.

## تنبيه مهم
الربط يعتمد على وجود الأعمدة التالية في الجداول الموجودة: extractions.id, file_name, extraction_date, total_rows, total_palets, occupied_locations, occupancy_rate, status؛ وstock_details.id, extraction_id وبقية الأعمدة التي زودت بها. أضيف `metadata` و`raw_data` بواسطة migration أعلاه. إذا كان نوع `extractions.id` ليس UUID أو كانت بعض أسماء الأعمدة مختلفة، لا تشغّل الاستيراد قبل مراجعة الخطأ.

هذا المشروع لم يُنشر إلى الإنترنت ولم يتم اختبار اتصال مباشر بقاعدة Supabase من هذه البيئة. النشر النهائي يتطلب إعداد Data API وRLS ومفتاح المشروع في حسابك.

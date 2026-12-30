# بدء تشغيل Dashboard Analytics Stock

## قبل البدء
- لا تحذف الجداول الحالية ولا تعطل RLS.
- خذ نسخة احتياطية من Supabase قبل تنفيذ SQL.
- استخدم فقط Publishable/anon key في المتصفح. ممنوع وضع secret أو service_role key في `public/js/config.js`.

## 1) إعداد Data API
في Supabase افتح Integrations → Data API وتأكد من تشغيل Enable Data API. في Settings تأكد أن `public` ضمن Exposed schemas ثم Save. إذا استمر ظهور API Disabled رغم التفعيل، أوقف النشر مؤقتاً وتحقق من حالة خدمة Supabase.

## 2) تحديث قاعدة البيانات الحالية
افتح SQL Editor → New query، ثم شغّل `supabase/01_migration_existing_project.sql` مرة واحدة إذا لم يكن قد شُغّل من قبل. تحقّق من وجود حساب Admin واحد فقط، ثم راجع وشغّل `supabase/02_migration_private_histories.sql` مرة واحدة. يتحقق النص من وجود Admin واحد بالضبط، ويتوقف دون تعديل البيانات إذا لم يتحقق ذلك. يربط الاستخراجات القديمة بذلك الحساب، ويحوّل الأدوار الأخرى إلى User دون حذف بيانات. خذ نسخة احتياطية أولاً. لا تشغّل `schema.sql` القديم على المشروع الحالي.

الترحيل الثاني لا يحذف بيانات: يحوّل دور `viewer` إلى `user`، ويربط كل الاستخراجات القديمة بحساب Admin الذي حددته لأن المخطط القديم لم يحفظ صاحبها. تحتفظ سجلات REC/EXP القديمة في settings وتظل متاحة للـAdmin فقط؛ لا يمكن معرفة أصحابها بأثر رجعي. الاستيرادات الجديدة تملكها الحسابات المستوردة وتُحمى بـRLS. لا تغيّر سياسات RLS يدوياً لتعطيل الحماية.

## 3) التأكد من حساب Admin (قبل الترحيل الثاني)
بعد تنفيذ migration الأول، نفّذ:

```sql
select id, email, role from public.profiles order by created_at;
```

تأكد من UUID الذي يخص بريدك، ثم نفّذ مع وضع UUID الصحيح مكان القيمة:

```sql
update public.profiles set role = 'admin' where id = 'PUT-YOUR-USER-UUID-HERE';
```

إذا لم يكن الحساب المقصود Admin، نفّذ الترقية التالية في SQL Editor مع UUID الصحيح قبل تشغيل migration الثاني:

```sql
update public.profiles set role = 'admin' where id = 'PUT-YOUR-USER-UUID-HERE';
```

لا ترسل UUID أو كلمة المرور هنا. بعد migration الثاني يكون دور الحسابات الجديدة User افتراضياً. تُدار الأدوار من صفحة «Gestion des utilisateurs». لإنشاء الحسابات من التطبيق، انشر `supabase/functions/admin-invite-user/index.ts` بأمر `supabase functions deploy admin-invite-user` وتحقق من أسرار Edge Function في Supabase. اضبط `APP_SITE_URL` إن كان رابط الموقع غير رابط GitHub Pages الافتراضي، وأضفه إلى Redirect URLs. لا تضع service_role في الملفات أو المتصفح، ولا تعطّل التحقق من JWT. وإلى أن تنشر الوظيفة، أنشئ الحسابات من Supabase Auth Dashboard؛ لا تفعّل التسجيل العام.

## 4) إعداد المفتاح وإعادة التوجيه
افتح `public/js/config.js` وضع Project URL وPublishable key من Supabase → Connect / API Keys. لا تضع Secret key أو service_role.

في Supabase → Authentication → URL Configuration أضف رابط Pages الكامل إلى قائمة Redirect URLs:
`https://elkiilanihamza-droid.github.io/dashboard-stock-logistique/`
وأضف رابط التطوير المحلي عند الحاجة. يجب أن يسمح SMTP بإرسال رسائل الاستعادة.

## 5) اختبار محلي
افتح المجلد بمحرر مثل VS Code، وشغّل خادماً محلياً (Live Server) على `public/index.html`. لا تفتح الملف مباشرة عبر file://. سجّل الدخول بالبريد وكلمة المرور لحساب موجود في Authentication → Users وله صف في profiles. تسجيل الدخول باسم مستخدم غير مفعّل في هذه النسخة؛ لا تُكشف عناوين البريد للبحث عن اسم مستخدم.

## 6) اختبار البيانات والصلاحيات
بعد تطبيق الترحيل، اختبر بحساب Admin وحساب User منفصلين وملفات اختبار غير حساسة. تحقق أن User يرى بياناته فقط، وأن RLS يمنع قراءة `extractions` و`stock_details` و`logistics_imports` التابعة لمستخدم آخر. تحقق من ظهور عمود صاحب الاستخراج للـAdmin.

## تنبيه مهم
الربط يعتمد على وجود الأعمدة التالية في الجداول الموجودة: extractions.id, file_name, extraction_date, total_rows, total_palets, occupied_locations, occupancy_rate, status؛ وstock_details.id, extraction_id وبقية الأعمدة التي زودت بها. أضيف `metadata` و`raw_data` بواسطة migration الأول، و`owner_id` و`logistics_imports` بواسطة الثاني. إذا كانت أسماء الأعمدة مختلفة، لا تشغّل الترحيل قبل مراجعتها.

الموقع موجود بالفعل على GitHub Pages، لكن هذه التعديلات المحلية لم تُنشر من هذه البيئة ولم يُختبر اتصالها بمشروع Supabase الحقيقي. قبل نشرها، نفّذ مراجعة النسخة الاحتياطية والترحيل وإعداد Redirect URLs واختبارات الحسابين Admin وUser.

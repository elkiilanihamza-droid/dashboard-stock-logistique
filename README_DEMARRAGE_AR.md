# بدء تشغيل Dashboard Analytics Stock

## قبل البدء
- لا تحذف الجداول الحالية ولا تعطل RLS.
- خذ نسخة احتياطية من Supabase قبل تنفيذ SQL.
- استخدم فقط Publishable/anon key في المتصفح. ممنوع وضع secret أو service_role key في `public/js/config.js`.

## 1) إعداد Data API
في Supabase افتح Integrations → Data API وتأكد من تشغيل Enable Data API. في Settings تأكد أن `public` ضمن Exposed schemas ثم Save. إذا استمر ظهور API Disabled رغم التفعيل، أوقف النشر مؤقتاً وتحقق من حالة خدمة Supabase.

## 2) تحديث قاعدة البيانات الحالية
افتح SQL Editor → New query، ثم شغّل `supabase/01_migration_existing_project.sql` و`supabase/02_migration_private_histories.sql` مرة واحدة إذا لم يكونا قد شُغّلا من قبل. لا تعِد تشغيلهما على قاعدة الإنتاج. خذ نسخة احتياطية أولاً. لا تشغّل `schema.sql` القديم على المشروع الحالي.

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

بعد موافقتك ومراجعة النسخة الاحتياطية، راجع ثم شغّل `supabase/03_migration_usernames.sql` مرة واحدة. يضيف عموداً وفهرساً فريداً لأسماء المستخدمين، ولا يعدّل صفوف الحسابات أو أدوارها الحالية. عيّن أسماء المستخدمين للحسابات الموجودة من واجهة الإدارة قبل تسجيل الخروج. تبقى عناوين البريد مرتبطة بالحسابات لاستعادة كلمة المرور.

انشر `username-login` مع `verify_jwt = false` فقط لهذه الوظيفة، وانشر `admin-invite-user` مع التحقق من JWT مفعّلاً. تعتمد الدعوات وتسجيل الدخول على أسرار Edge Function الموجودة في Supabase؛ لا تضع service_role في الملفات أو المتصفح. اضبط `APP_SITE_URL` عند الحاجة وأضفه إلى Redirect URLs. لا تفعّل التسجيل العام.

## 4) إعداد المفتاح وإعادة التوجيه
افتح `public/js/config.js` وضع Project URL وPublishable key من Supabase → Connect / API Keys. لا تضع Secret key أو service_role.

في Supabase → Authentication → URL Configuration أضف رابط Pages الكامل إلى قائمة Redirect URLs:
`https://elkiilanihamza-droid.github.io/dashboard-stock-logistique/`
وأضف رابط التطوير المحلي عند الحاجة. يجب أن يسمح SMTP بإرسال رسائل الاستعادة.

## 5) اختبار محلي
افتح المجلد بمحرر مثل VS Code، وشغّل خادماً محلياً (Live Server) على `public/index.html`. لا تفتح الملف مباشرة عبر file://. بعد الترحيل وتعيين اسم مستخدم، سجّل الدخول باسم المستخدم وكلمة المرور. استعادة كلمة المرور تستعمل البريد المرتبط بالحساب.

## 6) اختبار البيانات والصلاحيات
بعد تطبيق الترحيل، اختبر بحساب Admin وحساب User منفصلين وملفات اختبار غير حساسة. تحقق أن User يرى بياناته فقط، وأن RLS يمنع قراءة `extractions` و`stock_details` و`logistics_imports` التابعة لمستخدم آخر. تحقق من ظهور عمود صاحب الاستخراج للـAdmin.

## تنبيه مهم
الربط يعتمد على وجود الأعمدة التالية في الجداول الموجودة: extractions.id, file_name, extraction_date, total_rows, total_palets, occupied_locations, occupancy_rate, status؛ وstock_details.id, extraction_id وبقية الأعمدة التي زودت بها. أضيف `metadata` و`raw_data` بواسطة migration الأول، و`owner_id` و`logistics_imports` بواسطة الثاني. إذا كانت أسماء الأعمدة مختلفة، لا تشغّل الترحيل قبل مراجعتها.

الموقع موجود بالفعل على GitHub Pages، لكن هذه التعديلات المحلية لم تُنشر من هذه البيئة ولم يُختبر اتصالها بمشروع Supabase الحقيقي. قبل نشرها، نفّذ مراجعة النسخة الاحتياطية والترحيل وإعداد Redirect URLs واختبارات الحسابين Admin وUser.

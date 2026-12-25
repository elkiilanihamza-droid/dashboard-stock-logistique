# تشغيل المشروع
## محلياً
1. فك الضغط وافتح مجلد المشروع في VS Code (File > Open Folder).
2. افتح public/js/config.js. ضع رابط مشروعك في SUPABASE_URL والمفتاح العام publishable/anon في SUPABASE_ANON_KEY. لا تستعمل المفتاح السري. النسخة المرفقة لا تحتوي على مفتاح جاهز.
3. للمشروع الموجود خذ نسخة احتياطية، ثم شغّل `supabase/01_migration_existing_project.sql` مرة واحدة إذا لم يكن قد شُغّل من قبل. تأكد من وجود حساب Admin واحد فقط، ثم راجع وشغّل `supabase/02_migration_private_histories.sql` مرة واحدة. يتحقق النص من وجود Admin واحد بالضبط، ويتوقف دون تعديل البيانات إذا لم يتحقق ذلك، ويربط الاستخراجات القديمة بذلك الحساب. لا يحذف الترحيل الصفوف. سجلات REC/EXP القديمة تبقى للـAdmin فقط لأن أصحابها لم يُحفظوا.
4. ثبّت Live Server في Extensions، ثم اضغط يميناً على public/index.html واختر Open with Live Server.
5. سجّل الدخول بالبريد وكلمة المرور. الصفحة الأولى هي «Importation des fichiers». User يمكنه استيراد ملف Stock وREC وEXP الخاص به؛ ويظهر له تاريخه فقط. Admin يرى التاريخ العام وصاحب كل استخراج ويدير الأدوار. لدعوة حساب من الواجهة، انشر `supabase/functions/admin-invite-user/index.ts` بأمر `supabase functions deploy admin-invite-user` وتأكد أن سر service_role موجود في أسرار Supabase فقط.
6. افتح «KPI Logistique» لاستعمال الرسوم والفلاتر والتجميع اليومي/الأسبوعي/الشهري والتصدير CSV. الرسوم تختفي عند غياب أعمدتها وتظهر رسالة توضح ذلك.

## النشر
1. أنشئ مستودع GitHub خاصاً، وارفع ملفات المشروع مع الحفاظ على public وnetlify.toml. لا ترفع ملفات Excel أو كلمات المرور أو مفاتيح سرية. المفتاح العام في تطبيق المتصفح ظاهر للمستخدمين؛ صلاحيات البيانات تعتمد على إعدادات Supabase الحالية.
2. في Netlify اختر Add new site > Import an existing project ثم GitHub واختر المستودع. Build command فارغ، Publish directory: public. انشر بعد التأكد من إعدادات الوصول.
3. افتح رابط الموقع من الكمبيوتر أو الهاتف وسجّل الدخول. في Supabase Authentication > URL Configuration أضف `https://elkiilanihamza-droid.github.io/dashboard-stock-logistique/` إلى Redirect URLs لتعمل استعادة كلمة المرور تحت مسار GitHub Pages.
4. التغييرات المرفوعة إلى GitHub تعيد نشر الموقع عند تفعيل الربط. البيانات في Supabase وليست في GitHub. لا تفعّل التسجيل العام؛ وإذا لم تُنشر Edge Function بعد، أنشئ الحسابات من Supabase Auth.
5. جرّب أولاً على بيانات تجريبية. لا تنشر بيانات المؤسسة دون موافقتها.

## حدود النسخة
لا تحسب مدة عبور منتصف الليل دون تاريخ خروج مؤكد. يجب اختبار تسجيل الدخول والاستعادة وRLS والاستيراد فعلياً على مشروع Supabase قبل النشر.

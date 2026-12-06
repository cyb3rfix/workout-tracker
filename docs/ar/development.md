# التطوير والمساهمة

[English](../en/development.md) · [فهرس الوثائق](../README.md)

- [التقنيات المستخدمة](#التقنيات-المستخدمة)
- [هيكل المشروع](#هيكل-المشروع)
- [التشغيل في وضع التطوير](#التشغيل-في-وضع-التطوير)
- [أوامر مفيدة](#أوامر-مفيدة)
- [الاختبارات](#الاختبارات)
- [بناء الإنتاج دون المُشغّل](#بناء-الإنتاج-دون-المشغل)
- [تغييرات قاعدة البيانات](#تغييرات-قاعدة-البيانات)
- [المساهمة](#المساهمة)
- [الوثائق المرجعية](#الوثائق-المرجعية)

## التقنيات المستخدمة

| الطبقة | التقنيات |
|---|---|
| الخادم | Node.js · Express 4 · TypeScript · Prisma 6 · SQLite · argon2id · JWT في Cookie من نوع httpOnly · zod · helmet · express-rate-limit |
| الواجهة | React 19 · Vite 8 · TypeScript · Tailwind CSS 4 · React Router 7 · TanStack Query 5 · Recharts |
| العمل دون اتصال | Service Worker مولَّد (`client/pwa/`)، ومخزن IndexedDB، وطابور العمليات ومحرك المزامنة (`client/src/offline/`) |
| الاختبارات | Vitest + Supertest (الـ API) · Playwright (اختبارات المتصفح الشاملة) |
| مُشغّل الشبكة المحلية | `scripts/lan.mjs` (وحدات Node المدمجة فقط) · mkcert · Caddy |

## هيكل المشروع

```
.
├── server/                الـ API بـ Express؛ في الإنتاج يقدّم الواجهة المبنية أيضاً
│   ├── prisma/            schema.prisma و migrations/ و seed.ts
│   ├── src/
│   │   ├── routes/        auth، user (dashboard/logs/stats)، profile، admin، icons، sync
│   │   ├── services/      قواعد التسجيل، الإحصائيات، الجلسات، المزامنة
│   │   ├── middleware/    المصادقة، الأدوار، حماية المصدر، حدود المحاولات، الأخطاء
│   │   └── lib/           كلمات المرور، الرموز، التواريخ والمناطق الزمنية، التحقق
│   └── tests/             اختبارات الـ API
├── client/
│   ├── src/
│   │   ├── pages/         login، register، dashboard، profile، settings، admin/*
│   │   ├── components/    مكوّنات الواجهة، الرسوم، النوافذ، هيكل التطبيق، حالة المزامنة
│   │   ├── offline/       مخزن IndexedDB، الطابور، محرك المزامنة، الإحصائيات المحلية
│   │   └── i18n/          النصوص الإنجليزية والعربية، الاتجاه من اليمين لليسار
│   ├── pwa/               قالب Service Worker وإضافة Vite الخاصة به
│   └── public/            الأيقونات، ملف manifest، صفحة عدم الاتصال
├── scripts/lan.mjs        مُشغّل start / stop / status / backup
├── caddy/Caddyfile        إعداد وسيط HTTPS
├── e2e/                   اختبارات المتصفح بـ Playwright
├── docs/                  هذه الوثائق
├── design/                لوحة الهوية ولقطات الشاشة
└── *.bat, *.sh            مُشغّلات Windows وLinux/macOS
```

## التشغيل في وضع التطوير

المتطلبات: Node.js 22.12+ (أو 20.19+) وnpm.

```bash
cp server/.env.example server/.env   # ثم اجعل JWT_SECRET قيمة عشوائية طويلة
npm run setup                        # npm install، الترحيلات، المسؤول الأول
npm run dev                          # الـ API على http://localhost:4000 والتطبيق على http://localhost:5173
```

لتوليد مفتاح سري:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

خادم Vite للتطوير يمرّر `/api` إلى المنفذ 4000. سجّل الدخول من `http://localhost:5173/admin/login`.

استخدم قاعدة بيانات منفصلة للتطوير حتى لا تجرّب على بيانات حقيقية أبداً: اضبط مثلاً `DATABASE_URL="file:./dev.db"` في ملف `.env` الخاص بالتطوير. تمارين تجريبية (للتطوير فقط):

```bash
npm run db:seed -w server -- --with-exercises
```

## أوامر مفيدة

| الأمر | وظيفته |
|---|---|
| `npm run dev` | الـ API والواجهة مع إعادة التحميل الفوري. |
| `npm run build` | يبني `server/dist` و`client/dist`. |
| `npm start` | يشغّل الخادم المبني. |
| `npm test` | اختبارات الـ API على قاعدة بيانات معزولة (`server/prisma/test.db`). |
| `npm run typecheck -w server` | فحص TypeScript للخادم. الواجهة تُفحص أثناء بنائها (`tsc -b`). |
| `npm run db:migrate` | ‏`prisma migrate deploy`: يطبّق الترحيلات المعلّقة ولا يعيد الضبط أبداً. |
| `npm run db:seed` | ينشئ المسؤول الأول إن لم يوجد مسؤول. |
| `npm run test:e2e*` | اختبارات المتصفح: انظر [الاختبارات](#الاختبارات). |
| `node scripts/lan.mjs start\|stop\|status\|backup\|port` | ما تستدعيه مُشغّلات `.bat` و`.sh`. |

لا تنفّذ أبداً `prisma migrate reset` أو `prisma db push --force-reset` أو البذور مع `--with-exercises` على قاعدة بيانات فيها بيانات حقيقية.

## الاختبارات

```bash
npm test
```

تعمل اختبارات الـ API على `server/prisma/test.db`، الذي تنشئه وتمسحه بنفسها، ولا تمس أبداً قاعدة البيانات المحددة في `server/.env`.

اختبارات المتصفح (`npm run test:e2e` و`test:e2e:offline` و`test:e2e:icons` و`test:e2e:goals` و`test:e2e:timed`) تحتاج Chromium الخاص بـ Playwright (`npx playwright install chromium`) وخادماً وقاعدة بيانات منفصلين **يمكن التخلص منهما**. إعداد كل منها في [reference/testing.md](../reference/testing.md) (بالإنجليزية). بعضها يرفض العمل على `dev.db`، وفي كل الأحوال لا توجّهها إلا إلى قاعدة بيانات يمكنك خسارتها.

## بناء الإنتاج دون المشغل

‏`start.bat` هو الطريقة المدعومة لتشغيل التطبيق في البيت. إن أردت تشغيل الخادم بنفسك، خلف وسيط خاص بك مثلاً:

```bash
npm run build
NODE_ENV=production npm start
```

يقدّم الخادم عندها `client/dist` أيضاً، فيكون التطبيق والـ API على مصدر واحد. في `server/.env`:

- `JWT_SECRET`: 32 حرفاً عشوائياً على الأقل. يرفض الخادم العمل في الإنتاج بقيمة ضعيفة.
- `DATABASE_URL`، ثم `npm run db:migrate`.
- `COOKIE_SECURE=true` فقط عندما يُقدَّم التطبيق عبر HTTPS. مع HTTP العادي ستتجاهل المتصفحات ملف الجلسة.
- `TRUST_PROXY`: ‏`0` دون وسيط، أو عدد الوسطاء أمام التطبيق، أو `loopback` لوسيط على الجهاز نفسه.
- أبقِ `LAN_ONLY=true` إلا إن كنت تعرف تماماً لماذا تغيّره.

## تغييرات قاعدة البيانات

1. عدّل `server/prisma/schema.prisma`.
2. أنشئ ترحيلاً على قاعدة بيانات **التطوير**: `npm run db:migrate:dev -w server -- --name <اسم-قصير>`.
3. راجع ملف SQL المولَّد وأضفه مع تغيير المخطط. يجب ألا تحذف الترحيلات بيانات المستخدمين بصمت أبداً. الصفوف الموجودة يجب أن تبقى، لأن التثبيتات الحقيقية تطبّقها بـ `migrate deploy` على بياناتها.
4. يطبّقه `start.bat` في التشغيل التالي، بعد نسخ قاعدة البيانات إلى `backups/`.

القواعد التي تحمي البيانات التاريخية (الأهداف كما كانت في كل يوم، واحتفاظ التمارين المؤرشفة بسجلها، وغير ذلك) موجودة في [reference/internals.md](../reference/internals.md) (بالإنجليزية).

## المساهمة

- افتح Issue أولاً لأي شيء أكبر من إصلاح صغير، حتى يُتفق على الطريقة.
- اجعل التغييرات مركّزة. لا تخلط إعادة الهيكلة بتغيير السلوك.
- شغّل `npm test` و`npm run typecheck -w server` و`npm run build` قبل فتح Pull Request، واذكر اختبارات المتصفح التي شغّلتها.
- تغييرات الواجهة يجب أن تعمل بالإنجليزية والعربية (من اليمين لليسار)، وبالمظهرين الفاتح والداكن، وعلى عرض الهاتف وسطح المكتب. اتبع [reference/design-system.md](../reference/design-system.md).
- تغييرات Service Worker أو IndexedDB أو محرك المزامنة تحتاج حذراً إضافياً: اقرأ [reference/offline-sync.md](../reference/offline-sync.md) أولاً، وشغّل اختبار المتصفح الخاص بعدم الاتصال.
- لا ترفع أبداً ملفات `.env` أو قواعد البيانات أو الشهادات أو المفاتيح أو السجلات أو لقطات شاشة فيها بيانات حقيقية. ملف `.gitignore` يغطي الأسماء المعتادة، لكن راجع `git status` على أي حال.
- الوثائق موجودة بالإنجليزية والعربية. إن غيّرت إحداهما فحدّث الأخرى، أو اذكر في Pull Request أن الترجمة معلّقة.

لا يحتوي المستودع على رخصة بعد. وحتى تُضاف، اسأل صاحب المستودع قبل إعادة استخدام الشيفرة في مكان آخر.

## الوثائق المرجعية

الوثائق المرجعية للمطوّرين متوفرة بالإنجليزية فقط:

| الوثيقة | المحتوى |
|---|---|
| [reference/internals.md](../reference/internals.md) | المسارات، ونموذج البيانات، وقواعد السجل التاريخي، والتمارين المؤقّتة، والأيقونات، وأسماء المستخدمين، وكلمات المرور، والإحصائيات، وملاحظات الأمان، وPostgreSQL |
| [reference/offline-sync.md](../reference/offline-sync.md) | بنية العمل دون اتصال أولاً، والطابور، ومنع التكرار، والتعارضات، وبروتوكول المزامنة |
| [reference/testing.md](../reference/testing.md) | ما يغطيه كل نوع من الاختبارات وكيفية تشغيل اختبارات المتصفح |
| [reference/design-system.md](../reference/design-system.md) | رموز التصميم والمكوّنات المنفّذة |
| [reference/design-brief.md](../reference/design-brief.md) | موجز التصميم الأصلي "The Wave" الذي تشير إليه تعليقات الشيفرة |

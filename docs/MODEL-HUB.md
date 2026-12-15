# إدارة الموديلات (ChatGPT / Gemini / OpenCode / NVIDIA)

## اللي اتعلمناه من munder-difflin
كل موظف يختار محرّك وموديل لوحده، وفيه كتالوج موديلات لكل محرّك، والمفاتيح من الإعدادات، وحالة «متسطّب / داخل بحسابه» لكل محرّك. أخدنا الفكرة بس، والكود أصلي (ومفيش حاجة اتنقلت).

## اللي اتبنى (تبويب «النماذج» في المكتب)
- **ربط مزوّد**: OpenAI (ChatGPT)، Google Gemini، OpenCode، NVIDIA. لكل واحد خانة مفتاح، «حفظ واختبار»، «اختبار الاتصال»، «حذف». المفتاح بيتخزن مشفّر (`office/tokenstore.js`) على جهازك بس ومبيظهرش تاني ولا بيدخل الريبو.
- **الموديل لكل موظف**: اختار المزوّد والموديل لكل موظف (القايمة الحيّة من المزوّد بالمفتاح، أو اكتب اسم موديل).
- **ترتيب البدائل** (لحد 3): لو مزوّد الموظف مالوش مفتاح أو الطلب فشل، بيجرّب البدائل بالترتيب، وآخر حل Claude Haiku. مفيش مفتاح = مفيش خطأ، بيرجع لـ Claude Haiku.
- **أمان**: Haiku هو الافتراضي، والـ Claude مقصور على haiku/sonnet. الموظفين اللي بيشغّلوا Bash (database/backend/frontend/qa/devops) بيفضلوا على Claude Code محلياً. كل البوابات والحدود زي ما هي؛ ملفات الموظف بتتطبّق بنفس الـ guard؛ سعر الحد الأدنى ما بيتبعتش لأي مزوّد غير finance (زي قبل).
- لا PowerShell، والتحكم كله من الواجهة.

## نقاط الاتصال (محلي بس للكتابة)
`POST/DELETE /api/providers/key/<openai|gemini|opencode|nvidia>`، `GET /api/providers/models/<id>`، `POST /api/providers/test {provider}`، `POST /api/providers/agents {agents, fallback}`.

## ملاحظة
عناوين الـ API: OpenAI و Gemini (واجهة OpenAI-compatible) و OpenCode حسب توثيقهم الحالي؛ لو مزوّد غيّر العنوان يظهر ده في «اختبار الاتصال» بخطأ HTTP واضح.

## OpenCode via CLI (no key)
Provider id `opencode-cli` (office/opencode-cli.js). Uses the user's installed `opencode` (PATH, `%APPDATA%\npm\opencode.cmd`, `~/.opencode/bin`, or a path saved in the Models tab) and their own opencode login. `opencode models` fills the model list; `opencode run --model <p/m>` gets the prompt on stdin, in an empty scratch folder. Text-only like the HTTP providers: files only come back through the `quad-files` block + guard; shell roles and finance never go to it. CLI missing -> fallback list -> Claude Haiku. Runs go through monitoredRun, so the live monitor and breaker see them. Exact `opencode run` stdin behaviour is unverified live (tested with a stub).

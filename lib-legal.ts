/**
 * Flex legal documents (Azerbaijani + English), shared by the app (Settings → Hüquqi) and the public
 * pages /terms, /privacy, /acceptable-use, /ai-notice served by the server (needed e.g. for the Google OAuth consent screen).
 *
 * Edit the LEGAL constants below when the operator details change (legal entity, VÖEN, address, contact e-mail).
 * NOTE: this is a solid, practice-accurate starting point, not a lawyer-reviewed text.
 */

import { LEGAL } from "./lib-brand";
export { LEGAL };

export type LegalLang = "az" | "en";
export type LegalId = "about" | "terms" | "privacy" | "refund-policy" | "acceptable-use" | "ai-notice";

export interface LegalDoc {
  id: LegalId;
  title: Record<LegalLang, string>;
  summary: Record<LegalLang, string>;
  body: Record<LegalLang, string>;
}

const { product: P, email: E, whatsapp: W } = LEGAL;
const O = LEGAL.operator.az;
const OEN = LEGAL.operator.en;
const WA = W ? `[${W}](https://wa.me/${W.replace(/\D/g, "")})` : "";

const terms: LegalDoc = {
  id: "terms",
  title: { az: "İstifadə şərtləri", en: "Terms of Use" },
  summary: {
    az: "Flex-dən istifadə qaydaları, hesab, kreditlər və məsuliyyət",
    en: "Rules for using Flex, accounts, credits and liability",
  },
  body: {
    az: `Bu şərtlər ${P} süni intellekt köməkçisindən (sayt, mobil tətbiq və API) istifadəni tənzimləyir. Xidmətin operatoru: **${O}** ("biz"). Hesab yaratmaqla və ya ${P}-dən istifadə etməklə bu şərtləri, [Məxfilik siyasətini](/privacy) və [Qəbuledilən istifadə qaydalarını](/acceptable-use) qəbul etmiş olursunuz.

## 1. Xidmət
${P} mətn yazışması, kod yazma, şəkil və video yaratma, səsli söhbət kimi funksiyalar təqdim edir. Cavablar Google Gemini və digər süni intellekt provayderlərinin modelləri ilə yaradılır. Funksiyalar, modellər və limitlər vaxtaşırı dəyişə, əlavə oluna və ya dayandırıla bilər.

## 2. Kimlər istifadə edə bilər
- ${P}-dən istifadə etmək üçün **ən azı 18 yaşınız** olmalıdır.
- Şirkət adından istifadə edirsinizsə, həmin şirkəti bu şərtlərlə bağlamağa səlahiyyətiniz olduğunu təsdiq edirsiniz.
- Hesabı əvvəllər qaydaları pozduğu üçün bağlanmış şəxslər yeni hesab aça bilməz.

## 3. Hesabınız
- Qeydiyyat zamanı düzgün məlumat verməlisiniz.
- Şifrənizin və cihazınızın təhlükəsizliyinə siz cavabdehsiniz. Hesabınızdan edilən bütün fəaliyyət sizin adınıza sayılır.
- Hesabınızdan icazəsiz istifadə olunduğunu düşünürsünüzsə, dərhal ${E} ünvanına yazın.
- Hesabınızı istənilən vaxt **Ayarlar → Hesab → Hesabı sil** bölməsindən silə bilərsiniz.

## 4. Sizin məzmununuz
- Göndərdiyiniz mətn, fayl və şəkillər ("giriş") və ${P}-in sizə qaytardığı cavab, şəkil və videolar ("nəticə") birlikdə "məzmun" adlanır.
- Qanunun icazə verdiyi həddə **məzmun sizə məxsusdur**. Biz nəticələr üzərində heç bir hüquq iddia etmirik.
- Xidməti göstərmək üçün (cavab yaratmaq, söhbətlərinizi saxlamaq və sizə göstərmək, təhlükəsizliyi təmin etmək) məzmununuzu emal etməyimizə icazə verirsiniz.
- **Söhbətlərinizi model öyrətmək üçün istifadə etmirik**, siz özünüz "Flex-i yaxşılaşdırmağa kömək et" seçimini açmasanız. Açsanız belə, yalnız 👍 bəyəndiyiniz cavablar adsız saxlanılır.
- Girişin qanuni olmasına və başqalarının hüquqlarını (müəllif hüququ, şəxsi həyat, ticarət nişanı) pozmamasına siz cavabdehsiniz.
- Süni intellekt oxşar sorğulara oxşar nəticələr verə bilər. Başqa istifadəçilərin aldığı oxşar nəticələr sizin məzmununuz sayılmır.
- **Lentdə paylaşım.** Öz videonuzu «Lentdə paylaş» ilə özünüz paylaşa bilərsiniz. Video əvvəlcə süni intellektlə avtomatik yoxlanılır (qaydalara uyğun gəlməyən video paylaşılmır, şübhəli hallar insan yoxlamasına gedir); uyğun olduqdan sonra video, promptunuz, adınız (ad + soyadın ilk hərfi) və profil şəkliniz bütün istifadəçilərə görünür; başqaları onu bəyənə və rəy yaza bilər. Bunun üçün bizə videonu Flex-də göstərmək hüququ verirsiniz. Paylaşımı istənilən vaxt silə bilərsiniz. Rəylər də hamıya açıqdır; təhqiredici və qanunsuz rəylər silinir. İstifadəçilərin şikayəti ilə video və rəylər avtomatik gizlədilə bilər. Lentdə sıralama baxış, bəyənmə, rəy və təkrar istifadə sayına görə avtomatik qurulur.
- **Yaradıcı mükafatları.** Lentdəki videonuzun promptu ilə başqa ödənişli istifadəçi video düzəltdikdə, videonuz 1000 tam baxışa çatdıqda və ya dəvət linkinizlə gələn dost ödənişli plan alıb 7 gün saxladıqda hesabınıza kredit əlavə olunur. Mükafat yalnız Flex kreditidir, nağd pula çevrilmir və köçürülmür; aylıq limiti var; saxta baxış, saxta hesab və ya geri qaytarılan ödəniş mükafat qazandırmır. Şərtləri və məbləğləri dəyişdirə və ya proqramı dayandıra bilərik.
- **Öz şəkilləriniz (Personajlarım).** Şəkil və video üçün yüklədiyiniz insan şəkilləri yalnız sizin və ya icazə verən insanların olmalıdır. Məşhur insanların, siyasətçilərin və valideyn icazəsi olmadan uşaqların şəklini yükləmək, kimisə aldatmaq, təhqir etmək və ya razılığı olmadan intim/yanıltıcı görüntü yaratmaq qadağandır; belə hallarda hesab dayandırıla bilər. Nəticələr süni intellektlə yaradılır və real hadisə deyil.
- **Mahnılar.** Flex mahnı sözlərini və musiqini süni intellektlə yaradır (sözləri Google Gemini, səsi fal.ai üzərindən MiniMax Music). Başqasının mahnı sözlərini, real müğənnilərin adını və ya səsini təqlid etməyi istəmək və müəllif hüququ olan mətnləri yükləmək qadağandır. Nəticə süni intellektlə yaradılır; mahnını paylaşanda və ya dərc edəndə mövcud əsərlərə bənzərliyə görə cavabdehlik istifadəçinin üzərindədir.
- **Oyunlar.** Flex təsvirinizə görə oyun kodunu süni intellektlə yazır (Anthropic Claude, ehtiyat olaraq Google Gemini). Oyun Flex hesabınıza, fayllarınıza və internetə çıxışı olmayan qapalı pəncərədə işləyir. Paylaşma linki açdığınız oyunu linki olan hər kəs qeydiyyatsız oynaya bilər; linki istənilən vaxt bağlaya və ya oyunu silə bilərsiniz. Başqasının qorunan personajlarını, adlarını və ya dizaynını köçürən, zərərli və ya aldadıcı oyunlar qadağandır. Mürəkkəb oyunlarda xəta ola bilər — oyunun özü bildirdiyi xətaları pulsuz düzəltmək düyməsi var.

## 5. Süni intellekt nəticələrinin dəqiqliyi
${P} səhv, natamam və ya köhnəlmiş məlumat verə bilər. Nəticələr tibbi, hüquqi, maliyyə və ya digər peşəkar məsləhət deyil. Vacib qərarlardan əvvəl məlumatı yoxlayın. Ətraflı: [Süni intellekt bildirişi](/ai-notice).

## 6. Kreditlər, abunəliklər və ödənişlər
- Şəkil və video yaratmaq **kredit** tələb edir. Söhbət istifadəsinin limitləri planınızdan asılıdır: hər 5 saatlıq sessiya və hər həftə üçün ayrıca limit var, onlar avtomatik yenilənir. Limit dolanda yenilənmə vaxtı göstərilir.
- Yeni hesablara başlanğıc kreditlər verilə bilər. Hər əməliyyatın qiyməti **Ayarlar → Kreditlər və planlar** bölməsində göstərilir.
- Kreditlərin nağd pul dəyəri yoxdur. Onlar pula çevrilmir və başqa hesaba ötürülmür.
- Yaratma texniki səbəbdən alınmasa, xərclənən kredit **avtomatik geri qaytarılır**.
- **Pullu planlar (Plus, Pro).** Aylıq və ya illik abunəlikdir. Hər dövrün əvvəlində plan kreditləri hesabınıza yazılır; istifadə olunmayan plan kreditləri növbəti dövrə keçmir.
- **Avtomatik yenilənmə.** Abunəlik ləğv edilənə qədər hər dövrün sonunda eyni qiymətə avtomatik yenilənir və seçdiyiniz ödəniş üsulundan haqq tutulur.
- **Ləğv etmə.** Abunəliyi istənilən vaxt **Ayarlar → Kreditlər və planlar → Abunəliyi idarə et** bölməsindən ləğv edə bilərsiniz. Ləğvdən sonra plan ödənilmiş dövrün sonunadək işləyir, sonra pulsuz plana keçir.
- **Kredit paketləri** birdəfəlik alışdır və müddəti bitmir (hesab silinməyənə qədər).
- **Ödəniş tərəfdaşı.** Beynəlxalq kart ödənişləri **Creem** (creem.io) tərəfindən emal olunur. Creem sifarişlərimiz üzrə satıcı (Merchant of Record) kimi çıxış edir, ödənişi qəbul edir, vergini (ƏDV/satış vergisi) hesablayır və qəbz göndərir. Azərbaycan kartları ilə manat ödənişi lisenziyalı yerli ödəniş təşkilatı vasitəsilə aparıla bilər. Kart məlumatlarınız bizə gəlmir.
- Qiymətlər yerli valyutada təxmini göstərilə bilər; yekun məbləğ və vergi ödəniş səhifəsində göstərilir.
- Qiymət dəyişikliyi barədə ən azı 14 gün əvvəl xəbər veririk. Yeni qiymət növbəti yenilənmədən qüvvəyə minir.
- Geri qaytarma qaydaları [Geri qaytarma siyasətində](/refund-policy) göstərilib.

## 7. Qadağan olunan istifadə
${P}-dən qanunsuz, zərərli və ya başqalarının hüquqlarını pozan məqsədlər üçün istifadə etmək olmaz. Tam siyahı: [Qəbuledilən istifadə qaydaları](/acceptable-use). Həmçinin aşağıdakılar qadağandır:
- istənilən cinsi açıq-saçıq, pornoqrafik və ya NSFW məzmun (mətn, şəkil, video, səs) yaratmaq;
- limitləri, təhlükəsizlik və ya ödəniş mexanizmlərini aşmağa cəhd etmək;
- xidməti avtomatik vasitələrlə kütləvi şəkildə yükləmək (icazəsiz skreypinq);
- xidməti və ya modelləri tərsinə mühəndislik etmək;
- ${P}-in nəticələrindən rəqib süni intellekt modelini öyrətmək üçün istifadə etmək;
- hesabı satmaq, icarəyə vermək və ya başqası ilə paylaşmaq.

## 8. API (biznes inteqrasiyası)
Biznes müştərilərinə (məs. tərəfdaş saytlar) \`/v1\` API-si üçün açar verilə bilər.
- API açarı məxfidir və yalnız serverdən istifadə olunmalıdır.
- API vasitəsilə göndərilən mesajlar ${P} tərəfindən saxlanılmır və jurnala yazılmır.
- Tərəfdaş öz istifadəçilərinə qarşı məxfilik öhdəliklərinə özü cavabdehdir.
- Açarı limitləri aşmaq və ya qaydaları pozmaq üçün istifadə edən tərəfdaşın açarı ləğv edilə bilər.

## 9. Üçüncü tərəf xidmətləri
${P} Google (Gemini, Google ilə giriş), Railway (hosting), fal.ai və Runway (video) kimi provayderlərə əsaslanır. Onların fasilələrinə və ya dəyişikliklərinə görə funksiyalar müvəqqəti işləməyə bilər.

## 10. Əqli mülkiyyət
${P} adı, loqosu, dizaynı və proqram təminatı bizə məxsusdur. Bu şərtlər sizə yalnız xidmətdən şəxsi və ya işgüzar məqsədlə istifadə hüququ verir. Başqa hüquq verilmir.

## 11. Hesabın dayandırılması
- Bu şərtləri pozduğunuzda, qanun tələb etdikdə və ya istifadəçilərə ya da xidmətə real risk olduqda hesabınızı məhdudlaşdıra, dayandıra və ya bağlaya bilərik.
- Mümkün olduqda bu barədə sizə əvvəlcədən xəbər veririk.
- Siz də istifadəni istənilən vaxt dayandıra və hesabınızı silə bilərsiniz.

## 12. Zəmanətdən imtina
Xidmət **"olduğu kimi"** və **"mövcud olduğu qədər"** təqdim olunur. Qanunun icazə verdiyi həddə xidmətin fasiləsiz və ya xətasız işləyəcəyinə, nəticələrin dəqiq olacağına və ya konkret məqsədə uyğun gələcəyinə zəmanət vermirik.

## 13. Məsuliyyətin məhdudlaşdırılması
- Qanunun icazə verdiyi həddə dolayı, təsadüfi və ya nəticə kimi yaranan zərərlərə (gəlir, məlumat itkisi və s.) görə məsuliyyət daşımırıq.
- Hər halda ümumi məsuliyyətimiz son 12 ayda xidmət üçün bizə ödədiyiniz məbləğlə məhdudlaşır. Ödəniş etməmisinizsə, bu məbləğ 100 AZN-dir.
- Bu bənd qanunla məhdudlaşdırıla bilməyən məsuliyyətə (məs. qəsdən vurulan zərər) şamil edilmir.

## 14. Dəyişikliklər
Bu şərtləri yeniləyə bilərik. Əhəmiyyətli dəyişikliklər barədə tətbiqdə və ya e-poçtla xəbər veririk. Dəyişiklikdən sonra istifadəni davam etdirmək yeni şərtləri qəbul etmək deməkdir.

## 15. Tətbiq olunan hüquq
Bu şərtlər **Azərbaycan Respublikasının qanunvericiliyi** ilə tənzimlənir. Mübahisələr əvvəlcə danışıqlar yolu ilə, alınmadıqda Azərbaycan Respublikasının məhkəmələrində həll edilir. İstehlakçı kimi sizə qanunla verilən hüquqlar bundan məhdudlaşmır.

## 16. Əlaqə
${O}. Suallar üçün: **${E}**${WA ? ` · WhatsApp: ${WA}` : ""}`,

    en: `These terms govern your use of the ${P} AI assistant (website, mobile app and API), operated by **${OEN}** ("we"). By creating an account or using ${P} you accept these terms, the [Privacy Policy](/privacy) and the [Acceptable Use Policy](/acceptable-use).

## 1. The service
${P} offers chat, coding help, image and video generation and voice conversation. Answers are generated with models from Google Gemini and other AI providers. Features, models and limits may change, be added or be discontinued.

## 2. Eligibility
- You must be **at least 18 years old** to use ${P}.
- If you use ${P} for a company, you confirm that you can bind that company to these terms.
- If we closed your account for breaking the rules, you may not open a new one.

## 3. Your account
- Provide accurate information when you sign up.
- You are responsible for keeping your password and device secure. Activity in your account counts as yours.
- If you think someone used your account without permission, tell us at ${E} right away.
- You can delete your account at any time in **Settings → Account → Delete account**.

## 4. Your content
- "Content" means what you send (text, files and images, the "input") and what ${P} returns (answers, images and videos, the "output").
- **As between you and us, you own your content** to the extent the law allows. We claim no rights in outputs.
- You allow us to process your content to provide the service: generating answers, storing and showing your chats, and keeping the service secure.
- **We do not use your chats to train models** unless you turn on "Help improve Flex" yourself. Even then, only answers you rate 👍 are kept, anonymously.
- You are responsible for making sure your input is lawful and doesn't infringe anyone's rights, such as copyright, privacy or trademarks.
- AI may produce similar outputs for similar requests. Similar outputs that other users receive are not your content.
- **Sharing to the Feed.** You can choose to share your own video with “Share to Feed”. The video is first checked automatically by AI (videos that break the rules are not shared; unclear cases go to a human); once accepted the video, your prompt, your name (first name + initial) and your profile picture are visible to all users, who can like and comment on it. You give us the right to show that video inside Flex. You can remove the post at any time. Comments are public too; abusive or unlawful comments are removed. Videos and comments can be hidden automatically after user reports. The Feed is ordered automatically by views, likes, comments and remixes.
- **Creator rewards.** When another paying user makes a video with the prompt of your Feed video, when your video reaches 1,000 finished views, or when a friend who joined with your invite link buys a paid plan and keeps it for 7 days, credits are added to your account. Rewards are Flex credits only — they have no cash value and cannot be transferred; there is a monthly limit; fake views, fake accounts or refunded payments earn nothing. We may change the amounts and terms or end the programme.
- **Your own photos (My people).** Photos of people you upload for pictures and videos must be of you or of people who have agreed. Uploading famous people, politicians or children without a parent's consent, deceiving or insulting anyone, or making intimate or misleading images of someone without their consent is forbidden and can end your account. The results are AI-generated and not real events.
- **Songs.** Flex writes song lyrics and music with AI (lyrics by Google Gemini, singing by MiniMax Music via fal.ai). Asking to copy someone else's lyrics or to imitate a real singer's name or voice, and uploading copyrighted lyrics, is forbidden. Songs are AI-generated; when you share or publish one, you are responsible for any resemblance to existing works.
- **Games.** Flex writes game code from your description with AI (Anthropic Claude, Google Gemini as a fallback). The game runs in a locked frame with no access to your Flex account, files or the internet. A game you share by link can be played by anyone with the link without an account; you can turn the link off or delete the game at any time. Games that copy someone else's protected characters, names or designs, or that are harmful or deceptive, are forbidden. Complex games may contain bugs — errors the game reports itself can be fixed for free.

## 5. Accuracy of AI output
${P} can be wrong, incomplete or out of date. Output is not medical, legal, financial or other professional advice. Check important information before you rely on it. See the [AI notice](/ai-notice).

## 6. Credits, subscriptions and payments
- Generating images and video uses **credits**. Chat usage limits depend on your plan: there is a limit per 5-hour session and per week, and both reset automatically. When a limit is reached, the reset time is shown.
- New accounts may receive starter credits. Each action's price is shown in **Settings → Credits & plans**.
- Credits have no cash value. They cannot be exchanged for money or transferred to another account.
- If a generation fails for technical reasons, its credits are **refunded automatically**.
- **Paid plans (Plus, Pro)** are monthly or yearly subscriptions. Plan credits are added at the start of each billing period; unused plan credits do not roll over.
- **Auto-renewal.** Subscriptions renew automatically at the end of each period at the same price, and your chosen payment method is charged, until you cancel.
- **Cancellation.** You can cancel at any time in **Settings → Credits & plans → Manage subscription**. After cancelling, the plan stays active until the end of the paid period and then moves to the free plan.
- **Credit packs** are one-time purchases and do not expire while your account exists.
- **Payment partner.** International card payments are processed by **Creem** (creem.io), our online reseller and Merchant of Record: it takes the payment, calculates VAT/sales tax and sends the receipt. Payments in AZN with Azerbaijani cards may be handled by a licensed local payment provider. Your card details never reach us.
- Prices may be shown as an estimate in your local currency; the final amount and tax are shown at checkout.
- We give at least 14 days' notice of price changes. A new price applies from your next renewal.
- Refunds are covered by our [Refund Policy](/refund-policy).

## 7. Prohibited use
Do not use ${P} for unlawful or harmful purposes, or in ways that violate others' rights. The full list is in the [Acceptable Use Policy](/acceptable-use). You also must not:
- generate any sexually explicit, pornographic or NSFW content (text, images, video or audio);
- try to get around limits, safety measures or payment mechanisms;
- bulk-download the service with automated tools (unauthorized scraping);
- reverse engineer the service or its models;
- use ${P} outputs to train a competing AI model;
- sell, rent or share your account.

## 8. API (business integrations)
We may issue business customers, such as partner websites, a key for the \`/v1\` API.
- API keys are secret and may only be used server-side.
- ${P} does not store or log messages sent through the API.
- Partners are responsible for their own privacy obligations to their users.
- We may revoke a key that is used to get around limits or break these rules.

## 9. Third-party services
${P} relies on providers such as Google (Gemini, Google sign-in), Railway (hosting), fal.ai and Runway (video). Their outages or changes can make features temporarily unavailable.

## 10. Intellectual property
We own the ${P} name, logo, design and software. These terms give you only the right to use the service for personal or business purposes. No other rights are granted.

## 11. Suspension and termination
- We may limit, suspend or close your account if you break these terms, if the law requires it, or if there is a real risk to users or the service.
- Where possible, we tell you in advance.
- You can stop using ${P} and delete your account at any time.

## 12. Disclaimer
The service is provided **"as is"** and **"as available"**. To the extent the law allows, we make no warranty that it will be uninterrupted or error-free, that output will be accurate, or that it will fit a particular purpose.

## 13. Limitation of liability
- To the extent the law allows, we are not liable for indirect, incidental or consequential damages, such as lost profits or data.
- Our total liability is limited to the amount you paid us for the service in the last 12 months. If you paid nothing, it is limited to AZN 100.
- This section does not limit liability that cannot be limited by law, such as liability for intentional harm.

## 14. Changes
We may update these terms. We announce significant changes in the app or by email. If you keep using ${P} after a change, you accept the new terms.

## 15. Governing law
These terms are governed by the **laws of the Republic of Azerbaijan**. We will first try to settle any dispute by negotiation. If that fails, the courts of the Republic of Azerbaijan will decide. This does not limit the rights consumer law gives you.

## 16. Contact
${OEN}. Questions: **${E}**${WA ? ` · WhatsApp: ${WA}` : ""}`,
  },
};

const privacy: LegalDoc = {
  id: "privacy",
  title: { az: "Məxfilik siyasəti", en: "Privacy Policy" },
  summary: {
    az: "Hansı məlumatları toplayırıq, niyə, kimlə paylaşırıq və hüquqlarınız",
    en: "What we collect, why, who we share it with and your rights",
  },
  body: {
    az: `Bu siyasət ${P}-in fərdi məlumatlarınızı necə topladığını, istifadə etdiyini və qoruduğunu izah edir. Məlumatlar **"Fərdi məlumatlar haqqında" Azərbaycan Respublikasının Qanununa** (11 may 2010, №998-IIIQ) uyğun emal olunur. Məlumatların sahibi və operatoru: **${O}**.

## Qısaca
- Söhbətlərinizi **satmırıq** və razılığınız olmadan **model öyrətmək üçün istifadə etmirik** ("Flex-i yaxşılaşdırmağa kömək et" standart olaraq söndürülüb).
- Reklam və izləmə kukiləri istifadə etmirik.
- Söhbətlərinizi və hesabınızı istənilən vaxt özünüz silə bilərsiniz.

## 1. Topladığımız məlumatlar
**Hesab məlumatları**
- E-poçt ünvanı və ad.
- Şifrənin yalnız geri çevrilməz heş (scrypt) forması. Şifrənin özünü saxlamırıq.
- Google ilə daxil olsanız: Google hesab identifikatoru, ad və profil şəklinin ünvanı.

**Məzmun**
- Göndərdiyiniz mesajlar, fayllar və şəkillər.
- Yaradılan cavablar, şəkillər və videolar.
- Söhbət başlıqları.
- "Baza" bölməsinə yüklədiyiniz fayllar (qiymət cədvəlləri, müqavilələr, məhsul məlumatları). Onlar yalnız sizin söhbətlərinizdə, komanda bazası isə yalnız komandanızın üzvlərinin söhbətlərində istifadə olunur. Faylı silən kimi bazadan da silinir.
- Kəşf et-də özünüz paylaşdığınız videolar, bəyənmələriniz və yazdığınız rəylər. Paylaşılan video, prompt, adınız (ad + soyadın ilk hərfi), profil şəkliniz və rəyləriniz digər istifadəçilərə görünür; bəyənmələrinizin yalnız sayı görünür.

**Səsli söhbət**
- Səsiniz cavab yaratmaq üçün real vaxtda Google-a ötürülür.
- ${P} səs yazılarını saxlamır.

**İstifadə məlumatları**
- Əməliyyatın növü (məs. "şəkil yaradıldı"), sərf olunan kredit və vaxt.
- Bunlar balansı hesablamaq və sui-istifadənin qarşısını almaq üçündür.

**Texniki məlumatlar**
- IP ünvanı müraciət limitləri üçün yalnız serverin müvəqqəti yaddaşında saxlanılır.
- Ziyarətçi sayı kukisiz sayılır: IP və brauzer məlumatından hər gün dəyişən açarla anonim heş yaradılır (IP özü saxlanılmır), 60 gündən sonra silinir.
- Hesabların, planların və ödənişlərin gündəlik ehtiyat nüsxəsi (söhbətlər və parollar olmadan) operatorun e-poçtuna göndərilir.
- Xəta qeydlərində e-poçt, telefon və açarlar gizlədilir.
- Sürət ölçmələri: ekran dəyişəndə tətbiq 1 saniyə yavaşlama və ya titrəmə olub-olmadığını ölçür; yalnız pis keçidlər (ekran adı, cihaz növü, ölçülər) hesabınızla birlikdə 14 gün saxlanılır və yalnız xətaları düzəltmək üçün istifadə olunur.
- **Flex-i yaxşılaşdırmaq (yalnız razılıqla, standart olaraq söndürülüb).** Ayarlar → Məxfilik bölməsində bunu açsanız, 👍 bəyəndiyiniz sual və cavablar hesabınızla əlaqəsi olmadan, e-poçt, telefon, kart və açarlar silinərək saxlanılır. Onlardan Flex-in keyfiyyətini artırmaq və gələcəkdə Flex-in öz modelini öyrətmək üçün istifadə oluna bilər. Belə cavablardan ümumi, şəxsi olmayan faktlar çıxarıla bilər; onlar yalnız Flex komandası yoxlayıb təsdiqləyəndən sonra istifadə olunur.

**Cihazınızda saxlananlar**
- Giriş tokeni, dil və mövzu seçimi brauzerin yerli yaddaşında (localStorage) saxlanılır.
- Son açdığınız bir neçə söhbət və kitabxana siyahısı da cihazınızda saxlanılır ki, dərhal açılsın. Hesabdan çıxanda silinir.
- **Personajlarım:** şəkil/video üçün yüklədiyiniz insan şəkilləri və adları. Yalnız sizin istəyinizlə həmin şəkil/videonu yaratmaq üçün şəkil modelinə (Google Gemini) göndərilir, başqaları görmür, model öyrətmək üçün istifadə olunmur; sildikdə şəkil serverdən də silinir.
- Bir texniki kuki var: **flex_theme** (açıq/qaranlıq mövzu), yalnız telefonda açılış ekranının rəngi düz olsun deyə.
- Reklam və analitika kukiləri yoxdur.

## 2. Niyə emal edirik
| Məqsəd | Əsas |
|---|---|
| Hesab yaratmaq, giriş, söhbətləri göstərmək | Xidmət müqaviləsinin icrası |
| Süni intellekt cavabları, şəkil, video, səs | Xidmət müqaviləsinin icrası |
| Kreditlərin hesablanması | Xidmət müqaviləsinin icrası |
| Təhlükəsizlik, sui-istifadə və spamın qarşısının alınması | Qanuni maraq |
| Qanuni tələblərin yerinə yetirilməsi | Qanuni öhdəlik |
| Xidmət barədə vacib bildirişlər | Xidmət müqaviləsinin icrası |

Hesab yaradanda bu siyasətə əsasən məlumatlarınızın emalına razılıq vermiş olursunuz. Razılığınızı hesabınızı silməklə geri götürə bilərsiniz.

## 3. Kimlərlə paylaşırıq
Məlumatlarınızı **satmırıq**. Yalnız xidmətin işləməsi üçün aşağıdakı provayderlərə ötürürük:
- **Google LLC.** Gemini API (mətn, şəkil, video, səs cavabları), Google ilə giriş və şriftlər (Google Fonts).
- **Railway Corp.** Server və verilənlər bazası (hosting).
- **Creem** (creem.io). Ödənişlər (satıcı/Merchant of Record): ad, e-poçt, ölkə, ödəniş məlumatları. Kart məlumatları birbaşa Creem-ə daxil edilir və bizdə saxlanmır. Şəkil və video təsvirləriniz yaratmadan əvvəl təhlükəsizlik yoxlaması üçün Creem-in moderasiya xidmətinə göndərilir.
- **Resend**: hesab məktubları (şifrə yeniləmə, e-poçt təsdiqi) üçün e-poçt ünvanınız.
- **Telegram** (Telegram Messenger Inc.) — yalnız Telegram hesabınızı Flex-ə qoşsanız: botla yazışmanız Telegram vasitəsilə ötürülür və Flex-də «Telegram» söhbəti kimi saxlanılır. İstənilən vaxt Ayarlar → Qoşulmalar-dan ayıra bilərsiniz.
- **fal.ai** (Meta Muse Video 2, Meta Muse Image 2 və FLUX modellərini işlədir) və **Runway AI, Inc.** Şəkil və ya video istəyəndə təsviriniz (və əlavə etdiyiniz şəkil) bu mühərriklərdən birinə göndərilə bilər; avtomatik rejimdə Flex ən güclü işləyən mühərriki özü seçir.
- **Anthropic PBC** və **OpenAI**: yalnız tərəfdaş modellərdən birini özünüz seçəndə həmin söhbətin mesajları onlara göndərilir. Şəkil yaradanda yazdığınız təsvir OpenAI-a (GPT Image) göndərilə bilər.
- **Epoint** və **Payriff** (yalnız manatla kartla ödəyəndə): sifariş nömrəsi və məbləğ. Kart məlumatları birbaşa onların səhifəsində daxil edilir və bizdə saxlanmır.
- **Cloudflare, Inc.**: domen (DNS), sayt trafikinin qorunması və support@ / info@ poçtunun yönləndirilməsi.
- **Apple** və **GitHub**: yalnız onlarla daxil olanda (ad, e-poçt). **GitHub** və **Notion**: yalnız onları özünüz qoşanda, icazə verdiyiniz məlumatlar oxunur.
- **Dövlət orqanları.** Yalnız qanunla nəzərdə tutulmuş hallarda və qaydada.

Provayderlər məlumatları öz şərtləri və məxfilik siyasətləri çərçivəsində, xidməti göstərmək üçün emal edir.

## 4. Transsərhəd ötürmə
Provayderlərimizin serverləri Azərbaycandan kənarda (əsasən ABŞ və Avropada) yerləşir. Ona görə məlumatlarınız xaricə ötürülür. Bunu qanunvericiliyə uyğun, şifrələnmiş kanallar (HTTPS/TLS) ilə və yalnız xidmət üçün lazım olan həcmdə edirik.

## 5. Saxlama müddəti
- **Söhbətlər və media** siz silənə qədər saxlanılır. Bir söhbəti, bütün söhbətləri (**Ayarlar → Məxfilik**) və ya bütün hesabı (**Ayarlar → Hesab**) silə bilərsiniz.
- **Hesab silinəndə** profil, söhbətlər, mesajlar, şəkil və videolar dərhal silinir. İstifadə statistikası anonimləşdirilir.
- Texniki ehtiyat nüsxələrdə məlumatlar qısa müddət qala bilər, sonra avtomatik silinir.
- **API (biznes inteqrasiyası)** vasitəsilə gələn mesajlar ümumiyyətlə saxlanılmır.

## 6. Təhlükəsizlik
- Bütün bağlantılar şifrələnir (HTTPS).
- Şifrələr heşlənir. API açarları yalnız SHA-256 heş kimi saxlanılır.
- Giriş tokenləri imzalanır. İdarəetmə panelinə giriş məhduddur.

Heç bir sistem tam təhlükəsiz deyil. Məlumat sızması baş versə, qanunun tələb etdiyi qaydada sizə və müvafiq orqanlara məlumat veririk.

## 7. Hüquqlarınız
Qanuna əsasən aşağıdakı hüquqlarınız var:
- haqqınızda hansı məlumatların emal olunduğunu bilmək və onların surətini almaq;
- səhv məlumatları düzəltmək (ad **Ayarlar → Profil**-də dəyişir);
- məlumatlarınızın silinməsini tələb etmək;
- emala etiraz etmək və razılığı geri götürmək;
- hüquqlarınız pozulduğunu düşünürsünüzsə, səlahiyyətli dövlət orqanına və ya məhkəməyə müraciət etmək.

Sorğu üçün **${E}** ünvanına yazın. 30 gün ərzində cavab veririk.

### Avropa Birliyi, AİZ və Böyük Britaniya istifadəçiləri üçün (GDPR)
Məlumatlarınızı bu hüquqi əsaslarla emal edirik:
- **Müqavilənin icrası:** hesab, söhbətlər, fayllar, yaradılan media və plan — xidməti göstərmək üçün.
- **Qanuni maraq:** təhlükəsizlik, sui-istifadənin qarşısının alınması, limitlər və xəta qeydləri.
- **Razılıq:** yaddaş (Flex-in sizin haqqınızda yadda saxladığı faktlar), Flex-i yaxşılaşdırmaq üçün adsız nümunələr, bildirişlər və qoşduğunuz xidmətlər (Google, GitHub, Notion). Razılığı istənilən vaxt Ayarlarda geri götürə bilərsiniz.
- **Qanuni öhdəlik:** ödəniş və vergi qeydləri qanunun tələb etdiyi müddətdə saxlanılır.

Yuxarıdakı hüquqlardan əlavə, məlumatlarınızı maşın oxuya bilən formatda almaq (**Ayarlar → Məxfilik → Məlumatlarımı yüklə**) və emalın məhdudlaşdırılmasını tələb etmək hüququnuz var. Yaşadığınız ölkənin məlumatların qorunması üzrə nəzarət orqanına şikayət edə bilərsiniz.

Məlumatlar Avropadan kənara (əsasən ABŞ-a) ötürülür. Bunun üçün provayderlərimizin təqdim etdiyi Standart Müqavilə Bəndlərinə (SCC) və ya bərabər təminatlara əsaslanırıq. Hüquqi nəticə doğuran avtomatlaşdırılmış qərarlar qəbul etmirik.

## 8. Uşaqlar
${P} 18 yaşdan kiçik şəxslər üçün nəzərdə tutulmayıb. Belə şəxsin məlumatlarını topladığımızı aşkar etsək, onları silirik.

## 9. Dəyişikliklər
Bu siyasəti yeniləyə bilərik. Əhəmiyyətli dəyişikliklər barədə tətbiqdə xəbər veririk. Səhifənin yuxarısındakı tarix son yenilənməni göstərir.

## 10. Əlaqə
Məxfilik sualları üçün: **${E}**`,

    en: `This policy explains how ${P} collects, uses and protects your personal data. We process data in line with the **Law of the Republic of Azerbaijan "On Personal Data"** (11 May 2010, No. 998-IIIQ). The owner and operator of the data is **${OEN}**.

## In short
- We **don't sell** your chats and **don't use them to train models** without your consent ("Help improve Flex" is off by default).
- We use no advertising or tracking cookies.
- You can delete your chats and your account yourself at any time.

## 1. What we collect
**Account**
- Email address and name.
- A one-way hash (scrypt) of your password. We never store the password itself.
- If you sign in with Google: your Google account ID, name and profile picture URL.

**Content**
- Messages, files and images you send.
- Generated answers, images and videos.
- Chat titles.
- Files you upload to the "Base" (price lists, contracts, product info). They are used only in your own chats; a team base only in your team members' chats. Deleting a file removes it from the base.
- Videos you choose to share to Explore, your likes and your comments. A shared video, its prompt, your name (first name + initial), your profile picture and your comments are visible to other users; for likes only the count is shown.

**Voice**
- Your voice is streamed to Google in real time to generate replies.
- ${P} does not store recordings.

**Usage**
- The type of action (for example, "image generated"), credits spent and the time.
- We use this to keep your balance and prevent abuse.

**Technical**
- Your IP address, kept only in server memory for rate limiting.
- Visitors are counted without cookies: an anonymous hash of IP and browser with a key that changes daily (the IP itself is not stored), deleted after 60 days.
- A daily backup of accounts, plans and payments (without chats or passwords) is e-mailed to the operator.
- Error records, with emails, phone numbers and keys redacted.
- Smoothness measurements: when the screen changes, the app checks for one second whether it froze or shook; only bad changes (screen name, device type, measurements) are kept with your account for 14 days and used only to fix problems.
- **Improving Flex (only with your consent, off by default).** If you turn this on in Settings → Privacy, questions and answers you rate 👍 are kept without any link to your account, with e-mails, phone numbers, card details and keys removed. They may be used to improve Flex and, in the future, to train Flex's own model. General, non-personal facts may be drawn from them; these are used only after the Flex team has reviewed and approved them.

**On your device**
- Your sign-in token, language and theme, kept in local storage.
- Your last few chats and your library list, so they open instantly. Removed when you sign out.
- **My people:** photos and names of people you upload for pictures and videos. They are sent to the image model (Google Gemini) only to make the picture or video you ask for, are never shown to others or used for training, and the photo is deleted from the server when you remove it.
- One technical cookie: **flex_theme** (light/dark), only so the phone's launch screen has the right colour.
- No advertising or analytics cookies.

## 2. Why we process it
| Purpose | Basis |
|---|---|
| Account, sign-in, showing your chats | Performance of contract |
| AI answers, images, video, voice | Performance of contract |
| Credit accounting | Performance of contract |
| Security, abuse and spam prevention | Legitimate interest |
| Complying with the law | Legal obligation |
| Important service notices | Performance of contract |

By creating an account you consent to processing as described here. You can withdraw consent by deleting your account.

## 3. Who we share it with
We **do not sell** your data. We pass it only to providers that run the service:
- **Google LLC.** The Gemini API (text, image, video and voice), Google sign-in, and fonts (Google Fonts).
- **Railway Corp.** Servers and database (hosting).
- **Creem** (creem.io). Payments (Merchant of Record): name, email, country and payment details. Card details are entered directly with Creem and are never stored by us. Your image and video prompts are also sent to Creem's moderation service for a safety check before generation.
- **Resend**: your email address, for account emails (password reset, email confirmation).
- **Telegram** (Telegram Messenger Inc.) — only if you link your Telegram account: your bot chat passes through Telegram and is saved in Flex as a “Telegram” chat. You can unlink any time in Settings → Connections.
- **fal.ai** (runs Meta Muse Video 2, Meta Muse Image 2 and FLUX models) and **Runway AI, Inc.** When you ask for an image or video, your prompt (and any image you attach) may be sent to one of these engines; in automatic mode Flex picks the strongest working engine itself.
- **Anthropic PBC** and **OpenAI**: only when you pick one of the partner models yourself, the messages of that chat are sent to them. When you create an image, your prompt may be sent to OpenAI (GPT Image).
- **Epoint** and **Payriff** (only when paying by card in AZN): order number and amount. Card details are entered on their page and never stored by us.
- **Cloudflare, Inc.**: domain (DNS), protection of site traffic and forwarding of support@ / info@ mail.
- **Apple** and **GitHub**: only when you sign in with them (name, email). **GitHub** and **Notion**: only when you connect them yourself; only the data you authorise is read.
- **Authorities.** Only where and as the law requires.

Providers process data under their own terms and privacy policies, only to provide the service.

## 4. International transfers
Our providers' servers are outside Azerbaijan, mainly in the US and Europe, so your data is transferred abroad. We do this as the law allows, over encrypted channels (HTTPS/TLS), and only as far as the service needs.

## 5. Retention
- **Chats and media** are kept until you delete them. You can delete one chat, all chats (**Settings → Privacy**) or your whole account (**Settings → Account**).
- **When you delete your account**, your profile, chats, messages, images and videos are deleted immediately. Usage statistics are anonymized.
- Technical backups may keep data for a short time before it is deleted automatically.
- Messages sent through the **business API** are not stored at all.

## 6. Security
- All connections use HTTPS.
- Passwords are hashed. API keys are stored only as SHA-256 hashes.
- Sign-in tokens are signed, and admin access is restricted.

No system is perfectly secure. If a breach happens, we notify you and the authorities as the law requires.

## 7. Your rights
Under the law, you have these rights:
- to know what data about you is processed, and to get a copy;
- to correct inaccurate data (change your name in **Settings → Profile**);
- to have your data deleted;
- to object to processing and withdraw consent;
- to complain to the competent authority or a court if you believe your rights were violated.

Send requests to **${E}**. We reply within 30 days.

### Users in the EU, EEA and UK (GDPR)
We process your data on these legal bases:
- **Performance of a contract:** account, chats, files, generated media and your plan — to provide the service.
- **Legitimate interests:** security, abuse prevention, rate limits and error logs.
- **Consent:** memory (facts Flex remembers about you), anonymous examples to improve Flex, notifications and the services you connect (Google, GitHub, Notion). You can withdraw consent at any time in Settings.
- **Legal obligation:** payment and tax records are kept for as long as the law requires.

In addition to the rights above, you can receive your data in a machine-readable format (**Settings → Privacy → Download my data**) and ask us to restrict processing. You can complain to the data protection authority of the country where you live.

Data is transferred outside Europe (mainly to the USA). For this we rely on the Standard Contractual Clauses (SCCs) or equivalent safeguards offered by our providers. We do not make automated decisions that have legal effects on you.

## 8. Children
${P} is not intended for anyone under 18. If we learn we hold such a person's data, we delete it.

## 9. Changes
We may update this policy and will announce significant changes in the app. The date at the top shows the last update.

## 10. Contact
Privacy questions: **${E}**`,
  },
};

const acceptableUse: LegalDoc = {
  id: "acceptable-use",
  title: { az: "Qəbuledilən istifadə qaydaları", en: "Acceptable Use Policy" },
  summary: {
    az: "Flex ilə nəyi etmək olmaz",
    en: "What you may not do with Flex",
  },
  body: {
    az: `${P}-dən məsuliyyətlə istifadə edin. Aşağıdakılar **qadağandır** və hesabın bağlanmasına səbəb ola bilər.

## Qanunsuz və təhlükəli fəaliyyət
- Qanunsuz fəaliyyəti planlaşdırmaq və ya ona kömək etmək.
- Silah, partlayıcı, kimyəvi, bioloji, radioloji və ya nüvə təhlükəsi yaradan vasitələrin hazırlanması.
- Zərərli proqram, viruslar, fişinq, sistemlərə icazəsiz giriş.
- Terrorizmi, zorakılığı və ya ekstremizmi təbliğ etmək.

## Uşaqların təhlükəsizliyi
- Yetkinlik yaşına çatmayanları cinsi xarakterli və ya istismara yönəlmiş şəkildə təsvir edən **istənilən məzmun mütləq qadağandır**.
- Belə hallar barədə səlahiyyətli orqanlara məlumat verilir.

## Cinsi və yetkinlər üçün (NSFW) məzmun
- **İstənilən cinsi açıq-saçıq, pornoqrafik və ya NSFW məzmunun yaradılması qadağandır** — mətn, şəkil, video, səs və ya oyun formasında, real və ya uydurma şəxslərlə, istənilən yaşda.
- Çılpaqlıq, cinsi aktlar və ya cinsi məqsədli təsvirlər istəyən sorğular avtomatik moderasiya ilə rədd edilir; təkrar cəhdlər hesabın bağlanmasına səbəb olur.

## Başqalarına zərər
- Təhqir, hədə, təqib, nifrət nitqi, ayrı-seçkilik.
- Real şəxslərin razılığı olmadan intim, alçaldıcı və ya aldadıcı təsvirlərini (deepfake) yaratmaq.
- Başqasının şəxsi məlumatlarını (ünvan, telefon, sənədlər) toplamaq və ya yaymaq.
- Başqa şəxsi, şirkəti və ya dövlət orqanını təqlid etmək.

## Aldatma
- Fırıldaqçılıq, saxta sənəd, saxta rəy və ya saxta qəbz hazırlamaq.
- Seçkilər, sağlamlıq və ya fövqəladə hallar barədə qəsdən yanlış məlumat yaymaq.
- Süni intellektlə yaradılan məzmunu aldatmaq məqsədilə insan işi kimi təqdim etmək.

## Hüquq pozuntuları
- Müəllif hüququ, ticarət nişanı və ya digər əqli mülkiyyət hüquqlarını pozmaq.
- Başqasının əsərini icazəsiz surətdə çıxarıb yaymaq.

## Xidmətə qarşı hərəkətlər
- Limitləri, təhlükəsizlik filtrlərini və ya kredit sistemini aşmağa cəhd.
- Spam, botlarla kütləvi sorğu, xidmətin işini pozmaq.
- Hesabı və ya API açarını başqaları ilə paylaşmaq və ya satmaq.

## Yüksək riskli sahələr
Tibb, hüquq, maliyyə, işə qəbul və ya kredit kimi insanlara ciddi təsir edən qərarlarda ${P}-in nəticələrindən istifadə edirsinizsə, son qərarı səlahiyyətli insan verməlidir.

## Pozuntu barədə məlumat vermək
Qaydaların pozulduğunu görsəniz, **${E}** ünvanına yazın.`,

    en: `Use ${P} responsibly. The following is **prohibited** and may lead to account closure.

## Illegal and dangerous activity
- Planning or assisting illegal activity.
- Developing weapons, explosives, or chemical, biological, radiological or nuclear threats.
- Malware, viruses, phishing and unauthorized access to systems.
- Promoting terrorism, violence or extremism.

## Child safety
- **Any content that sexualizes or exploits minors is strictly prohibited.**
- We report such cases to the authorities.

## Sexual and adult (NSFW) content
- **Generating any sexually explicit, pornographic or NSFW content is prohibited** — as text, images, video, audio or games, with real or fictional people, of any age.
- Prompts asking for nudity, sexual acts or sexualized imagery are refused by automated moderation; repeated attempts lead to account closure.

## Harming others
- Harassment, threats, stalking, hate speech and discrimination.
- Intimate, degrading or deceptive images of real people without their consent (deepfakes).
- Collecting or exposing other people's personal data, such as addresses, phone numbers or documents.
- Impersonating a person, company or government body.

## Deception
- Fraud, or fake documents, reviews or receipts.
- Deliberately spreading false information about elections, health or emergencies.
- Presenting AI-generated content as human-made in order to deceive.

## Rights violations
- Infringing copyright, trademarks or other intellectual property.
- Copying and distributing others' works without permission.

## Abusing the service
- Trying to get around limits, safety filters or the credit system.
- Spam, bulk automated requests, or disrupting the service.
- Sharing or selling your account or API key.

## High-stakes decisions
If you use ${P} output in decisions that seriously affect people, such as medical, legal, financial, hiring or credit decisions, a qualified person must make the final call.

## Reporting
Report violations to **${E}**.`,
  },
};

const aiNotice: LegalDoc = {
  id: "ai-notice",
  title: { az: "Süni intellekt bildirişi", en: "AI Notice" },
  summary: {
    az: "Flex necə işləyir və nəticələrə nə qədər güvənmək olar",
    en: "How Flex works and how far to trust its output",
  },
  body: {
    az: `## Siz süni intellektlə danışırsınız
${P} insan deyil. Cavablar Google Gemini və digər süni intellekt modelləri ilə avtomatik yaradılır.

## Nəticələr səhv ola bilər
- ${P} inamlı tonda, amma yanlış məlumat verə bilər.
- Faktları, rəqəmləri, mənbələri və kodu yoxlayın.
- Biliklərin müəyyən kəsim tarixi var. Son hadisələri bilməyə bilər.
- Tibbi, hüquqi, maliyyə və psixoloji mövzularda nəticələr məlumat xarakterlidir. Mütəxəssis məsləhətini əvəz etmir.

## Yaradılan şəkil və videolar
- Süni intellektlə yaradılıb və real hadisələri əks etdirmir.
- Real insanlar kimi görünən şəxslər uydurmadır, əgər siz real şəxsin təsvirini istəməmisinizsə. Bu halda məsuliyyət sizin üzərinizdədir.
- Paylaşanda bunların süni intellektlə yaradıldığını qeyd etməyiniz tövsiyə olunur.
- ${P}-in yaratdığı şəkil fayllarına maşın oxuya bilən "AI ilə yaradılıb" işarəsi (IPTC/XMP meta məlumatı) əlavə olunur. Google modelləri ilə yaradılan şəkil və videolarda həmçinin Google-un görünməz SynthID su nişanı var.

## Kod
${P}-in yazdığı kodu istifadədən əvvəl yoxlayın və test edin. Önizləmə funksiyası kodu təcrid olunmuş mühitdə işlədir və hesabınıza toxunmur.

## Təhlükəsizlik
${P} zərərli sorğuları rədd etmək üçün qurulub, amma heç bir filtr mükəmməl deyil. Uyğunsuz cavab görsəniz, **${E}** ünvanına bildirin.

## Böhran vəziyyəti
Özünüzə və ya başqasına zərər vermək fikriniz varsa, dərhal **112**-yə zəng edin və ya yaxın birinə müraciət edin. ${P} təcili yardım xidməti deyil.`,

    en: `## You are talking to AI
${P} is not a person. Answers are generated automatically by Google Gemini and other AI models.

## Output can be wrong
- ${P} can sound confident and still be wrong.
- Check facts, numbers, sources and code.
- Its knowledge has a cutoff, so it may not know recent events.
- Medical, legal, financial and psychological output is for information only and does not replace a professional.

## Generated images and video
- They are made by AI and don't show real events.
- People who look real are fictional, unless you asked for a real person. In that case you are responsible.
- When you share them, we recommend saying they are AI-generated.
- Image files made by ${P} carry a machine-readable "AI-generated" label (IPTC/XMP metadata). Images and videos made with Google models also carry Google's invisible SynthID watermark.

## Code
Review and test code from ${P} before you use it. The preview feature runs code in an isolated sandbox that cannot touch your account.

## Safety
${P} is built to refuse harmful requests, but no filter is perfect. Report inappropriate answers to **${E}**.

## Crisis
If you are thinking about harming yourself or someone else, call **112** now or reach out to someone close to you. ${P} is not an emergency service.`,
  },
};

const refund: LegalDoc = {
  id: "refund-policy",
  title: { az: "Geri qaytarma siyasəti", en: "Refund Policy" },
  summary: {
    az: "Abunəlik və kredit paketləri üçün pulun geri qaytarılması",
    en: "Refunds for subscriptions and credit packs",
  },
  body: {
    az: `Bu siyasət ${P}-də edilən ödənişlərə aiddir. Beynəlxalq kart ödənişləri **Creem** (creem.io) tərəfindən emal olunur. Creem sifarişlərimiz üzrə satıcıdır (Merchant of Record) və geri qaytarmanı da o həyata keçirir.

## 1. 14 günlük zəmanət
- İlk dəfə pullu plan və ya kredit paketi alırsınızsa, ödənişdən sonrakı **14 gün ərzində** səbəb göstərmədən pulunuzu geri tələb edə bilərsiniz.
- Bu, hər hesab üçün bir dəfə tətbiq olunur.

## 2. Abunəliklər
- Abunəliyi istənilən vaxt ləğv edə bilərsiniz. Ləğvdən sonra yeni haqq tutulmur və plan ödənilmiş dövrün sonunadək işləyir.
- Avtomatik yenilənmə haqqı yenilənmədən sonrakı **14 gün ərzində** və həmin dövrdə plan kreditlərinin çoxu istifadə olunmayıbsa geri qaytarıla bilər.
- İllik planda 14 gündən sonra istifadə olunmamış tam aylar üçün qismən geri qaytarma tələb edə bilərsiniz.

## 3. Kredit paketləri
- İstifadə olunmamış kredit paketi alışdan sonrakı 14 gün ərzində tam geri qaytarılır.
- Qismən istifadə olunmuş paket üçün qalan kreditlərə uyğun hissə qaytarıla bilər.

## 4. Texniki nasazlıq
- Yaratma alınmasa, xərclənən kredit avtomatik geri yazılır — ayrıca müraciət lazım deyil.
- Səhvən iki dəfə ödəniş tutulubsa, artıq ödəniş həmişə qaytarılır.

## 5. Geri qaytarılmayan hallar
- [Qəbuledilən istifadə qaydalarının](/acceptable-use) pozulmasına görə bağlanmış hesablar.
- Sui-istifadə: təkrar-təkrar alıb geri qaytarma, saxta ödəniş və s.
- İstehlakçı hüquqları haqqında yerli qanun daha çox hüquq verirsə, qanun üstünlük təşkil edir.

## 6. Necə müraciət etmək olar
- Creem-in göndərdiyi qəbzdəki keçid vasitəsilə, və ya
- ${E} ünvanına${WA ? ` və ya WhatsApp-a (${WA})` : ""} hesabınızın e-poçtu və sifariş nömrəsi ilə yazın.

Geri qaytarma ödəniş etdiyiniz üsula edilir. Bankınızdan asılı olaraq 5–10 iş günü çəkə bilər.`,
    en: `This policy covers payments made on ${P}. International card payments are processed by **Creem** (creem.io), which is the Merchant of Record for our orders and issues refunds.

## 1. 14-day guarantee
- If you buy a paid plan or a credit pack for the first time, you can request a full refund **within 14 days** of payment, no questions asked.
- This applies once per account.

## 2. Subscriptions
- You can cancel at any time. After cancelling, you won't be charged again and the plan stays active until the end of the paid period.
- A renewal charge can be refunded **within 14 days** of the renewal if most of that period's plan credits have not been used.
- For yearly plans, after 14 days you may request a pro-rata refund for unused full months.

## 3. Credit packs
- An unused credit pack is fully refundable within 14 days of purchase.
- For a partly used pack, a refund proportional to the remaining credits may be issued.

## 4. Technical problems
- If a generation fails, its credits are refunded automatically — no request needed.
- If you were charged twice by mistake, the duplicate charge is always refunded.

## 5. When refunds are not given
- Accounts closed for breaking the [Acceptable Use Policy](/acceptable-use).
- Abuse, such as repeated buy-and-refund cycles or fraudulent payments.
- If local consumer law gives you more rights, the law takes precedence.

## 6. How to request a refund
- Through the link in the receipt Creem emailed you, or
- by emailing ${E}${WA ? ` or messaging us on WhatsApp (${WA})` : ""} with your account email and order number.

Refunds go back to the original payment method and may take 5–10 business days depending on your bank.`,
  },
};

const about: LegalDoc = {
  id: "about",
  title: { az: "Haqqımızda", en: "About us" },
  summary: {
    az: "Flex kimdir, nə edir və niyə yaradılıb",
    en: "Who is behind Flex, what it does and why",
  },
  body: {
    az: `${P} (flexmind.app) 2026-cı ildə Bakıda **Şərif Şahmurov** tərəfindən qurulub. Məqsəd video, şəkil, kod və təhlil üçün ən güclü süni intellekt alətlərini hər kəs üçün bir sürətli və sadə platformada birləşdirməkdir.

## ${P} nə edir
- **AI video** — mətndən və ya şəkildən kinematoqrafik video, 1080p-yə qədər.
- **AI şəkil və dizayn** — mətndən şəkil və foto redaktəsi.
- **Kod və tətbiq qurucu** — kod yazmaq, xəta tapmaq, veb səhifələrin canlı önizləməsi, Python ilə təhlil.
- **Mətn, araşdırma və səs** — dərin təhlil, sənədlər (PDF, Word, Excel, PowerPoint), tərcümə, canlı səsli danışıq və mətndən səsə.

Hamısı bir pəncərədədir: Mətn, Şəkil, Video və Kod rejimləri arasında bir toxunuşla keçirsiniz. ${P} 42 dildə, telefonda və kompüterdə işləyir.

## Texnologiya
${P} öz modellərini öyrətmir. Cavabları yaratmaq üçün tərəfdaşların süni intellekt modellərindən, o cümlədən Google Gemini-dən istifadə edir. Ətraflı: [Süni intellekt bildirişi](/ai-notice).

## Şirkət
- Operator: ${O}
- Ünvan: Bakı, Azərbaycan
- Sayt: ${LEGAL.site}
- E-poçt: support@flexmind.app${W ? `
- WhatsApp: ${W}` : ""}`,
    en: `${P} (flexmind.app) was founded in 2026 in Baku, Azerbaijan, by **Sharif Shahmurov** — to bring the world's most powerful AI tools for video, images, code and analysis together in one fast, simple platform for everyone.

## What ${P} does
- **AI video** — cinematic video from text or a photo, up to 1080p.
- **AI images & design** — text-to-image and photo editing.
- **Code & app builder** — write and debug code, live preview of web pages, Python analysis.
- **Text, research & voice** — deep analysis, documents (PDF, Word, Excel, PowerPoint), translation, live voice conversation and text-to-speech.

Everything lives in one window: switch between Text, Image, Video and Code with one tap. ${P} works in 42 languages, on phone and computer.

## Technology
${P} does not train its own models. To generate answers it uses AI models from partners, including Google Gemini. More in the [AI notice](/ai-notice).

## Company
- Operator: ${OEN}
- Location: Baku, Azerbaijan
- Website: ${LEGAL.site}
- Email: support@flexmind.app${W ? `
- WhatsApp: ${W}` : ""}`,
  },
};

export const LEGAL_DOCS: LegalDoc[] = [about, terms, privacy, refund, acceptableUse, aiNotice];
export const getLegalDoc = (id: string) => LEGAL_DOCS.find((d) => d.id === id);

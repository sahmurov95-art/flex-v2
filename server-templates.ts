/**
 * Official Azerbaijani document templates + voice-to-document.
 * The client (ui-Templates.tsx) sends the chat message with body.template = "<id>" (or "voice:<kind>");
 * the chat adds `templatePrompt(id)` to the system prompt so the model fills the right official structure
 * and returns a docx flexfile. Missing details stay ________ — never invented.
 */

const T: Record<string, { name: string; skeleton: string }> = {
  "leave": {
    name: "Məzuniyyət ərizəsi",
    skeleton: `Sağ yuxarı küncdə (sağa düzlənmiş, ayrı sətirlərdə): "<Şirkət> -in direktoru" / "<Rəhbərin adı, soyadı> -ə (-a)" / "<Vəzifə> <Ad Soyad Ata adı> -dan (-dən)".
Ortada başlıq: ƏRİZƏ
Mətn: "Xahiş edirəm, mənə <başlama tarixi> tarixdən etibarən <gün sayı> təqvim günü müddətinə növbəti (və ya ödənişsiz — istifadəçi deyibsə) əmək məzuniyyəti verəsiniz."
Aşağıda: Tarix: ____ (solda), İmza: ________ (sağda).`,
  },
  "hire": {
    name: "İşə qəbul ərizəsi",
    skeleton: `Sağ yuxarı: "<Şirkət> -in direktoru <Rəhbər> -ə" / "<Ad Soyad Ata adı> -dan, yaşadığı ünvan: <ünvan>, tel: <telefon>".
Başlıq: ƏRİZƏ
Mətn: "Xahiş edirəm, məni <tarix> tarixdən <vəzifə> vəzifəsinə işə qəbul edəsiniz."
Əlavə: "Əlavə olunur: şəxsiyyət vəsiqəsinin surəti, diplomun surəti, DSMF şəhadətnaməsi / SSN, əmək kitabçası (olduqda)." — siyahı kimi.
Tarix və İmza.`,
  },
  "resign": {
    name: "İşdən azad olunma ərizəsi",
    skeleton: `Sağ yuxarı: "<Şirkət> -in direktoru <Rəhbər> -ə" / "<Vəzifə> <Ad Soyad Ata adı> -dan".
Başlıq: ƏRİZƏ
Mətn: "Xahiş edirəm, məni <son iş günü> tarixdən öz xahişimlə tutduğum <vəzifə> vəzifəsindən azad edəsiniz." (Əmək Məcəlləsinə görə işçi bir təqvim ayı əvvəl yazılı xəbərdarlıq edir — bunu fayldan sonra bir sətirlik qeyd kimi deyə bilərsən, sənədə yazma.)
Tarix və İmza.`,
  },
  "application": {
    name: "Ərizə (ümumi)",
    skeleton: `Sağ yuxarı: "<Kimə: təşkilat və vəzifəli şəxs> -ə" / "<Ad Soyad Ata adı> -dan, ünvan: <ünvan>, tel: <telefon>".
Başlıq: ƏRİZƏ
Mətn: istifadəçinin məqsədini 1–3 abzasda rəsmi dillə yaz (nə baş verib, nə xahiş olunur), "Xahiş edirəm, ..." ilə bitir.
Əlavələr varsa siyahı. Tarix və İmza.`,
  },
  "cv": {
    name: "Tərcümeyi-hal (CV)",
    skeleton: `# <Ad Soyad>
İstədiyi vəzifə sətri; altında əlaqə sətri: telefon · e-poçt · şəhər.
## Haqqımda — 2–3 cümlə peşəkar xülasə (yalnız verilən faktlardan).
## İş təcrübəsi — hər iş: **Vəzifə — Şirkət** (illər), 2–4 nəticə maddəsi.
## Təhsil — müəssisə, ixtisas, illər.
## Bacarıqlar — maddələr.
## Dillər — dil: səviyyə (Azərbaycan dili — ana dili və s.).
Uydurma iş yeri, il və ya nəticə yazma; verilməyibsə həmin bölməni qısa saxla və ya ________ qoy.`,
  },
  "service": {
    name: "Xidmət göstərilməsi müqaviləsi",
    skeleton: `Başlıq: XİDMƏT GÖSTƏRİLMƏSİ MÜQAVİLƏSİ № ____
Sətir: "<Şəhər> şəhəri" (solda) — "«__» ________ 20__" (sağda).
Giriş: "<Sifarişçi>, (bundan sonra «Sifarişçi»), ________ şəxsində, bir tərəfdən, və <İcraçı> (bundan sonra «İcraçı»), ________ şəxsində, digər tərəfdən, aşağıdakılar barədə bu Müqaviləni bağladılar:"
1. Müqavilənin predmeti (xidmətin təsviri) 2. Tərəflərin hüquq və vəzifələri (2.1 İcraçı…, 2.2 Sifarişçi…) 3. Xidmətin dəyəri və ödəniş qaydası (məbləğ, ƏDV qeydi ________, ödəniş müddəti) 4. Müqavilənin müddəti və icra müddəti 5. Tərəflərin məsuliyyəti 6. Fors-major 7. Mübahisələrin həlli (danışıqlar, sonra Azərbaycan Respublikasının qanunvericiliyinə uyğun məhkəmə) 8. Yekun müddəalar (iki nüsxə, bərabər hüquqi qüvvə)
9. Tərəflərin rekvizitləri və imzaları — iki sütunlu cədvəl: Sifarişçi | İcraçı (ad, VÖEN, ünvan, bank, hesab, imza, M.Y.).`,
  },
  "employment": {
    name: "Əmək müqaviləsi",
    skeleton: `Başlıq: ƏMƏK MÜQAVİLƏSİ № ____ ; şəhər və tarix sətri.
Giriş: işəgötürən (<İşəgötürən>, VÖEN ____, ________ şəxsində) və işçi (<İşçi>, ŞV ____) arasında.
Bölmələr: 1. Ümumi müddəalar (vəzifə, iş yeri, işə başlama tarixi, müddət — müddətsiz / müddətli, sınaq müddəti ____) 2. İşçinin hüquq və vəzifələri 3. İşəgötürənin hüquq və vəzifələri 4. İş vaxtı və istirahət (həftəlik iş vaxtı, əmək məzuniyyəti) 5. Əmək haqqı (aylıq vəzifə maaşı <məbləğ> AZN, ödəniş vaxtı, vergi və sosial ödənişlər qanunla tutulur) 6. Sosial sığorta 7. Müqaviləyə xitam (Azərbaycan Respublikasının Əmək Məcəlləsinə uyğun) 8. Yekun müddəalar
Tərəflərin rekvizitləri və imzaları — iki sütunlu cədvəl.
Sonunda kiçik qeyd: "Əmək müqaviləsi bildirişi qanunvericiliyə uyğun olaraq elektron informasiya sisteminə daxil edilməlidir."`,
  },
  "rent": {
    name: "Mənzil kirayəsi müqaviləsi",
    skeleton: `Başlıq: YAŞAYIŞ SAHƏSİNİN KİRAYƏSİ MÜQAVİLƏSİ ; şəhər və tarix.
Tərəflər: Kirayəyə verən <Mülkiyyətçi> (ŞV ____) və Kirayəçi <Kirayəçi> (ŞV ____).
1. Müqavilənin predmeti (ünvan, otaq sayı, sahə ____ m², mülkiyyət sənədi ____) 2. Müddət (başlama tarixi, müddət) 3. Kirayə haqqı və ödəniş (aylıq məbləğ, ödəniş günü, depozit ____, kommunal xərclər kimə aiddir) 4. Tərəflərin hüquq və vəzifələri 5. Əmlakın təhvili (təhvil-təslim aktı ilə) 6. Müqavilənin pozulması və xitamı 7. Mübahisələrin həlli 8. Yekun müddəalar
İmzalar — iki sütunlu cədvəl.`,
  },
  "handover": {
    name: "Təhvil-təslim aktı",
    skeleton: `Başlıq: TƏHVİL-TƏSLİM AKTI № ____ ; şəhər və tarix.
Mətn: "<Təhvil verən> (bundan sonra «Təhvil verən») və <Təhvil alan> (bundan sonra «Təhvil alan») ____ tarixli ____ № müqaviləyə əsasən bu aktı tərtib etdilər:"
Cədvəl: № | Adı | Miqdarı | Vahid | Qiymət | Məbləğ (+ Cəmi sətri) — istifadəçinin verdiyi siyahıdan; qiymət verilməyibsə sütunu ________.
"Təhvil alanın təhvil verilən əşyalara (işlərə) dair keyfiyyət və miqdar baxımından iradı yoxdur."
İmzalar: Təhvil verən | Təhvil alan (ad, imza, M.Y.).`,
  },
  "works": {
    name: "Görülmüş işlər (xidmətlər) aktı",
    skeleton: `Başlıq: GÖRÜLMÜŞ İŞLƏRİN (GÖSTƏRİLMİŞ XİDMƏTLƏRİN) QƏBUL-TƏHVİL AKTI № ____ ; şəhər və tarix.
Mətn: "Sifarişçi <Sifarişçi> və İcraçı <İcraçı> ____ № müqaviləyə əsasən aşağıdakı işlərin görüldüyünü təsdiq edirlər:"
Cədvəl: № | İşin (xidmətin) adı | Ölçü vahidi | Miqdar | Məbləğ (AZN) + Cəmi.
"İşlər tam həcmdə və vaxtında yerinə yetirilmişdir. Sifarişçinin iradı yoxdur."
İmzalar iki sütun.`,
  },
  "reference": {
    name: "İş yerindən arayış",
    skeleton: `Yuxarıda: şirkətin adı (blank: VÖEN, ünvan, telefon ________). Sağda: "№ ____" və tarix.
Başlıq: ARAYIŞ
Mətn: "Verilir ona ki, <Ad Soyad Ata adı> həqiqətən <tarix> tarixdən <Şirkət>-də <vəzifə> vəzifəsində işləyir." Maaş verilibsə: "Aylıq vəzifə maaşı ____ AZN təşkil edir." Sonda: "Arayış tələb olunan yerə (<təqdim olunduğu yer>) təqdim etmək üçün verilir."
İmzalar: Direktor ________ ; Baş mühasib ________ ; M.Y.`,
  },
  "poa": {
    name: "Etibarnamə",
    skeleton: `Başlıq: ETİBARNAMƏ ; şəhər və tarix (sözlə də: "iki min ... ilin ...").
Mətn: "Mən, <Etibar edən>, (şəxsiyyət vəsiqəsi <ŞV>), bu etibarnamə ilə <Etibar edilən>-i (şəxsiyyət vəsiqəsi <ŞV>) mənim adımdan aşağıdakı hərəkətləri etməyə vəkil edirəm:" — səlahiyyətlər nömrəli siyahı (verilən məzmundan).
"Etibarnamə <tarix> tarixədək qüvvədədir." (verilməyibsə ________). İmza ________.
Sonunda kiçik qeyd: "Qeyd: bir çox hallarda (əmlak, nəqliyyat vasitəsi, bank əməliyyatları) etibarnamə notariat qaydasında təsdiqlənməlidir."`,
  },
  "explanation": {
    name: "İzahat",
    skeleton: `Sağ yuxarı: "<Şirkət> -in direktoru <Rəhbər> -ə" / "<Vəzifə> <Ad Soyad> -dan".
Başlıq: İZAHAT
Mətn: hadisəni (nə vaxt, nə baş verib, səbəb) sakit, rəsmi dillə 1–2 abzasda izah et; günahı etiraf/inkar etməyə dair əlavə şey uydurma; sonda gələcəkdə təkrarlanmaması üçün qısa söz (istifadəçi deyibsə).
Tarix və İmza.`,
  },
  "letter": {
    name: "Rəsmi məktub",
    skeleton: `Yuxarıda göndərən təşkilatın adı (blank rekvizitlər). Sağda: "Çıx. № ____" və tarix.
Ünvan sağ tərəfdə: "<Alan təşkilat / vəzifəli şəxs> -ə".
Mövzu sətri: "Mövzu: <mövzu>".
Müraciət: "Hörmətli <ad>," (adı yoxdursa "Hörmətli cənab / xanım,").
Mətn: 2–4 abzas rəsmi işgüzar dil. Sonda: "Hörmətlə," / vəzifə, ad, imza ________.`,
  },
  "minutes": {
    name: "İclas protokolu",
    skeleton: `Başlıq: PROTOKOL № ____ ; şəhər, tarix, yer.
İştirak edənlər (siyahı), sədr, katib. Gündəlik (nömrəli). Hər məsələ üzrə: DİNLƏNİLDİ — kim, nə dedi; QƏRARA ALINDI — qərar. Səsvermə nəticəsi (verilibsə).
İmzalar: Sədr ________ ; Katib ________.`,
  },
};

const VOICE_KIND: Record<string, string> = {
  letter: "letter",
  application: "application",
  explanation: "explanation",
  minutes: "minutes",
};

const COMMON =
  "Layout markers the file renderer understands: a paragraph starting with {right} is right-aligned — use ONE such paragraph for the top-right addressee/sender block, each line ending with two spaces so it stays on its own line; a title written as `## {center} ƏRİZƏ` is centred. In the structure, 'Sağ yuxarı' / 'Sağda' means {right} and 'Başlıq' means a centred title. Signature/date lines can be a two-column table without header text only if needed; otherwise plain lines. " +
  "Deliver it as ONE flexfile of type docx (pdf only if the user asks for PDF). Write the document in Azerbaijani (official business style, correct letters ə ğ ı ö ü ç ş) unless the details are clearly in or ask for another language — then use that language with the same structure. " +
  "Fill it ONLY with details the user gave. Anything missing (names, ID numbers, VÖEN, dates, amounts, addresses) stays as ________ — never invent people, numbers, laws or article numbers. " +
  "Dates as dd.mm.yyyy. Before the file one short sentence; after it one short line saying which fields to fill and to check the document before signing. No other commentary.";

const KB_TASK: Record<string, string> = {
  offer:
    "Prepare a COMMERCIAL OFFER (kommersiya təklifi) as a docx flexfile: sender company block ({right} if official), '## {center} KOMMERSİYA TƏKLİFİ', date, addressee, short intro, " +
    "a table of offered products/services (№ | Ad | Təsvir | Miqdar | Vahid qiyməti | Məbləğ) with a total row, terms (delivery, payment, validity of the offer), contact and signature lines.",
  contract:
    "Prepare a CONTRACT as a docx flexfile, based on the company's STANDARD contract in the knowledge base when there is one (keep its clause structure and wording, only fill in this deal's details); " +
    "otherwise use the standard Azerbaijani contract structure. Prices/terms from the price list.",
  quote:
    "Answer the customer's price request: a short, polite reply (that can be sent as an e-mail) plus, if there are several items, a Markdown table with prices from the price list and the total. " +
    "No file unless the user asks for one.",
};

/** System-prompt addition for a template or a voice dictation (empty if the id is unknown). */
export function templatePrompt(id: unknown): string {
  if (typeof id !== "string" || id.length > 40) return "";
  if (id.startsWith("kb:")) {
    const task = KB_TASK[id.slice(3)];
    return task
      ? `\n\nBASE TASK: ${task} Use the COMPANY KNOWLEDGE BASE excerpts below for prices, terms and company/product details. Language: the user's language (Azerbaijani by default). Missing details → ________ (never invented).`
      : "";
  }
  if (id.startsWith("voice:")) {
    const kind = id.slice(6);
    const tpl = VOICE_KIND[kind] ? T[VOICE_KIND[kind]] : null;
    return (
      "\n\nVOICE TO DOCUMENT: the user's message is a spoken dictation (speech-to-text, may contain filler words, repetitions, self-corrections and missing punctuation). " +
      "Turn it into a clean, formal document: keep every fact and the user's intent, drop fillers ('yəni', 'ee', 'bax', 'şey'), apply the user's self-corrections ('yox, 5 yox 6' → 6), fix grammar and punctuation, use formal business language. " +
      (tpl
        ? `Document type: ${tpl.name}. Use this official structure:\n${tpl.skeleton}\n`
        : "Document type: choose the best fit from the content (official letter, application, explanation, minutes, report, notice…) and use the standard Azerbaijani official structure for it. ") +
      COMMON
    );
  }
  const tpl = T[id];
  if (!tpl) return "";
  return `\n\nTEMPLATE: the user picked the official template "${tpl.name}". Use exactly this structure (keep the order, headings and official wording; adapt grammar to the details):\n${tpl.skeleton}\n${COMMON}`;
}

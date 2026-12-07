# Flex — iPhone və Android tətbiqi

Bu qovluq flexmind.app saytını App Store və Google Play üçün tətbiqə çevirir ([Capacitor](https://capacitorjs.com)).
Tətbiq saytı açır, ona görə saytdakı hər yenilik tətbiqə dərhal düşür — tətbiqi hər dəfə yenidən göndərmək lazım deyil.
Tətbiq özünü `FlexApp` kimi tanıdır (user-agent), sayt bunu görüb App Store qaydalarına uyğun davranır (aşağıya bax).

## Nə lazımdır
- **iPhone:** Mac kompüter + Xcode (pulsuz) + Apple Developer hesabı ($99/il).
- **Android:** istənilən kompüter + Android Studio (pulsuz) + Google Play hesabı ($25 bir dəfə). Play 12 test istifadəçisi və 14 gün test tələb edir.

## Addımlar
```bash
cd native
npm install
npx cap add ios        # Mac-da
npx cap add android
npx cap sync
npx cap open ios       # Xcode açılır → Signing & Capabilities → komandanı seç → Product → Archive
npx cap open android   # Android Studio → Build → Generate Signed Bundle (.aab)
```
İkonlar: `../logo` paketindəki 1024×1024 ikonu Xcode → Assets → AppIcon, Android Studio → Image Asset ilə əlavə et.

## App Store qaydaları (vacib)
1. **Ödənişlər (Guideline 3.1.1):** iPhone tətbiqində rəqəmsal abunəlik yalnız Apple In-App Purchase ilə satıla bilər.
   Ona görə sayt tətbiqin içində (`FlexApp`) **Paddle və kripto düymələrini gizlədir** və "Planlar flexmind.app saytında" yazır.
   İstifadəçi saytdan aldığı planı tətbiqdə istifadə edə bilər — bu icazəlidir.
2. **Sadə veb-bükmə (Guideline 4.2):** Apple yalnız saytı açan tətbiqləri rədd edə bilər. Flex-də tətbiqə xas funksiyalar var:
   səsli söhbət, kamera, ekran paylaşımı, bildirişlər, fayl yükləmə. Review qeydində bunları yaz.
3. **Hesab silmə (5.1.1):** Ayarlar → Hesab → Hesabı sil — artıq var.
4. **Giriş:** Google ilə giriş varsa, Apple "Sign in with Apple" da tələb edə bilər. Lazım olsa əlavə edərik.
5. Test üçün Apple-a demo hesab ver (e-poçt + şifrə).

## Bildirişlər
Saytın Web Push sistemi iPhone tətbiqində işləmir; tətbiq üçün APNs (Apple) və FCM (Google) açarları lazımdır.
Hesablar açılandan sonra `@capacitor/push-notifications` ilə qoşulacaq.
